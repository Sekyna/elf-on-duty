import "./helpers.ts";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
const mails: any[] = []; let down = false;
const srv = http.createServer(async (req, res) => {
  const ch: Buffer[] = []; for await (const c of req) ch.push(c as Buffer);
  const send = (s: number, j: unknown) => { res.writeHead(s, { "content-type": "application/json" }); res.end(JSON.stringify(j)); };
  if (req.url === "/list") return send(200, { connections: [{ provider: "agentmail", gateway_base_url: `${base}/mail` }], restricted: [], available: [] });
  if (req.url === "/mail/v0/inboxes") return send(200, { inbox_id: "elf@agentmail.to" });
  if (down) return send(500, {});
  mails.push(JSON.parse(Buffer.concat(ch).toString())); send(200, { message_id: `m${mails.length}`, thread_id: "t" });
});
await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${(srv.address() as any).port}`;
Object.assign(process.env, { ELF_ON_SPRITE: "1", ELF_GATEWAY: base }); after(() => srv.close());
const { app } = await import("../src/server.ts"), { all, get, run } = await import("../src/db.ts"), { createUser } = await import("../src/demo.ts"), { createSession, hashPassphrase } = await import("../src/auth.ts");
const OLD = "old passphrase", owner = createUser("owner", "Sam", "UTC", await hashPassphrase(OLD));
const send = (m: string, p: string, b?: unknown, cookie = "", host = "elf.test") => app.request(`http://${host}/api${p}`, { method: m, headers: { "content-type": "application/json", host, origin: `http://${host}`, cookie }, body: b ? JSON.stringify(b) : null });
const cookieOf = (r: Response) => r.headers.get("set-cookie")!.split(";")[0]!, settle = () => new Promise((r) => setTimeout(r, 80));
const linkIn = (m: any, page: string) => new RegExp(`http://elf\\.test/${page}#(\\S+)`).exec(m.text)?.[1];
const works = async (cookie: string) => (await send("GET", "/me", undefined, cookie)).status === 200;
let cookie = "", first = "";

test("the existing passphrase keeps working until a username is chosen", async () => {
  assert.deepEqual(await (await send("GET", "/signin")).json(), { username: false, signup: false });
  const r = await send("POST", "/login", { password: OLD }); assert.equal(r.status, 200); cookie = cookieOf(r);
});
test("changes need the current password, and a bad username is refused", async () => {
  assert.equal((await send("PUT", "/account", { current: "nope", username: "sam", recovery_email: "" }, cookie)).status, 403);
  assert.equal((await send("PUT", "/account", { current: OLD, username: "a b", recovery_email: "" }, cookie)).status, 400); assert.equal(get<any>("SELECT username u FROM users WHERE id=?", owner.id).u, null);
});
test("a recovery email counts only once its link is used", async () => {
  down = true; assert.equal((await send("PUT", "/account", { current: OLD, username: "sam", recovery_email: "sam@home.example" }, cookie)).status, 502); down = false;
  assert.equal(get<any>("SELECT username u FROM users WHERE id=?", owner.id).u, null, "nothing is half saved");
  const r = await send("PUT", "/account", { current: OLD, username: "Sam", recovery_email: "sam@home.example" }, cookie); assert.deepEqual(await r.json(), { ok: true, confirm: true });
  await send("POST", "/forgot", { who: "sam" }); await settle(); assert.equal(mails.length, 1, "no reset link to an unconfirmed address");
  const t = linkIn(mails[0], "confirm")!; assert.equal((await send("POST", "/confirm", { token: "guess" })).status, 403); assert.equal((await send("POST", "/confirm", { token: t })).status, 200); assert.equal((await send("POST", "/confirm", { token: t })).status, 403);
  assert.equal(get<any>("SELECT recovery_email e FROM users WHERE id=?", owner.id).e, "sam@home.example");
});
test("with a username set, both must be right", async () => {
  assert.equal((await send("POST", "/login", { password: OLD })).status, 401); assert.equal((await send("POST", "/login", { username: "someone", password: OLD })).status, 401); assert.equal((await send("POST", "/login", { username: " SAM ", password: OLD })).status, 200);
});
test("usernames and recovery emails are unique, whatever the capitals", () => {
  const other = createUser("demo", "Vee", "UTC"); assert.throws(() => run("UPDATE users SET username='SAM' WHERE id=?", other.id), /UNIQUE/); assert.throws(() => run("UPDATE users SET recovery_email='SAM@home.example' WHERE id=?", other.id), /UNIQUE/);
});
test("asking for a reset looks the same for a stranger, and a forged address can't redirect the link", async () => {
  const a = await send("POST", "/forgot", { who: "nobody" }), b = await send("POST", "/forgot", { who: "sam" }, "", "evil.example"); await settle();
  assert.equal(await a.text(), await b.text()); assert.equal(a.status, b.status); assert.equal(mails.length, 2); assert.deepEqual([mails[1].to].flat(), ["sam@home.example"]);
  assert.doesNotMatch(mails[1].text, /evil/); first = linkIn(mails[1], "reset")!; assert.ok(first);
  assert.ok(!JSON.stringify(all("SELECT * FROM account_tokens")).includes(first), "only a hash is stored");
});
test("a reset link works once, replaces older ones and signs out every device", async () => {
  await send("POST", "/forgot", { who: "SAM@home.example" }); await settle(); const t = linkIn(mails.at(-1), "reset")!;
  assert.equal((await send("POST", "/reset", { token: first, password: "a brand new one" })).status, 403); assert.equal((await send("POST", "/reset", { token: t, password: "short" })).status, 400);
  const two = await Promise.all([1, 2].map(() => send("POST", "/reset", { token: t, password: "a brand new one" }))); assert.deepEqual(two.map((r) => r.status).sort(), [200, 403]);
  assert.equal(await works(cookie), false); cookie = cookieOf(two.find((r) => r.status === 200)!); assert.equal(await works(cookie), true);
  assert.equal((await send("POST", "/login", { username: "sam", password: OLD })).status, 401);
  await settle(); assert.match(mails.at(-1).subject, /password was changed/);
});
test("a reset link expires", async () => {
  await send("POST", "/forgot", { who: "sam" }); await settle(); const t = linkIn(mails.at(-1), "reset")!; run("UPDATE account_tokens SET expires_at='2020-01-01T00:00:00.000Z'"); assert.equal((await send("POST", "/reset", { token: t, password: "a brand new one" })).status, 403);
  const n = mails.length; await send("POST", "/forgot", { who: "sam" }); await settle(); assert.equal(mails.length, n, "three an hour at most");
});
test("changing the password keeps this device and signs out the others", async () => {
  const other = `elf_session=${createSession(owner).token}`; assert.equal(await works(other), true);
  assert.equal((await send("PUT", "/account", { current: "a brand new one", username: "sam", password: "yet another one", recovery_email: "sam@home.example" }, cookie)).status, 200);
  assert.equal(await works(other), false); assert.equal(await works(cookie), true);
});
test("visitors have no account to change", async () => {
  const v = `elf_session=${createSession(createUser("demo", "Vee", "UTC")).token}`; assert.equal((await send("PUT", "/account", { current: "x", username: "vee", recovery_email: "" }, v)).status, 403); assert.equal(((await (await send("GET", "/settings", undefined, v)).json()) as any).account, null);
});
test("account links use the public address when one is set", async () => {
  const { config } = await import("../src/config.ts"), n = mails.length, real = Date.now, who = get<any>("SELECT username u FROM users WHERE id=?", owner.id).u;
  run("UPDATE users SET recovery_email='sam@home.example' WHERE id=?", owner.id);
  config.publicUrl = "https://short.test"; Date.now = () => real() + 2 * 3_600_000; // past the hourly limit on reset emails
  try { await send("POST", "/forgot", { who }); for (let i = 0; i < 40 && !mails.slice(n).some((m) => /^Reset/.test(m.subject)); i++) await settle(); } finally { config.publicUrl = null; Date.now = real; }
  const sent = mails.slice(n).filter((m) => /^Reset/.test(m.subject)); // an earlier notice can arrive late
  assert.equal(sent.length, 1); assert.match(sent[0].text, /https:\/\/short\.test\/reset#\S+/);
});
