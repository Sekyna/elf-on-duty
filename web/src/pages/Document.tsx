import { useState, type FormEvent } from "react";
import { ArrowLeft, Check, Download, Pencil, Plus, Trash2 } from "lucide-react";
import { api, day, DOC_LABEL, DOC_ONE, FIELD, go, inDays, isDateField, money, stamp, useApi } from "../api.ts";
import { Dialog, DocChip, DocIcon, Link, Loading, useBusy } from "../ui.tsx";
import { Elf } from "../Elf.tsx";
import { Basis } from "./Deadlines.tsx";

const ORDER = Object.keys(FIELD);
const show = (f: any, all: any[]) => (f.value === null ? "Not known" : isDateField(f.key) ? day(f.value) : f.key === "amount" ? money(f.value, all.find((x) => x.key === "currency")?.value ?? null) : f.value);

export function DocumentPage({ id }: { id: string }) {
  const { data: d, error, reload } = useApi(`/documents/${id}`), [busy, run] = useBusy(), [del, setDel] = useState(false), [adding, setAdding] = useState("");
  if (!d) return <Loading error={error} retry={reload} />;
  const reading = d.status === "processing" || (d.status === "queued" && !d.error);
  const fields = [...d.fields].sort((a: any, b: any) => ORDER.indexOf(a.key) - ORDER.indexOf(b.key)), unsure = fields.filter((f: any) => f.status === "uncertain").length;
  return <>
    <Link to="/documents" className="back"><ArrowLeft size={16} aria-hidden />Documents</Link>
    <header className="page doc-head"><span className="doc-icon" data-type={d.doc_type}><DocIcon type={d.doc_type} size={22} /></span><div><h1>{d.title}</h1><p>{d.summary ?? d.original_name}</p></div></header>
    <div className="doc-grid">
      <div className="preview">{d.mime === "application/pdf" ? <iframe title={`Original: ${d.title}`} src={`/api/documents/${id}/file#toolbar=0&navpanes=0&view=FitH`} /> : <img src={`/api/documents/${id}/file`} alt={`Original: ${d.title}`} />}
        <div className="row"><a className="btn" href={`/api/documents/${id}/file`} target="_blank" rel="noreferrer">Open original</a><a className="btn ghost" href={`/api/documents/${id}/file?download=1`}><Download size={16} aria-hidden />Download</a></div></div>
      <div className="details">
        {reading ? <div className="reading"><Elf mood="working" size={104} /><h2>Reading it now</h2><p>This usually takes under a minute. You can close the page and I'll carry on.</p></div>
          : d.status !== "ready" ? <div className="reading"><Elf mood="attention" size={104} /><h2>{d.status === "queued" ? "Waiting to be read" : "I couldn't read this one"}</h2><p>{d.error}{d.status === "queued" && " Your file is safe, and I'll try again on my next shift."}</p><button className="btn primary" disabled={busy} onClick={() => run(() => api(`/documents/${id}/retry`, { method: "POST" }))}>Try again now</button></div>
          : <>
            {!!d.read_by_backup && <p className="notice">My usual AI wasn't available, so a backup AI read this one. It can miss a date, so please check the return window and other dates against the original.</p>}
            {unsure > 0 && <p className="notice">I'm not sure about {unsure === 1 ? "one detail" : `${unsure} details`} here. Please compare with the original and confirm.</p>}
            {d.deadlines.length > 0 && <section><h2>Dates I'm watching</h2><ul className="plain">{d.deadlines.map((x: any) => <li key={x.id} className="watch"><div><strong>{x.title}</strong><Basis d={x} /><p>{x.explanation}</p></div><div className="when"><b>{x.status === "completed" ? "Done" : x.bucket === "completed" ? "Passed" : inDays(x.days)}</b><small>{day(x.due_date)}</small></div></li>)}</ul></section>}
            <section><h2>What I found</h2><dl className="fields">{fields.map((f: any) => <FieldRow key={f.key + f.updated_at} f={f} all={fields} doc={id} />)}{adding && <FieldRow key={`new-${adding}`} f={{ key: adding, value: null, status: "ok", source: "user" }} all={fields} doc={id} fresh onClose={() => setAdding("")} />}</dl>
              <label className="add"><Plus size={16} aria-hidden /><select aria-label="Add a detail" value="" onChange={(e) => setAdding(e.target.value)}><option value="">Add a detail</option>{ORDER.filter((k) => !fields.some((f: any) => f.key === k)).map((k) => <option key={k} value={k}>{FIELD[k]}</option>)}</select></label></section>
            {d.related.length > 0 && <section><h2>Belongs with</h2><ul className="plain">{d.related.map((r: any) => <li key={r.id} className="related"><DocChip id={r.id} title={r.title} type={r.doc_type} /><p>{r.reason}</p></li>)}</ul></section>}
            {d.reminders.length > 0 && <section><h2>Reminders</h2><ul className="plain">{d.reminders.map((r: any) => <li key={r.id} className="line static"><span>{r.subject}</span><small>{r.channel === "email" ? ({ sent: "Emailed", failed: "Email failed", pending: "Email waiting", sending: "Sending" } as any)[r.status] : "Shown in app"}, {stamp(r.sent_at ?? r.created_at)}</small></li>)}</ul></section>}
            {d.history.length > 0 && <details><summary>Your corrections ({d.history.length})</summary><ul className="plain">{d.history.map((h: any, i: number) => <li key={i} className="line static"><span>{FIELD[h.key]}: {h.old_value ?? "empty"} to {h.new_value ?? "empty"}</span><small>{stamp(h.at)}</small></li>)}</ul></details>}
          </>}
        <footer className="doc-foot">{d.status === "ready" && <label>Filed under <select value={d.doc_type} onChange={(e) => run(() => api(`/documents/${id}`, { method: "PATCH", body: { doc_type: e.target.value } }))}>{Object.keys(DOC_LABEL).map((k) => <option key={k} value={k}>{DOC_ONE[k]}</option>)}</select></label>}
          {d.box_state === "stored" && <span className="tag">Filed in Box</span>}{["demo", "sample"].includes(d.source) && <span className="tag outline" title="In a real workspace, your Elf files the original in Box">Filing in Box: demo only</span>}{d.box_state === "failed" && <span className="tag warn" title={d.box_error}>Box copy waiting to retry</span>}
          <button className="btn danger" onClick={() => setDel(true)}><Trash2 size={16} aria-hidden />Delete</button></footer>
      </div>
    </div>
    {del && <Dialog title="Delete this document?" onClose={() => setDel(false)}><p>"{d.title}", its details and its reminders will be removed for good.{d.box_state === "stored" && " The copy in your Box stays there; delete it in Box if you want it gone too."}</p><div className="row end"><button className="btn ghost" onClick={() => setDel(false)}>Keep it</button><button className="btn danger solid" disabled={busy} onClick={async () => { if (await run(() => api(`/documents/${id}`, { method: "DELETE" }), "Deleted.")) go("/documents"); }}>Delete document</button></div></Dialog>}
  </>;
}

function FieldRow({ f, all, doc, fresh, onClose }: { f: any; all: any[]; doc: string; fresh?: boolean; onClose?: () => void }) {
  const [edit, setEdit] = useState(!!fresh), [v, setV] = useState(f.value ?? ""), [busy, run] = useBusy();
  const save = async (value: string | null) => { if (await run(() => api(`/documents/${doc}/fields`, { method: "PATCH", body: { key: f.key, value } }), "Saved.")) { setEdit(false); onClose?.(); } };
  const label = FIELD[f.key];
  return <div className="field" data-status={f.status}><dt>{label}</dt><dd>
    {edit ? <form onSubmit={(e: FormEvent) => { e.preventDefault(); void save(v); }}>{f.key === "terms" ? <textarea aria-label={label} rows={3} value={v} onChange={(e) => setV(e.target.value)} /> : <input aria-label={label} autoFocus type={isDateField(f.key) ? "date" : "text"} value={v} onChange={(e) => setV(e.target.value)} />}<div className="row"><button className="btn primary sm" disabled={busy}>Save</button><button type="button" className="btn ghost sm" onClick={() => { setEdit(false); setV(f.value ?? ""); onClose?.(); }}>Cancel</button></div></form>
      : <div className="value"><span>{show(f, all)}</span><button className="icon" aria-label={`Edit ${label}`} title="Edit" onClick={() => setEdit(true)}><Pencil size={14} /></button></div>}
    {!edit && f.status === "uncertain" && <div className="ask"><p>{f.note}</p>{f.value && <button className="btn sm" disabled={busy} onClick={() => save(f.value)}><Check size={14} aria-hidden />That's right</button>}<button className="btn ghost sm" onClick={() => setEdit(true)}>Correct it</button></div>}
    {f.status === "confirmed" && <small className="ok">Confirmed by you</small>}{!edit && f.evidence && f.status !== "confirmed" && <small title="The words on the document">"{f.evidence}"</small>}
  </dd></div>;
}
