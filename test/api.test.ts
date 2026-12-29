import "./helpers.ts";
import test from "node:test";
import assert from "node:assert/strict";
process.env.ELF_DEMO_LIVE_AI = "1"; // here demo workspaces may be changed; test/saved.test.ts covers the locked public demo
const { app } = await import("../src/server.ts");
const { newSetupToken } = await import("../src/auth.ts");
const { get, run } = await import("../src/db.ts");
const H = { "content-type": "application/json", host: "elf.test" };
const post = (p: string, b: unknown, cookie = "", extra = {}) => app.request(`http://elf.test${p}`, { method: "POST", headers: { ...H, cookie, ...extra }, body: JSON.stringify(b) });
const read = (p: string, cookie = "") => app.request(`http://elf.test${p}`, { headers: { cookie } });
const cookieOf = (r: Response) => r.headers.get("set-cookie")!.split(";")[0]!;
let owner = "", demo = "";

test("everything needs a session", async () => { for (const p of ["/api/home", "/api/documents", "/api/settings", "/api/stream"]) assert.equal((await read(p)).status, 401); });
test("setup works once, with the link only", async () => {
  const token = newSetupToken(), b = { token, name: "Sam", username: "Sam.Elf", password: "correct horse battery", timezone: "Europe/London" };
  assert.equal((await post("/api/setup", { ...b, token: "guess" })).status, 403);
  const r = await post("/api/setup", b); assert.equal(r.status, 200); owner = cookieOf(r); assert.match(r.headers.get("set-cookie")!, /HttpOnly.*SameSite=Lax/);
  assert.equal((await post("/api/setup", b)).status, 403);
  assert.equal((await post("/api/login", { username: "sam.elf", password: "wrong" })).status, 401); assert.equal((await post("/api/login", { username: "SAM.elf", password: b.password })).status, 200);
});
test("a demo visitor sees only their own workspace", async () => {
  const r = await post("/api/demo", { timezone: "UTC" }); assert.equal(r.status, 200); demo = cookieOf(r);
  const h = await (await read("/api/home", demo)).json() as any; assert.equal(h.kind, "demo"); assert.equal(h.documents, 8); assert.ok(h.insights.length >= 4); assert.ok(h.briefing);
  const id = ((await (await read("/api/documents", demo)).json()) as any).documents[0].id;
  assert.equal((await read(`/api/documents/${id}`, demo)).status, 200); assert.equal((await read(`/api/documents/${id}`, owner)).status, 404); assert.equal((await read(`/api/documents/${id}/file`, owner)).status, 404);
  assert.equal((await post("/api/samples/laptop-receipt/use", {}, owner)).status, 403);
  assert.equal(((await (await read("/api/home", owner)).json()) as any).documents, 0);
});
test("cross-site writes and unsupported files are refused", async () => {
  assert.equal((await post("/api/deadlines", { title: "x", due_date: "2027-01-01" }, demo, { origin: "https://evil.example" })).status, 403);
  const f = new FormData(); f.append("file", new File(["<script>alert(1)</script>"], "bill.pdf", { type: "application/pdf" }));
  const r = await app.request("http://elf.test/api/documents", { method: "POST", headers: { cookie: owner, host: "elf.test" }, body: f }); assert.equal(r.status, 415);
});
test("search, corrections and deadlines work end to end", async () => {
  const d = ((await (await read("/api/documents?q=headphones", demo)).json()) as any).documents; assert.equal(d[0].title, "Sonder headphones receipt");
  const cof = ((await (await read("/api/documents?q=brightwell", demo)).json()) as any).documents[0]; assert.equal(cof.unsure, 1);
  const r = await app.request(`http://elf.test/api/documents/${cof.id}/fields`, { method: "PATCH", headers: { ...H, cookie: demo }, body: JSON.stringify({ key: "warranty_expiry", value: "2027-04-05" }) }); assert.equal(r.status, 200);
  const after = await (await read(`/api/documents/${cof.id}`, demo)).json() as any; assert.equal(after.deadlines[0].basis, "confirmed"); assert.equal(after.deadlines[0].needs_confirmation, 0);
  const t = await post("/api/deadlines", { title: "Renew passport", due_date: "2027-03-01" }, demo); assert.equal(t.status, 200);
  assert.equal((await post("/api/deadlines", { title: "x", due_date: "2027-02-30" }, demo)).status, 400);
});
test("coming back after a while shows the shifts that happened meanwhile", async () => {
  const u = get<any>("SELECT * FROM users WHERE kind='demo'"); run("UPDATE users SET last_seen_at=? WHERE id=?", new Date(Date.now() - 3 * 3600e3).toISOString(), u.id);
  const { shift } = await import("../src/agent/cycle.ts"); await shift(u.id, "schedule", 5400, null);
  const h = await (await read("/api/home", demo)).json() as any; assert.equal(h.away.shifts, 1); assert.equal(h.away.wakes, 1);
});
