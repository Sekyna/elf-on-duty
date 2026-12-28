import Anthropic from "@anthropic-ai/sdk";
import { config } from "../config.ts";
import { connectionTo, connector } from "../connectors/gateway.ts";
import { all, get, run } from "../db.ts";
import type { User } from "../types.ts";

export class AiError extends Error {
  /** Transient problems (connection, limits, outage) are retried on a later shift. */
  transient: boolean;
  /** Nothing is wrong with the document: Claude is unreachable until someone fixes the setup. Doesn't use up a try. */
  setup: boolean;
  constructor(message: string, transient = false, setup = false) { super(message); this.transient = transient; this.setup = setup; }
}

/** If a safety classifier declines, the Claude API retries on a fallback model by itself. OpenRouter has no equivalent of this setting. */
const direct = { model: config.model, betas: ["server-side-fallback-2026-07-01" as const], fallbacks: "default" as const };
type Base = { model: string; betas?: typeof direct.betas; fallbacks?: "default" };

/**
 * Where thinking happens. On a Sprite that is a connector, so no key exists here: OpenRouter if one is connected
 * (it accepts the same Messages API), otherwise Claude. Elsewhere the SDK finds local credentials.
 */
export async function claude(): Promise<{ client: Anthropic; base: Base }> {
  if (!config.onSprite) return { client: new Anthropic({ timeout: 180_000 }), base: direct };
  const via = (baseURL: string) => new Anthropic({ baseURL, apiKey: "sprites", authToken: null, timeout: 180_000 });
  const router = await connectionTo("openrouter.ai");
  if (router) return { client: via(router), base: { model: config.openrouterModel } };
  for (const provider of ["claude", "anthropic"]) {
    const c = await connector(provider);
    if (c.state === "connected") return { client: via(c.base!), base: direct };
  }
  throw new AiError("I can't read or think yet: no AI connector is connected.", true, true);
}

export function spendCall(user: User) {
  const day = new Date().toISOString().slice(0, 10);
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
