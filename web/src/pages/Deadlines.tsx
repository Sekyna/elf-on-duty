import { useState, type FormEvent } from "react";
import { Check, Plus, RotateCcw, Trash2 } from "lucide-react";
import { api, day, DEADLINE_LABEL, inDays, useApi } from "../api.ts";
import { Dialog, DocChip, Empty, Loading, useBusy } from "../ui.tsx";

const HOW: Record<string, [string, string]> = { stated: ["Printed on document", "The date is printed on the document."], calculated: ["Calculated", "Worked out from the document's own terms."], confirmed: ["Confirmed by you", "You confirmed this."], manual: ["Added by you", "You added this reminder."] };
export const Basis = ({ d }: { d: any }) => d.needs_confirmation ? <em className="tag warn">Not certain, please confirm</em> : <em className={`tag ${d.basis === "calculated" ? "outline" : "faint"}`} title={HOW[d.basis]![1]}>{HOW[d.basis]![0]}</em>;
const GROUPS = [["overdue", "Overdue"], ["today", "Today"], ["week", "This week"], ["upcoming", "Upcoming"], ["completed", "Completed"]] as const;

export function DeadlinesPage() {
  const { data, error, reload } = useApi("/deadlines"), [add, setAdd] = useState(false), [done, setDone] = useState(false);
  if (!data) return <Loading error={error} retry={reload} />;
  const of = (b: string) => data.deadlines.filter((d: any) => d.bucket === b), open = data.deadlines.filter((d: any) => d.bucket !== "completed").length;
  return <>
    <header className="page between"><div><h1>Deadlines</h1><p>{open ? `Watching ${open} ${open === 1 ? "date" : "dates"} for you.` : "No dates to watch yet."}</p></div><button className="btn" onClick={() => setAdd(true)}><Plus size={17} aria-hidden />Add a reminder</button></header>
    {!data.deadlines.length && <Empty title="Nothing to track yet">Upload something with a date that matters, or add a reminder of your own.</Empty>}
    {GROUPS.map(([k, label]) => { const list = of(k); if (!list.length) return null; const hide = k === "completed" && !done; return <section key={k} className="group" data-group={k}><h2>{label} <span>{list.length}</span>{k === "completed" && <button data-demo-ok className="textbtn" aria-expanded={done} onClick={() => setDone(!done)}>{done ? "Hide" : "Show"}</button>}</h2>{!hide && <ul className="dates">{(k === "completed" ? [...list].reverse() : list).map((d: any) => <Row key={d.id} d={d} />)}</ul>}</section>; })}
    {add && <Add onClose={() => setAdd(false)} today={data.today} />}
  </>;
}
function Row({ d }: { d: any }) {
  const [busy, run] = useBusy(), [m, n] = [new Date(`${d.due_date}T00:00:00Z`).toLocaleDateString("en-GB", { month: "short", timeZone: "UTC" }), d.due_date.slice(8)], passed = d.bucket === "completed" && d.status === "open";
  return <li className="date"><time dateTime={d.due_date} title={day(d.due_date)}><small>{m}</small><b>{Number(n)}</b></time>
    <div className="date-main"><h3>{d.title}</h3><p><span className="kind">{DEADLINE_LABEL[d.type]}</span> <Basis d={d} /></p><p className="why">{d.explanation}</p>{d.document_id && <DocChip id={d.document_id} title={d.document_title} />}</div>
    <div className="date-side"><b>{d.status === "completed" ? "Done" : passed ? "Passed" : inDays(d.days)}</b>{!passed && (d.status === "open" ? <button className="btn sm" disabled={busy} onClick={() => run(() => api(`/deadlines/${d.id}`, { method: "PATCH", body: { status: "completed" } }), "Marked done.")}><Check size={15} aria-hidden />Mark done</button> : <button className="btn ghost sm" disabled={busy} onClick={() => run(() => api(`/deadlines/${d.id}`, { method: "PATCH", body: { status: "open" } }))}><RotateCcw size={14} aria-hidden />Reopen</button>)}{d.type === "custom" && <button className="icon" aria-label={`Delete ${d.title}`} disabled={busy} onClick={() => run(() => api(`/deadlines/${d.id}`, { method: "DELETE" }), "Reminder deleted.")}><Trash2 size={15} /></button>}</div></li>;
}
function Add({ onClose, today }: { onClose: () => void; today: string }) {
  const [title, setTitle] = useState(""), [due, setDue] = useState(""), [doc, setDoc] = useState(""), [busy, run] = useBusy(), { data } = useApi("/documents");
  return <Dialog title="Add a reminder" onClose={onClose}><form onSubmit={async (e: FormEvent) => { e.preventDefault(); if (await run(() => api("/deadlines", { body: { title, due_date: due, document_id: doc || null } }), "Reminder added.")) onClose(); }}>
    <label htmlFor="rt">What should I remind you about?</label><input id="rt" required maxLength={140} value={title} onChange={(e) => setTitle(e.target.value)} /><label htmlFor="rd">When is it due?</label><input id="rd" type="date" required min={today} value={due} onChange={(e) => setDue(e.target.value)} />
    <label htmlFor="ro">Related document (optional)</label><select id="ro" value={doc} onChange={(e) => setDoc(e.target.value)}><option value="">None</option>{(data?.documents ?? []).map((d: any) => <option key={d.id} value={d.id}>{d.title}</option>)}</select><div className="row end"><button className="btn primary" disabled={busy}>Add reminder</button></div></form></Dialog>;
}
