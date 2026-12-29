import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { get, getMeta, now, run, setMeta } from "./db.ts";
import type { User } from "./types.ts";

const scrypt = promisify(scryptCb) as (p: string, s: Buffer, n: number) => Promise<Buffer>;
export const sha = (s: string) => createHash("sha256").update(s).digest("hex");

export const randomToken = () => randomBytes(32).toString("base64url");
export async function hashPassphrase(p: string) { const salt = randomBytes(16); return `${salt.toString("hex")}:${(await scrypt(p, salt, 32)).toString("hex")}`; }
export async function checkPassphrase(p: string, stored: string | null) {
  const [salt, hash] = (stored ?? `${"00".repeat(16)}:${"00".repeat(32)}`).split(":") as [string, string];
  const got = await scrypt(p, Buffer.from(salt, "hex"), 32);
  return timingSafeEqual(got, Buffer.from(hash, "hex")) && stored !== null;
}
export function createSession(user: User): { token: string; days: number } {
  const token = randomBytes(32).toString("base64url"), days = user.kind === "demo" ? 2 : 30;
  run("INSERT INTO sessions(token_hash,user_id,created_at,expires_at) VALUES (?,?,?,?)", sha(token), user.id, now(), new Date(Date.now() + days * 86_400_000).toISOString());
  return { token, days };
}
export const endSession = (token: string) => run("DELETE FROM sessions WHERE token_hash = ?", sha(token));
export const sessionUser = (token: string | undefined) => token ? get<User>("SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?", sha(token), now()) : undefined;

/** A one-time link, printed only on the Sprite, lets the owner choose their own passphrase in the browser. */
export function newSetupToken(): string {
  const t = randomBytes(24).toString("base64url");
  setMeta("setup_token", `${sha(t)}|${new Date(Date.now() + 24 * 3_600_000).toISOString()}`);
  return t;
}
export function setupTokenValid(t: string): boolean {
  const [hash, until] = (getMeta("setup_token") ?? "|").split("|") as [string, string];
  return !!hash && until > now() && timingSafeEqual(Buffer.from(hash), Buffer.from(sha(t)));
}
export const clearSetupToken = () => run("DELETE FROM meta WHERE key = 'setup_token'");

const hits = new Map<string, number[]>();
export function limited(key: string, max: number, windowMs: number): boolean {
  const t = Date.now(), list = (hits.get(key) ?? []).filter((x) => t - x < windowMs);
  if (list.length >= max) { hits.set(key, list); return true; }
  list.push(t); hits.set(key, list);
  if (hits.size > 5000) for (const [k, v] of hits) if (t - v.at(-1)! > 3_600_000) hits.delete(k);
  return false;
}
