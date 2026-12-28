import { useEffect, useRef, useState, type ReactNode, type MouseEvent } from "react";
import { FileText, Receipt, ShieldCheck, Zap, Umbrella, Home, Repeat, FileSpreadsheet, Paperclip, X } from "lucide-react";
import { api, changed, go } from "./api.ts";

const ICONS: Record<string, typeof FileText> = { receipt: Receipt, warranty: ShieldCheck, invoice: FileSpreadsheet, utility_bill: Zap, insurance: Umbrella, rental_agreement: Home, subscription: Repeat, other: FileText };
export const DocIcon = ({ type, size = 18 }: { type: string; size?: number }) => { const I = ICONS[type] ?? FileText; return <I size={size} aria-hidden />; };

export function Link({ to, children, className, ...rest }: { to: string; children: ReactNode; className?: string; "aria-current"?: "page" | undefined; title?: string }) {
  return <a href={to} className={className} {...rest} onClick={(e: MouseEvent) => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.button) return; e.preventDefault(); go(to); }}>{children}</a>;
}
export const DocChip = ({ id, title, type }: { id: string; title: string; type?: string }) => <Link to={`/documents/${id}`} className="chip">{type ? <DocIcon type={type} size={14} /> : <Paperclip size={14} aria-hidden />}<span>{title}</span></Link>;

let say: (m: string, bad?: boolean) => void = () => {};
export const toast = (m: string, bad = false) => say(m, bad);
export function Toasts() {
  const [list, set] = useState<{ id: number; m: string; bad: boolean }[]>([]);
  useEffect(() => { say = (m, bad = false) => { const id = Date.now() + Math.random(); set((l) => [...l.slice(-2), { id, m, bad }]); setTimeout(() => set((l) => l.filter((x) => x.id !== id)), bad ? 7000 : 4000); }; }, []);
  return <div className="toasts" role="status">{list.map((t) => <div key={t.id} className={t.bad ? "toast bad" : "toast"}>{t.m}</div>)}</div>;
}
/** Runs something, reports trouble in words, and says when it is busy. */
export function useBusy() {
  const [busy, set] = useState(false);
  const run = async (fn: () => Promise<unknown>, ok?: string) => { set(true); try { await fn(); if (ok) toast(ok); changed(); return true; } catch (e) { toast((e as Error).message, true); return false; } finally { set(false); } };
  return [busy, run] as const;
}
export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const d = ref.current!; if (!d.open) d.showModal(); }, []);
  return <dialog ref={ref} onClose={onClose} onClick={(e) => { if (e.target === ref.current) ref.current?.close(); }} aria-label={title}><div className="dialog"><header><h2>{title}</h2><button className="icon" aria-label="Close" onClick={() => ref.current?.close()}><X size={18} /></button></header>{children}</div></dialog>;
}
export const Empty = ({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) => <div className="empty"><h3>{title}</h3><p>{children}</p>{action}</div>;
export const Loading = ({ error, retry }: { error?: string | null; retry?: () => void }) => error ? <div className="empty"><h3>That didn't load</h3><p>{error}</p><button data-demo-ok className="btn" onClick={retry}>Try again</button></div> : <div className="loading" role="status" aria-label="Loading"><i /><i /><i /></div>;

export async function uploadFiles(files: File[], open = true) {
  let last: string | null = null;
  for (const f of files.slice(0, 20)) {
    const form = new FormData(); form.append("file", f);
    try { const r = await api("/documents", { form }); last = r.id; toast(r.duplicate ? `I already have "${f.name}".` : `Got "${f.name}". Reading it now.`); }
    catch (e) { toast(`${f.name}: ${(e as Error).message}`, true); }
  }
  changed();
  if (open && last) go(files.length === 1 ? `/documents/${last}` : "/documents");
}
