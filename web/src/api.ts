import { useCallback, useEffect, useRef, useState } from "react";

export class ApiError extends Error { status: number; constructor(m: string, s: number) { super(m); this.status = s; } }
/** Shows the "Demo only" pop-up. */
export const demoOnly = () => window.dispatchEvent(new Event("elf:demo-only"));
export async function api<T = any>(path: string, opts: { method?: string; body?: unknown; form?: FormData } = {}): Promise<T> {
  let r: Response;
  try {
    r = await fetch(`/api${path}`, { method: opts.method ?? (opts.body || opts.form ? "POST" : "GET"), headers: opts.body ? { "content-type": "application/json" } : undefined, body: opts.form ?? (opts.body ? JSON.stringify(opts.body) : undefined) });
  } catch { throw new ApiError("I can't reach your Elf. Check your connection and try again.", 0); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { if (j.demoOnly) demoOnly(); if (r.status === 401 && path !== "/login" && path !== "/signin" && path !== "/signup" && path !== "/me") window.dispatchEvent(new Event("elf:signedout")); throw new ApiError(j.error ?? "Something went wrong.", r.status); }
  return j as T;
}

/** Loads a resource and reloads it whenever the Elf does something. */
export function useApi<T = any>(path: string | null) {
  const [data, setData] = useState<T | null>(null), [error, setError] = useState<string | null>(null), latest = useRef(0);
  const reload = useCallback(async () => {
    if (!path) return;
    const n = ++latest.current;
    try { const d = await api<T>(path); if (n === latest.current) { setData(d); setError(null); } }
    catch (e) { if (n === latest.current) setError((e as Error).message); }
  }, [path]);
  useEffect(() => { void reload(); window.addEventListener("elf:change", reload); return () => window.removeEventListener("elf:change", reload); }, [reload]);
  return { data, error, reload };
}
export const changed = () => window.dispatchEvent(new Event("elf:change"));

/** An open stream keeps the Sprite awake, so it only lives while someone is looking. */
export function useLive() {
  useEffect(() => {
    let es: EventSource | null = null, idle: ReturnType<typeof setTimeout>;
    const stop = () => { es?.close(); es = null; };
    const start = () => { if (es || document.hidden) return; es = new EventSource("/api/stream"); es.addEventListener("change", changed); };
    const active = () => { clearTimeout(idle); idle = setTimeout(stop, 5 * 60_000); start(); };
    const vis = () => { if (document.hidden) stop(); else { changed(); active(); } };
    active();
    document.addEventListener("visibilitychange", vis);
    const evs = ["pointerdown", "keydown", "scroll"] as const;
    evs.forEach((e) => window.addEventListener(e, active, { passive: true }));
    return () => { stop(); clearTimeout(idle); document.removeEventListener("visibilitychange", vis); evs.forEach((e) => window.removeEventListener(e, active)); };
  }, []);
}

const listeners = new Set<() => void>();
export function go(to: string) { history.pushState(null, "", to); listeners.forEach((l) => l()); window.scrollTo(0, 0); }
export function usePath() {
  const [p, set] = useState(location.pathname);
  useEffect(() => { const l = () => set(location.pathname); listeners.add(l); window.addEventListener("popstate", l); return () => { listeners.delete(l); window.removeEventListener("popstate", l); }; }, []);
  return p;
}

export const DOC_LABEL: Record<string, string> = { receipt: "Receipts", warranty: "Warranties", invoice: "Invoices", utility_bill: "Bills", insurance: "Insurance", rental_agreement: "Agreements", subscription: "Subscriptions", other: "Other" };
export const DOC_ONE: Record<string, string> = { receipt: "Receipt", warranty: "Warranty", invoice: "Invoice", utility_bill: "Bill", insurance: "Insurance", rental_agreement: "Agreement", subscription: "Subscription", other: "Document" };
export const DEADLINE_LABEL: Record<string, string> = { return_window: "Return window", warranty_expiry: "Warranty expiry", bill_payment: "Bill payment", subscription_renewal: "Subscription renewal", insurance_renewal: "Insurance renewal", contract_expiration: "Contract end", custom: "Reminder" };
export const FIELD: Record<string, string> = { merchant: "Merchant or issuer", product: "Product or service", purchase_date: "Purchase date", amount: "Amount", currency: "Currency", payment_due_date: "Payment due", return_deadline: "Return deadline", return_window_days: "Return window (days)", warranty_start_date: "Warranty starts", warranty_months: "Warranty length (months)", warranty_expiry: "Warranty expires", renewal_date: "Renews on", contract_end_date: "Contract ends", serial_number: "Serial number", reference_number: "Reference number", spend_category: "Spending category", contact_email: "Contact email", contact_phone: "Contact phone", contact_website: "Contact website", terms: "Important terms" };
export const isDateField = (k: string) => /_date$|_deadline$|_expiry$/.test(k);

const D = (s: string, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-GB", o).format(new Date(s));
export const day = (s: string) => D(`${s}T00:00:00Z`, { timeZone: "UTC", weekday: "short", day: "numeric", month: "short", year: "numeric" });
export const clock = (s: string) => D(s, { hour: "2-digit", minute: "2-digit" });
export const stamp = (s: string) => D(s, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
export const dayHeading = (s: string) => { const d = new Date(s), t = new Date(), y = new Date(t.getTime() - 864e5); return d.toDateString() === t.toDateString() ? "Today" : d.toDateString() === y.toDateString() ? "Yesterday" : D(s, { weekday: "long", day: "numeric", month: "long" }); };
export function ago(s: string) { const m = Math.round((Date.now() - Date.parse(s)) / 60000); return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`; }
export const inDays = (n: number) => (n === 0 ? "Today" : n === 1 ? "Tomorrow" : n === -1 ? "Yesterday" : n > 0 ? `In ${n} days` : `${-n} days ago`);
export const money = (a: string | null, c: string | null) => { if (!a) return null; try { return c ? new Intl.NumberFormat("en-GB", { style: "currency", currency: c }).format(Number(a)) : a; } catch { return `${c} ${a}`; } };
export const lasted = (s: number) => (s < 90 ? `${s} seconds` : s < 5400 ? `${Math.round(s / 60)} minutes` : `${Math.round(s / 3600)} hours`);
