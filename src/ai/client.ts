import Anthropic from "@anthropic-ai/sdk";
import { config } from "../config.ts";
import { connector } from "../connectors/gateway.ts";
import { count, usedBy, usedByAll, usedByGuests } from "../allowance.ts";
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

/** This person may not use this AI any more today. Another one may still have room. Their papers wait in the queue. */
export class OutOfAllowance extends AiError { constructor(message: string) { super(message, true, true); } }
const guest = (user: User) => user.kind !== "owner";
const allowanceGone = (user: User) => new OutOfAllowance(`${user.kind === "demo" ? "Visitors have used up today's shared allowance for live answers" : "Today's free AI allowance, which everyone here shares, is used up"}. It starts again at midnight UTC.${user.kind === "demo" ? " Until then, the sample laptop papers and the suggested laptop and headphones questions open saved results." : ""}`);
/** One question can take several requests, so requests are what is counted against the shared allowance. */
const nearlyOut = () => usedByAll("requests") >= Math.floor(config.requestsPerDay * config.demo.requestStop);

/** Called for every request to the shared free model. The owner is never stopped here. */
export function spendRequest(user: User) {
  if (guest(user) && nearlyOut()) throw allowanceGone(user);
  count(user, "requests", 1);
}
/** Checked before a job starts on the shared free model, so it isn't cut off half-way. */
export function mayRequest(user: User) {
  if (!guest(user)) return;
  if (usedBy(user, "requests") >= config.demo.requestsEach) throw new OutOfAllowance(`${user.kind === "demo" ? "This demo workspace has" : "You've"} used ${user.kind === "demo" ? "its" : "your"} share of live answers for today, so that others can try it too. It starts again at midnight UTC.`);
  if (nearlyOut() || usedByGuests("requests") >= Math.floor(config.requestsPerDay * config.demo.requestShare)) throw allowanceGone(user);
}
/** The same sharing for Cloudflare, which counts "neurons". Call it with 0 before a request, and with what it used after. */
export function spendNeurons(user: User, n: number) {
  if (!n && guest(user) && (usedBy(user, "neurons") >= config.demo.neuronsEach || usedByGuests("neurons") >= config.neuronsPerDay * config.demo.requestShare || usedByAll("neurons") >= config.neuronsPerDay * config.demo.requestStop)) throw allowanceGone(user);
  if (n) count(user, "neurons", n);
}

export function spendCall(user: User) {
  // Every AI call passes through here, so this holds even if a caller forgets to use the saved results.
  if (user.kind === "demo" && !config.demo.liveAi) throw new AiError("This public demo uses saved results and doesn't call the AI.");
  if (guest(user) && (usedBy(user, "calls") >= config.demo.aiCallsPerDay || usedByGuests("calls") >= config.demo.aiCallsPerDayAllDemos)) throw user.kind === "demo" ? new AiError("This demo has used up its thinking for today. Please come back tomorrow.") : allowanceGone(user);
  count(user, "calls", 1);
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
