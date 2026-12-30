import "./helpers.ts";
import test, { after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
const mails: any[] = []; let inbox: any[] = [];
const srv = http.createServer(async (req, res) => {
  const ch: Buffer[] = []; for await (const c of req) ch.push(c as Buffer);
  const send = (s: number, j: unknown) => { res.writeHead(s, { "content-type": "application/json" }); res.end(JSON.stringify(j)); }, u = new URL(req.url!, "http://x");
  if (u.pathname === "/list") return send(200, { connections: [{ provider: "agentmail", gateway_base_url: `${base}/mail` }], restricted: [], available: [] });
  if (u.pathname === "/mail/v0/inboxes") return send(200, { inbox_id: "elf@agentmail.to" });
  if (req.method === "GET" && u.pathname.endsWith("/messages")) return send(200, { messages: inbox });
  if (req.method === "GET") return send(200, inbox.find((m) => u.pathname.endsWith(encodeURIComponent(m.message_id))));
  mails.push(JSON.parse(Buffer.concat(ch).toString())); send(200, { message_id: `<out${mails.length}>`, thread_id: `t${mails.length}` });
});
await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${(srv.address() as any).port}`;
Object.assign(process.env, { ELF_ON_SPRITE: "1", ELF_GATEWAY: base, ELF_SIGNUPS: "1", ELF_PUBLIC_URL: "https://elf.example", ELF_OPENROUTER_MODEL: "", ELF_CLOUDFLARE_MODEL: "" }); after(() => srv.close());
const { app } = await import("../src/server.ts"), { all, get, run, newId, now } = await import("../src/db.ts"), { createUser, cleanUpDemos } = await import("../src/demo.ts"), { hashPassphrase, createSession } = await import("../src/auth.ts");
const { config } = await import("../src/config.ts"), { workCases, matchCase } = await import("../src/cases.ts"), { usedByGuests, count, reserveMail } = await import("../src/allowance.ts"), { mayRequest, spendNeurons } = await import("../src/ai/client.ts"), { slots, isDue, wakePlan } = await import("../src/schedule.ts"), { ingest } = await import("../src/documents.ts");
const PW = "a long password", tick = () => new Promise((r) => setTimeout(r, 60));
const send = (m: string, p: string, b?: unknown, cookie = "", extra = {}) => app.request(`http://elf.test/api${p}`, { method: m, headers: { "content-type": "application/json", host: "elf.test", origin: "http://elf.test", cookie, ...extra }, body: b ? JSON.stringify(b) : null });
const cookieOf = (r: Response) => r.headers.get("set-cookie")!.split(";")[0]!, person = (name: string) => get<any>("SELECT * FROM users WHERE username=?", name);
const join = (username: string, email = `${username}@home.example`, name = username) => send("POST", "/signup", { name, username, email, password: PW, timezone: "UTC" });
const token = () => /#(\S+)/.exec(mails.at(-1).text)![1]!, enter = async (n: string, confirm = true) => { const r = await join(n); assert.equal(r.status, 200, await r.clone().text()); if (confirm) assert.equal((await send("POST", "/confirm", { token: token() })).status, 200); return cookieOf(r); };
const letter = (u: any, to = "help@bigco.example") => { const id = newId(); run("INSERT INTO actions(id,user_id,kind,status,to_email,subject,body,created_at,updated_at) VALUES (?,?,'other','awaiting_approval',?,'A question','Hello',?,'v1')", id, u.id, to, now()); return id; };
const incoming = (o: object) => ({ message_id: `<in${newId()}>`, thread_id: newId(), labels: ["received"], timestamp: now(), from: "help@bigco.example", subject: "Re: A question", text: "SECRET-REPLY", ...o });
const owner = createUser("owner", "Olu", "UTC", await hashPassphrase(PW)); run("UPDATE users SET username='olu' WHERE id=?", owner.id);
const olu = `elf_session=${createSession(owner).token}`;
beforeEach(() => { for (const t of ["mail_usage", "spent", "ai_usage", "cases", "mail_seen", "actions"]) run(`DELETE FROM ${t}`); inbox = []; });

test("anyone can sign up, sign in and confirm their address, and gets their own empty workspace", async () => {
  const r = await join("ada"); assert.equal(r.status, 200); const me = await (await send("GET", "/me", undefined, cookieOf(r))).json() as any;
  assert.equal(me.kind, "member"); assert.deepEqual(me.confirm, { pending: "ada@home.example" }); assert.equal(me.hasDocs, false);
  assert.deepEqual([mails.at(-1).to].flat(), ["ada@home.example"]); assert.match(mails.at(-1).text, /https:\/\/elf\.example\/confirm#/); assert.equal((await send("POST", "/confirm", { token: token() })).status, 200);
  const p = get<any>("SELECT * FROM preferences WHERE user_id=?", person("ada").id); assert.equal(p.email, "ada@home.example"); assert.equal(p.email_enabled, 1);
  assert.equal((await send("POST", "/login", { username: "ADA", password: PW })).status, 200); assert.equal((await send("POST", "/login", { username: "ada", password: "wrong" })).status, 401);
  const s = await (await send("GET", "/settings", undefined, cookieOf(r))).json() as any; assert.equal(s.connectors, null, "connections are the owner's business"); assert.equal(s.account.username, "ada");
});
test("sign-ups can be closed, and bad or taken details are refused", async () => {
  assert.equal((await join("ADA", "x@home.example")).status, 409); assert.equal((await join("olu", "x@home.example")).status, 409); assert.equal((await join("a b")).status, 400); assert.equal((await send("POST", "/signup", { name: "B", username: "bob", email: "", password: PW, timezone: "UTC" })).status, 400);
  assert.equal((await send("POST", "/signup", { name: "B", username: "bob", email: "b@home.example", password: "short", timezone: "UTC" })).status, 400);
  config.signups = false; assert.equal((await join("bob")).status, 403); config.signups = true; const m = config.member.max; config.member.max = 0; assert.equal((await join("bob")).status, 503); config.member.max = m; assert.equal(person("bob"), undefined);
});
test("two people asking for one username at once: only one gets it", async () => { const r = await Promise.all([join("twin", "one@home.example"), join("twin", "two@home.example")]); assert.deepEqual(r.map((x) => x.status).sort(), [200, 409]); });
test("an address that's already used isn't given away, and can't be taken over", async () => {
  const r = await join("eve", "ada@home.example", "Visit evil.example"); assert.equal(r.status, 200); assert.deepEqual((await (await send("GET", "/me", undefined, cookieOf(r))).json() as any).confirm, { pending: "ada@home.example" });
  assert.match(mails.at(-1).subject, /already have/); assert.doesNotMatch(mails.at(-1).text, /#|evil/); assert.equal(person("ada").recovery_email, "ada@home.example"); assert.equal(person("eve").recovery_email, null);
});
test("nobody can reach another person's things", async () => {
  const a = await enter("anna"), b = await enter("ben"), A = person("anna"), pdf = Buffer.from("%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF");
  const { doc } = ingest(A, "private-paper.pdf", pdf, "upload"), act = letter(A), dl = newId(), kase = newId(), mem = newId(), ins = newId();
  run("INSERT INTO deadlines(id,user_id,type,title,due_date,basis,explanation,created_at,updated_at) VALUES (?,?,'custom','PRIVATE-DATE','2030-01-01','manual','x',?,?)", dl, A.id, now(), now());
  run("INSERT INTO cases(id,user_id,title,kind,company,email,status,started_at,updated_at) VALUES (?,?,'PRIVATE-CASE','other','BigCo','help@bigco.example','waiting',?,?)", kase, A.id, now(), now());
  run("INSERT INTO memories(id,user_id,text,created_at) VALUES (?,?,'PRIVATE-NOTE',?)", mem, A.id, now()); run("INSERT INTO insights(id,user_id,dedupe_key,kind,severity,title,body,first_seen,last_seen) VALUES (?,?,'k','x',1,'PRIVATE-SLIP','x',?,?)", ins, A.id, now(), now());
  run("INSERT INTO chat_messages(user_id,role,text,created_at) VALUES (?,'user','PRIVATE-CHAT',?)", A.id, now()); run("INSERT INTO activity(user_id,kind,status,message,created_at) VALUES (?,'x','ok','PRIVATE-LOG',?)", A.id, now());
  const state = () => JSON.stringify(["documents", "actions", "deadlines", "cases", "memories", "insights", "chat_messages"].map((t) => all(`SELECT * FROM ${t} WHERE user_id=? ORDER BY 1`, A.id))), before = state(), edit = { to_email: "x@evil.example", subject: "s", body: "b" };
  for (const who of [b, olu]) {
    for (const p of ["/home", "/documents", "/documents?q=private", "/deadlines", "/cases", "/activity", "/notifications", "/settings", "/chat"]) { const t = await (await send("GET", p, undefined, who)).text(); assert.doesNotMatch(t, /PRIVATE-|private-paper/, p); }
    for (const [m, p, x] of [["GET", `/documents/${doc.id}`], ["GET", `/documents/${doc.id}/file`], ["PATCH", `/documents/${doc.id}`, { title: "x" }], ["PATCH", `/documents/${doc.id}/fields`, { key: "merchant", value: "x" }], ["POST", `/documents/${doc.id}/retry`], ["DELETE", `/documents/${doc.id}`], ["PATCH", `/deadlines/${dl}`, { status: "completed" }], ["DELETE", `/deadlines/${dl}`], ["GET", `/cases/${kase}`], ["POST", `/cases/${kase}/wait`], ["POST", `/cases/${kase}/settle`, { outcome: "refunded" }], ["GET", `/actions/${act}`], ["PATCH", `/actions/${act}`, edit], ["POST", `/actions/${act}/approve`, { updated_at: "v1" }], ["POST", `/actions/${act}/close`, { as: "cancelled" }]] as [string, string, object?][])
      assert.equal((await send(m, p, x, who)).status, 404, `${m} ${p}`);
    await send("DELETE", `/memories/${mem}`, undefined, who); await send("POST", `/insights/${ins}/dismiss`, undefined, who); await send("DELETE", "/chat", undefined, who);
    assert.equal(state(), before);
  }
  const mine = letter(person("ben")); assert.equal((await send("PATCH", `/actions/${mine}`, { ...edit, document_ids: [doc.id] }, b)).status, 404, "nor attach another person's paper");
  assert.match(await (await send("GET", "/documents", undefined, a)).text(), /private-paper/);
});
test("a reply reaches only the person it's for", async () => {
  await enter("carl"); await enter("dina"); const C = person("carl"), D = person("dina"), start = new Date(Date.now() - 3600e3).toISOString();
  const open = (u: any, thread: string, sent: string, email = "help@bigco.example") => { const id = newId(); run("INSERT INTO cases(id,user_id,title,kind,company,email,status,thread_id,started_at,next_check,updated_at) VALUES (?,?,'A question','other','BigCo',?,'waiting',?,?,'2099-01-01',?)", id, u.id, email, thread, start, now()); run("INSERT INTO case_events(id,case_id,kind,message_id,address,subject,body,state,at) VALUES (?,?,'sent',?,?,'q','q','done',?)", newId(), id, sent, email, start); return id; };
  const c = open(C, "tc", "<c1>"), d = open(D, "td", "<d1>"); open(owner, "to", "<o1>", "care@other.example");
  const replies = (id: string) => all<any>("SELECT body FROM case_events WHERE case_id=? AND kind='reply'", id).length, told = (u: any) => JSON.stringify(all("SELECT subject, body FROM notifications WHERE user_id=?", u.id)) + JSON.stringify(all("SELECT message FROM activity WHERE user_id=?", u.id));
  inbox = [incoming({ in_reply_to: "<d1>" }), incoming({ subject: "Ticket 9", text: "SECRET-AMBIGUOUS" })];
  await workCases(owner); await workCases(C); await workCases(D);
  assert.equal(replies(c), 0); assert.equal(replies(d), 1); for (const u of [owner, C]) assert.doesNotMatch(told(u), /SECRET/); assert.doesNotMatch(told(C), /Ticket 9/); assert.doesNotMatch(told(D), /AMBIGUOUS/); assert.match(told(owner), /more than one person/); assert.doesNotMatch(told(owner), /Ticket 9|bigco/);
  const K = (o: object) => ({ id: "1", user_id: "a", email: "x@bigco.example", thread_id: "t", status: "waiting", messages: [], ...o }) as any, m = (o: object) => ({ thread_id: "new", from: "x@bigco.example", ...o }) as any;
  assert.equal(matchCase(m({ thread_id: "t" }), [K({}), K({ id: "2", user_id: "b" })]), null, "one thread, two people"); assert.equal(matchCase(m({ thread_id: "t", in_reply_to: "<2>" }), [K({}), K({ id: "2", user_id: "b", messages: ["<2>"] })])!.id, "2");
  assert.equal(matchCase(m({}), [K({}), K({ id: "2", user_id: "b", status: "closed" })]), null, "even if one of them is closed");
});
test("emails to companies need a confirmed address and stop at the daily limit, even after deleting the account", async () => {
  const x = await enter("finn", false), F = person("finn"), go = (id: string, c = x) => send("POST", `/actions/${id}/approve`, { updated_at: "v1" }, c); let id = letter(F);
  assert.equal((await go(id)).status, 403); assert.equal((await send("POST", "/confirm", { token: token() })).status, 200); assert.equal((await go(id)).status, 200); assert.equal(get<any>("SELECT status s FROM actions WHERE id=?", id).s, "sent");
  for (let i = 1; i < config.member.lettersEach; i++) assert.equal((await go(letter(F))).status, 200);
  id = letter(F); const n = mails.length, r = await go(id); assert.equal(r.status, 429); assert.match(await r.text(), /midnight UTC/); assert.equal(mails.length, n); assert.equal(get<any>("SELECT status s FROM actions WHERE id=?", id).s, "awaiting_approval");
  count(F, "requests", 9); assert.equal((await send("POST", "/account/delete", { password: "nope" }, x)).status, 403); assert.equal((await send("POST", "/account/delete", { password: PW }, x)).status, 200);
  assert.equal(person("finn"), undefined); assert.equal((await send("GET", "/me", undefined, x)).status, 401); assert.equal(usedByGuests("letters"), config.member.lettersEach); assert.equal(usedByGuests("requests"), 9);
  const all_ = config.member.lettersAll; config.member.lettersAll = config.member.lettersEach; const g = await enter("gail"); assert.equal((await go(letter(person("gail")), g)).status, 429); config.member.lettersAll = all_; assert.doesNotThrow(() => reserveMail(owner, true));
});
test("deleting an account removes its papers and leaves everyone else's", async () => {
  const x = await enter("hugo"), H = person("hugo"), { doc } = ingest(H, "a.pdf", Buffer.from("%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF"), "upload"), file = all<any>("SELECT file FROM documents WHERE id=?", doc.id)[0].file, before = all("SELECT 1 FROM users").length;
  run("INSERT INTO mail_seen(message_id,user_id,at) VALUES ('<h>',?,?)", H.id, now());
  const on = () => fs.readdirSync(config.dataDir, { recursive: true }).some((f) => String(f).endsWith(path.basename(file))); assert.equal(on(), true);
  assert.equal((await send("POST", "/account/delete", { password: PW }, x)).status, 200); assert.equal(on(), false); assert.equal(all("SELECT 1 FROM users").length, before - 1); assert.equal(get<any>("SELECT user_id u FROM mail_seen WHERE message_id='<h>'").u, owner.id);
  assert.equal((await send("POST", "/account/delete", { password: PW }, olu)).status, 403, "the owner can't be deleted here");
});
test("reminders go only to the address a person confirmed, and Box stays the owner's", async () => {
  const x = await enter("iris"), set = { name: "Iris", timezone: "UTC", email: "victim@else.example", email_enabled: true, attach_documents: true, offsets: [1], muted_types: [], schedule: "quarter", schedule_hour: 8, schedule_minute: 7, schedule_paused: false };
  assert.equal((await send("PUT", "/settings", set, x)).status, 200); const p = get<any>("SELECT * FROM preferences WHERE user_id=?", person("iris").id); assert.equal(p.email, "iris@home.example"); assert.equal(p.schedule, "hourly"); assert.equal(p.schedule_minute, 0);
  assert.ok(all<any>("SELECT box_state b, kind FROM documents JOIN users ON users.id=user_id WHERE kind='member'").every((d) => d.b === "none"));
});
test("a made-up address can't redirect anyone's links, and the owner is never locked out by others", async () => {
  run("DELETE FROM meta WHERE key='account_origin'"); const x = await enter("jack"), forged = { host: "evil.example", origin: "http://evil.example", "x-forwarded-host": "evil.example" };
  assert.equal((await send("PUT", "/account", { current: PW, username: "jack", recovery_email: "jack2@home.example" }, x, forged)).status, 200); assert.equal(get("SELECT 1 FROM meta WHERE key='account_origin'"), undefined); assert.match(mails.at(-1).text, /https:\/\/elf\.example\//);
  assert.equal((await send("PUT", "/account", { current: PW, username: "jack", recovery_email: "" }, x)).status, 400);
  for (let i = 0; i < 11; i++) await send("POST", "/login", { username: "jack", password: "guess" }); assert.equal((await send("POST", "/login", { username: "jack", password: PW })).status, 429); assert.equal((await send("POST", "/login", { username: "olu", password: PW })).status, 200);
});
test("people who sign up share a part of the free AI, and the owner keeps the rest", async () => {
  await enter("kim"); await enter("lee"); const K = person("kim"), L = person("lee"); count(K, "requests", config.demo.requestsEach); assert.throws(() => mayRequest(K), /your share/); assert.doesNotThrow(() => mayRequest(L));
  count(K, "requests", 40); assert.throws(() => mayRequest(L), /everyone here shares/); assert.doesNotThrow(() => mayRequest(owner)); count(K, "neurons", 7000); assert.throws(() => spendNeurons(L, 0)); assert.doesNotThrow(() => spendNeurons(owner, 0));
});
test("one automation covers everyone's times, and only those who are due are checked", async () => {
  run("DELETE FROM users WHERE kind='member'"); const at = new Date("2027-01-10T12:10:00Z"), set = (u: any, s: string, h = 8, m = 0, paused = 0) => run("UPDATE preferences SET schedule=?, schedule_hour=?, schedule_minute=?, schedule_paused=? WHERE user_id=?", s, h, m, paused, u.id), P = (u: any) => get<any>("SELECT * FROM preferences WHERE user_id=?", u.id);
  set(owner, "daily", 8, 20); assert.deepEqual(wakePlan(at), { cron: "20 8 * * *", paused: false }); const M = createUser("member", "M", "UTC"); assert.deepEqual(wakePlan(at), { cron: "0,20 * * * *", paused: false });
  set(M, "daily", 9, 15); assert.deepEqual(wakePlan(at), { cron: "15,20 8,9 * * *", paused: false }); set(owner, "hourly", 8, 0, 1); assert.deepEqual(wakePlan(at), { cron: "15 9 * * *", paused: false }, "the owner's pause doesn't stop anyone else"); set(M, "hourly", 8, 0, 1); assert.equal(wakePlan(at).paused, true);
  set(M, "daily", 9, 15); assert.equal(slots(P(M), "UTC", at).last.toISOString(), "2027-01-10T09:15:00.000Z"); assert.equal(slots(P(M), "UTC", at).next.toISOString(), "2027-01-11T09:15:00.000Z"); assert.equal(slots({ schedule: "six_hours", schedule_hour: 8, schedule_minute: 0 }, "UTC", at).next.toISOString(), "2027-01-10T14:00:00.000Z");
  assert.equal(isDue(M, P(M), at), true); run("INSERT INTO agent_runs(id,user_id,trigger,status,started_at) VALUES ('r',?,'schedule','completed','2027-01-10T09:15:04.000Z')", M.id); assert.equal(isDue(M, P(M), at), false); assert.equal(isDue(M, P(M), new Date("2027-01-11T09:14:55Z")), true); set(M, "daily", 9, 15, 1); assert.equal(isDue(M, P(M), new Date("2027-02-01T00:00:00Z")), false);
});
test("accounts that never confirm an address are cleared after two weeks, others stay", async () => {
  await enter("mona", false); await enter("nils"); run("UPDATE users SET last_seen_at='2020-01-01T00:00:00.000Z', created_at='2020-01-01T00:00:00.000Z' WHERE kind='member'"); cleanUpDemos(); assert.equal(person("mona"), undefined); assert.ok(person("nils")); assert.ok(person("olu"));
});
test("the database update keeps every row and every link", async () => {
  const src = fs.readFileSync(new URL("../src/db.ts", import.meta.url), "utf8"), old = path.join(config.dataDir, "old"); fs.mkdirSync(old, { recursive: true });
  const steps = (await import(`data:text/javascript,${encodeURIComponent("export default " + src.slice(src.indexOf("const MIGRATIONS = [") + 19, src.indexOf("\n];") + 2))}`)).default as string[], d = new DatabaseSync(path.join(old, "elf.db"));
  for (const s of steps.slice(0, 7)) d.exec(s); d.exec(`PRAGMA user_version = 7; PRAGMA foreign_keys = ON; INSERT INTO users(id,kind,name,username,recovery_email,created_at) VALUES ('o','owner','O','oo','o@x','n'); INSERT INTO users(id,kind,name,created_at) VALUES ('d','demo','D','n'); INSERT INTO preferences(user_id,schedule_hour) VALUES ('o',5),('d',8); INSERT INTO memories VALUES ('m','o','keep','n'); INSERT INTO sessions VALUES ('s','o','n','z')`); d.close();
  const { execFileSync } = await import("node:child_process"), out = execFileSync(process.execPath, ["--input-type=module", "-e", `const {all,get,run}=await import(${JSON.stringify(new URL("../src/db.ts", import.meta.url).href)});const r=[all("SELECT kind,username,recovery_email FROM users ORDER BY id DESC"),get("SELECT text FROM memories"),get("SELECT schedule_hour h FROM preferences WHERE user_id='o'"),all("SELECT 1 FROM sessions").length,all("PRAGMA foreign_key_check").length,get("PRAGMA foreign_keys")];run("DELETE FROM users WHERE id='o'");r.push(all("SELECT 1 FROM memories").length);console.log(JSON.stringify(r))`], { env: { ...process.env, ELF_DATA_DIR: old }, stdio: ["ignore", "pipe", "ignore"] }).toString();
  assert.deepEqual(JSON.parse(out), [[{ kind: "owner", username: "oo", recovery_email: "o@x" }, { kind: "demo", username: null, recovery_email: null }], { text: "keep" }, { h: 5 }, 1, 0, { foreign_keys: 1 }, 0]);
});
test("the demo can be opened from an account, and leaving it goes back there", async () => {
  const jar = new Map<string, string>(), go = async (m: string, p: string, b?: unknown) => { const r = await send(m, p, b, [...jar].map(([k, v]) => `${k}=${v}`).join("; ")); for (const c of r.headers.getSetCookie()) { const [k, v] = c.split(";")[0]!.split("=") as [string, string]; if (v) jar.set(k, v); else jar.delete(k); } return r; }, me = async () => { const r = await go("GET", "/me"); return r.status === 200 ? await r.json() as any : null; };
  await enter("opal"); await go("POST", "/login", { username: "opal", password: PW }); assert.equal((await me()).kind, "member");
  await go("POST", "/demo", { timezone: "UTC" }); let m = await me(); assert.equal(m.kind, "demo"); assert.equal(m.back, true); await go("POST", "/demo", { timezone: "UTC" }); assert.equal((await me()).back, true, "starting the demo again keeps the way back");
  await go("POST", "/logout"); m = await me(); assert.equal(m.kind, "member"); assert.equal(m.name, "opal"); assert.equal(jar.has("elf_back"), false);
  await go("POST", "/demo", { timezone: "UTC" }); run("DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE kind='demo')"); assert.equal((await me()).name, "opal", "a demo that has run out goes back too");
  await go("POST", "/demo", { timezone: "UTC" }); run("DELETE FROM sessions WHERE user_id=?", person("opal").id); assert.equal((await me()).back, false); await go("POST", "/logout"); assert.equal(await me(), null, "but never into an account that was signed out");
  await go("POST", "/login", { username: "opal", password: PW }); await go("POST", "/logout"); assert.equal(await me(), null);
});
