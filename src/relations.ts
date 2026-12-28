import { all, get, newId, now, run } from "./db.ts";
import { addDays, addMonths, daysBetween, isDate } from "./dates.ts";
import { fieldsOf, type FieldMap } from "./deadlines.ts";
import type { Doc } from "./types.ts";

const norm = (s: string | null | undefined) => (s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "");
const STOP = new Set(["the", "and", "with", "for", "inch", "new", "plan", "service", "warranty", "receipt", "limited", "black", "white", "silver", "grey", "gray"]);
const words = (s: string | null | undefined) => new Set((s ?? "").toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1 && !STOP.has(w)));

export interface Match { kind: "same_product" | "same_account"; reason: string }

/** Explains why two documents belong together, using only facts printed on both. Returns null when the evidence is thin. */
export function relate(a: { doc: Doc; f: FieldMap }, b: { doc: Doc; f: FieldMap }): Match | null {
  const v = (x: FieldMap, k: keyof FieldMap) => x[k]?.value ?? null;
  const serial = norm(v(a.f, "serial_number"));
  if (serial.length >= 5 && serial === norm(v(b.f, "serial_number"))) return { kind: "same_product", reason: `Both show serial number ${v(a.f, "serial_number")}.` };

  const sameIssuer = norm(v(a.f, "merchant")).length > 2 && norm(v(a.f, "merchant")) === norm(v(b.f, "merchant"));
  const recurring = new Set(["utility_bill", "subscription", "insurance", "rental_agreement"]);
  if (recurring.has(a.doc.doc_type) && a.doc.doc_type === b.doc.doc_type) return sameIssuer ? { kind: "same_account", reason: `Both are from ${v(a.f, "merchant")}.` } : null;

  // Different serial numbers mean different items, however similar the names are.
  if (serial.length >= 5 && norm(v(b.f, "serial_number")).length >= 5) return null;
  const goods = new Set(["receipt", "invoice", "warranty"]);
  if (!goods.has(a.doc.doc_type) || !goods.has(b.doc.doc_type) || a.doc.doc_type === b.doc.doc_type) return null;

  const ref = norm(v(a.f, "reference_number"));
  const sameRef = ref.length >= 5 && ref === norm(v(b.f, "reference_number"));
  const wa = words(v(a.f, "product")), wb = words(v(b.f, "product"));
  const shared = [...wa].filter((w) => wb.has(w)).length;
  const overlap = Math.min(wa.size, wb.size) ? shared / Math.min(wa.size, wb.size) : 0;
  if (sameRef && (sameIssuer || overlap >= 0.5)) return { kind: "same_product", reason: `Both carry reference ${v(a.f, "reference_number")}.` };
  const pa = v(a.f, "purchase_date"), pb = v(b.f, "purchase_date");
  const dateClash = isDate(pa) && isDate(pb) && Math.abs(daysBetween(pa, pb)) > 3;
  if (!dateClash && shared >= 2 && overlap >= 0.66) return { kind: "same_product", reason: `Both describe the ${v(a.f, "product")}.` };
  return null;
}

export interface NewLink { other: Doc; kind: string; reason: string }

export function linkDocument(doc: Doc): NewLink[] {
  const me = { doc, f: fieldsOf(doc.id) };
  const fresh: NewLink[] = [];
  for (const other of all<Doc>("SELECT * FROM documents WHERE user_id = ? AND id != ? AND status = 'ready'", doc.user_id, doc.id)) {
    const [a, b] = [doc.id, other.id].sort() as [string, string];
    const existing = get<{ id: string }>("SELECT id FROM document_links WHERE a_id = ? AND b_id = ?", a, b);
    const m = relate(me, { doc: other, f: fieldsOf(other.id) });
    if (m && !existing) {
      run("INSERT INTO document_links(id,user_id,a_id,b_id,kind,reason,method,created_at) VALUES (?,?,?,?,?,?,'rule',?)", newId(), doc.user_id, a, b, m.kind, m.reason, now());
      fresh.push({ other, ...m });
    } else if (!m && existing) run("DELETE FROM document_links WHERE id = ?", existing.id);
  }
  return fresh;
}

export interface Pattern { merchant: string; count: number; lastDoc: Doc; expected: string; typical: string | null }

/** Finds bills that arrive monthly: at least two from one issuer, every gap between 25 and 36 days. */
export function recurringBills(userId: string): Pattern[] {
  const groups = new Map<string, { doc: Doc; due: string; f: FieldMap }[]>();
  for (const doc of all<Doc>("SELECT * FROM documents WHERE user_id = ? AND status = 'ready' AND doc_type IN ('utility_bill','invoice','subscription')", userId)) {
    const f = fieldsOf(doc.id), due = f.payment_due_date?.value, k = norm(f.merchant?.value);
    if (!k || !isDate(due) || f.payment_due_date?.status === "uncertain") continue;
    groups.set(k, [...(groups.get(k) ?? []), { doc, due, f }]);
  }
  const out: Pattern[] = [];
  for (const g of groups.values()) {
    g.sort((x, y) => x.due.localeCompare(y.due));
    if (g.length < 2) continue;
    const gaps = g.slice(1).map((x, i) => daysBetween(g[i]!.due, x.due));
    if (!gaps.every((n) => n >= 25 && n <= 36)) continue;
    const last = g.at(-1)!;
    const amounts = g.map((x) => Number(x.f.amount?.value)).filter(Number.isFinite);
    const avg = amounts.length ? amounts.reduce((s, n) => s + n, 0) / amounts.length : null;
    out.push({ merchant: last.f.merchant!.value!, count: g.length, lastDoc: last.doc, expected: addMonths(last.due, 1), typical: avg === null ? null : `${last.f.currency?.value ?? ""} ${avg.toFixed(2)}`.trim() });
  }
  return out;
}
export const overdueArrival = (p: Pattern, today: string) => daysBetween(addDays(p.expected, -5), today) >= 0 && daysBetween(p.expected, today) <= 20;
