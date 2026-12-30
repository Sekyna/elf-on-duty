import { createHash } from "node:crypto";
import { all, get, getMeta, newId, now, run, setMeta, tx } from "../db.ts";
import { log, setCurrentRun } from "../activity.ts";
import { daysBetween, today } from "../dates.ts";
import { openDeadlines, bucketOf, syncDeadlines } from "../deadlines.ts";
import { ingest, processDocument, queuedDocs, recoverStuck, storeInBox } from "../documents.ts";
import { workCases } from "../cases.ts";
import { refreshInsights } from "../insights.ts";
import { deliverEmail, planReminders } from "../notifications.ts";
import { writeBriefing } from "../ai/briefing.ts";
import { boxReady, downloadFromBox, listInbox } from "../connectors/box.ts";
import { ConnectorError } from "../connectors/gateway.ts";
import { UserError } from "../storage.ts";
import type { Doc, Prefs, User } from "../types.ts";

export type Trigger = "schedule" | "manual" | "upload";
export const prefsOf = (userId: string) => get<Prefs>("SELECT * FROM preferences WHERE user_id = ?", userId)!;

/** One worker per person at a time, across processes. A lock older than 12 minutes belongs to something that died. */
function lock(userId: string): boolean {
  return tx(() => {
    const key = `lock:${userId}`, at = getMeta(key);
    if (at && Date.now() - Date.parse(at) < 12 * 60_000) return false;
    setMeta(key, now());
    return true;
  });
}
const unlock = (userId: string) => run("DELETE FROM meta WHERE key = ?", `lock:${userId}`);

/** Files dropped into "Elf on Duty/Inbox" in the owner's Box are collected here, with nobody at the dashboard. */
async function collectFromBox(user: User): Promise<number> {
  if (user.kind !== "owner" || !(await boxReady())) return 0;
  let n = 0;
  try {
    const seen = new Set(all<{ id: string }>("SELECT box_file_id AS id FROM box_imports WHERE user_id = ?", user.id).map((r) => r.id));
    for (const item of (await listInbox()).filter((i) => !seen.has(i.id)).slice(0, 10)) {
      let result = "imported";
      try {
        const { doc, duplicate } = ingest(user, item.name, await downloadFromBox(item), "box");
        if (duplicate) result = "duplicate";
        else { run("UPDATE documents SET box_file_id = ?, box_state = 'stored' WHERE id = ?", item.id, doc.id); n++; }
      } catch (e) {
        const permanent = e instanceof UserError || (e instanceof ConnectorError && e.status === 413);
        if (!permanent) throw e;
        result = "skipped";
        log(user.id, "box", `Skipped "${item.name}" in your Box inbox. ${e.message}`, { status: "attention" });
      }
      run("INSERT INTO box_imports(user_id, box_file_id, name, result, created_at) VALUES (?,?,?,?,?)", user.id, item.id, item.name, result, now());
    }
  } catch (e) {
    console.error("box inbox:", (e as Error).message);
    log(user.id, "box", "Couldn't check your Box inbox. I'll try again on my next shift.", { status: "error" });
  }
  return n;
}

/** Recomputes what needs attention and queues in-app reminders. Pure code: safe to run after every change. */
export function review(user: User) {
  const prefs = prefsOf(user.id), day = today(user.timezone);
  const result = refreshInsights(user.id, day, prefs);
  for (const i of result.fresh) log(user.id, "noticed", `Noticed: ${i.title}.`, { status: "attention", documentId: i.document_id, deadlineId: i.deadline_id });
  const queued = planReminders(user, prefs, day);
  for (const q of queued) if (q.channel === "app") log(user.id, "reminder", `Prepared ${q.queued === 1 ? "a reminder" : `${q.queued} reminders`} for you.`);
  return { ...result, queued };
}

export interface CycleResult { runId: string; status: "completed" | "failed" }

/** One shift: the Elf's complete routine for one person. Every step is safe to repeat. */
export async function shift(userId: string, trigger: Trigger, sleptSeconds: number | null, nextRun: string | null): Promise<CycleResult | null> {
  const user = get<User>("SELECT * FROM users WHERE id = ?", userId);
  if (!user || !lock(userId)) return null;
  const runId = newId();
  const stats: Record<string, number> = {};
  try {
    const lost = run("UPDATE agent_runs SET status='interrupted', finished_at=? WHERE user_id=? AND status='running'", now(), userId);
    run("INSERT INTO agent_runs(id,user_id,trigger,status,slept_seconds,started_at) VALUES (?,?,?,'running',?,?)", runId, userId, trigger, sleptSeconds, now());
    setCurrentRun(runId);
    log(userId, "wake", trigger === "schedule" ? (sleptSeconds ? `Woke up for a scheduled shift after ${duration(sleptSeconds)} asleep.` : "Started a scheduled shift.") : "Started a check because you asked.", { status: "working" });
    if (lost) log(userId, "recovered", "Picked up where an interrupted shift left off.", { status: "attention" });

    // Memory and unfinished work
    recoverStuck(userId);
    stats.collected = await collectFromBox(user);
    stats.read = 0;
    for (const d of queuedDocs(userId)) if (await processDocument(user, d.id)) stats.read++;
    for (const d of all<Doc>("SELECT * FROM documents WHERE user_id=? AND status='ready' AND box_state IN ('pending','failed') LIMIT 10", userId)) await storeInBox(user, d);

    // Companies: read what came back, and chase what didn't
    const cases = await workCases(user);
    stats.replies = cases.replies;
    stats.chased = cases.chased;

    // Deadlines
    for (const d of all<Doc>("SELECT * FROM documents WHERE user_id=? AND status='ready'", userId)) syncDeadlines(d);
    const day = today(user.timezone), open = openDeadlines(userId).filter((d) => bucketOf(d, day) !== "completed");
    const buckets = open.map((d) => bucketOf(d, day));
    stats.checked = open.length;
    stats.overdue = buckets.filter((b) => b === "overdue").length;
    stats.soon = open.filter((d) => { const n = daysBetween(day, d.due_date); return n >= 0 && n <= 7; }).length;
    log(userId, "check", open.length ? `Checked ${open.length} ${open.length === 1 ? "deadline" : "deadlines"}: ${stats.overdue} overdue, ${stats.soon} within a week.` : "Checked for deadlines. Nothing to track yet.");

    // Judgement, reminders, wording
    const { active, fresh, queued } = review(user);
    stats.noticed = fresh.length;
    stats.reminders = queued.reduce((n, q) => n + q.queued, 0);
    const mail = await deliverEmail(user, prefsOf(userId), day);
    stats.emailed = mail.sent;
    const docs = get<{ n: number }>("SELECT COUNT(*) AS n FROM documents WHERE user_id=?", userId)!.n;
    const hash = createHash("sha256").update(JSON.stringify([docs > 0, active.map((i) => [i.dedupe_key, i.title])])).digest("hex");
    if (hash !== user.briefing_hash) run("UPDATE users SET briefing=?, briefing_hash=?, briefing_at=? WHERE id=?", await writeBriefing(user, active, docs), hash, now(), userId);

    log(userId, "done", active.length ? `Finished. ${active.length} ${active.length === 1 ? "thing needs" : "things need"} your attention.` : "Finished. Nothing needs you right now.");
    run("UPDATE agent_runs SET status='completed', finished_at=?, next_run_at=?, stats=? WHERE id=?", now(), nextRun, JSON.stringify(stats), runId);
    return { runId, status: "completed" };
  } catch (e) {
    console.error("shift failed:", e);
    run("UPDATE agent_runs SET status='failed', finished_at=?, stats=?, error=? WHERE id=?", now(), JSON.stringify(stats), (e as Error).message.slice(0, 300), runId);
    log(userId, "done", "This check stopped early because of a problem. I'll pick it up on my next shift.", { status: "error" });
    return { runId, status: "failed" };
  } finally {
    setCurrentRun("");
    unlock(userId);
  }
}

export function duration(s: number): string {
  if (s < 90) return `${Math.round(s)} seconds`;
  if (s < 5400) return `${Math.round(s / 60)} minutes`;
  const h = Math.round(s / 3600);
  return h < 48 ? `${h} hours` : `${Math.round(h / 24)} days`;
}
