import "./helpers.ts";
import test, { after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
/** Stand-ins for the gateway, Gemini and OpenRouter. They prove which AI is asked and when the other steps in, not how well it reads. */
let gem: ((b: any) => { status?: number; steps?: any[]; finish?: string })[] = [], router: ((b: any) => { status?: number; message?: object; error?: string })[] = [], withGemini = true;
let gemCalls = 0; const sent: any[] = [];
const srv = http.createServer(async (req, res) => {
  const ch: Buffer[] = []; for await (const c of req) ch.push(c as Buffer);
  res.setHeader("content-type", "application/json");
  if (req.url === "/gw/list") return void res.end(JSON.stringify({ connections: [...(withGemini ? [{ provider: "gemini", gateway_base_url: `${origin}/gem` }] : []), { provider: "custom_api", upstream_host: "openrouter.ai", gateway_base_url: `${origin}/or` }], restricted: [], available: [] }));
  const b = JSON.parse(Buffer.concat(ch).toString());
  if (req.url === "/or/v1/chat/completions") {
    sent.push(b); const r = router.shift()!(b); res.statusCode = r.status ?? 200;
    return void res.end(JSON.stringify(r.status ? { error: { code: r.status, message: r.error ?? "busy" } } : { choices: [{ finish_reason: "stop", message: { role: "assistant", ...r.message } }] }));
  }
  gemCalls++; const r = gem.length > 1 ? gem.shift()!(b) : gem[0]!(b); res.statusCode = r.status ?? 200;
  res.end(JSON.stringify(r.status ? { error: { message: "no" } } : { candidates: [{ content: { role: "model", parts: r.steps ?? [] }, finishReason: r.finish ?? "STOP" }] }));
});
await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
const origin = `http://127.0.0.1:${(srv.address() as any).port}`;
Object.assign(process.env, { ELF_DEMO_LIVE_AI: "1", ELF_GEMINI: "1", ELF_ON_SPRITE: "1", ELF_RETRY_WAIT: "0", ELF_GATEWAY: `${origin}/gw` });
after(() => srv.close());
const { all, get } = await import("../src/db.ts");
const { createUser } = await import("../src/demo.ts");
const { ingest, processDocument } = await import("../src/documents.ts");
const { ask } = await import("../src/ai/chat.ts");
const { hasText } = await import("../src/ai/openrouter.ts");
const { config } = await import("../src/config.ts");
const { connector } = await import("../src/connectors/gateway.ts");
const { buildSamples, renderSample } = await import("../src/samples.ts");
const owner = createUser("owner", "Sam", "UTC", "x"), visitor = createUser("demo", "Vee", "UTC"), samples = buildSamples("2026-12-28");
const sample = (k: string) => samples.find((x) => x.key === k)!;
const form = (k: string) => { const s = sample(k); return JSON.stringify({ doc_type: s.type, title: s.title, summary: s.summary, text: "x", fields: Object.entries(s.fields).map(([key, value]) => ({ key, value, confidence: "high", evidence: value, note: null })) }); };
const parsed = [{ type: "file", file: { content: [{ type: "text", text: '<file name="paper.pdf">' }, { type: "text", text: "# document.pdf\n## Metadata\n- PDFFormatVersion=1.7\n\n## Contents\n### Page 1\nFenwright Electronics sales receipt, total paid GBP 1,149.00 on 9 January 2026" }] } }];
const add = async (u: any, k: string) => ingest(u, sample(k).file, await renderSample(sample(k)), "upload").doc.id;
const doc = (id: string) => get<any>("SELECT * FROM documents WHERE id=?", id);
const noted = (u: any) => all("SELECT 1 FROM activity WHERE user_id=? AND kind='backup'", u.id).length;
const limit = () => ({ status: 429 }), daily = () => ({ status: 429, error: "Rate limit exceeded: free-models-per-day" });
const gemForm = (k: string) => () => ({ steps: [{ text: form(k) }] });
beforeEach(() => { gemCalls = 0; sent.length = 0; router = []; gem = [limit]; });
let receipt = "";

test("OpenRouter's free model reads first, and Gemini isn't asked", async () => {
  receipt = await add(owner, "laptop-receipt");
  router = [limit, () => ({ message: { content: "```json\n" + form("laptop-receipt") + "\n```", annotations: parsed } })]; // busy once, then fine
  assert.equal(await processDocument(owner, receipt), true);
  assert.equal(gemCalls, 0); assert.equal(sent.length, 2); assert.equal(noted(owner), 0);
  assert.equal(sent[0].model, "particle-ai/particle-1:free"); assert.match(sent[0].messages[0].content, /untrusted data/);
});
test("Gemini takes over when the daily allowance is used up, and the activity log says so", async () => {
  router = [daily]; gem = [gemForm("electricity-3")];
  assert.equal(await processDocument(owner, await add(owner, "electricity-3")), true);
  assert.equal(sent.length, 1); assert.equal(gemCalls, 1); assert.equal(noted(owner), 1);
});
test("Gemini takes over when the free model's result isn't usable", async () => {
  router = [() => ({ message: { content: "Sorry, here is a summary instead.", annotations: parsed } })]; gem = [gemForm("coffee-warranty")];
  assert.equal(await processDocument(owner, await add(owner, "coffee-warranty")), true); assert.equal(gemCalls, 1);
});
test("the second AI carries on from the first one's finished steps, so nothing is done twice", async () => {
  router = [() => ({ message: { content: null, tool_calls: [{ id: "a", type: "function", function: { name: "create_reminder", arguments: JSON.stringify({ title: "Call Fenwright", in_days: 2 }) } }] } }), daily];
  gem = [(b) => { assert.match(b.contents.at(-1).parts[0].text, /Remind me[^]*finished_steps[^]*create_reminder[^]*created/); return { steps: [{ text: "Reminder added." }] }; }];
  assert.equal((await ask(owner, "Remind me to call Fenwright in 2 days", () => {})).text, "Reminder added.");
  assert.equal(all("SELECT 1 FROM deadlines WHERE title='Call Fenwright'").length, 1);
});
test("a draft waits for approval, and there is no tool that sends", async () => {
  router = [() => ({ message: { content: null, tool_calls: [{ id: "d", type: "function", function: { name: "draft_email", arguments: JSON.stringify({ kind: "warranty_claim", refs: [receipt.slice(0, 8)], details: "screen flickers" }) } }] } }),
    () => ({ message: { content: JSON.stringify({ subject: "Claim", body: "Hello" }) } }), () => ({ message: { content: "Ready to check." } })];
  const r = await ask(owner, "Draft a claim", () => {});
  assert.equal(get<any>("SELECT * FROM actions WHERE id=?", r.actionId!).status, "awaiting_approval");
  assert.ok(!sent[0].tools.some((t: any) => /send|approve|pay/.test(t.function.name)));
});
test("a refusal is final, whichever AI it came from", async () => {
  const id = await add(owner, "laptop-warranty");
  router = [() => ({ message: { content: null, refusal: "no" } })]; assert.equal(await processDocument(owner, id), false); assert.equal(gemCalls, 0); assert.match(doc(id).error, /declined/);
  config.aiFirst = "gemini"; sent.length = 0;
  try { gem = [() => ({ finish: "SAFETY" })]; assert.equal(await processDocument(owner, (await add(owner, "electricity-2"))), false); assert.equal(sent.length, 0); }
  finally { config.aiFirst = "openrouter"; }
});
test("a scan without text goes to Gemini instead of being guessed at", async () => {
  assert.equal(hasText(parsed), true); assert.equal(hasText(undefined), false); assert.equal(hasText([{ type: "file", file: { content: [{ type: "text", text: '<file name="paper.pdf">' }, { type: "text", text: "# document.pdf\n## Metadata\n- PDFFormatVersion=1.7\n- IsLinearized=false\n- IsAcroFormPresent=false\n- Producer=pdf-lib (https://github.com/Hopding/pdf-lib)\n- CreationDate=D:20261228232732Z\n\n\n\n## Contents\n### Page 1" }, { type: "text", text: "</file>" }] } }]), false);
  router = [() => ({ message: { content: form("laptop-receipt"), annotations: [] } })]; gem = [gemForm("electricity-1")];
  const id = await add(owner, "electricity-1");
  assert.equal(await processDocument(owner, id), true); assert.equal(doc(id).doc_type, "utility_bill");
});
test("when both are out of allowance the paper waits and uses up no tries", async () => {
  router = [daily]; const id = await add(owner, "headphones");
  assert.equal(await processDocument(owner, id), false);
  assert.equal(sent.length, 1); assert.equal(doc(id).status, "queued"); assert.equal(doc(id).attempts, 0); assert.match(doc(id).error, /None of the AIs.*free allowance/);
});
test("visitors never reach OpenRouter when live AI is off for them", async () => {
  config.demo.liveAi = false; after(() => { config.demo.liveAi = true; });
  assert.equal(await processDocument(visitor, await add(visitor, "laptop-receipt")), false);
  assert.equal(sent.length, 0);
});
test("the setting can put Gemini first, with the free model as its backup", async () => {
  config.aiFirst = "gemini";
  try { router = [() => ({ message: { content: "Hello." } })]; assert.equal((await ask(owner, "Hi", () => {})).text, "Hello."); assert.equal(gemCalls, 3); }
  finally { config.aiFirst = "openrouter"; }
});
test("the free model works alone when Gemini isn't connected", async () => {
  withGemini = false; assert.equal((await connector("gemini", true)).state, "available");
  router = [() => ({ message: { content: "Hello." } })];
  assert.equal((await ask(owner, "Hi", () => {})).text, "Hello."); assert.equal(gemCalls, 0);
});
