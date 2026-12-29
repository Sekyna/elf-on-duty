import { dir } from "./helpers.ts";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";

/** Stands in for the Sprites gateway, following the documented Box and AgentMail request shapes. */
const mails: any[] = [], boxFiles = new Map<string, { name: string; parent: string; type: string; data?: Buffer }>();
let mailMode: "ok" | "down" | "reject" = "ok", nextId = 100;
const gw = http.createServer(async (req, res) => {
  const chunks: Buffer[] = []; for await (const c of req) chunks.push(c as Buffer);
  const data = Buffer.concat(chunks), url = new URL(req.url!, "http://x"), p = url.pathname;
  const send = (s: number, j: unknown) => { res.writeHead(s, { "content-type": "application/json" }); res.end(JSON.stringify(j)); };
  if (p === "/list") return send(200, { connections: ["box", "agentmail"].map((provider) => ({ provider, gateway_base_url: `${base}/${provider}` })), restricted: [], available: [] });
  if (req.headers.authorization) return send(400, { error: "never send credentials" });
  if (p === "/agentmail/v0/inboxes") return send(200, { inbox_id: "elf@agentmail.to" });
  if (p === "/agentmail/v0/inboxes/elf%40agentmail.to/messages/send") { if (mailMode === "down") return res.destroy(); if (mailMode === "reject") return send(403, { message: "rejected" }); mails.push(JSON.parse(data.toString())); return send(200, { message_id: `m${mails.length}`, thread_id: "t" }); }
  let m;
  if ((m = /^\/box\/2\.0\/folders\/(\d+)\/items$/.exec(p))) { const e = [...boxFiles].filter(([, f]) => f.parent === m![1]).map(([id, f]) => ({ id, type: f.type, name: f.name, size: f.data?.length })); return send(200, { entries: e, total_count: e.length }); }
  if (p === "/box/2.0/folders") { const b = JSON.parse(data.toString()), id = String(nextId++); boxFiles.set(id, { name: b.name, parent: b.parent.id, type: "folder" }); return send(201, { id }); }
  if ((m = /^\/box\/2\.0\/folders\/(\d+)$/.exec(p))) return send(boxFiles.has(m[1]!) ? 200 : 404, { id: m[1] });
  if ((m = /^\/box\/2\.0\/files\/(\d+)\/content$/.exec(p))) { res.writeHead(200); return res.end(boxFiles.get(m[1]!)!.data); }
  if (p.startsWith("/box/upload/")) { const id = String(nextId++), t = data.toString("latin1"), a = JSON.parse(/\{"name".*?\}\}/.exec(t)![0]); boxFiles.set(id, { name: a.name, parent: a.parent.id, type: "file", data }); return send(201, { entries: [{ id }] }); }
  send(404, { p });
});
await new Promise<void>((r) => gw.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${(gw.address() as any).port}`;
Object.assign(process.env, { ELF_ON_SPRITE: "1", ELF_GATEWAY: base });

const { all, get, run, now } = await import("../src/db.ts");
const { createUser, createDemo } = await import("../src/demo.ts");
const { ingest, writeFields, settle, correctField, storeInBox, removeDocument } = await import("../src/documents.ts");
const { shift, prefsOf } = await import("../src/agent/cycle.ts");
const { planReminders } = await import("../src/notifications.ts");
const { approveAndSend } = await import("../src/actions.ts");
const { addDays, today } = await import("../src/dates.ts");
const { inboxFolder } = await import("../src/connectors/box.ts");
const day = today("UTC"), owner = createUser("owner", "Sam", "UTC");
run("UPDATE preferences SET email='sam@home.example', email_enabled=1 WHERE user_id=?", owner.id);
after(() => gw.close());

let n = 0;
function file(type: string, title: string, fields: Record<string, string>, user = owner) {
  const { doc } = ingest(user, `${title}.pdf`, Buffer.from(`%PDF-1.4 ${title} ${n++}`), "upload");
  run("UPDATE documents SET status='ready', doc_type=?, title=? WHERE id=?", type, title, doc.id);
  writeFields(doc.id, Object.entries(fields).map(([key, value]) => ({ key: key as any, value, status: "ok" as const })), "ai");
  const d = get<any>("SELECT * FROM documents WHERE id=?", doc.id); settle(d); return d;
}
const shiftNow = () => shift(owner.id, "schedule", 7200, null);
const phones = file("receipt", "Headphones", { product: "Sonder headphones", purchase_date: addDays(day, -28), return_window_days: "30", merchant: "Tidewater" });

test("a shift notices the deadline, emails once with the original attached, and files it in Box", async () => {
  assert.equal((await shiftNow())!.status, "completed");
  assert.equal(mails.length, 1); assert.match(mails[0].subject, /return window for your Sonder headphones closes in 2 days/);
  assert.equal(mails[0].to, "sam@home.example"); assert.equal(mails[0].attachments.length, 1);
  assert.equal(get<any>("SELECT box_state FROM documents WHERE id=?", phones.id).box_state, "stored");
  await shiftNow(); await shiftNow();
  assert.equal(mails.length, 1, "repeat shifts must not send again");
  assert.equal(all("SELECT 1 FROM activity WHERE kind='noticed'").length, 1, "nor repeat themselves in the feed");
});
test("a failed email is kept and retried", async () => {
  file("utility_bill", "Lumen", { merchant: "Lumen", payment_due_date: addDays(day, 1) });
  mailMode = "reject"; await shiftNow(); assert.equal(mails.length, 1);
  assert.equal(get<any>("SELECT status FROM notifications WHERE channel='email' ORDER BY created_at DESC LIMIT 1").status, "failed");
  mailMode = "ok"; await shiftNow(); assert.equal(mails.length, 2); assert.match(mails[1].subject, /Lumen bill is due tomorrow/);
});
test("separate processes racing cannot queue the same reminder twice", async () => {
  file("subscription", "Marlow", { product: "Marlow", renewal_date: addDays(day, 3) });
  const code = `const {get,all}=await import(${JSON.stringify(new URL("../src/db.ts", import.meta.url).href)});const {planReminders}=await import(${JSON.stringify(new URL("../src/notifications.ts", import.meta.url).href)});const {prefsOf}=await import(${JSON.stringify(new URL("../src/agent/cycle.ts", import.meta.url).href)});const u=get("SELECT * FROM users WHERE kind='owner'");planReminders(u,prefsOf(u.id),${JSON.stringify(day)});`;
  const codes = await Promise.all([1, 2, 3, 4].map(() => new Promise((r) => spawn(process.execPath, ["--input-type=module", "-e", code], { env: { ...process.env, ELF_DATA_DIR: dir }, stdio: "inherit" }).on("exit", r))));
  assert.deepEqual(codes, [0, 0, 0, 0]);
  assert.equal(all("SELECT 1 FROM notifications n JOIN deadlines d ON d.id=n.deadline_id WHERE d.type='subscription_renewal' AND channel='email'").length, 1);
});
test("a correction is authoritative and moves the deadline", () => {
  correctField(owner, phones.id, "purchase_date", addDays(day, -10));
  const d = get<any>("SELECT * FROM deadlines WHERE document_id=?", phones.id); assert.equal(d.due_date, addDays(day, 20));
  writeFields(phones.id, [{ key: "purchase_date", value: "2020-01-01", status: "ok" }], "ai");
  assert.equal(get<any>("SELECT value FROM document_fields WHERE document_id=? AND key='purchase_date'", phones.id).value, addDays(day, -10), "a re-read must not undo it");
  assert.throws(() => correctField(owner, phones.id, "purchase_date", "31/02/2026"));
});
test("a file dropped in the Box inbox is collected once", async () => {
  const inbox = await inboxFolder(); boxFiles.set("7", { name: "from-phone.txt", parent: inbox, type: "file", data: Buffer.from("not a document") });
  await shiftNow(); await shiftNow();
  assert.equal(all("SELECT 1 FROM box_imports").length, 1); assert.equal(get<any>("SELECT result FROM box_imports").result, "skipped");
});
test("an interrupted shift and a half-read document are recovered", async () => {
  run("INSERT INTO agent_runs(id,user_id,trigger,status,started_at) VALUES ('dead',?,'schedule','running',?)", owner.id, "2026-01-01T00:00:00Z");
  const d = file("other", "Stuck", {}); run("UPDATE documents SET status='processing', attempts=4, claimed_at='2026-01-01T00:00:00Z' WHERE id=?", d.id);
  await shiftNow();
  assert.equal(get<any>("SELECT status FROM agent_runs WHERE id='dead'").status, "interrupted"); assert.equal(get<any>("SELECT status FROM documents WHERE id=?", d.id).status, "failed");
});
test("two shifts for one person never overlap", async () => { const r = await Promise.all([shiftNow(), shiftNow()]); assert.equal(r.filter(Boolean).length, 1); });

const draft = (user = owner, body = "Hello") => { const id = `a${n++}`; run("INSERT INTO actions(id,user_id,kind,status,to_email,subject,body,created_at,updated_at) VALUES (?,?,'other','awaiting_approval','shop@x.example','Claim',?,?,?)", id, user.id, body, now(), "v1"); return id; };
test("claims go out only when approved, once, exactly as seen", async () => {
  const id = draft(), before = mails.length; await shiftNow(); assert.equal(mails.length, before, "a shift must never send a draft");
  await assert.rejects(approveAndSend(owner, id, "stale"), /changed since/);
  assert.equal((await approveAndSend(owner, id, "v1")).status, "sent"); assert.equal(mails.length, before + 1); assert.equal(mails.at(-1).reply_to, undefined, "replies come back to the Elf"); assert.equal(get<any>("SELECT status s FROM cases WHERE user_id=?", owner.id).s, "waiting");
  await assert.rejects(approveAndSend(owner, id, get<any>("SELECT updated_at u FROM actions WHERE id=?", id).u)); assert.equal(mails.length, before + 1);
  await assert.rejects(approveAndSend(owner, draft(owner, "It has a [describe the fault]"), "v1"), /placeholder/);
  mailMode = "down"; assert.equal((await approveAndSend(owner, draft(), "v1")).status, "unknown"); mailMode = "ok";
});
test("demo workspaces are separate, and can never email or reach Box", async () => {
  const demo = await createDemo("UTC"), before = mails.length, files = boxFiles.size;
  run("UPDATE preferences SET email='x@y.example', email_enabled=1 WHERE user_id=?", demo.id);
  await shift(demo.id, "schedule", null, null); assert.equal(mails.length, before);
  await assert.rejects(approveAndSend(demo, draft(demo), "v1"), /Demo/);
  assert.equal(await storeInBox(demo, get<any>("SELECT * FROM documents WHERE user_id=?", demo.id)), false); assert.equal(boxFiles.size, files);
  assert.throws(() => removeDocument(demo, phones.id), /can't find/);
  const kinds = all<any>("SELECT DISTINCT kind FROM insights WHERE user_id=?", demo.id).map((r) => r.kind); assert.ok(kinds.includes("deadline") && kinds.includes("uncertain"));
});
test("planning is quiet when nothing is due", () => { run("UPDATE deadlines SET status='completed'"); assert.deepEqual(planReminders(owner, prefsOf(owner.id), day), []); });
