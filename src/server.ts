import fs from "node:fs";
import path from "node:path";
import { Hono, type Context, type MiddlewareHandler } from "hono";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { bodyLimit } from "hono/body-limit";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import { config } from "./config.ts";
import { all, get, newId, now, run, tx } from "./db.ts";
import { log } from "./activity.ts";
import { clearSetupToken, createSession, endSession, hashPassphrase, limited, sessionUser, setupTokenValid } from "./auth.ts";
import { daysBetween, isDate, isTimezone, today } from "./dates.ts";
import { bucketOf, fieldsOf, linkedDocs } from "./deadlines.ts";
import { correctField, ingest, mustDoc, processDocument, removeDocument, searchDocs } from "./documents.ts";
import { prefsOf, review, shift } from "./agent/cycle.ts";
import { startHeartbeat } from "./agent/heartbeat.ts";
import { ensureSchedule, keepAwake, readAutomation, slots } from "./schedule.ts";
import { createDemo, createUser } from "./demo.ts";
import { buildSamples, HANDS_ON, renderSample } from "./samples.ts";
import { ask } from "./ai/chat.ts";
import { SAVED_QUESTIONS, savedOnly, visitorAnswer } from "./ai/saved.ts";
import { AiError } from "./ai/client.ts";
import { reserveMail } from "./allowance.ts";
import { accountView, checkLogin, confirmRecovery, deleteAccount, forgot, needsUsername, resetPassword, saveAccount, signUp, signupsOpen, startConfirm } from "./account.ts";
import { approveAndSend, mustAction } from "./actions.ts";
import { boxStatus } from "./connectors/box.ts";
import { elfInbox, mailStatus, sendMail } from "./connectors/agentmail.ts";
import { casesOf, caseView, confirmCaseDate, draftForCase, keepWaiting, mustCase, OUTCOMES, recordSent, settleCase, wonBack } from "./cases.ts";
import { openrouter } from "./ai/openrouter.ts";
import { usesCloudflare } from "./ai/cloudflare.ts";
import { connector, ConnectorError } from "./connectors/gateway.ts";
import { readFile, UserError } from "./storage.ts";
import { MAX_CLIP, speak, transcribe, voiceReady } from "./voice.ts";
import { DEADLINE_TYPES, DOC_TYPES, FIELD_KEYS, type Deadline, type Doc, type User } from "./types.ts";

type Env = { Variables: { user: User } };
const app = new Hono<Env>();
const COOKIE = "elf_session", BACK = "elf_back"; // BACK keeps an account's session while its owner looks round the demo
const secure = (c: Context) => c.req.header("x-forwarded-proto") === "https" || new URL(c.req.url).protocol === "https:";

app.use("*", async (c, next) => {
  await next();
  c.header("X-Content-Type-Options", "nosniff");
  c.header("Referrer-Policy", "no-referrer");
  c.header("X-Robots-Tag", "noindex, nofollow"); // the address is shared by hand, so keep it out of search results
  if (!c.res.headers.has("Content-Security-Policy"))
    c.header("Content-Security-Policy", "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; frame-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'self'; form-action 'self'");
});
app.use("/api/*", async (c, next) => {
  c.header("Cache-Control", "no-store");
  // Cookies are SameSite=Lax; this also refuses any cross-site write.
  if (c.req.method !== "GET") {
    const origin = c.req.header("origin");
    if (c.req.header("sec-fetch-site") === "cross-site" || (origin && new URL(origin).host !== (c.req.header("x-forwarded-host") ?? c.req.header("host")))) throw new UserError("That request came from another site.", 403);
  }
  await next();
});
app.onError((e, c) => {
  if (e instanceof UserError) return c.json({ error: e.message }, e.status);
  if (e instanceof AiError) return c.json({ error: e.message }, 503);
  if (e instanceof ConnectorError) return c.json({ error: e.message }, 502);
  if (e instanceof z.ZodError) return c.json({ error: "Some of that isn't filled in correctly." }, 400);
  console.error(e);
  return c.json({ error: "Something went wrong on my side." }, 500);
});
const body = async <T extends z.ZodType>(c: Context, schema: T): Promise<z.infer<T>> => schema.parse(await c.req.json().catch(() => ({})));
const keep = (c: Context, name: string, token: string, days: number) => setCookie(c, name, token, { httpOnly: true, sameSite: "Lax", secure: secure(c), path: "/", maxAge: days * 86_400 });
const signIn = (c: Context, user: User) => { const s = createSession(user); keep(c, COOKIE, s.token, s.days); if (user.kind !== "demo") deleteCookie(c, BACK, { path: "/" }); };
/** The account to go back to after the demo, if it's still signed in. */
const waiting = (c: Context) => { const u = sessionUser(getCookie(c, BACK)); return u && u.kind !== "demo" ? u : undefined; };
const goBack = (c: Context) => { const u = waiting(c); if (u) keep(c, COOKIE, getCookie(c, BACK)!, 30); deleteCookie(c, BACK, { path: "/" }); return u; };
const tz = z.string().refine(isTimezone), username = z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9._-]{2,29}$/, "username"), password = z.string().min(10).max(200);

/* ---------- Getting in ---------- */
app.get("/api/health", (c) => c.json({ ok: true, onSprite: config.onSprite }));
app.post("/api/setup", async (c) => {
  if (limited("setup", 10, 600_000)) throw new UserError("Too many tries. Wait a few minutes.", 429);
  const b = await body(c, z.object({ token: z.string(), name: z.string().trim().min(1).max(60), username, password, timezone: tz }));
  if (!setupTokenValid(b.token)) throw new UserError("This setup link has expired or was already used. Make a new one on the Sprite.", 403);
  if (get("SELECT 1 FROM users WHERE username=? COLLATE NOCASE AND kind<>'owner'", b.username)) throw new UserError("That username is taken.", 409);
  const hash = await hashPassphrase(b.password);
  if (!setupTokenValid(b.token)) throw new UserError("This setup link was already used.", 403);
  clearSetupToken();
  let owner = get<User>("SELECT * FROM users WHERE kind='owner'");
  if (owner) { run("UPDATE users SET name=?, passphrase_hash=?, timezone=? WHERE id=?", b.name, hash, b.timezone, owner.id); run("DELETE FROM sessions WHERE user_id=?", owner.id); }
  else owner = createUser("owner", b.name, b.timezone, hash);
  run("UPDATE users SET username=? WHERE id=?", b.username, owner.id);
  signIn(c, owner);
  await ensureSchedule();
  return c.json({ ok: true });
});
app.post("/api/login", async (c) => {
  const b = await body(c, z.object({ username: z.string().max(200).default(""), password: z.string().max(200) }));
  signIn(c, await checkLogin(b.username, b.password));
  return c.json({ ok: true });
});
app.get("/api/signin", (c) => c.json({ username: needsUsername(), signup: signupsOpen() }));
app.post("/api/signup", async (c) => {
  const b = await body(c, z.object({ name: z.string().trim().min(1).max(60), username, email: z.email().max(200), password, timezone: tz }));
  const user = await signUp(b);
  signIn(c, user);
  await shift(user.id, "manual", null, null);
  void ensureSchedule();
  return c.json({ ok: true });
});
app.post("/api/forgot", async (c) => {
  if (limited("forgot", 60, 3_600_000)) throw new UserError("Too many tries. Please try again later.", 429);
  const b = await body(c, z.object({ who: z.string().trim().min(1).max(200) }));
  await keepAwake(60); // the email goes out after this answer
  forgot(b.who);
  return c.json({ ok: true });
});
app.post("/api/reset", async (c) => {
  if (limited("reset", 60, 600_000)) throw new UserError("Too many tries. Wait a few minutes.", 429);
  const b = await body(c, z.object({ token: z.string().max(200), password }));
  signIn(c, await resetPassword(b.token, b.password));
  return c.json({ ok: true });
});
app.post("/api/confirm", async (c) => {
  if (limited("confirm", 60, 600_000)) throw new UserError("Too many tries. Wait a few minutes.", 429);
  confirmRecovery((await body(c, z.object({ token: z.string().max(200) }))).token);
  return c.json({ ok: true });
});
app.post("/api/demo", async (c) => {
  if (limited("demo", 40, 3_600_000)) throw new UserError("A lot of people are trying the demo. Please try again in a little while.", 429);
  const b = await body(c, z.object({ timezone: tz }));
  const user = await createDemo(b.timezone), from = getCookie(c, COOKIE), was = sessionUser(from);
  if (was && was.kind !== "demo") keep(c, BACK, from!, 30);
  signIn(c, user);
  await shift(user.id, "manual", null, null);
  return c.json({ ok: true });
});
/** Leaving the demo goes back to the account it was opened from. Leaving an account signs out. */
app.post("/api/logout", (c) => {
  const t = getCookie(c, COOKIE), demo = sessionUser(t)?.kind === "demo";
  if (t) endSession(t);
  if (demo && goBack(c)) return c.json({ ok: true });
  for (const n of [COOKIE, BACK]) deleteCookie(c, n, { path: "/" });
  return c.json({ ok: true });
});

const auth: MiddlewareHandler<Env> = async (c, next) => {
  const user = sessionUser(getCookie(c, COOKIE)) ?? goBack(c); // a demo that has run out
  if (!user) return c.json({ error: "Please sign in." }, 401);
  c.set("user", user);
  await next();
};
const api = new Hono<Env>();
api.use("*", auth);
/** Public visitors can look at everything but change nothing, apart from handing over the samples and picking a saved question. */
const DEMO_MAY = /^\/api\/(samples\/[\w-]+\/use|chat|notifications\/read)$/;
api.use("*", async (c, next) => {
  if (c.req.method !== "GET" && savedOnly(c.get("user")) && !(c.req.method === "POST" && DEMO_MAY.test(c.req.path))) return c.json({ error: "Demo only: this is switched off in the public demo.", demoOnly: true }, 403);
  await next();
});
const uid = (c: Context<Env>) => c.get("user").id;

/* ---------- Home ---------- */
api.get("/me", async (c) => { const u = c.get("user"); const saved = savedOnly(u); return c.json({ voice: !saved && (await voiceReady()), savedQuestions: saved ? SAVED_QUESTIONS : null, confirm: u.kind === "member" && !u.recovery_email ? { pending: accountView(u).pending } : null, back: u.kind === "demo" && !!waiting(c), kind: u.kind, name: u.name, timezone: u.timezone, hasDocs: !!get("SELECT 1 FROM documents WHERE user_id=?", u.id) }); });

const AWAY_MS = 20 * 60_000;
api.get("/home", async (c) => {
  const u = c.get("user"), day = today(u.timezone);
  // A visit after a real absence starts a new "while you were away" window.
  if (u.last_seen_at && Date.now() - Date.parse(u.last_seen_at) > AWAY_MS) { run("UPDATE users SET away_since = last_seen_at WHERE id=?", u.id); u.away_since = u.last_seen_at; }
  run("UPDATE users SET last_seen_at=? WHERE id=?", now(), u.id);
  const auto = await readAutomation();
  const insights = all<any>("SELECT i.*, d.title AS document_title FROM insights i LEFT JOIN documents d ON d.id = i.document_id LEFT JOIN deadlines x ON x.id = i.deadline_id WHERE i.user_id=? AND i.state='active' ORDER BY i.severity DESC, x.due_date IS NULL, x.due_date, i.first_seen DESC", u.id);
  const open = all<Deadline>("SELECT * FROM deadlines WHERE user_id=? AND status='open' ORDER BY due_date", u.id).map((d) => ({ ...d, days: daysBetween(day, d.due_date), bucket: bucketOf(d, day) })).filter((d) => d.bucket !== "completed");
  const working = !!get("SELECT 1 FROM agent_runs WHERE user_id=? AND status='running' AND started_at > ?", u.id, new Date(Date.now() - 12 * 60_000).toISOString()) || !!get("SELECT 1 FROM documents WHERE user_id=? AND status='processing'", u.id);
  const p = prefsOf(u.id), paused = u.kind === "demo" ? !auto?.enabled && !!auto : !!p.schedule_paused;
  const status = working ? "working" : insights.some((i) => i.severity >= 3) ? "attention" : paused ? "sleeping" : "on_duty";
  let away = null;
  if (u.away_since) {
    const runs = all<{ slept_seconds: number | null }>("SELECT slept_seconds FROM agent_runs WHERE user_id=? AND trigger='schedule' AND started_at > ? AND status='completed'", u.id, u.away_since);
    const events = all<any>("SELECT * FROM activity WHERE user_id=? AND created_at > ? AND run_id IN (SELECT id FROM agent_runs WHERE trigger='schedule') AND kind IN ('extracted','noticed','notify','box','link','deadline','uncertain','reply','case','draft') ORDER BY id DESC LIMIT 6", u.id, u.away_since);
    if (runs.length) away = { since: u.away_since, shifts: runs.length, wakes: runs.filter((r) => r.slept_seconds).length, events };
  }
  return c.json({
    name: u.name, kind: u.kind, status, briefing: u.briefing, away, insights,
    documents: get<{ n: number }>("SELECT COUNT(*) AS n FROM documents WHERE user_id=?", u.id)!.n,
    upcoming: open.slice(0, 5), upcomingCount: open.length,
    activity: all("SELECT a.*, d.title AS document_title FROM activity a LEFT JOIN documents d ON d.id=a.document_id WHERE a.user_id=? ORDER BY a.id DESC LIMIT 6", u.id),
    nextRun: paused || !auto?.enabled ? null : u.kind === "demo" ? auto.next : slots(p, u.timezone).next.toISOString(), scheduled: !!auto?.enabled,
    lastRun: get("SELECT started_at, trigger, slept_seconds, status FROM agent_runs WHERE user_id=? AND status != 'running' ORDER BY started_at DESC LIMIT 1", u.id) ?? null,
    drafts: all("SELECT * FROM actions WHERE user_id=? AND status IN ('awaiting_approval','failed') AND NOT EXISTS (SELECT 1 FROM cases s WHERE s.id=actions.case_id AND s.simulated=1) ORDER BY created_at DESC", u.id),
    cases: casesOf(u, true), won: wonBack(u.id),
  });
});
api.post("/insights/:id/dismiss", (c) => { run("UPDATE insights SET state='dismissed' WHERE id=? AND user_id=?", c.req.param("id"), uid(c)); return c.json({ ok: true }); });

/* ---------- Documents ---------- */
const card = (d: Doc, day: string) => {
  const f = fieldsOf(d.id);
  const next = all<Deadline>("SELECT * FROM deadlines WHERE document_id=? AND status='open' ORDER BY due_date", d.id).find((x) => bucketOf(x, day) !== "completed");
  return { id: d.id, title: d.title, original_name: d.original_name, mime: d.mime, status: d.status, error: d.error, doc_type: d.doc_type, summary: d.summary, source: d.source, box_state: d.box_state, created_at: d.created_at,
    merchant: f.merchant?.value ?? null, amount: f.amount?.value ?? null, currency: f.currency?.value ?? null, unsure: Object.values(f).filter((x) => x.status === "uncertain").length,
    next: next ? { type: next.type, due_date: next.due_date, days: daysBetween(day, next.due_date) } : null };
};
api.get("/documents", (c) => {
  const type = c.req.query("type"), u = c.get("user"), day = today(u.timezone);
  const docs = searchDocs(u.id, c.req.query("q") ?? "", (DOC_TYPES as readonly string[]).includes(type ?? "") ? type : undefined);
  return c.json({ documents: docs.map((d) => card(d, day)), counts: Object.fromEntries(all<{ t: string; n: number }>("SELECT doc_type AS t, COUNT(*) AS n FROM documents WHERE user_id=? GROUP BY doc_type", u.id).map((r) => [r.t, r.n])) });
});

/** Reading happens after the response. The lease keeps the Sprite up so the tab can be closed straight away. */
function readSoon(user: User, id: string) {
  void (async () => {
    await keepAwake(240);
    if (await processDocument(user, id)) review(get<User>("SELECT * FROM users WHERE id=?", user.id)!);
  })().catch((e) => console.error("background read failed:", e));
}
api.post("/documents", bodyLimit({ maxSize: config.maxUploadBytes + 200_000, onError: () => { throw new UserError("That file is over the 15 MB limit.", 413); } }), async (c) => {
  const file = (await c.req.parseBody())["file"];
  if (!(file instanceof File)) throw new UserError("No file arrived. Please try again.");
  const u = c.get("user"), { doc, duplicate } = ingest(u, file.name, Buffer.from(await file.arrayBuffer()), "upload");
  if (!duplicate) readSoon(u, doc.id);
  return c.json({ id: doc.id, duplicate });
});
api.get("/documents/:id", (c) => {
  const u = c.get("user"), d = mustDoc(u.id, c.req.param("id")), day = today(u.timezone);
  return c.json({ ...card(d, day), size: d.size, processed_at: d.processed_at, box_error: d.box_error, read_by_backup: !!d.read_by_backup, fields: Object.values(fieldsOf(d.id)),
    deadlines: all<Deadline>("SELECT * FROM deadlines WHERE document_id=? ORDER BY due_date", d.id).map((x) => ({ ...x, days: daysBetween(day, x.due_date), bucket: bucketOf(x, day) })),
    related: linkedDocs(d.id).map((l) => ({ id: l.id, title: l.title, doc_type: l.doc_type, reason: l.link_reason })),
    reminders: all("SELECT id, channel, subject, status, sent_at, created_at FROM notifications WHERE document_id=? ORDER BY created_at DESC LIMIT 20", d.id),
    history: all("SELECT key, old_value, new_value, at FROM field_history WHERE document_id=? ORDER BY id DESC LIMIT 20", d.id) });
});
api.get("/documents/:id/file", (c) => {
  const d = mustDoc(uid(c), c.req.param("id"));
  return c.body(new Uint8Array(readFile(d.file)), 200, { "Content-Type": d.mime, "Content-Disposition": `${c.req.query("download") ? "attachment" : "inline"}; filename*=UTF-8''${encodeURIComponent(d.original_name)}`, "Content-Security-Policy": "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; object-src 'self'; frame-ancestors 'self'" });
});
api.patch("/documents/:id/fields", async (c) => {
  const b = await body(c, z.object({ key: z.enum(FIELD_KEYS), value: z.string().max(2000).nullable() }));
  correctField(c.get("user"), c.req.param("id"), b.key, b.value);
  review(c.get("user"));
  return c.json({ ok: true });
});
api.patch("/documents/:id", async (c) => {
  const b = await body(c, z.object({ title: z.string().trim().min(1).max(120).optional(), doc_type: z.enum(DOC_TYPES).optional() })), d = mustDoc(uid(c), c.req.param("id"));
  run("UPDATE documents SET title=?, doc_type=? WHERE id=?", b.title ?? d.title, b.doc_type ?? d.doc_type, d.id);
  return c.json({ ok: true });
});
api.post("/documents/:id/retry", (c) => {
  const u = c.get("user"), d = mustDoc(u.id, c.req.param("id"));
  if (!run("UPDATE documents SET status='queued', attempts=0, error=NULL WHERE id=? AND status IN ('failed','queued')", d.id)) throw new UserError("I'm already on it.", 409);
  readSoon(u, d.id);
  return c.json({ ok: true });
});
api.delete("/documents/:id", (c) => { removeDocument(c.get("user"), c.req.param("id")); review(c.get("user")); return c.json({ ok: true }); });

/* ---------- Samples ---------- */
const sampleFor = (u: User, key: string) => { const s = buildSamples(today(u.timezone)).find((x) => x.key === key && HANDS_ON.includes(x.key)); if (!s) throw new UserError("No such sample.", 404); return s; };
api.get("/samples/:key", async (c) => { const s = sampleFor(c.get("user"), c.req.param("key")); return c.body(new Uint8Array(await renderSample(s)), 200, { "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${s.file}"` }); });
api.post("/samples/:key/use", async (c) => {
  const u = c.get("user");
  if (u.kind !== "demo") throw new UserError("Samples only go into demo workspaces, so they never mix with your real paperwork.", 403);
  const s = sampleFor(u, c.req.param("key")), { doc, duplicate } = ingest(u, s.file, await renderSample(s), "sample");
  if (!duplicate) readSoon(u, doc.id);
  return c.json({ id: doc.id, duplicate });
});

/* ---------- Deadlines ---------- */
api.get("/deadlines", (c) => {
  const u = c.get("user"), day = today(u.timezone);
  const rows = all<Deadline & { document_title: string | null }>("SELECT x.*, d.title AS document_title FROM deadlines x LEFT JOIN documents d ON d.id=x.document_id WHERE x.user_id=? AND x.status != 'dismissed' ORDER BY x.due_date", u.id);
  return c.json({ today: day, deadlines: rows.map((d) => ({ ...d, days: daysBetween(day, d.due_date), bucket: bucketOf(d, day) })) });
});
const mustDeadline = (c: Context<Env>) => { const d = get<Deadline>("SELECT * FROM deadlines WHERE id=? AND user_id=?", c.req.param("id")!, uid(c)); if (!d) throw new UserError("I can't find that deadline.", 404); return d; };
api.post("/deadlines", async (c) => {
  const b = await body(c, z.object({ title: z.string().trim().min(1).max(140), due_date: z.string().refine(isDate), document_id: z.string().nullable().optional() })), u = c.get("user"), id = newId();
  if (b.document_id) mustDoc(u.id, b.document_id);

  run("INSERT INTO deadlines(id,user_id,document_id,type,title,due_date,basis,explanation,created_at,updated_at) VALUES (?,?,?,'custom',?,?,'manual','You added this reminder.',?,?)", id, u.id, b.document_id ?? null, b.title, b.due_date, now(), now());
  log(u.id, "deadline", `Added a reminder: ${b.title}.`, { deadlineId: id, documentId: b.document_id });
  review(u);
  return c.json({ id });
});
api.patch("/deadlines/:id", async (c) => {
  const b = await body(c, z.object({ status: z.enum(["open", "completed"]) })), d = mustDeadline(c), u = c.get("user");
  run("UPDATE deadlines SET status=?, completed_at=?, updated_at=? WHERE id=?", b.status, b.status === "completed" ? now() : null, now(), d.id);
  log(u.id, "completed", b.status === "completed" ? `You marked "${d.title}" as done.` : `You reopened "${d.title}".`, { deadlineId: d.id, documentId: d.document_id });
  review(u);
  return c.json({ ok: true });
});
api.delete("/deadlines/:id", (c) => {
  const d = mustDeadline(c);
  if (d.type !== "custom") throw new UserError("This deadline comes from a document. Change the date there, or mark it done.");
  run("DELETE FROM deadlines WHERE id=?", d.id);
  review(c.get("user"));
  return c.json({ ok: true });
});

/* ---------- Ask ---------- */
api.get("/chat", (c) => c.json({ busy: asking.has(uid(c)), messages: all<any>("SELECT * FROM (SELECT * FROM chat_messages WHERE user_id=? ORDER BY id DESC LIMIT 60) ORDER BY id", uid(c)).map((m) => ({ ...m, refs: JSON.parse(m.refs), action: m.action_id ? get("SELECT * FROM actions WHERE id=?", m.action_id) ?? null : null })) }));
const asking = new Set<string>();
api.post("/chat", async (c) => {
  const b = await body(c, z.object({ text: z.string().trim().min(1).max(2000) })), u = c.get("user");
  if (asking.has(u.id)) throw new UserError("One question at a time, please. I'm still on the last one.", 409);
  asking.add(u.id);
  return streamSSE(c, async (s) => {
    const ping = setInterval(() => void s.writeSSE({ event: "ping", data: "1" }), 5000); // proxies may close a quiet connection
    try {
      const r = await (u.kind === "demo" ? visitorAnswer : ask)(u, b.text, (label) => void s.writeSSE({ event: "step", data: JSON.stringify(label) }));
      await s.writeSSE({ event: "answer", data: JSON.stringify({ ...r, action: r.actionId ? mustAction(u, r.actionId) : null }) });
      review(u);
    } catch (e) {
      await s.writeSSE({ event: "problem", data: JSON.stringify(e instanceof AiError || e instanceof UserError ? e.message : "Something went wrong on my side.") });
    } finally { clearInterval(ping); asking.delete(u.id); }
  });
});
api.delete("/chat", (c) => { run("DELETE FROM chat_messages WHERE user_id=?", uid(c)); return c.json({ ok: true }); });

/* ---------- Voice ---------- */
// Every use spends the owner's credit, so everyone else shares a small daily amount (see reserve in voice.ts).
api.post("/voice/transcribe", bodyLimit({ maxSize: MAX_CLIP, onError: () => { throw new UserError("That recording is too long. Please keep it under a minute.", 413); } }), async (c) => c.json({ text: await transcribe(c.get("user"), await c.req.arrayBuffer(), c.req.header("content-type") ?? "") }));
api.post("/voice/speak", async (c) => c.body(new Uint8Array(await speak(c.get("user"), (await body(c, z.object({ text: z.string().trim().min(1).max(20_000) }))).text)), 200, { "Content-Type": "audio/mpeg" }));

/* ---------- Cases ---------- */
api.get("/cases", (c) => c.json({ cases: casesOf(c.get("user")), won: wonBack(uid(c)) }));
api.get("/cases/:id", (c) => c.json(caseView(c.get("user"), mustCase(c.get("user"), c.req.param("id")), true)));
const caseDone = (c: Context<Env>) => { review(c.get("user")); return c.json({ ok: true }); };
api.post("/cases/:id/settle", async (c) => { settleCase(c.get("user"), c.req.param("id"), await body(c, z.object({ outcome: z.enum(OUTCOMES), amount: z.string().regex(/^\d{1,9}(\.\d{1,2})?$/).refine((n) => Number(n) > 0).optional(), currency: z.string().regex(/^[A-Za-z]{3}$/).optional() }))); return caseDone(c); });
api.post("/cases/:id/wait", (c) => { keepWaiting(c.get("user"), c.req.param("id")); return caseDone(c); });
api.post("/cases/:id/date", async (c) => { const b = await body(c, z.object({ date: z.string().refine(isDate), promise: z.boolean().optional() })); confirmCaseDate(c.get("user"), c.req.param("id"), b.date, b.promise); return caseDone(c); });
api.post("/cases/:id/draft", async (c) => { await draftForCase(c.get("user"), c.req.param("id"), (await body(c, z.object({ say: z.string().trim().min(1).max(1500) }))).say); return caseDone(c); });

/* ---------- Drafts ---------- */
api.get("/actions/:id", (c) => c.json(mustAction(c.get("user"), c.req.param("id"))));
api.patch("/actions/:id", async (c) => {
  const b = await body(c, z.object({ to_email: z.union([z.email(), z.literal("")]), subject: z.string().trim().min(1).max(200).refine((s) => !/[\r\n]/.test(s)), body: z.string().trim().min(1).max(8000), document_ids: z.array(z.string()).max(8).optional() })), a = mustAction(c.get("user"), c.req.param("id"));
  if (!run("UPDATE actions SET to_email=?, subject=?, body=?, document_ids=?, status='awaiting_approval', error=NULL, updated_at=? WHERE id=? AND status IN ('awaiting_approval','failed')", b.to_email || null, a.reply_to_id ? a.subject : b.subject, b.body, b.document_ids ? JSON.stringify(b.document_ids.map((id) => mustDoc(uid(c), id).id)) : a.document_ids, now(), a.id)) throw new UserError("This draft can't be changed any more.", 409);
  return c.json(mustAction(c.get("user"), a.id));
});
api.post("/actions/:id/approve", async (c) => { const b = await body(c, z.object({ updated_at: z.string() })); return c.json(await approveAndSend(c.get("user"), c.req.param("id"), b.updated_at)); });
api.post("/actions/:id/close", async (c) => {
  const b = await body(c, z.object({ as: z.enum(["cancelled", "done_manually"]) })), u = c.get("user"), a = mustAction(u, c.req.param("id"));
  if (run("UPDATE actions SET status=?, updated_at=? WHERE id=? AND status IN ('awaiting_approval','failed','unknown')", b.as, now(), a.id)) log(u.id, "draft", b.as === "cancelled" ? `You discarded the draft "${a.subject}".` : `You sent "${a.subject}" yourself.`);
  // It went out from the Elf's own address after all, so a reply will arrive there.
  if (a.status === "unknown" && b.as === "done_manually" && a.to_email) recordSent(u, a, { id: null, thread: null });
  return c.json(mustAction(u, a.id));
});

/* ---------- Activity ---------- */
api.get("/activity", (c) => {
  const before = Number(c.req.query("before")) || Number.MAX_SAFE_INTEGER;
  const events = all<any>("SELECT a.*, d.title AS document_title FROM activity a LEFT JOIN documents d ON d.id=a.document_id WHERE a.user_id=? AND a.id < ? ORDER BY a.id DESC LIMIT 80", uid(c), before);
  return c.json({ events, runs: all<any>("SELECT * FROM agent_runs WHERE user_id=? ORDER BY started_at DESC LIMIT 60", uid(c)).map((r) => ({ ...r, stats: JSON.parse(r.stats) })) });
});
/** Live updates. The page closes this when hidden, because an open connection keeps the Sprite awake. */
api.get("/stream", (c) => streamSSE(c, async (s) => {
  const id = uid(c);
  const mark = () => JSON.stringify(get("SELECT (SELECT MAX(id) FROM activity WHERE user_id=?1) AS a, (SELECT group_concat(status||box_state) FROM documents WHERE user_id=?1) AS d, (SELECT group_concat(status) FROM (SELECT status FROM agent_runs WHERE user_id=?1 ORDER BY started_at DESC LIMIT 2)) AS r", id));
  let last = mark(), open = true, quiet = 0;
  s.onAbort(() => { open = false; });
  await s.writeSSE({ event: "ready", data: "1" });
  const until = Date.now() + 15 * 60_000;
  while (open && Date.now() < until) {
    await s.sleep(1000);
    const m = mark();
    if (m !== last) { last = m; quiet = 0; await s.writeSSE({ event: "change", data: "1" }); }
    else if (++quiet % 20 === 0) await s.writeSSE({ event: "ping", data: "1" });
  }
}));
api.post("/agent/run", async (c) => {
  const u = c.get("user");
  if (limited(`run:${u.id}`, 6, 60_000)) throw new UserError("I've just checked. Give me a minute.", 429);
  void keepAwake(300);
  const auto = await readAutomation(), r = await shift(u.id, "manual", null, auto?.next ?? null);
  if (!r) throw new UserError("I'm already in the middle of a check.", 409);
  return c.json(r);
});

/* ---------- Notifications and settings ---------- */
api.get("/notifications", (c) => c.json({ notifications: all("SELECT n.*, d.title AS document_title FROM notifications n LEFT JOIN documents d ON d.id=n.document_id WHERE n.user_id=? ORDER BY n.created_at DESC LIMIT 60", uid(c)), unread: get<{ n: number }>("SELECT COUNT(*) AS n FROM notifications WHERE user_id=? AND channel='app' AND read_at IS NULL", uid(c))!.n }));
api.post("/notifications/read", (c) => { run("UPDATE notifications SET read_at=? WHERE user_id=? AND read_at IS NULL", now(), uid(c)); return c.json({ ok: true }); });
api.get("/settings", async (c) => {
  const u = c.get("user"), p = prefsOf(u.id), owner = u.kind === "owner", fresh = c.req.query("fresh") === "1";
  const [box, mail, claudeOne, claudeKey, auto, gem, router, voice] = owner ? await Promise.all([boxStatus(fresh), mailStatus(), connector("claude"), connector("anthropic"), readAutomation(), connector("gemini", fresh), openrouter(fresh), connector("deepgram", fresh)]) : [null, null, null, null, await readAutomation(), null, null, null];
  const view = (s: typeof box) => s && { state: s.state, setupUrl: s.setupUrl, reason: s.reason };
  return c.json({
    kind: u.kind, name: u.name, timezone: u.timezone, onSprite: config.onSprite, email: p.email, email_enabled: !!p.email_enabled, attach_documents: !!p.attach_documents, offsets: JSON.parse(p.offsets), muted_types: JSON.parse(p.muted_types),
    schedule: p.schedule, schedule_hour: p.schedule_hour, schedule_minute: p.schedule_minute, schedule_paused: !!p.schedule_paused,
    automation: auto && u.kind !== "demo" ? { ...auto, enabled: auto.enabled && !p.schedule_paused, next: slots(p, u.timezone).next.toISOString(), last: get<{ at: string }>("SELECT started_at AS at FROM agent_runs WHERE user_id=? AND trigger='schedule' ORDER BY started_at DESC LIMIT 1", u.id)?.at ?? null } : auto,
    account: u.kind !== "demo" ? accountView(u) : null, mail: u.kind === "demo" ? false : (await mailStatus()).state === "connected",
    connectors: owner ? { box: view(box), agentmail: view(mail), ...(config.gemini ? { gemini: view(gem) } : {}), cloudflare: { state: !config.onSprite ? "unavailable" : (await usesCloudflare(fresh)) ? "connected" : "available" }, deepgram: view(voice), openrouter: { state: !config.onSprite ? "unavailable" : router ? "connected" : "available" }, claude: view(claudeKey?.state === "connected" ? claudeKey : claudeOne) } : null,
    memories: all("SELECT id, text, created_at FROM memories WHERE user_id=? ORDER BY created_at DESC", u.id),
  });
});
api.put("/settings", async (c) => {
  const b = await body(c, z.object({
    name: z.string().trim().min(1).max(60), timezone: tz, email: z.union([z.email(), z.literal("")]), email_enabled: z.boolean(), attach_documents: z.boolean(),
    offsets: z.array(z.number().int().min(0).max(90)).max(8), muted_types: z.array(z.enum(DEADLINE_TYPES)),
    schedule: z.enum(["quarter", "hourly", "six_hours", "daily"]), schedule_hour: z.number().int().min(0).max(23), schedule_minute: z.number().int().min(0).max(59).default(0), schedule_paused: z.boolean(),
  })), u = c.get("user"), owner = u.kind === "owner", member = u.kind === "member";
  // People who signed up get reminders only at the address they confirmed. Their checks start on a quarter of an hour, so that a few wake-ups cover everyone.
  if (member) Object.assign(b, { email: u.recovery_email ?? "", schedule: b.schedule === "quarter" ? "hourly" : b.schedule, schedule_minute: Math.floor(b.schedule_minute / 15) * 15 });
  tx(() => {
    run("UPDATE users SET name=?, timezone=? WHERE id=?", owner || member ? b.name : u.name, b.timezone, u.id);
    run("UPDATE preferences SET email=?, email_enabled=?, attach_documents=?, offsets=?, muted_types=?, schedule=?, schedule_hour=?, schedule_minute=?, schedule_paused=? WHERE user_id=?",
      owner || member ? b.email || null : null, (owner || member) && b.email && b.email_enabled ? 1 : 0, b.attach_documents ? 1 : 0, JSON.stringify([...new Set(b.offsets)].sort((x, y) => y - x)), JSON.stringify(b.muted_types), b.schedule, b.schedule_hour, b.schedule_minute, b.schedule_paused ? 1 : 0, u.id);
  });
  if (owner || member) await ensureSchedule();
  review(get<User>("SELECT * FROM users WHERE id=?", u.id)!);
  return c.json({ ok: true });
});
api.put("/account", async (c) => {
  const b = await body(c, z.object({ current: z.string().max(200), username, password: password.optional(), recovery_email: z.union([z.email().max(200), z.literal("")]) }));
  return c.json({ ok: true, ...(await saveAccount(c.get("user"), b, c.req.header("origin") ?? new URL(c.req.url).origin, getCookie(c, COOKIE))) });
});
api.post("/account/confirm-email", async (c) => {
  const u = c.get("user"), b = await body(c, z.object({ email: z.email().max(200) }));
  if (u.kind !== "member" || u.recovery_email) throw new UserError("Change your email address in Settings.", 409);
  await startConfirm(u, b.email);
  return c.json({ ok: true });
});
api.post("/account/delete", async (c) => {
  await deleteAccount(c.get("user"), (await body(c, z.object({ password: z.string().max(200) }))).password);
  deleteCookie(c, COOKIE, { path: "/" });
  void ensureSchedule();
  return c.json({ ok: true });
});
api.post("/settings/test-email", async (c) => {
  const u = c.get("user"), p = prefsOf(u.id);
  if (u.kind === "demo") throw new UserError("Demo workspaces can't send real email.", 403);
  if (!p.email) throw new UserError("Save your email address first.");
  if (limited(`test-email:${u.id}`, 3, 600_000)) throw new UserError("That's enough test emails for now.", 429);
  reserveMail(u);
  await sendMail({ to: p.email, subject: "Your Elf can reach you", text: `Hello ${u.name},\n\nThis is a test. Reminders about your paperwork will arrive from this address.\n\nYour Elf` });
  log(u.id, "notify", "Sent you a test email.");
  return c.json({ ok: true, ...(u.kind === "owner" ? { from: await elfInbox() } : {}) });
});
api.delete("/memories/:id", (c) => { run("DELETE FROM memories WHERE id=? AND user_id=?", c.req.param("id"), uid(c)); return c.json({ ok: true }); });
api.all("*", () => { throw new UserError("There's nothing here.", 404); });

app.route("/api", api);

/* ---------- The web app ---------- */
const dist = path.join(config.root, "web/dist");
app.use("/assets/*", async (c, next) => { await next(); if (c.res.ok) c.header("Cache-Control", "public, max-age=31536000, immutable"); });
app.use("*", serveStatic({ root: path.relative(process.cwd(), dist) || "." }));
app.get("*", (c) => { const f = path.join(dist, "index.html"); return fs.existsSync(f) ? c.html(fs.readFileSync(f, "utf8")) : c.text("Run `npm run build` first.", 503); });

export { app };

if (import.meta.main) {
  startHeartbeat();
  const server = serve({ fetch: app.fetch, port: config.port, hostname: "0.0.0.0" }, (i) => console.log(`Elf on Duty is listening on port ${i.port}`));
  void ensureSchedule();
  for (const sig of ["SIGTERM", "SIGINT"] as const) process.on(sig, () => { server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 3000).unref(); });
}
