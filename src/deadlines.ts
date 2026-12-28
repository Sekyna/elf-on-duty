import { all, get, newId, now, run, tx } from "./db.ts";
import { addDays, addMonths, daysBetween, formatDate, isDate } from "./dates.ts";
import type { Deadline, DeadlineType, Doc, Field, FieldKey } from "./types.ts";

export type FieldMap = Partial<Record<FieldKey, Field>>;
export const fieldsOf = (docId: string): FieldMap =>
  Object.fromEntries(all<Field>("SELECT * FROM document_fields WHERE document_id = ?", docId).map((f) => [f.key, f]));

interface Wanted { type: DeadlineType; title: string; due: string; basis: "stated" | "calculated" | "confirmed"; explanation: string; unsure: boolean }

const val = (f: FieldMap, k: FieldKey) => f[k]?.value ?? null;
const date = (f: FieldMap, k: FieldKey) => { const v = val(f, k); return isDate(v) ? v : null; };
const num = (f: FieldMap, k: FieldKey) => { const v = val(f, k); const n = v === null ? NaN : Number(v); return Number.isFinite(n) && n > 0 ? n : null; };

export function linkedDocs(docId: string): (Doc & { link_kind: string; link_reason: string })[] {
  return all(`SELECT d.*, l.kind AS link_kind, l.reason AS link_reason FROM document_links l
    JOIN documents d ON d.id = CASE WHEN l.a_id = ? THEN l.b_id ELSE l.a_id END WHERE l.a_id = ? OR l.b_id = ?`, docId, docId, docId);
}

/** Works out which deadlines a document's own terms support. Returns nothing when the terms are missing: we never assume a policy. */
export function deriveDeadlines(doc: Doc, f: FieldMap, linked: { doc: Doc; fields: FieldMap }[]): Wanted[] {
  const out: Wanted[] = [];
  const subject = val(f, "product") ?? val(f, "merchant") ?? doc.title;
  const add = (type: DeadlineType, title: string, due: string, explanation: string, used: (Field | undefined)[], calculated: boolean) => {
    const fields = used.filter((x): x is Field => !!x);
    out.push({
      type, title, due, explanation,
      basis: fields.every((x) => x.status === "confirmed") ? "confirmed" : calculated ? "calculated" : "stated",
      unsure: fields.some((x) => x.status === "uncertain"),
    });
  };

  const returnBy = date(f, "return_deadline"), bought = date(f, "purchase_date"), window = num(f, "return_window_days");
  if (returnBy) add("return_window", `Return window for ${subject}`, returnBy, `The document gives ${formatDate(returnBy)} as the last day to return it.`, [f.return_deadline], false);
  else if (bought && window) add("return_window", `Return window for ${subject}`, addDays(bought, window), `Calculated: bought ${formatDate(bought)}, plus the ${window}-day return window printed on the document.`, [f.purchase_date, f.return_window_days], true);

  // When a receipt and its warranty certificate are linked, the certificate owns the warranty deadline.
  const certificateElsewhere = doc.doc_type !== "warranty" && linked.some((l) => l.doc.doc_type === "warranty" && (date(l.fields, "warranty_expiry") || num(l.fields, "warranty_months")));
  if (!certificateElsewhere) {
    const expiry = date(f, "warranty_expiry"), months = num(f, "warranty_months");
    const title = `Warranty on ${subject}`;
    if (expiry) add("warranty_expiry", title, expiry, `The document gives ${formatDate(expiry)} as the warranty expiry date.`, [f.warranty_expiry], false);
    else if (months) {
      const start = date(f, "warranty_start_date");
      const from = linked.find((l) => date(l.fields, "purchase_date"));
      if (start) add("warranty_expiry", title, addMonths(start, months), `Calculated: warranty starts ${formatDate(start)} and runs ${months} months.`, [f.warranty_start_date, f.warranty_months], true);
      else if (bought) add("warranty_expiry", title, addMonths(bought, months), `Calculated: bought ${formatDate(bought)}, with a ${months}-month warranty.`, [f.purchase_date, f.warranty_months], true);
      else if (from) {
        const d = date(from.fields, "purchase_date")!;
        add("warranty_expiry", title, addMonths(d, months), `Calculated: ${months} months from ${formatDate(d)}, the purchase date on the linked document "${from.doc.title}".`, [from.fields.purchase_date, f.warranty_months], true);
      }
    }
  }

  const due = date(f, "payment_due_date");
  if (due) add("bill_payment", `${val(f, "merchant") ?? subject} payment`, due, `The document gives ${formatDate(due)} as the payment due date.`, [f.payment_due_date], false);
  const renews = date(f, "renewal_date");
  if (renews) add(doc.doc_type === "insurance" ? "insurance_renewal" : "subscription_renewal", `${subject} renews`, renews, `The document gives ${formatDate(renews)} as the renewal date.`, [f.renewal_date], false);
  const ends = date(f, "contract_end_date");
  if (ends && ends !== renews) add("contract_expiration", `${subject} contract ends`, ends, `The document gives ${formatDate(ends)} as the end of the contract.`, [f.contract_end_date], false);
  return out;
}

export interface SyncResult { created: Deadline[]; changed: Deadline[]; removed: number }

/** Brings stored deadlines in line with the document's current fields. Completed ones only reopen if the date itself moved. */
export function syncDeadlines(doc: Doc): SyncResult {
  return tx(() => {
    const linked = linkedDocs(doc.id).map((d) => ({ doc: d as Doc, fields: fieldsOf(d.id) }));
    const wanted = deriveDeadlines(doc, fieldsOf(doc.id), linked);
    const have = all<Deadline>("SELECT * FROM deadlines WHERE document_id = ? AND type != 'custom'", doc.id);
    const res: SyncResult = { created: [], changed: [], removed: 0 };
    for (const w of wanted) {
      const cur = have.find((h) => h.type === w.type);
      if (!cur) {
        const id = newId();
        run("INSERT INTO deadlines(id,user_id,document_id,type,title,due_date,basis,explanation,needs_confirmation,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
          id, doc.user_id, doc.id, w.type, w.title, w.due, w.basis, w.explanation, w.unsure ? 1 : 0, now(), now());
        res.created.push(get<Deadline>("SELECT * FROM deadlines WHERE id = ?", id)!);
      } else {
        const moved = cur.due_date !== w.due;
        if (!moved && cur.title === w.title && cur.basis === w.basis && cur.explanation === w.explanation && !!cur.needs_confirmation === w.unsure) continue;
        run("UPDATE deadlines SET title=?, due_date=?, basis=?, explanation=?, needs_confirmation=?, updated_at=?, status = CASE WHEN ? THEN 'open' ELSE status END, completed_at = CASE WHEN ? THEN NULL ELSE completed_at END WHERE id=?",
          w.title, w.due, w.basis, w.explanation, w.unsure ? 1 : 0, now(), moved ? 1 : 0, moved ? 1 : 0, cur.id);
        if (moved) res.changed.push({ ...cur, due_date: w.due });
      }
    }
    for (const h of have) if (!wanted.some((w) => w.type === h.type)) res.removed += run("DELETE FROM deadlines WHERE id = ?", h.id);
    return res;
  });
}

/** Obligations go overdue. Entitlements (returns, warranties, contracts) simply pass. */
const LAPSES = new Set<DeadlineType>(["return_window", "warranty_expiry", "contract_expiration"]);
export type Bucket = "overdue" | "today" | "week" | "upcoming" | "completed";
export function bucketOf(d: Pick<Deadline, "type" | "status" | "due_date">, today: string): Bucket {
  if (d.status !== "open") return "completed";
  const n = daysBetween(today, d.due_date);
  if (n < 0) return LAPSES.has(d.type) ? "completed" : "overdue";
  return n === 0 ? "today" : n <= 7 ? "week" : "upcoming";
}
export const openDeadlines = (userId: string) => all<Deadline>("SELECT * FROM deadlines WHERE user_id = ? AND status = 'open' ORDER BY due_date", userId);
