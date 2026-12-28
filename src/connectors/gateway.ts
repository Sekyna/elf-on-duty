import { config } from "../config.ts";

export interface Connection { provider: string; gateway_base_url: string; usage_snippet?: string }
export interface ConnectorStatus { state: "connected" | "restricted" | "available" | "unavailable"; base?: string; setupUrl?: string; reason?: string }

let cache: { at: number; list: any } | null = null;

/** Asks the Sprites gateway what this Sprite may use. The gateway identifies the Sprite; no token is involved. */
async function list(fresh = false): Promise<any | null> {
  if (!config.onSprite) return null;
  if (!fresh && cache && Date.now() - cache.at < 60_000) return cache.list;
  try {
    const r = await fetch(`${config.gateway}/list`, { signal: AbortSignal.timeout(10_000) });
    if (!r.ok) throw new Error(`gateway list ${r.status}`);
    cache = { at: Date.now(), list: await r.json() };
    return cache.list;
  } catch (e) {
    console.error("connector list failed:", (e as Error).message);
    return cache?.list ?? null;
  }
}

export async function connector(provider: string, fresh = false): Promise<ConnectorStatus> {
  const l = await list(fresh);
  if (!l) return { state: "unavailable", reason: "Connectors are only reachable from inside a Fly.io Sprite." };
  const hit = (k: string) => (l[k] ?? []).find((c: any) => c.provider === provider);
  const c = hit("connections");
  if (c?.gateway_base_url) return { state: "connected", base: String(c.gateway_base_url).replace(/\/$/, "") };
  const r = hit("restricted");
  if (r) return { state: "restricted", reason: r.access_reason, setupUrl: r.manage_url };
  return { state: "available", setupUrl: hit("available")?.setup_url };
}

/** A usable connection to a host, whether it was set up from the catalog or as a custom API. */
export async function connectionTo(host: string, fresh = false): Promise<string | null> {
  const c = ((await list(fresh))?.connections ?? []).find((x: any) => x.upstream_host === host || x.provider === host.split(".")[0]);
  return c?.gateway_base_url ? String(c.gateway_base_url).replace(/\/$/, "") : null;
}

export class ConnectorError extends Error {
  status: number;
  /** True when the request may have been carried out even though no success response arrived. */
  ambiguous: boolean;
  constructor(message: string, status: number, ambiguous = false) { super(message); this.status = status; this.ambiguous = ambiguous; }
}

export async function call(provider: string, path: string, init: RequestInit & { timeout?: number } = {}): Promise<Response> {
  const c = await connector(provider);
  if (c.state !== "connected") throw new ConnectorError(`The ${provider} connector isn't connected yet.`, 0);
  let r: Response;
  try {
    r = await fetch(c.base + path, { ...init, signal: AbortSignal.timeout(init.timeout ?? 30_000) });
  } catch (e) {
    throw new ConnectorError(`${provider} did not answer: ${(e as Error).message}`, 0, true);
  }
  if (!r.ok) {
    const text = (await r.text().catch(() => "")).slice(0, 300);
    throw new ConnectorError(`${provider} answered ${r.status}: ${text}`, r.status, r.status >= 500);
  }
  return r;
}
