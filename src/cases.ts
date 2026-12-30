import { all, get, newId, now, run, tx } from "./db.ts";
import { log } from "./activity.ts";
import { addDays, daysBetween, formatDate, today } from "./dates.ts";
import { fieldsOf } from "./deadlines.ts";
import { AiError } from "./ai/client.ts";
import { checkReading, readReply, writeReply, type CaseFacts, type CleanDate, type CleanReading, type Verdict } from "./ai/reply.ts";
import { getMail, listMail, mailReady, type Incoming } from "./connectors/agentmail.ts";
import { UserError } from "./storage.ts";
import type { Action, Deadline, Doc, Prefs, User } from "./types.ts";

/** A case follows one email to a company until the person says it's settled. Everything it writes waits for approval. */
export interface Case {
  id: string; user_id: string; title: string; kind: string; company: string; email: string; status: "waiting" | "your_turn" | "settled" | "closed";
  thread_id: string | null; document_ids: string; deadline_id: string | null; promise_id: string | null; started_at: string; next_check: string | null; follow_ups: number;
  offer_amount: string | null; offer_currency: string | null; outcome: string | null; amount: string | null; currency: string | null; simulated: number; updated_at: string;
}
export interface CaseEvent {
  id: string; case_id: string; kind: "sent" | "reply"; message_id: string | null; address: string; subject: string; body: string; attachments: string;
  known_sender: number; state: "done" | "new" | "failed"; attempts: number; verdict: Verdict | null; summary: string | null; asks: string; at: string;
}
export const FOLLOW_UP_DAYS = 5, MAX_FOLLOW_UPS = 3;
const KIND: Record<string, string> = { warranty_claim: "Warranty claim", return_request: "Return", bill_query: "Bill query", cancellation: "Cancellation", other: "Enquiry" };
const OPEN = "('waiting','your_turn')";

export function mustCase(user: User, id: string): Case {
  const c = get<Case>("SELECT * FROM cases WHERE id=? AND user_id=?", id, user.id);
  if (!c) throw new UserError("I can't find that case.", 404);
  return c;
}
const set = (id: string, fields: Partial<Case>) => {
  const f = { ...fields, updated_at: now() }, keys = Object.keys(f);
  run(`UPDATE cases SET ${keys.map((k) => `${k}=?`).join(",")} WHERE id=?`, ...(Object.values(f) as (string | number | null)[]), id);
};
const docsOf = (userId: string, ids: string) => (JSON.parse(ids) as string[]).flatMap((id) => get<Doc>("SELECT * FROM documents WHERE id=? AND user_id=?", id, userId) ?? []);
export const eventsOf = (id: string) => all<CaseEvent>("SELECT * FROM case_events WHERE case_id=? ORDER BY at, rowid", id);
export const openDraft = (id: string) => get<Action>("SELECT * FROM actions WHERE case_id=? AND status IN ('awaiting_approval','failed','sending','unknown') ORDER BY created_at DESC LIMIT 1", id);
const known = (d: Doc, key: "product" | "merchant" | "serial_number" | "reference_number" | "warranty_expiry" | "return_deadline" | "contact_email") => { const f = fieldsOf(d.id)[key]; return f?.value && f.status !== "uncertain" ? f.value : null; };

/** What a company agreed to do by a date, such as pay a refund. It stays open until the person says it happened. */
const promiseOf = (c: Pick<Case, "promise_id">) => c.promise_id ? get<Deadline>("SELECT * FROM deadlines WHERE id=? AND status='open'", c.promise_id) : undefined;
/** While a promised date is ahead there's nothing to chase, so the next look is the day after it. */
const nextCheck = (user: User, c: Pick<Case, "promise_id">) => { const day = today(user.timezone), p = promiseOf(c); return p && p.due_date >= day ? addDays(p.due_date, 1) : addDays(day, FOLLOW_UP_DAYS); };
export function trackPromise(user: User, c: Case, p: CleanDate, offer: CleanReading["offer"]) {
  const id = newId(), title = `${offer ? `${offer.currency} ${offer.amount} from ${c.company}` : `What ${c.company} promised`}`;
  tx(() => {
    if (c.promise_id) run("DELETE FROM deadlines WHERE id=? AND status='open'", c.promise_id);
    run("INSERT INTO deadlines(id,user_id,document_id,type,title,due_date,basis,explanation,needs_confirmation,created_at,updated_at) VALUES (?,?,NULL,'custom',?,?,?,?,?,?,?)",
      id, user.id, title, p.date, p.certain ? "stated" : "calculated", `Their email says "${p.quote}". Once it has arrived, close the case. If it hasn't, write to them from the case.`, p.certain ? 0 : 1, now(), now());
    set(c.id, { promise_id: id });
    log(user.id, "deadline", `Now tracking: ${title}, ${formatDate(p.date)}.`, { deadlineId: id, status: p.certain ? "ok" : "attention" });
  });
}

/* ---------- Sending ---------- */

/** Called only after an email the person approved has gone out. Opens a case, or moves the existing one on. */
export function recordSent(user: User, a: Action, sent: { id: string | null; thread: string | null }) {
  tx(() => {
    const day = today(user.timezone);
    let id = a.case_id;
    if (!id) {
      id = newId();
      const docs = docsOf(user.id, a.document_ids), owner = docs.find((d) => known(d, "contact_email")?.toLowerCase() === a.to_email!.toLowerCase()) ?? docs[0];
      const product = docs.map((d) => known(d, "product")).find(Boolean), company = (owner && known(owner, "merchant")) ?? domainOf(a.to_email!);
      run("INSERT INTO cases(id,user_id,title,kind,company,email,status,thread_id,document_ids,started_at,next_check,updated_at) VALUES (?,?,?,?,?,?,'waiting',?,?,?,?,?)",
        id, user.id, `${KIND[a.kind] ?? "Enquiry"}: ${product ?? a.subject}`.slice(0, 160), a.kind, company.slice(0, 80), a.to_email, sent.thread, a.document_ids, now(), addDays(day, FOLLOW_UP_DAYS), now());
      log(user.id, "case", `Opened a case with ${company}. I'll watch for their reply.`, { documentId: owner?.id });
    } else {
      const c = get<Case>("SELECT * FROM cases WHERE id=?", id)!;
      if (c.deadline_id) run("UPDATE deadlines SET status='completed', completed_at=?, updated_at=? WHERE id=? AND status='open'", now(), now(), c.deadline_id);
      set(id, { status: "waiting", next_check: nextCheck(user, c), thread_id: sent.thread ?? c.thread_id, follow_ups: a.kind === "follow_up" ? c.follow_ups + 1 : 0 });
    }
    run("INSERT INTO case_events(id,case_id,kind,message_id,address,subject,body,state,at) VALUES (?,?,'sent',?,?,?,?,'done',?)", newId(), id, sent.id, a.to_email, a.subject, a.body, now());
  });
}

/** The message a draft answers. Never one from an unfamiliar sender, so an answer can't end up in their thread. */
const answering = (id: string) => eventsOf(id).filter((e) => e.message_id && e.known_sender).at(-1)?.message_id ?? null;
const draft = (user: User, c: Case, kind: "case_reply" | "follow_up", body: string, to: string, replyTo: string | null) => {
  const first = eventsOf(c.id)[0]?.subject ?? c.title, id = newId();
  run("INSERT INTO actions(id,user_id,kind,status,to_email,subject,body,document_ids,case_id,reply_to_id,created_at,updated_at) VALUES (?,?,?,'awaiting_approval',?,?,?,'[]',?,?,?,?)",
    id, user.id, kind, to, `Re: ${first.replace(/^(re:\s*)+/i, "")}`.slice(0, 200), body, c.id, replyTo, now(), now());
  log(user.id, "draft", kind === "follow_up" ? `Drafted a follow-up to ${c.company}. It's waiting for your approval.` : `Drafted an answer to ${c.company}. It's waiting for your approval.`, { status: "attention" });
};

/* ---------- Receiving ---------- */
const FREE = new Set(["gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "yahoo.com", "ymail.com", "icloud.com", "me.com", "aol.com", "proton.me", "protonmail.com", "gmx.com", "agentmail.to"]);
export const addressOf = (from: string) => (/<([^<>]+)>\s*$/.exec(from)?.[1] ?? from).trim().toLowerCase();
const domainOf = (email: string) => email.toLowerCase().split("@")[1] ?? email;
/** The same address, or the same company domain. A shared provider such as Gmail proves nothing about who is writing. */
export function sameSender(a: string, b: string): boolean {
  const [x, y] = [a.toLowerCase(), b.toLowerCase()], [p, q] = [domainOf(x), domainOf(y)];
  return x === y || (!FREE.has(p) && !FREE.has(q) && (p === q || p.endsWith(`.${q}`) || q.endsWith(`.${p}`)));
}
/**
 * The message it answers decides, then the thread. Ticket systems often start a new one, so a sender with exactly one case also counts.
 * Everyone shares the Elf's inbox. If a message could belong to more than one person, it belongs to nobody, so no one sees another person's mail.
 */
export function matchCase(m: Pick<Incoming, "thread_id" | "in_reply_to" | "references" | "from">, cases: (Case & { messages: string[] })[]): Case | null {
  const refs = [m.in_reply_to, ...(m.references ?? [])].filter(Boolean) as string[];
  const answers = refs.length ? cases.find((c) => refs.some((r) => c.messages.includes(r))) : undefined, people = (list: Case[]) => new Set(list.map((c) => c.user_id)).size;
  if (answers) return answers;
  const thread = cases.filter((c) => c.thread_id && c.thread_id === m.thread_id);
  if (thread.length) return people(thread) === 1 ? thread[0]! : null;
  const from = cases.filter((c) => sameSender(addressOf(m.from), c.email));
  if (people(from) > 1) return null;
  const open = from.filter((c) => c.status === "waiting" || c.status === "your_turn");
  return open.length === 1 ? open[0]! : from.length === 1 ? from[0]! : null;
}

function tell(user: User, key: string, subject: string, body: string) {
  const p = get<Prefs>("SELECT * FROM preferences WHERE user_id=?", user.id)!;
  for (const ch of p.email && p.email_enabled ? ["app", "email"] as const : ["app"] as const)
    run("INSERT INTO notifications(id,user_id,dedupe_key,channel,subject,body,status,created_at,sent_at) VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(dedupe_key) DO NOTHING",
      newId(), user.id, `${ch}:${key}`, ch, subject, body, ch === "app" ? "sent" : "pending", now(), ch === "app" ? now() : null);
}

/** Looks for replies in the Elf's own inbox. Each message is taken in once, however often this runs. */
async function collect(user: User): Promise<number> {
  const everyones = all<Case>(`SELECT * FROM cases WHERE simulated=0 AND (status IN ${OPEN} OR updated_at > ?)`, new Date(Date.now() - 30 * 86_400_000).toISOString())
    .map((c) => ({ ...c, messages: eventsOf(c.id).flatMap((e) => e.message_id ?? []) }));
  const cases = everyones.filter((c) => c.user_id === user.id);
  if (!cases.length || !(await mailReady())) return 0;
  const since = cases.map((c) => c.started_at).sort()[0]!, seen = new Set(all<{ id: string }>("SELECT message_id AS id FROM mail_seen").map((r) => r.id));
  let n = 0;
  for (const item of (await listMail(since)).filter((m) => m.labels.includes("received") && !seen.has(m.message_id)).slice(0, 40)) {
    const m = await getMail(item.message_id), c = matchCase(m, everyones), from = addressOf(m.from), subject = (m.subject ?? "(no subject)").slice(0, 200);
    if (c ? c.user_id !== user.id : user.kind !== "owner") continue; // someone else's, or for the owner to sort out
    const shared = !c && everyones.some((x) => x.user_id !== user.id && (x.thread_id === m.thread_id || sameSender(from, x.email)));
    const text = (m.extracted_text || m.text || (m.html ?? "").replace(/<(style|script)[^]*?<\/\1>/gi, " ").replace(/<br\s*\/?>|<\/p>/gi, "\n").replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ")).trim().slice(0, 8000);
    tx(() => {
      if (!run("INSERT INTO mail_seen(message_id,user_id,case_id,at) VALUES (?,?,?,?) ON CONFLICT DO NOTHING", m.message_id, user.id, c?.id ?? null, now())) return;
      if (shared) return void log(user.id, "reply", "An email arrived that could be for more than one person, so I haven't shown it to anyone. It's in the Elf's own inbox at AgentMail.", { status: "attention" });
      if (!c) {
        log(user.id, "reply", `An email from ${from} arrived that I couldn't match to a case: "${subject}".`, { status: "attention" });
        tell(user, `mail:${m.message_id}`, `An email from ${from} doesn't match any case`, `"${subject}". ${text.slice(0, 1500)}`);
        return;
      }
      const id = newId();
      run("INSERT INTO case_events(id,case_id,kind,message_id,address,subject,body,attachments,known_sender,state,at) VALUES (?,?,'reply',?,?,?,?,?,?,'new',?)",
        id, c.id, m.message_id, from, subject, text, JSON.stringify((m.attachments ?? []).map((a) => a.filename ?? "file").slice(0, 10)), sameSender(from, c.email) ? 1 : 0, new Date(m.timestamp).toISOString());
      // Whatever was waiting to go out was written before this reply.
      if (run("UPDATE actions SET status='cancelled', updated_at=? WHERE case_id=? AND status IN ('awaiting_approval','failed')", now(), c.id)) log(user.id, "draft", `Set aside my draft to ${c.company}, because they've replied.`);
      set(c.id, { status: "your_turn", next_check: null });
      log(user.id, "reply", `${c.company} replied about your ${c.title.toLowerCase().startsWith("warranty") ? "claim" : "case"}.`, { status: "attention" });
      n++;
    });
  }
  return n;
}

function factsFor(user: User, c: Case, before?: string): CaseFacts {
  const day = (at: string) => today(user.timezone, new Date(at));
  return {
    kind: c.kind, company: c.company, signed_by: user.name, first_written_on: formatDate(day(c.started_at)),
    documents: docsOf(user.id, c.document_ids).map((d) => ({ title: d.title, type: d.doc_type, fields: Object.values(fieldsOf(d.id)).filter((f) => f.value !== null && f.status !== "uncertain").map((f) => ({ field: f.key, value: f.value })) })),
    earlier_messages: eventsOf(c.id).filter((e) => e.id !== before).slice(-6).map((e) => ({ from: e.kind === "sent" ? "you" : "company", date: formatDate(day(e.at)), text: e.body.slice(0, 2500) })),
  };
}

const HEADLINE: Record<Verdict, (c: string) => string> = { accepted: (c) => `Good news from ${c}`, needs_info: (c) => `${c} needs something from you`, rejected: (c) => `${c} said no`, acknowledged: (c) => `${c} got your message`, other: (c) => `${c} replied` };

function apply(user: User, c: Case, e: CaseEvent, r: CleanReading) {
  tx(() => {
    const day = today(user.timezone), waiting = r.verdict === "acknowledged" && !r.asks.length && !r.replyBy && !r.draft;
    run("UPDATE case_events SET state='done', verdict=?, summary=?, asks=? WHERE id=?", r.verdict, r.summary, JSON.stringify(r.asks), e.id);
    let deadline = c.deadline_id;
    if (r.replyBy) {
      const title = `Answer ${c.company}${r.asks[0] ? `: ${r.asks[0]}` : ""}`.slice(0, 140), why = `Their email says "${r.replyBy.quote}".`;
      if (deadline) run("DELETE FROM deadlines WHERE id=? AND status='open'", deadline);
      deadline = newId();
      run("INSERT INTO deadlines(id,user_id,document_id,type,title,due_date,basis,explanation,needs_confirmation,created_at,updated_at) VALUES (?,?,NULL,'custom',?,?,?,?,?,?,?)", deadline, user.id, title, r.replyBy.date, r.replyBy.certain ? "stated" : "calculated", why, r.replyBy.certain ? 0 : 1, now(), now());
      log(user.id, "deadline", `Now tracking: ${title}, ${formatDate(r.replyBy.date)}.`, { deadlineId: deadline, status: r.replyBy.certain ? "ok" : "attention" });
    }
    if (r.promise) trackPromise(user, c, r.promise, r.offer);
    // A refusal ends whatever they had promised.
    else if (r.verdict === "rejected" && c.promise_id) run("UPDATE deadlines SET status='dismissed', updated_at=? WHERE id=? AND status='open'", now(), c.promise_id);
    set(c.id, { status: waiting ? "waiting" : "your_turn", deadline_id: deadline, offer_amount: r.offer?.amount ?? c.offer_amount, offer_currency: r.offer?.currency ?? c.offer_currency,
      next_check: waiting ? (r.theirDate && r.theirDate >= addDays(day, FOLLOW_UP_DAYS) ? addDays(r.theirDate, 1) : nextCheck(user, c)) : null });
    log(user.id, "reply", `${HEADLINE[r.verdict](c.company)}. ${r.summary}`, { status: waiting ? "ok" : "attention" });
    // Answers go to the address the person chose, unless the same company wrote from another one that takes replies.
    if (r.draft && !waiting) draft(user, c, "case_reply", r.draft, e.known_sender && !/no-?_?reply/i.test(e.address) ? e.address : c.email, answering(c.id));
    tell(user, `case:${e.id}`, HEADLINE[r.verdict](c.company), `${r.summary}${r.replyBy ? ` They want this by ${formatDate(r.replyBy.date)}${r.replyBy.certain ? "" : ", if I've understood the date correctly"}.` : ""}${r.promise ? ` I'm tracking ${formatDate(r.promise.date)}${r.promise.certain ? "" : " (please check I understood the date)"}, so I can remind you to check it arrived.` : ""}${r.draft && !waiting ? " I've drafted an answer for you to check." : ""}${e.known_sender ? "" : ` Careful: it came from ${e.address}, not the address you wrote to.`} Their message: ${e.body.slice(0, 1500)}`);
  });
}

/** Reads replies that have come in. If the AI is unavailable the person still sees the message, and it's tried again. */
async function readNew(user: User) {
  for (const e of all<CaseEvent>("SELECT e.* FROM case_events e JOIN cases c ON c.id=e.case_id WHERE c.user_id=? AND e.kind='reply' AND e.state='new' ORDER BY e.at", user.id)) {
    const c = get<Case>("SELECT * FROM cases WHERE id=?", e.case_id)!, sent = today(user.timezone, new Date(e.at));
    try {
      if (!e.body) throw new AiError("The message has no text.");
      const raw = await readReply(user, factsFor(user, c, e.id), { subject: e.subject, text: e.body.slice(0, 6000), date: sent, attachments: JSON.parse(e.attachments) });
      apply(user, c, e, checkReading(raw, e.body, sent, today(user.timezone)));
    } catch (err) {
      const x = err instanceof AiError ? err : new AiError("Something went wrong while reading this reply.");
      if (!(err instanceof AiError)) console.error("reading a reply failed:", err);
      const again = x.setup || (x.transient && e.attempts < 2);
      run("UPDATE case_events SET state=?, attempts=attempts+? WHERE id=?", again ? "new" : "failed", x.setup ? 0 : 1, e.id);
      log(user.id, "reply", `I couldn't work through the reply from ${c.company}. ${again ? "I'll try again on my next shift" : "Please read it yourself"}.`, { status: "error" });
      tell(user, `case:${e.id}`, `${c.company} replied`, `I couldn't work through it, so please read it yourself. Their message: ${e.body.slice(0, 1500) || "(no text)"}`);
    }
  }
}

/* ---------- Chasing ---------- */

/** Written by code from stored facts, so chasing uses no AI and can't make anything up. */
export function followUpText(user: Pick<User, "name" | "timezone">, c: Pick<Case, "kind" | "follow_ups" | "started_at">, docs: { product: string | null; serial: string | null; reference: string | null; warranty: string | null; returnBy: string | null }): string {
  const started = today(user.timezone, new Date(c.started_at)), on = formatDate(started).replace(/^\w+, /, ""), what = docs.product ? `my ${docs.product}` : "the matter below", ids = [docs.serial && `serial number ${docs.serial}`, docs.reference && `reference ${docs.reference}`].filter(Boolean).join(", ");
  const nice = (d: string) => formatDate(d).replace(/^\w+, /, "");
  const cover = c.kind === "warranty_claim" && docs.warranty && started <= docs.warranty ? `The warranty runs until ${nice(docs.warranty)}, and I wrote to you before then.` : c.kind === "return_request" && docs.returnBy && started <= docs.returnBy ? `The return window runs until ${nice(docs.returnBy)}, and I wrote to you before then.` : "";
  const open = [`I wrote to you on ${on} about ${what}${ids ? ` (${ids})` : ""} and haven't had a reply yet.`, `This is my second reminder about ${what}${ids ? ` (${ids})` : ""}. I first wrote on ${on} and still haven't had an answer.`, `I first wrote to you on ${on} about ${what}${ids ? ` (${ids})` : ""}. This is my third reminder.`][Math.min(c.follow_ups, 2)]!;
  const ask = ["Could you let me know what happens next?", "Please confirm that you've received this, and tell me when I can expect a decision.", "Please send me your decision in writing. If I don't hear from you, I'll raise this as a formal complaint."][Math.min(c.follow_ups, 2)]!;
  return ["Hello,", "", [open, cover].filter(Boolean).join(" "), "", ask, "", "Kind regards,", user.name].join("\n");
}

function chase(user: User): number {
  const day = today(user.timezone);
  let n = 0;
  for (const c of all<Case>("SELECT * FROM cases WHERE user_id=? AND simulated=0 AND status='waiting' AND next_check <= ?", user.id, day)) {
    if (openDraft(c.id)) continue;
    // The date they promised has passed. Only the person knows whether it arrived, so ask instead of chasing. The overdue reminder covers the email.
    const promised = promiseOf(c), wrote = eventsOf(c.id).filter((e) => e.kind === "sent").at(-1);
    if (promised && !(wrote && today(user.timezone, new Date(wrote.at)) > promised.due_date)) {
      set(c.id, { status: "your_turn", next_check: null });
      log(user.id, "case", `${c.company} promised this by ${formatDate(promised.due_date)}. Has it arrived?`, { status: "attention", deadlineId: promised.id });
      continue;
    }
    if (c.follow_ups >= MAX_FOLLOW_UPS) { set(c.id, { status: "your_turn", next_check: null }); log(user.id, "case", `${c.company} hasn't answered ${MAX_FOLLOW_UPS} reminders. It may be time to try another way, such as phoning them.`, { status: "attention" }); continue; }
    const docs = docsOf(user.id, c.document_ids), first = (k: Parameters<typeof known>[1]) => docs.map((d) => known(d, k)).find(Boolean) ?? null;
    const returnBy = docs.map((d) => get<Deadline>("SELECT * FROM deadlines WHERE document_id=? AND type='return_window' AND needs_confirmation=0", d.id)?.due_date).find(Boolean) ?? null;
    tx(() => {
      draft(user, c, "follow_up", followUpText(user, c, { product: first("product"), serial: first("serial_number"), reference: first("reference_number"), warranty: first("warranty_expiry"), returnBy }), c.email, answering(c.id));
      set(c.id, { status: "your_turn", next_check: null });
      tell(user, `chase:${c.id}:${c.follow_ups}:${day}`, `No reply from ${c.company} yet`, `It's been ${daysBetween(today(user.timezone, new Date(eventsOf(c.id).filter((e) => e.kind === "sent").at(-1)!.at)), day)} days since you wrote. I've drafted a reminder for you to approve.`);
    });
    n++;
  }
  return n;
}

/** The part of a shift that follows cases. Only ever drafts: sending needs the person's click. */
export async function workCases(user: User): Promise<{ replies: number; chased: number }> {
  if (user.kind === "demo") return { replies: 0, chased: 0 };
  let replies = 0, reached = true;
  try { replies = await collect(user); } catch (e) {
    reached = false;
    console.error("checking for replies:", (e as Error).message);
    log(user.id, "reply", "Couldn't check for replies. I'll try again on my next shift.", { status: "error" });
  }
  await readNew(user);
  return { replies, chased: reached ? chase(user) : 0 }; // never chase someone whose reply we may have missed
}

/* ---------- What the person can do ---------- */
export const OUTCOMES = ["refunded", "repaired", "replaced", "resolved", "declined", "gave_up"] as const;
const mine = (c: Case) => { if (c.simulated) throw new UserError("This sample case is only for looking at."); };

export function settleCase(user: User, id: string, b: { outcome: (typeof OUTCOMES)[number]; amount?: string | undefined; currency?: string | undefined }) {
  const c = mustCase(user, id); mine(c);
  const lost = b.outcome === "declined" || b.outcome === "gave_up", money = !lost && b.amount && b.currency ? { amount: String(Number(b.amount)), currency: b.currency.toUpperCase() } : { amount: null, currency: null };
  tx(() => {
    set(id, { status: lost ? "closed" : "settled", outcome: b.outcome, next_check: null, ...money });
    run("UPDATE actions SET status='cancelled', updated_at=? WHERE case_id=? AND status IN ('awaiting_approval','failed')", now(), id);
    for (const d of [c.deadline_id, c.promise_id]) if (d) run("UPDATE deadlines SET status='completed', completed_at=?, updated_at=? WHERE id=? AND status='open'", now(), now(), d);
    log(user.id, "case", `You closed the case with ${c.company}${money.amount ? `, with ${money.currency} ${money.amount} back` : ""}.`);
  });
}
export function keepWaiting(user: User, id: string) {
  const c = mustCase(user, id); mine(c);
  tx(() => {
    set(id, { status: "waiting", outcome: null, amount: null, currency: null, follow_ups: c.status === "your_turn" ? c.follow_ups : 0, next_check: nextCheck(user, c) });
    const p = promiseOf(c);
    log(user.id, "case", p && p.due_date >= today(user.timezone) ? `Waiting for ${c.company}. I'll ask you after ${formatDate(p.due_date)} whether it arrived.` : `Waiting for ${c.company}. I'll draft a reminder if they're quiet for ${FOLLOW_UP_DAYS} days.`);
  });
}
export function confirmCaseDate(user: User, id: string, date: string, promise = false) {
  const c = mustCase(user, id), which = promise ? c.promise_id : c.deadline_id; mine(c);
  if (!which || !run("UPDATE deadlines SET due_date=?, basis='confirmed', needs_confirmation=0, updated_at=? WHERE id=? AND user_id=?", date, now(), which, user.id)) throw new UserError("This case has no date to confirm.", 404);
  if (promise && c.status === "waiting") set(id, { next_check: nextCheck(user, c) });
  log(user.id, "corrected", `You confirmed the date for ${c.company}: ${formatDate(date)}.`, { deadlineId: which });
}
export async function draftForCase(user: User, id: string, say: string) {
  const c = mustCase(user, id); mine(c);
  if (openDraft(id)) throw new UserError("There's already a draft on this case. Edit or discard that one first.", 409);
  const body = await writeReply(user, factsFor(user, c), say), lastReply = eventsOf(id).filter((e) => e.kind === "reply" && e.known_sender && !/no-?_?reply/i.test(e.address)).at(-1);
  if (openDraft(id)) throw new UserError("There's already a draft on this case.", 409);
  draft(user, c, "case_reply", body.slice(0, 6000), lastReply?.address ?? c.email, answering(id));
}

export function caseView(user: User, c: Case, full = false) {
  const day = today(user.timezone), local = (at: string) => today(user.timezone, new Date(at)), ev = eventsOf(c.id), last = ev.filter((e) => e.kind === "reply").at(-1), d = c.deadline_id ? get<Deadline>("SELECT * FROM deadlines WHERE id=? AND status='open'", c.deadline_id) : undefined, p = promiseOf(c);
  return {
    id: c.id, title: c.title, company: c.company, email: c.email, status: c.status, simulated: !!c.simulated, started: local(c.started_at), day: daysBetween(local(c.started_at), c.status === "settled" || c.status === "closed" ? local(c.updated_at) : day) + 1, next_check: c.next_check, follow_ups: c.follow_ups,
    offer: c.offer_amount ? { amount: c.offer_amount, currency: c.offer_currency } : null, outcome: c.outcome, amount: c.amount, currency: c.currency, latest: last?.summary ?? null, unread: !!last && last.state !== "done", drafted: !!openDraft(c.id),
    deadline: d ? { ...d, days: daysBetween(day, d.due_date) } : null, promise: p ? { ...p, days: daysBetween(day, p.due_date) } : null,
    ...(full ? { events: ev.map((e) => ({ ...e, asks: JSON.parse(e.asks), attachments: JSON.parse(e.attachments), known_sender: !!e.known_sender })), draft: openDraft(c.id) ?? null, documents: docsOf(user.id, c.document_ids).map((x) => ({ id: x.id, title: x.title, doc_type: x.doc_type })) } : {}),
  };
}
export const casesOf = (user: User, openOnly = false) => all<Case>(`SELECT * FROM cases WHERE user_id=? ${openOnly ? `AND status IN ${OPEN}` : ""} ORDER BY status IN ('settled','closed'), status='waiting', updated_at DESC`, user.id).map((c) => caseView(user, c));
/** Only amounts the person confirmed, never what a company promised. A demo adds up its simulated cases instead, and the page labels them. */
export const wonBack = (userId: string) => all<{ currency: string; total: number }>("SELECT currency, ROUND(SUM(CAST(amount AS REAL)),2) AS total FROM cases WHERE user_id=? AND status='settled' AND amount IS NOT NULL AND simulated=(SELECT kind='demo' FROM users WHERE id=cases.user_id) GROUP BY currency ORDER BY total DESC", userId);
