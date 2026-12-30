import "./helpers.ts";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

/** Stands in for Deepgram. It proves what the app sends and refuses, not how well speech is understood. */
const hits: { url: string; type: string; body: Buffer }[] = []; let words = "What is due this week?", broken = false, seconds = 5;
const srv = http.createServer(async (req, res) => {
  const ch: Buffer[] = []; for await (const c of req) ch.push(c as Buffer);
  const json = (s: number, j: unknown) => { res.writeHead(s, { "content-type": "application/json" }); res.end(JSON.stringify(j)); };
  if (req.url === "/list") return json(200, { connections: [{ provider: "deepgram", gateway_base_url: `${base}/dg` }], restricted: [], available: [] });
  if (!req.url!.startsWith("/dg/")) return json(404, {});
  hits.push({ url: req.url!, type: req.headers["content-type"] ?? "", body: Buffer.concat(ch) });
  if (broken) return json(401, { err_msg: "secret detail" });
  if (req.url!.includes("/speak")) { res.writeHead(200, { "content-type": "audio/mpeg" }); return res.end(`mp3:${JSON.parse(hits.at(-1)!.body.toString()).text.length};`); }
  json(200, { metadata: { duration: seconds }, results: { channels: [{ alternatives: [{ transcript: words }] }] } });
});
await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${(srv.address() as any).port}`;
Object.assign(process.env, { ELF_DEMO_LIVE_AI: "1", ELF_ON_SPRITE: "1", ELF_GATEWAY: base });
after(() => srv.close());
const { app } = await import("../src/server.ts");
const { createUser } = await import("../src/demo.ts");
const { hashPassphrase } = await import("../src/auth.ts");
const { spoken } = await import("../src/voice.ts");
createUser("owner", "Sam", "UTC", await hashPassphrase("a long test phrase"));
const H = { host: "elf.test" }, json = { ...H, "content-type": "application/json" };
const enter = async (p: string, b: object) => (await app.request(`http://elf.test/api${p}`, { method: "POST", headers: json, body: JSON.stringify(b) })).headers.get("set-cookie")!.split(";")[0]!;
const owner = await enter("/login", { password: "a long test phrase" }), visitor = await enter("/demo", { timezone: "UTC" });
const clip = (cookie: string, body: BodyInit = "sound", type = "audio/webm;codecs=opus") => app.request("http://elf.test/api/voice/transcribe", { method: "POST", headers: { ...H, cookie, "content-type": type }, body });
const say = (cookie: string, text: string) => app.request("http://elf.test/api/voice/speak", { method: "POST", headers: { ...json, cookie }, body: JSON.stringify({ text }) });
const me = async (cookie: string) => (await app.request("http://elf.test/api/me", { headers: { ...H, cookie } })).json() as Promise<any>;

test("the owner's recording becomes text, and is kept out of training", async () => {
  assert.equal((await me(owner)).voice, true); const r = await clip(owner); assert.deepEqual(await r.json(), { text: words });
  assert.equal(hits.at(-1)!.type, "audio/webm"); assert.equal(hits.at(-1)!.body.toString(), "sound"); assert.match(hits.at(-1)!.url, /mip_opt_out=true/);
});
test("an answer is read aloud without its reference marks", async () => {
  const id = "123e4567-e89b-42d3-a456-426614174000", r = await say(owner, `Two things:\n- The return closes soon [[${id}]]\n- **Pay** the bill`); assert.equal(r.headers.get("content-type"), "audio/mpeg");
  assert.equal(JSON.parse(hits.at(-1)!.body.toString()).text, "Two things: The return closes soon. Pay the bill."); assert.match(hits.at(-1)!.url, /mip_opt_out=true/);
});
test("long answers are split where sentences end, and nothing is lost", () => {
  const text = "This is one sentence of the answer. ".repeat(120).trim(), parts = spoken(text); assert.ok(parts.length >= 3); assert.ok(parts.every((p) => p.length <= 220 && p.endsWith("."))); assert.equal(parts.join(" "), text);
  assert.ok(spoken("x".repeat(9000)).every((p) => p.length <= 220)); assert.deepEqual(spoken(" \n "), []);
});
test("the pieces are joined back in order", async () => {
  const text = Array.from({ length: 40 }, (_, i) => `Sentence number ${i} ${"word ".repeat(i % 7)}ends here.`).join(" "); const r = await say(owner, text);
  assert.equal(await r.text(), spoken(text).map((p) => `mp3:${p.length};`).join(""));
});
test("silence, other files and long recordings are refused kindly", async () => {
  words = ""; assert.match((await (await clip(owner)).json() as any).error, /didn't catch/); words = "Hello";
  const n = hits.length; assert.equal((await clip(owner, "x", "text/html")).status, 400); assert.equal((await clip(owner, new Uint8Array(4_100_000))).status, 413); assert.equal(hits.length, n);
});
test("a Deepgram problem doesn't show its details", async () => {
  broken = true; for (const r of [await clip(owner), await say(owner, "Hello")]) { assert.equal(r.status, 502); assert.doesNotMatch(await r.text(), /secret|401/); } broken = false;
});
test("visitors can use voice, up to a small daily amount, and strangers can't", async () => {
  const { all, run } = await import("../src/db.ts"), row = () => all<any>("SELECT seconds, chars FROM voice_usage")[0];
  assert.equal((await me(visitor)).voice, true); seconds = 7.2; assert.equal((await clip(visitor)).status, 200); assert.equal(row().seconds, 10);
  seconds = 42; assert.equal((await clip(visitor)).status, 200); assert.equal(row().seconds, 52); assert.equal((await say(visitor, "Hello")).status, 200); assert.equal(row().chars, 6);
  let n = hits.length; assert.equal((await clip(visitor, new Uint8Array(1_300_000))).status, 413); assert.equal((await say(visitor, "word ".repeat(900))).status, 429);
  run("UPDATE voice_usage SET seconds=290"); assert.equal((await clip(visitor)).status, 429);
  run("DELETE FROM voice_usage"); const many = await Promise.all(Array.from({ length: 9 }, () => clip(visitor))); assert.equal(many.filter((r) => r.status === 200).length <= 6, true);
  run("DELETE FROM voice_usage"); const other = await enter("/demo", { timezone: "UTC" }), id = all<any>("SELECT id FROM users WHERE kind='demo' ORDER BY rowid DESC LIMIT 1")[0].id; run("INSERT INTO voice_usage VALUES (?,?,1790,19999)", id, new Date().toISOString().slice(0, 10));
  n = hits.length; assert.equal((await clip(visitor)).status, 429); assert.equal((await say(visitor, "Hello")).status, 429); assert.ok(other);
  assert.equal((await clip("")).status, 401); assert.equal((await say("", "Hello")).status, 401); assert.equal(hits.length, n); assert.equal((await clip(owner)).status, 200);
});
