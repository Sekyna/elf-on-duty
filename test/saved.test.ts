import "./helpers.ts";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
/** Any request here means a public visitor reached the AI or another connector. There must be none. */
let calls = 0;
const srv = http.createServer((_q, res) => { calls++; res.end("{}"); });
await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
const origin = `http://127.0.0.1:${(srv.address() as any).port}`;
Object.assign(process.env, { ELF_DEMO_LIVE_AI: "0", ANTHROPIC_BASE_URL: origin, ANTHROPIC_API_KEY: "test" });
after(() => srv.close());
const { app } = await import("../src/server.ts");
const { all, get, run } = await import("../src/db.ts");
const { spendCall } = await import("../src/ai/client.ts");
const { ask } = await import("../src/ai/chat.ts");
const { createUser } = await import("../src/demo.ts");
const { addDays, today } = await import("../src/dates.ts");
const { savedAnswer, savedReading } = await import("../src/ai/saved.ts");
const { toTemplate, fromTemplate } = await import("../src/ai/saved-format.ts");
const H = { "content-type": "application/json", host: "elf.test" };
let cookie = "", id = "";
const send = (method: string, p: string, b: unknown = {}) => app.request(`http://elf.test/api${p}`, { method, headers: { ...H, cookie }, body: JSON.stringify(b) });
const read = async (p: string) => (await app.request(`http://elf.test/api${p}`, { headers: { cookie } })).json() as Promise<any>;
const LAPTOP = "What should I know about my laptop?", CLAIM = "Draft a warranty claim for my laptop. The screen flickers.";

test("dates in a saved result move with the day it is shown", () => {
  const t = toTemplate("Ends 9 January 2027 (2027-01-09), in 12 days. Return within 30 days.", { end: "2027-01-09" }, "2026-12-28");
  assert.equal(fromTemplate(t, { end: "2027-02-01" }, "2027-01-31"), "Ends 1 February 2027 (2027-02-01), in 1 day. Return within 30 days.");
});
test("a visitor can hand over the samples, which match by serial number", async () => {
  const r = await send("POST", "/demo", { timezone: "UTC" }); cookie = r.headers.get("set-cookie")!.split(";")[0]!;
  const me = await read("/me"); assert.equal(me.freeAi, false); assert.equal(me.savedQuestions.length, 3);
  assert.match(await (await send("POST", "/chat", { text: LAPTOP })).text(), /laptop receipt and its warranty first/);
  for (const k of ["receipt", "warranty"]) {
    id = ((await (await send("POST", `/samples/laptop-${k}/use`)).json()) as any).id;
    for (let i = 0; i < 100 && (await read(`/documents/${id}`)).status !== "ready"; i++) await new Promise((r) => setTimeout(r, 20));
  }
  const d = await read(`/documents/${id}`); assert.equal(d.status, "ready"); assert.equal(d.deadlines[0].due_date, addDays(today("UTC"), 12)); assert.match(d.related[0].reason, /AB14-7QX2-90518/);
  assert.ok((await read("/activity")).events.some((e: any) => /^Opened the saved reading/.test(e.message)));
});
test("saved answers cite this visitor's documents, and a draft still waits for approval", async () => {
  const t = await (await send("POST", "/chat", { text: LAPTOP })).text(); assert.match(t, /in 12 days/); assert.match(t, new RegExp(`\\[\\[${id}\\]\\]`)); assert.doesNotMatch(t, /\{\{|\.pdf\]\]/);
  const c = await (await send("POST", "/chat", { text: CLAIM })).text(), a = JSON.parse(/event: answer\ndata: (.*)/.exec(c)![1]!).action;
  assert.equal(a.status, "awaiting_approval"); assert.equal(a.to_email, "claims@auralis.example"); assert.doesNotMatch(a.body, /\{\{/);
  assert.equal((await send("POST", `/actions/${a.id}/approve`, { updated_at: a.updated_at })).status, 403);
  assert.match(await (await send("POST", "/chat", { text: "Can I still return my headphones?" })).text(), /closes in 2 days/);
});
test("visitors can't upload, ask freely or reach the AI", async () => {
  const f = new FormData(); f.append("file", new File(["%PDF-1.4"], "x.pdf", { type: "application/pdf" }));
  assert.equal((await app.request("http://elf.test/api/documents", { method: "POST", headers: { cookie, host: "elf.test" }, body: f })).status, 403);
  assert.match(await (await send("POST", "/chat", { text: "Write me a poem" })).text(), /suggested questions only/);
  const u = get<any>("SELECT * FROM users WHERE kind='demo'");
  assert.throws(() => spendCall(u), /doesn't call the AI/); await assert.rejects(ask(u, LAPTOP, () => {}), /doesn't call the AI/);
  assert.throws(() => savedReading(u, { ...get<any>("SELECT * FROM documents WHERE id=?", id), source: "upload" }), /sample papers/);
  assert.equal(all("SELECT * FROM ai_usage").length, 0); assert.equal(calls, 0);
});
test("every change is refused as demo only, whatever the page sends", async () => {
  const src = (await import("node:fs")).readFileSync(new URL("../src/server.ts", import.meta.url), "utf8");
  const routes = [...src.matchAll(/^api\.(post|put|patch|delete)\("([^"]+)"/gm)].map((m) => [m[1]!.toUpperCase(), m[2]!] as const), open = ["/samples/:key/use", "/chat", "/notifications/read"];
  const blocked = routes.filter(([m, p]) => !(m === "POST" && open.includes(p))); assert.ok(blocked.length >= 13);
  const u = get<any>("SELECT * FROM users WHERE kind='demo'"), state = () => JSON.stringify(["documents", "deadlines", "actions", "cases", "insights", "preferences", "chat_messages", "agent_runs"].map((t) => all(`SELECT * FROM ${t} WHERE user_id=?`, u.id))), before = state();
  for (const [m, p] of blocked) { const r = await send(m, p.replace(":id", id)); assert.equal(r.status, 403, `${m} ${p}`); assert.equal(((await r.json()) as any).demoOnly, true, `${m} ${p}`); }
  assert.equal(state(), before);
});
test("a saved answer is withheld once it no longer fits", async () => {
  run("UPDATE document_fields SET source='user', value='2027-06-01' WHERE document_id=? AND key='warranty_expiry'", id);
  assert.match(await (await send("POST", "/chat", { text: LAPTOP })).text(), /no longer fits/);
  const u = get<any>("SELECT * FROM users WHERE kind='demo'"), phones = get<any>("SELECT id FROM documents WHERE user_id=? AND original_name='headphones-receipt.pdf'", u.id);
  run("UPDATE document_fields SET value=? WHERE document_id=? AND key='purchase_date'", addDays(today("UTC"), -40), phones.id);
  await assert.rejects(savedAnswer(u, "Can I still return my headphones?", () => {}), /out of date/);
});
test("the owner still uses the live AI", () => { const o = createUser("owner", "Sam", "UTC", "x"); spendCall(o); assert.equal(all("SELECT * FROM ai_usage").length, 1); });
test("visitors see the sample case, clearly marked", async () => { const h = await (await app.request("http://elf.test/api/home", { headers: { cookie } })).json() as any; assert.equal(h.cases.length, 2); assert.equal(h.cases[0].simulated, true); assert.equal(h.won[0].total, 12); const c = await (await app.request(`http://elf.test/api/cases/${h.cases[0].id}`, { headers: { cookie } })).json() as any; assert.equal(c.events.length, 3); assert.ok(c.draft); assert.equal((await app.request(`http://elf.test/api/cases/${h.cases[0].id}`)).status, 401); });
