import { useState, type FormEvent } from "react";
import { Mail, Paperclip } from "lucide-react";
import { api, useApi } from "../api.ts";
import { useBusy } from "../ui.tsx";

const STATE: Record<string, string> = { sending: "Sending", sent: "Sent", cancelled: "Discarded", done_manually: "You sent this yourself", unknown: "Not sure if it was sent" };
export function DraftCard({ action, onChange, demo }: { action: any; onChange?: (a: any) => void; demo?: boolean }) {
  const [a, setA] = useState(action), [edit, setEdit] = useState(false), [f, setF] = useState({ to_email: action.to_email ?? "", subject: action.subject, body: action.body, document_ids: JSON.parse(action.document_ids) as string[] }), [busy, run] = useBusy();
  const set = (n: any) => { setA(n); setF({ to_email: n.to_email ?? "", subject: n.subject, body: n.body, document_ids: JSON.parse(n.document_ids) }); onChange?.(n); };
  const open = ["awaiting_approval", "failed"].includes(a.status), files = JSON.parse(a.document_ids).length, gap = /\[[^\]]+\]/.exec(a.body)?.[0];
  return <article className="draft" data-state={a.status}><header><Mail size={18} aria-hidden /><strong>{open ? "Draft, not sent" : STATE[a.status]}</strong></header>
    {edit ? <form onSubmit={async (e: FormEvent) => { e.preventDefault(); if (await run(async () => set(await api(`/actions/${a.id}`, { method: "PATCH", body: f })), "Draft saved.")) setEdit(false); }}><label>To<input type="email" value={f.to_email} onChange={(e) => setF({ ...f, to_email: e.target.value })} /></label><label>Subject<input required readOnly={!!a.reply_to_id} title={a.reply_to_id ? "Replies keep the original subject" : undefined} value={f.subject} onChange={(e) => setF({ ...f, subject: e.target.value })} /></label><label>Message<textarea required rows={11} value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} /></label><Attach ids={f.document_ids} set={(document_ids) => setF({ ...f, document_ids })} /><div className="row"><button className="btn primary" disabled={busy}>Save draft</button><button type="button" className="btn ghost" onClick={() => setEdit(false)}>Cancel</button></div></form>
      : <><p className="to">To {a.to_email ?? <em>no address found, please add one</em>}</p><h3>{a.subject}</h3><pre>{a.body}</pre>{files > 0 && <p className="to"><Paperclip size={14} aria-hidden /> {files} {files === 1 ? "document" : "documents"} attached</p>}</>}
    {a.error && <p className="notice">{a.error}</p>}{open && !edit && gap && <p className="notice">Fill in {gap} before this can go out.</p>}
    {open && !edit && <div className="row"><button data-demo-block className="btn primary" disabled={busy || (!demo && (!a.to_email || !!gap))} onClick={() => run(async () => set(await api(`/actions/${a.id}/approve`, { body: { updated_at: a.updated_at } })))}>Approve and send</button><button className="btn" onClick={() => setEdit(true)}>Edit</button><a data-demo-block className="btn ghost" href={`mailto:${encodeURIComponent(a.to_email ?? "")}?subject=${encodeURIComponent(a.subject)}&body=${encodeURIComponent(a.body)}`}>Open in my email</a><button className="btn ghost" disabled={busy} onClick={() => run(async () => set(await api(`/actions/${a.id}/close`, { body: { as: "cancelled" } })), "Draft discarded.")}>Discard</button></div>}
    {a.status === "unknown" && <div className="row"><button className="btn" disabled={busy} onClick={() => run(async () => set(await api(`/actions/${a.id}/close`, { body: { as: "done_manually" } })))}>It was sent</button></div>}
  </article>;
}
function Attach({ ids, set }: { ids: string[]; set: (ids: string[]) => void }) {
  const { data } = useApi("/documents");
  if (!data?.documents.length) return null;
  return <fieldset><legend>Attach from your documents</legend><div className="picks">{data.documents.map((d: any) => <label key={d.id} className="check"><input type="checkbox" checked={ids.includes(d.id)} disabled={!ids.includes(d.id) && ids.length >= 8} onChange={(e) => set(e.target.checked ? [...ids, d.id] : ids.filter((x) => x !== d.id))} />{d.title}</label>)}</div></fieldset>;
}
