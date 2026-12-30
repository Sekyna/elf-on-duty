import { all, get, newId, now, run, tx } from "./db.ts";
import { daysBetween, formatDate, relativeDays } from "./dates.ts";
import { fieldsOf, openDeadlines } from "./deadlines.ts";
import { overdueArrival, recurringBills } from "./relations.ts";
import { FIELD_LABELS, DATE_KEYS, type DeadlineType, type Doc, type FieldKey, type Prefs } from "./types.ts";

export interface Insight {
  id: string; user_id: string; dedupe_key: string; kind: string; severity: number; title: string; body: string;
  next_step: string | null; document_id: string | null; deadline_id: string | null; state: string; first_seen: string; last_seen: string;
}
type Found = Pick<Insight, "dedupe_key" | "kind" | "severity" | "title" | "body" | "next_step" | "document_id" | "deadline_id">;

/** How early each kind of deadline is worth mentioning, in days. */
export const LEAD: Record<DeadlineType, number> = { return_window: 7, warranty_expiry: 30, bill_payment: 7, subscription_renewal: 14, insurance_renewal: 30, contract_expiration: 45, custom: 7 };

const strip = (t: string) => t.replace(/^(Return window for|Warranty on) /, "").replace(/ (payment|renews|contract ends)$/, "");
const NEXT: Record<DeadlineType, string> = {
  return_window: "Decide whether you're keeping it. I can draft the return request.",
  warranty_expiry: "Check it for faults while repairs are still covered. I can draft a claim.",
  bill_payment: "Pay it with your provider, then mark it done here.",
  subscription_renewal: "Decide whether to keep it before it renews.",
  insurance_renewal: "Compare quotes before it renews.",
  contract_expiration: "Check the notice period in the agreement.",
  custom: "Mark it done when it's taken care of.",
};

export function describeDeadline(type: DeadlineType, title: string, days: number): string {
  const s = strip(title), when = relativeDays(days);
  switch (type) {
    case "return_window": return `The return window for your ${s} closes ${when}`;
    case "warranty_expiry": return `The warranty on your ${s} expires ${when}`;
    case "bill_payment": return days < 0 ? `Your ${s} bill was due ${when}` : `Your ${s} bill is due ${when}`;
    case "subscription_renewal": return `Your ${s} subscription renews ${when}`;
    case "insurance_renewal": return `Your ${s} insurance renews ${when}`;
    case "contract_expiration": return `Your ${s} contract ends ${when}`;
    default: return days < 0 ? `${title} was due ${when}` : `${title} is due ${when}`;
  }
}

export function findInsights(userId: string, today: string, prefs: Prefs): Found[] {
  const out: Found[] = [];
  const soon: string[] = [];
  for (const d of openDeadlines(userId)) {
    const n = daysBetween(today, d.due_date);
    const lapsed = n < 0 && ["return_window", "warranty_expiry", "contract_expiration"].includes(d.type);
    if (lapsed || n > LEAD[d.type]) continue;
    const doubt = d.needs_confirmation ? " I'm not certain of this date, so please confirm it." : "";
    out.push({
      dedupe_key: `deadline:${d.id}:${d.due_date}`, kind: n < 0 ? "overdue" : "deadline", severity: n < 0 ? 3 : n <= 3 ? 3 : n <= 7 ? 2 : 1,
      title: describeDeadline(d.type, d.title, n), body: `${d.explanation}${doubt}`, next_step: NEXT[d.type], document_id: d.document_id, deadline_id: d.id,
    });
    if (n >= 0 && n <= 7) soon.push(d.id);
  }

  for (const doc of all<Doc>("SELECT * FROM documents WHERE user_id = ? AND status IN ('ready','failed')", userId)) {
    if (doc.status === "failed") {
      out.push({ dedupe_key: `failed:${doc.id}`, kind: "failed", severity: 2, title: `I couldn't read "${doc.title}"`, body: doc.error ?? "Something went wrong while reading it.", next_step: "Try again, or upload a clearer copy.", document_id: doc.id, deadline_id: null });
      continue;
    }
    const f = fieldsOf(doc.id);
    const unsure = Object.values(f).filter((x) => x.status === "uncertain");
    const dates = unsure.filter((x) => (DATE_KEYS as readonly string[]).includes(x.key));
    if (unsure.length) {
      const labels = (dates.length ? dates : unsure).map((x) => FIELD_LABELS[x.key]);
      const note = (dates[0] ?? unsure[0])!.note;
      out.push({ dedupe_key: `uncertain:${doc.id}:${unsure.map((x) => x.key).sort().join(",")}`, kind: "uncertain", severity: dates.length ? 2 : 1,
        title: `I couldn't confidently identify the ${labels.slice(0, 2).join(" and ")} on "${doc.title}"`, body: note ?? "I'd rather ask than guess.", next_step: "Check the original and confirm the right value.", document_id: doc.id, deadline_id: null });
    }
    const need: FieldKey[] = doc.doc_type === "receipt" ? ["purchase_date"] : doc.doc_type === "utility_bill" ? ["payment_due_date"] : [];
    let missing = need.find((k) => !f[k]);
    if (doc.doc_type === "warranty" && !f.warranty_expiry && !get("SELECT 1 FROM deadlines WHERE document_id = ? AND type = 'warranty_expiry'", doc.id)) missing = "warranty_expiry";
    if (missing) out.push({ dedupe_key: `missing:${doc.id}:${missing}`, kind: "missing", severity: 1, title: `"${doc.title}" is missing its ${FIELD_LABELS[missing]}`,
      body: missing === "warranty_expiry" ? "It doesn't say when cover ends, and I haven't found a receipt that would let me work it out." : "I couldn't find it on the document, so I can't track the date that matters.", next_step: "Add the date if you know it, or upload the matching document.", document_id: doc.id, deadline_id: null });
  }

  for (const p of recurringBills(userId)) if (overdueArrival(p, today))
    out.push({ dedupe_key: `recurring:${p.merchant}:${p.expected}`, kind: "pattern", severity: 1, title: `Your next ${p.merchant} bill should be due around ${formatDate(p.expected)}`,
      body: `I've seen ${p.count} monthly bills from them${p.typical ? `, averaging ${p.typical}` : ""}. The next one isn't in your paperwork yet.`, next_step: "Upload it when it arrives and I'll track the due date.", document_id: p.lastDoc.id, deadline_id: null });

  for (const c of all<{ id: string; company: string; title: string; follow_ups: number; deadline_id: string | null; latest: string | null; event: string | null; drafted: number }>(`SELECT c.id, c.company, c.title, c.follow_ups, c.deadline_id,
      (SELECT id FROM case_events WHERE case_id=c.id ORDER BY at DESC LIMIT 1) AS event, (SELECT summary FROM case_events WHERE case_id=c.id AND kind='reply' ORDER BY at DESC LIMIT 1) AS latest,
      EXISTS (SELECT 1 FROM actions WHERE case_id=c.id AND status='awaiting_approval') AS drafted FROM cases c WHERE c.user_id=? AND c.status='your_turn' AND c.simulated=0`, userId))
    out.push({ dedupe_key: `case:${c.id}:${c.event}`, kind: "case", severity: 3, title: `Your turn: ${c.title}`, body: c.latest ?? `No answer from ${c.company} yet.`, next_step: c.drafted ? "I've drafted an email for you to check." : "Open the case to decide what to do next.", document_id: null, deadline_id: null });

  const kind = get<{ kind: string }>("SELECT kind FROM users WHERE id = ?", userId)?.kind;
  if (kind !== "demo" && soon.length && !(prefs.email_enabled && prefs.email))
    out.push({ dedupe_key: "reminders-off", kind: "setup", severity: 1, title: "Email reminders aren't set up", body: `${soon.length === 1 ? "A deadline is" : `${soon.length} deadlines are`} coming up within a week, and I can only tell you here.`, next_step: kind === "member" ? "Confirm your email address, and turn reminders on in Settings." : "Add your email in Settings.", document_id: null, deadline_id: null });
  return out;
}

/** Stores what was found. Returns only the ones that are new, so the activity feed never repeats itself. */
export function refreshInsights(userId: string, today: string, prefs: Prefs): { fresh: Insight[]; active: Insight[] } {
  return tx(() => {
    const at = now(), found = findInsights(userId, today, prefs), fresh: string[] = [];
    for (const i of found) {
      const cur = get<Insight>("SELECT * FROM insights WHERE user_id = ? AND dedupe_key = ?", userId, i.dedupe_key);
      if (!cur) {
        const id = newId();
        run("INSERT INTO insights(id,user_id,dedupe_key,kind,severity,title,body,next_step,document_id,deadline_id,first_seen,last_seen) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
          id, userId, i.dedupe_key, i.kind, i.severity, i.title, i.body, i.next_step, i.document_id, i.deadline_id, at, at);
        fresh.push(id);
      } else run("UPDATE insights SET kind=?, severity=?, title=?, body=?, next_step=?, last_seen=?, state = CASE WHEN state = 'resolved' THEN 'active' ELSE state END WHERE id=?", i.kind, i.severity, i.title, i.body, i.next_step, at, cur.id);
    }
    const keys = new Set(found.map((i) => i.dedupe_key));
    for (const c of all<Insight>("SELECT * FROM insights WHERE user_id = ? AND state = 'active'", userId)) if (!keys.has(c.dedupe_key)) run("UPDATE insights SET state = 'resolved' WHERE id = ?", c.id);
    const active = all<Insight>("SELECT i.* FROM insights i LEFT JOIN deadlines x ON x.id = i.deadline_id WHERE i.user_id = ? AND i.state = 'active' ORDER BY i.severity DESC, x.due_date IS NULL, x.due_date, i.first_seen DESC", userId);
    return { active, fresh: active.filter((i) => fresh.includes(i.id)) };
  });
}
