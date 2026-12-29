import "./helpers.ts";
import test, { after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
/** Visitors with live AI. A stand-in for OpenRouter shows who gets how much of the shared allowance, and what happens when it's gone. */
let reply: (b: any) => { status?: number; message?: object; error?: string } = () => ({ message: { content: "Hello." } }), sent = 0, gemini = 0;
const srv = http.createServer(async (req, res) => {
  const ch: Buffer[] = []; for await (const c of req) ch.push(c as Buffer);
  res.setHeader("content-type", "application/json");
  if (req.url === "/gw/list") return void res.end(JSON.stringify({ connections: [{ provider: "gemini", gateway_base_url: `${origin}/gem` }, { provider: "custom_api", upstream_host: "openrouter.ai", gateway_base_url: `${origin}/or` }], restricted: [], available: [] }));
  if (req.url!.startsWith("/gem")) { gemini++; return void res.end("{}"); }
  sent++; const r = reply(JSON.parse(Buffer.concat(ch).toString())); res.statusCode = r.status ?? 200;
  res.end(JSON.stringify(r.status ? { error: { code: r.status, message: r.error ?? "busy" } } : { choices: [{ finish_reason: "stop", message: { role: "assistant", ...r.message } }] }));
});
await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
const origin = `http://127.0.0.1:${(srv.address() as any).port}`;
Object.assign(process.env, { ELF_ON_SPRITE: "1", ELF_RETRY_WAIT: "0", ELF_GATEWAY: `${origin}/gw` });
after(() => srv.close());
const { app } = await import("../src/server.ts"), { all, get, run } = await import("../src/db.ts"), { createUser } = await import("../src/demo.ts"), { ask } = await import("../src/ai/chat.ts"), { ingest, processDocument } = await import("../src/documents.ts"), { buildSamples, renderSample } = await import("../src/samples.ts");
const H = { "content-type": "application/json", host: "elf.test" }, day = new Date().toISOString().slice(0, 10), LAPTOP = "What should I know about my laptop?";
const owner = createUser("owner", "Sam", "UTC", "x"); let cookie = "", me: any;
const send = (method: string, p: string, b: unknown = {}) => app.request(`http://elf.test/api${p}`, { method, headers: { ...H, cookie }, body: JSON.stringify(b) });
const read = async (p: string) => (await app.request(`http://elf.test/api${p}`, { headers: { cookie } })).json() as Promise<any>;
const say = async (text: string) => (await send("POST", "/chat", { text })).text();
const used = (id: string, n: number) => run("INSERT INTO ai_usage(user_id,day,calls,requests) VALUES (?,?,0,?) ON CONFLICT(user_id,day) DO UPDATE SET requests=excluded.requests, calls=0", id, day, n);
beforeEach(async () => { run("DELETE FROM ai_usage"); reply = () => ({ message: { content: "Hello." } }); sent = 0; const r = await send("POST", "/demo", { timezone: "UTC" }); cookie = r.headers.get("set-cookie")!.split(";")[0]!; me = all<any>("SELECT * FROM users WHERE kind='demo' ORDER BY rowid DESC LIMIT 1")[0]; });
const hand = async (k: string) => { const id = ((await (await send("POST", `/samples/laptop-${k}/use`)).json()) as any).id; for (let i = 0; i < 100 && ["queued", "processing"].includes((await read(`/documents/${id}`)).status); i++) await new Promise((r) => setTimeout(r, 20)); return read(`/documents/${id}`); };

test("a visitor gets a live answer to any question, and Gemini is never asked", async () => {
  assert.equal((await read("/me")).savedQuestions, null); assert.equal((await read("/me")).freeAi, true);
  assert.match(await say("Tell me something"), /Hello\./); assert.equal(sent, 1); assert.equal(gemini, 0);
  assert.equal(get<any>("SELECT requests n FROM ai_usage WHERE user_id=?", me.id).n, 1);
});
test("when the AI is out of allowance, samples and suggested questions open saved results that say so", async () => {
  reply = () => ({ status: 429, error: "Rate limit exceeded: free-models-per-day" });
  for (const k of ["receipt", "warranty"]) assert.equal((await hand(k)).status, "ready");
  assert.ok((await read("/activity")).events.some((e: any) => /couldn't read this one just now/.test(e.message)));
  assert.match(await say(LAPTOP), /saved from an earlier real run/); assert.equal((await read("/chat")).messages.length, 2, "the question is stored once");
  const other = await say("Something else"); assert.match(other, /event: problem/); assert.doesNotMatch(other, /next shift/);
});
test("one visitor can't use up everyone's share, and visitors can't use up the owner's", async () => {
  used(me.id, 15); assert.match(await say("Hi"), /used its share/); assert.equal(sent, 0);
  used(me.id, 1); const other = createUser("demo", "Vee", "UTC"); used(other.id, 34); assert.match(await say("Hi"), /shared allowance/); assert.equal(sent, 0);
  used(other.id, 0); used(owner.id, 44); assert.match(await say("Hi"), /shared allowance/); assert.equal(sent, 0);
  used(owner.id, 200); assert.equal((await ask(owner, "Hi", () => {})).text, "Hello.");
});
test("a question stops part-way rather than eat into the owner's share", async () => {
  used(owner.id, 44); reply = () => ({ message: { content: null, tool_calls: [{ id: "a", type: "function", function: { name: "search_documents", arguments: '{"query":"laptop"}' } }] } });
  assert.match(await say("Hi"), /shared allowance/); assert.equal(sent, 1);
});
test("a visitor's paper that can't be read fails at once instead of being retried every hour", async () => {
  reply = () => ({ status: 429 }); const s = buildSamples("2026-12-28").find((x) => x.key === "laptop-receipt")!, id = ingest(me, "mine.pdf", await renderSample(s), "upload").doc.id;
  assert.equal(await processDocument(me, id), false); const d = get<any>("SELECT * FROM documents WHERE id=?", id); assert.equal(d.status, "failed"); assert.match(d.error, /try again in a few minutes/);
});
test("a scan is refused for good, so the owner's allowance isn't spent on it every hour", async () => {
  reply = () => ({ message: { content: "{}", annotations: [] } }); const s = buildSamples("2026-12-28").find((x) => x.key === "coffee-warranty")!, id = ingest(owner, "scan.pdf", await renderSample(s), "upload").doc.id;
  assert.equal(await processDocument(owner, id), false); const d = get<any>("SELECT * FROM documents WHERE id=?", id); assert.equal(d.status, "failed"); assert.match(d.error, /looks like a scan/); assert.equal(sent, 1);
});
test("live visitors still can't send email, use voice, change an account or see connections", async () => {
  assert.equal((await read("/settings")).connectors, null);
  for (const [m, p, b] of [["POST", "/settings/test-email", {}], ["PUT", "/account", { current: "x", username: "vee", recovery_email: "" }], ["POST", "/voice/speak", { text: "hi" }], ["POST", "/voice/transcribe", {}]] as const) assert.equal((await send(m, p, b)).status, 403, p);
  assert.match((await app.request("http://elf.test/")).headers.get("x-robots-tag")!, /noindex/);
});
test("OpenRouter is given a second free model to use when the first is busy", async () => {
  let models: unknown; reply = (b) => { models = b.models; return { message: { content: "Hello." } }; };
  await say("Hi"); assert.deepEqual(models, ["particle-ai/particle-1:free", "nvidia/nemotron-3.5-super-vl:free"]);
});
