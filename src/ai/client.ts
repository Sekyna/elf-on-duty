import Anthropic from "@anthropic-ai/sdk";
import { config } from "../config.ts";
import { connector } from "../connectors/gateway.ts";
import { all, get, run } from "../db.ts";
import type { User } from "../types.ts";

export class AiError extends Error {
  /** Transient problems (connection, limits, outage) are retried on a later shift. */
  transient: boolean;
  /** Nothing is wrong with the document: Claude is unreachable until someone fixes the setup. Doesn't use up a try. */
  setup: boolean;
  constructor(message: string, transient = false, setup = false) { super(message); this.transient = transient; this.setup = setup; }
}

/** If a safety classifier declines, the Claude API retries on a fallback model by itself. */
const direct = { model: config.model, betas: ["server-side-fallback-2026-07-01" as const], fallbacks: "default" as const };
type Base = { model: string; betas?: typeof direct.betas; fallbacks?: "default" };

/**
 * Where thinking happens. On a Sprite that is a connector, so no key exists here. Elsewhere the SDK finds local credentials.
 */
export async function claude(): Promise<{ client: Anthropic; base: Base }> {
  if (!config.onSprite) return { client: new Anthropic({ timeout: 180_000 }), base: direct };
  const via = (baseURL: string) => new Anthropic({ baseURL, apiKey: "sprites", authToken: null, timeout: 180_000 });
  for (const provider of ["claude", "anthropic"]) {
    const c = await connector(provider);
    if (c.state === "connected") return { client: via(c.base!), base: direct };
  }
  throw new AiError("I can't read or think yet: no AI connector is connected.", true, true);
}

/** A visitor may not use this AI any more today. Another one may still have room. */
export class OutOfAllowance extends AiError {}
export const utcDay = () => new Date().toISOString().slice(0, 10); // OpenRouter's allowance starts again at midnight UTC
/** One question can take several requests, so requests are what is counted against the shared allowance. */
const used = (what: "requests" | "neurons", where: string, ...args: string[]) => get<{ n: number }>(`SELECT COALESCE(SUM(${what}),0) AS n FROM ai_usage JOIN users ON users.id = user_id WHERE day = ? AND ${where}`, utcDay(), ...args)!.n;
const allowanceGone = () => new OutOfAllowance("Visitors have used up today's shared allowance for live answers. It starts again at midnight UTC. Until then, the sample laptop papers and the suggested laptop and headphones questions open saved results.");
const nearlyOut = () => used("requests", "1=1") >= Math.floor(config.requestsPerDay * config.demo.requestStop);

/** Called for every request to the shared free model. The owner is never stopped here. */
export function spendRequest(user: User) {
  if (user.kind === "demo" && nearlyOut()) throw allowanceGone();
  run("INSERT INTO ai_usage(user_id, day, calls, requests) VALUES (?,?,0,1) ON CONFLICT(user_id, day) DO UPDATE SET requests = requests + 1", user.id, utcDay());
}

/** Checked before a visitor's job starts on the shared free model, so it isn't cut off half-way. */
export function mayRequest(user: User) {
  if (user.kind !== "demo") return;
  if (used("requests", "user_id = ?", user.id) >= config.demo.requestsEach) throw new OutOfAllowance("This demo workspace has used its share of live answers for today, so that others can try it too. It starts again at midnight UTC.");
  if (nearlyOut() || used("requests", "kind = 'demo'") >= Math.floor(config.requestsPerDay * config.demo.requestShare)) throw allowanceGone();
}
/** The same sharing for Cloudflare, which counts "neurons". Call it with 0 before a request, and with what it used after. */
export function spendNeurons(user: User, n: number) {
  if (!n && user.kind === "demo" && (used("neurons", "user_id = ?", user.id) >= config.demo.neuronsEach || used("neurons", "kind = 'demo'") >= config.neuronsPerDay * config.demo.requestShare || used("neurons", "1=1") >= config.neuronsPerDay * config.demo.requestStop)) throw allowanceGone();
  if (n) run("INSERT INTO ai_usage(user_id, day, calls, neurons) VALUES (?,?,0,?) ON CONFLICT(user_id, day) DO UPDATE SET neurons = neurons + excluded.neurons", user.id, utcDay(), n);
}

export function spendCall(user: User) {
  const day = utcDay();
  if (user.kind === "demo") {
    // Every AI call passes through here, so this holds even if a caller forgets to use the saved results.
    if (!config.demo.liveAi) throw new AiError("This public demo uses saved results and doesn't call the AI.");
    const mine = get<{ calls: number }>("SELECT calls FROM ai_usage WHERE user_id = ? AND day = ?", user.id, day)?.calls ?? 0;
    const total = all<{ n: number }>("SELECT COALESCE(SUM(calls),0) AS n FROM ai_usage JOIN users ON users.id = user_id WHERE kind = 'demo' AND day = ?", day)[0]!.n;
    if (mine >= config.demo.aiCallsPerDay || total >= config.demo.aiCallsPerDayAllDemos) throw new AiError("This demo has used up its thinking for today. Please come back tomorrow.");
  }
  run("INSERT INTO ai_usage(user_id, day, calls) VALUES (?,?,1) ON CONFLICT(user_id, day) DO UPDATE SET calls = calls + 1", user.id, day);
}

export function explainAiError(e: unknown): AiError {
  if (e instanceof AiError) return e;
  console.error("claude error:", e instanceof Error ? e.message : e);
  if (e instanceof Anthropic.APIError && e.status === 402) return new AiError("The AI account is out of credit.", true, true);
  if (e instanceof Anthropic.APIError && /user_profile_not_billable|linked_organization_/.test(e.message)) return new AiError("The linked Claude account needs billing or credit set up before I can read or answer.", true, true);
  if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) return new AiError("The AI service turned down the connection. Check its connector.", true, true);
  if (e instanceof Anthropic.RateLimitError) return new AiError("Claude is busy right now. I'll try again shortly.", true);
  if (e instanceof Anthropic.BadRequestError) return /credit|spend/i.test(e.message) ? new AiError("The linked Claude account is out of credit.", true, true) : new AiError("Claude couldn't open this file. It may be damaged, password-protected or too long.");
  if (e instanceof Anthropic.APIError) return new AiError("I couldn't reach Claude. I'll try again on my next shift.", true);
  return new AiError("I couldn't make sense of the result. Trying again usually helps.", true);
}

export function checkStop(stop: string | null) {
  if (stop === "refusal") throw new AiError("Claude declined to process this one.");
  if (stop === "max_tokens") throw new AiError("This document is too long for me to read in one go.");
  if (stop === "schema_enforcement_failed") throw new AiError("I couldn't make sense of the result. Trying again usually helps.", true);
}
