import { all, get, newId, now, run, tx } from "./db.ts";
import { daysBetween, formatDate } from "./dates.ts";
import { openDeadlines } from "./deadlines.ts";
import { describeDeadline } from "./insights.ts";
import { mailReady, sendMail, type Mail } from "./connectors/agentmail.ts";
import { ConnectorError } from "./connectors/gateway.ts";
import { readFile } from "./storage.ts";
import { log } from "./activity.ts";
import { reserveMail } from "./allowance.ts";
import type { Deadline, Doc, Prefs, User } from "./types.ts";

export interface Notification {
  id: string; user_id: string; deadline_id: string | null; document_id: string | null; dedupe_key: string; channel: "app" | "email";
  offset_days: number | null; subject: string; body: string; status: string; error: string | null; attempts: number;
  provider_id: string | null; created_at: string; claimed_at: string | null; sent_at: string | null; read_at: string | null;
}
const OBLIGATIONS = new Set(["bill_payment", "custom", "subscription_renewal", "insurance_renewal"]);
const MAX_ATTEMPTS = 5;

/** The tightest configured checkpoint already reached: 2 days left with [7,3,1,0] is the 3-day reminder. -1 means overdue. */
export function checkpoint(daysLeft: number, offsets: number[], isObligation: boolean): number | null {
  if (daysLeft < 0) return isObligation && daysLeft >= -14 ? -1 : null;
  const reached = offsets.filter((o) => daysLeft <= o);
  return reached.length ? Math.min(...reached) : null;
}

/** Queues reminders. The UNIQUE dedupe key makes a repeat impossible, however often or concurrently this runs. */
export function planReminders(user: User, prefs: Prefs, today: string): { queued: number; channel: string }[] {
  const offsets = JSON.parse(prefs.offsets) as number[], muted = new Set(JSON.parse(prefs.muted_types) as string[]);
  const count = { app: 0, email: 0 };
  tx(() => {
    for (const d of openDeadlines(user.id)) {
      if (muted.has(d.type)) continue;
      const left = daysBetween(today, d.due_date), at = checkpoint(left, offsets, OBLIGATIONS.has(d.type));
      if (at === null) continue;
      const channels: ("app" | "email")[] = user.kind !== "demo" && prefs.email_enabled && prefs.email ? ["app", "email"] : ["app"];
      for (const ch of channels) {
        const subject = describeDeadline(d.type, d.title, left);
        const body = `${formatDate(d.due_date)}. ${d.explanation}${d.needs_confirmation ? " I'm not certain of this date, so please check it." : ""}`;
        count[ch] += run(`INSERT INTO notifications(id,user_id,deadline_id,document_id,dedupe_key,channel,offset_days,subject,body,status,created_at,sent_at)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(dedupe_key) DO NOTHING`,
          newId(), user.id, d.id, d.document_id, `${ch}:${d.id}:${d.due_date}:${at}`, ch, at, subject, body, ch === "app" ? "sent" : "pending", now(), ch === "app" ? now() : null);
      }
    }
  });
  return (["app", "email"] as const).filter((c) => count[c]).map((channel) => ({ channel, queued: count[channel] }));
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function attachmentsFor(userId: string, ids: string[]): { list: NonNullable<Mail["attachments"]>; left: string[] } {
  const list: NonNullable<Mail["attachments"]> = [], left: string[] = [];
  let total = 0;
  for (const id of new Set(ids)) {
    const doc = get<Doc>("SELECT * FROM documents WHERE id = ? AND user_id = ?", id, userId);
    if (!doc) continue;
    if (total + doc.size > 4_000_000) { left.push(doc.original_name); continue; } // AgentMail caps a request at 6 MB, base64 included
    total += doc.size;
    list.push({ filename: doc.original_name, content_type: doc.mime, content: readFile(doc.file).toString("base64") });
  }
  return { list, left };
}

export function composeReminder(name: string, items: Pick<Notification, "subject" | "body">[], attached: number, left: string[]) {
  const subject = items.length === 1 ? items[0]!.subject : `${items[0]!.subject}, and ${items.length - 1} more`;
  const files = attached ? `I've attached the original ${attached === 1 ? "document" : "documents"} so you have everything ready.` : "";
  const skipped = left.length ? `Too large to attach: ${left.join(", ")}. You'll find ${left.length === 1 ? "it" : "them"} in your dashboard.` : "";
  const text = [`Hello ${name},`, "", items.length === 1 ? "Something in your paperwork needs a look:" : "A few things in your paperwork need a look:", "",
    ...items.flatMap((i) => [`- ${i.subject}`, `  ${i.body}`, ""]), files, skipped, "", "Your Elf"].filter((l, i, a) => l || a[i - 1]).join("\n");
  const html = `<div style="background:#faf5ea;padding:28px 16px;font-family:Helvetica,Arial,sans-serif;color:#20302a"><div style="max-width:540px;margin:auto;background:#fffdf8;border-radius:16px;padding:28px">
<p style="margin:0 0 16px">Hello ${esc(name)},</p>${items.map((i) => `<div style="border-top:1px solid #e6dec9;padding:16px 0"><strong style="font-size:17px;color:#1f4d3a">${esc(i.subject)}</strong><p style="margin:6px 0 0;line-height:1.5">${esc(i.body)}</p></div>`).join("")}
<p style="line-height:1.5">${esc([files, skipped].filter(Boolean).join(" "))}</p><p style="margin-bottom:0">Your Elf</p></div></div>`;
  return { subject, text, html };
}

/** Sends everything queued for one person as a single email. Failures stay queued for the next shift. */
export async function deliverEmail(user: User, prefs: Prefs, today: string): Promise<{ sent: number; failed: number }> {
  if (user.kind === "demo" || !prefs.email || !prefs.email_enabled) return { sent: 0, failed: 0 };
  // A process that died mid-send leaves rows claimed. For reminders to yourself, a rare repeat beats a miss.
  run("UPDATE notifications SET status = 'failed', error = 'Interrupted while sending' WHERE user_id = ? AND status = 'sending' AND claimed_at < ?", user.id, new Date(Date.now() - 10 * 60_000).toISOString());
  // Reminders for something since completed, deleted or re-dated are no longer true.
  run(`DELETE FROM notifications WHERE user_id = ? AND channel = 'email' AND status IN ('pending','failed') AND deadline_id IS NOT NULL AND NOT EXISTS
    (SELECT 1 FROM deadlines d WHERE d.id = notifications.deadline_id AND d.status = 'open' AND instr(notifications.dedupe_key, d.due_date) > 0)`, user.id);
  // After an outage, send one up-to-date reminder per deadline instead of a backlog of stale ones.
  run(`DELETE FROM notifications WHERE user_id = ? AND channel = 'email' AND status IN ('pending','failed') AND EXISTS
    (SELECT 1 FROM notifications t WHERE t.deadline_id = notifications.deadline_id AND t.channel = 'email' AND t.offset_days < notifications.offset_days)`, user.id);
  for (const n of all<Notification & { type: Deadline["type"]; title: string; due_date: string }>(`SELECT n.*, d.type, d.title, d.due_date FROM notifications n JOIN deadlines d ON d.id = n.deadline_id
    WHERE n.user_id = ? AND n.channel = 'email' AND n.status IN ('pending','failed')`, user.id))
    run("UPDATE notifications SET subject = ? WHERE id = ?", describeDeadline(n.type, n.title, daysBetween(today, n.due_date)), n.id);
  if (!get("SELECT 1 FROM notifications WHERE user_id = ? AND channel = 'email' AND status IN ('pending','failed') AND attempts < ?", user.id, MAX_ATTEMPTS)) return { sent: 0, failed: 0 };
  if (!(await mailReady())) {
    log(user.id, "notify", "Email reminders are waiting: the email connector isn't connected yet.", { status: "attention" });
    return { sent: 0, failed: 0 };
  }
  try { reserveMail(user); } catch { log(user.id, "notify", "Email reminders are waiting: today's email limit has been reached.", { status: "attention" }); return { sent: 0, failed: 0 }; }
  const claimed = all<Notification>(`UPDATE notifications SET status = 'sending', attempts = attempts + 1, claimed_at = ?
    WHERE user_id = ? AND channel = 'email' AND status IN ('pending','failed') AND attempts < ? RETURNING *`, now(), user.id, MAX_ATTEMPTS);
  if (!claimed.length) return { sent: 0, failed: 0 };
  claimed.sort((a, b) => (a.offset_days ?? 0) - (b.offset_days ?? 0));
  const finish = (sql: string, ...args: (string | null)[]) => tx(() => claimed.forEach((n) => run(`UPDATE notifications SET ${sql} WHERE id = ?`, ...args, n.id)));
  try {
    const files = prefs.attach_documents ? attachmentsFor(user.id, claimed.flatMap((n) => n.document_id ?? [])) : { list: [], left: [] };
    const id = await sendMail({ to: prefs.email, ...composeReminder(user.name, claimed, files.list.length, files.left), attachments: files.list });
    finish("status = 'sent', sent_at = ?, provider_id = ?, error = NULL", now(), id);
    for (const n of claimed) log(user.id, "notify", `Emailed you a reminder: ${n.subject}.`, { documentId: n.document_id, deadlineId: n.deadline_id });
    return { sent: claimed.length, failed: 0 };
  } catch (e) {
    const msg = e instanceof ConnectorError ? e.message : "The email could not be prepared.";
    finish("status = 'failed', error = ?", msg);
    log(user.id, "notify", `I couldn't send ${claimed.length === 1 ? "a reminder" : `${claimed.length} reminders`} by email. I'll try again on my next shift.`, { status: "error" });
    console.error("reminder email failed:", (e as Error).message);
    return { sent: 0, failed: claimed.length };
  }
}
