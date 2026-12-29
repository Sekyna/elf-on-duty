import { call, connector, ConnectorError } from "./connectors/gateway.ts";
import { config } from "./config.ts";
import { get, run } from "./db.ts";
import { utcDay } from "./ai/client.ts";
import { UserError } from "./storage.ts";
import type { User } from "./types.ts";

/** Speech through Deepgram. Every request opts out of having its audio used for training, and nothing is kept here. */
const OPT_OUT = "mip_opt_out=true", MAX_TEXT = 2000, MAX_SPOKEN = 6000, PIECE = 220, AT_ONCE = 12;
export const MAX_CLIP = 4_000_000;
const TYPES = new Set(["audio/webm", "audio/mp4", "audio/ogg", "audio/mpeg", "audio/aac", "audio/wav"]);

export const voiceReady = async (fresh = false) => (await connector("deepgram", fresh)).state === "connected";

async function deepgram(path: string, type: string, body: BodyInit, sorry: string): Promise<Response> {
  try { return await call("deepgram", path, { method: "POST", headers: { "content-type": type }, body, timeout: 30_000 }); }
  catch (e) { console.error("deepgram:", (e as Error).message); throw new ConnectorError(sorry, 502); }
}

/** Visitors share a small daily amount. Counted before the request, so requests sent together can't get past it. */
function reserve(user: User, what: "seconds" | "chars", n: number, each: number, everyone: number) {
  const used = (where: string, ...a: string[]) => get<{ n: number }>(`SELECT COALESCE(SUM(${what}),0) AS n FROM voice_usage JOIN users ON users.id = user_id WHERE day = ? AND ${where}`, utcDay(), ...a)!.n;
  if (used("user_id = ?", user.id) + n > each || used("kind = 'demo'") + n > everyone) throw new UserError(what === "chars" ? "Visitors have used today's share of reading aloud. It starts again at midnight UTC." : "Visitors have used today's share of voice questions. Please type your question instead.", 429);
  count(user, what, n);
}
const count = (user: User, what: "seconds" | "chars", n: number) => run(`INSERT INTO voice_usage(user_id, day, ${what}) VALUES (?,?,?) ON CONFLICT(user_id, day) DO UPDATE SET ${what} = MAX(0, ${what} + excluded.${what})`, user.id, utcDay(), n);

export async function transcribe(user: User, clip: ArrayBuffer, mime: string): Promise<string> {
  const type = mime.split(";")[0]!.trim().toLowerCase();
  if (!TYPES.has(type)) throw new UserError("I can't use that kind of recording. Please type your question.", 400);
  if (!clip.byteLength) throw new UserError("I didn't hear anything. Please try again.", 400);
  const v = config.demo.voice, visitor = user.kind === "demo";
  if (visitor && clip.byteLength > v.maxClip) throw new UserError("That recording is too long. Please keep it under a minute.", 413);
  if (visitor) reserve(user, "seconds", 60, v.secondsEach, v.secondsAll);
  const r = await deepgram(`/v1/listen?model=nova-3&smart_format=true&${OPT_OUT}`, type, clip, "I couldn't work out what you said just now. Please try again, or type it.");
  const j = await r.json() as any;
  if (visitor) count(user, "seconds", Math.max(10, Math.ceil(Number(j.metadata?.duration) || 60)) - 60); // a minute was set aside; keep what was really used
  const text = String(j.results?.channels?.[0]?.alternatives?.[0]?.transcript ?? "").trim();
  if (!text) throw new UserError("I didn't catch any words. Please try again a little closer to the microphone.", 400);
  return text.slice(0, MAX_TEXT);
}

/** What an answer sounds like: no reference numbers or bullet marks. Split where sentences end: Deepgram takes about 5 seconds per 250 characters, and short pieces can be made side by side. */
export function spoken(text: string): string[] {
  const clean = text.replace(/\s*\[\[[0-9a-f-]{36}\]\]/g, "").split("\n").map((l) => l.replace(/^\s*[-•]\s+/, "").replace(/[*_`#]/g, "").trim()).filter(Boolean).map((l) => /[.!?:,;]$/.test(l) ? l : `${l}.`).join(" ").slice(0, MAX_SPOKEN);
  const out: string[] = [];
  for (let rest = clean; rest; ) {
    const cut = rest.length <= PIECE ? rest.length : [Math.max(...[". ", "? ", "! "].map((m) => rest.lastIndexOf(m, PIECE - 2))) + 1, rest.lastIndexOf(" ", PIECE - 1), PIECE].find((n) => n > 0)!;
    out.push(rest.slice(0, cut).trim()); rest = rest.slice(cut).trim();
  }
  return out;
}
export async function speak(user: User, text: string): Promise<Buffer> {
  const parts = spoken(text);
  if (!parts.length) throw new UserError("There's nothing to read out.", 400);
  if (user.kind === "demo") reserve(user, "chars", parts.join(" ").length, config.demo.voice.charsEach, config.demo.voice.charsAll);
  const sound: Buffer[] = [], one = async (t: string) => Buffer.from(await (await deepgram(`/v1/speak?model=aura-2-thalia-en&encoding=mp3&${OPT_OUT}`, "application/json", JSON.stringify({ text: t }), "I couldn't read that out just now. Please try again.")).arrayBuffer());
  for (let i = 0; i < parts.length; i += AT_ONCE) sound.push(...await Promise.all(parts.slice(i, i + AT_ONCE).map(one))); // Deepgram allows 15 at once
  return Buffer.concat(sound);
}
