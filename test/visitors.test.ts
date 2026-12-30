import "./helpers.ts";
import test, { after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
/** Visitors with live AI. A stand-in for OpenRouter shows who gets how much of the shared allowance, and what happens when it's gone. */
let reply: (b: any) => { status?: number; message?: object; error?: string } = () => ({ message: { content: "Hello." } }), sent = 0, gemini = 0, cloud = false, cf = 0, neurons = 40, cfReply: (b: any) => object = () => ({ content: "From the backup." });
const srv = http.createServer(async (req, res) => {
  const ch: Buffer[] = []; for await (const c of req) ch.push(c as Buffer);
  res.setHeader("content-type", "application/json");
  if (req.url === "/gw/list") return void res.end(JSON.stringify({ connections: [{ provider: "gemini", gateway_base_url: `${origin}/gem` }, { provider: "custom_api", upstream_host: "openrouter.ai", gateway_base_url: `${origin}/or` }, ...(cloud ? [{ provider: "custom_api", upstream_host: "api.cloudflare.com", gateway_base_url: `${origin}/cf` }] : [])], restricted: [], available: [] }));
  if (req.url!.startsWith("/gem")) { gemini++; return void res.end("{}"); }
  if (req.url!.startsWith("/cf")) {
    cf++; res.setHeader("cf-ai-neurons", String(neurons));
    if (req.url!.endsWith("/tomarkdown")) return void res.end(JSON.stringify({ result: [{ data: `# paper.pdf\n## Contents\n### Page 1\n${"Words printed on the paper. ".repeat(4)}` }] }));
    return void res.end(JSON.stringify({ choices: [{ finish_reason: "stop", message: cfReply(JSON.parse(Buffer.concat(ch).toString())) }] }));
  }
  sent++; const r = reply(JSON.parse(Buffer.concat(ch).toString())); res.statusCode = r.status ?? 200;
  res.end(JSON.stringify(r.status ? { error: { code: r.status, message: r.error ?? "busy" } } : { choices: [{ finish_reason: "stop", message: { role: "assistant", ...r.message } }] }));
});
await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
const origin = `http://127.0.0.1:${(srv.address() as any).port}`;
Object.assign(process.env, { ELF_DEMO_LIVE_AI: "1", ELF_ON_SPRITE: "1", ELF_RETRY_WAIT: "0", ELF_GATEWAY: `${origin}/gw` });
after(() => srv.close());
const { app } = await import("../src/server.ts"), { all, get, run } = await import("../src/db.ts"), { createUser } = await import("../src/demo.ts"), { ask } = await import("../src/ai/chat.ts"), { ingest, processDocument } = await import("../src/documents.ts"), { buildSamples, renderSample } = await import("../src/samples.ts"), { connector } = await import("../src/connectors/gateway.ts"), { eachInput } = await import("../src/ai/cloudflare.ts"), { askAboutDates } = await import("../src/ai/extract.ts");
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
test("live visitors still can't send email, change an account or see connections", async () => {
  assert.equal((await read("/settings")).connectors, null);
  for (const [m, p, b] of [["POST", "/settings/test-email", {}], ["PUT", "/account", { current: "x", username: "vee", recovery_email: "" }]] as const) assert.equal((await send(m, p, b)).status, 403, p);
  assert.match((await app.request("http://elf.test/")).headers.get("x-robots-tag")!, /noindex/);
});
test("OpenRouter is given a second free model to use when the first is busy", async () => {
  let models: unknown; reply = (b) => { models = b.models; return { message: { content: "Hello." } }; };
  await say("Hi"); assert.deepEqual(models, ["particle-ai/particle-1:free", "nvidia/nemotron-3.5-super-vl:free"]);
});

const withCloudflare = async (fn: () => Promise<void>) => { cloud = true; await connector("x", true); cf = 0; reply = () => ({ status: 429, error: "free-models-per-day" }); try { await fn(); } finally { cloud = false; neurons = 40; await connector("x", true); } };
const FORM = JSON.stringify({ doc_type: "receipt", title: "Kettle receipt", summary: "A kettle.", text: "Kettle", fields: [{ key: "purchase_date", value: "2026-12-04", confidence: "high", evidence: "04/12/2026", note: null }, { key: "amount", value: "42.50", confidence: "high", evidence: "42.50", note: null }] });
test("Cloudflare answers when OpenRouter can't, with its own allowance", () => withCloudflare(async () => {
  assert.match(await say("Tell me something"), /From the backup/); assert.equal(get<any>("SELECT neurons n FROM ai_usage WHERE user_id=?", me.id).n, 40);
  used(me.id, 15); sent = 0; assert.match(await say("Again"), /From the backup/); assert.equal(sent, 0);
  run("UPDATE ai_usage SET neurons=1000 WHERE user_id=?", me.id); const n = cf; assert.match(await say("More"), /shared allowance/); assert.equal(cf, n);
  run("DELETE FROM ai_usage"); used(owner.id, 0); run("UPDATE ai_usage SET neurons=9000 WHERE user_id=?", owner.id); assert.match(await say("More"), /problem/); assert.equal(cf, n);
  assert.equal((await ask(owner, "Hi", () => {})).text, "From the backup.");
}));
test("Cloudflare can use the tools, and gets the results back", () => withCloudflare(async () => {
  let back = ""; cfReply = (b) => { const t = b.messages.find((m: any) => m.role === "tool"); if (t) { back = t.content; return { content: "Found it." }; } return { content: null, tool_calls: [{ id: "a", type: "function", function: { name: "search_documents", arguments: { query: "headphones" } } }] }; };
  assert.match(await say("Headphones?"), /Found it/); assert.match(back, /eadphones/); cfReply = () => ({ content: "From the backup." });
}));
test("Cloudflare can write a draft, which still waits for approval", () => withCloudflare(async () => {
  const id = get<any>("SELECT id FROM documents WHERE user_id=? AND status='ready' LIMIT 1", me.id).id.slice(0, 8);
  cfReply = (b) => /You draft emails/.test(b.messages[0].content) ? { content: JSON.stringify({ to_email: "", subject: "A claim", body: "Hello." }) } : b.messages.some((m: any) => m.role === "tool") ? { content: "Ready to check." } : { content: null, tool_calls: [{ id: "a", type: "function", function: { name: "draft_email", arguments: JSON.stringify({ kind: "warranty_claim", refs: [id], details: "It flickers." }) } }] };
  const out = await say("Draft a claim"); assert.match(out, /awaiting_approval/); assert.doesNotMatch(out, /saved from an earlier/);
}));
test("a paper read by the backup asks for its dates to be checked", () => withCloudflare(async () => {
  cfReply = () => ({ content: FORM }); const s = buildSamples("2026-12-28").find((x) => x.key === "laptop-receipt")!, id = ingest(me, "k.pdf", await renderSample(s), "upload").doc.id;
  const ok = await processDocument(me, id); assert.equal(ok, true, String(get<any>("SELECT status||error e FROM documents WHERE id=?", id)?.e)); const d = await read(`/documents/${id}`); assert.equal(d.read_by_backup, true);
  assert.equal(d.fields.find((f: any) => f.key === "purchase_date").status, "uncertain"); assert.equal(d.fields.find((f: any) => f.key === "amount").status, "ok");
}));
test("the owner's paper waits for the usual AI once before the backup reads it", () => withCloudflare(async () => {
  cfReply = () => ({ content: FORM }); const s = buildSamples("2026-12-28").find((x) => x.key === "laptop-receipt")!, id = ingest(owner, "o.pdf", await renderSample(s), "upload").doc.id;
  assert.equal(await processDocument(owner, id), false); assert.equal(cf, 0); assert.equal(get<any>("SELECT status s FROM documents WHERE id=?", id).s, "queued");
  assert.equal(await processDocument(owner, id), true); assert.equal(get<any>("SELECT read_by_backup b FROM documents WHERE id=?", id).b, 1);
}));
test("squashed tool calls are taken apart, and nonsense becomes an empty input", () => {
  assert.deepEqual(eachInput('{"q":"a } \\" {","t":{"x":1}}{"q":"b"}'), ['{"q":"a } \\" {","t":{"x":1}}', '{"q":"b"}']); assert.deepEqual(eachInput({ q: 1 }), ['{"q":1}']); assert.deepEqual(eachInput("oops {"), ["{}"]); assert.deepEqual(eachInput(undefined), ["{}"]);
});
test("a return window the backup missed is found in the printed terms, and still needs a yes", () => {
  const f = (key: any, value: string) => ({ key, value, status: "ok" as const, confidence: "high", evidence: "", note: null });
  const got = askAboutDates([f("terms", "Returns accepted within 30 days of purchase with this receipt.")]).find((x) => x.key === "return_window_days"); assert.equal(got?.value, "30"); assert.equal(got?.status, "uncertain");
  for (const t of ["Claims must be made within 30 days.", "No returns. Repairs take 5 days."]) assert.equal(askAboutDates([f("terms", t)]).length, 1);
  assert.equal(askAboutDates([f("terms", "Return within 30 days."), f("return_window_days", "14")]).filter((x) => x.key === "return_window_days").length, 1);
});
test("references become links however the model brackets them", async () => {
  const { linkRefs } = await import("../src/ai/chat.ts"), A = "70ac73fe-b3fe-401b-8f1c-f6568069c97c", B = "9d4585ea-6c02-4a9b-b4b0-e05bb7b8b239", go = (t: string) => linkRefs(t, (s) => [A, B].find((x) => x.startsWith(s)) ?? null), both = `Here [[${A}]] [[${B}]].`;
  for (const t of [`Here [[${A}], [${B}]].`, "Here [[doc:70ac73fe]] [[doc:9d4585ea]].", "Here [[doc:70ac73fe, doc:9d4585ea]].", "Here [[70ac73fe]][[9d4585ea]]."]) assert.equal(go(t), both);
  assert.equal(go("Here [doc:70ac73fe]."), `Here [[${A}]].`); assert.equal(go("Made up [[doc:00000000]]."), "Made up."); assert.equal(go("Tomorrow [[due:2026-12-31]], then."), "Tomorrow, then."); assert.equal(go("Serial [12345678] stays, as does [your name]."), "Serial [12345678] stays, as does [your name].");
});
