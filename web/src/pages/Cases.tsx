import { useState, type FormEvent } from "react";
import { ArrowLeft, Mail, Reply, Send } from "lucide-react";
import type { Me } from "../main.tsx";
import { api, day, inDays, money, stamp, useApi } from "../api.ts";
import { DocChip, Empty, Link, Loading, useBusy } from "../ui.tsx";
import { DraftCard } from "./Draft.tsx";

const OUTCOME: Record<string, string> = { refunded: "Refunded", repaired: "Repaired", replaced: "Replaced", resolved: "Sorted out", declined: "They said no", gave_up: "I'm letting it go" };
const VERDICT: Record<string, string> = { accepted: "They agreed", needs_info: "They need something", rejected: "They said no", acknowledged: "Received, no decision yet", other: "They replied" };
const state = (c: any) => c.status === "waiting" ? `Waiting for ${c.company}` : c.status === "your_turn" ? (c.drafted ? "Your turn: check the draft" : "Your turn") : OUTCOME[c.outcome] ?? "Closed";
export const Won = ({ won, sample }: { won: any[]; sample: boolean }) => won?.length ? <p className="won">Your Elf has helped you get back <b>{won.map((w) => money(String(w.total), w.currency)).join(" and ")}</b>{sample && <> <em className="tag outline">Simulation</em></>}</p> : null;

export function CaseList({ cases }: { cases: any[] }) {
  return <ul className="cases">{cases.map((c) => <li key={c.id}><Link to={`/cases/${c.id}`} className="case" >
    <span className="case-day"><small>Day</small><b>{c.day}</b></span>
    <span className="case-main"><strong>{c.title}</strong><span>{c.promise && c.status === "waiting" ? `${c.promise.title}, promised by ${day(c.promise.due_date)}.` : c.latest ?? (c.next_check ? `If they stay quiet, I'll draft a reminder on ${day(c.next_check)}.` : `With ${c.company}.`)}</span></span>
    <span className="case-side"><em className={`tag ${c.status === "your_turn" ? "warn" : ""}`}>{state(c)}</em>{c.simulated && <em className="tag outline">Simulation</em>}</span></Link></li>)}</ul>;
}

export function CasesPage() {
  const { data, error, reload } = useApi("/cases");
  if (!data) return <Loading error={error} retry={reload} />;
  const open = data.cases.filter((c: any) => ["waiting", "your_turn"].includes(c.status)), done = data.cases.filter((c: any) => !open.includes(c));
  return <><header className="page"><h1>On the case</h1><p>When you approve an email to a company, your Elf watches for their answer and chases them if they go quiet.</p></header><Won won={data.won} sample={data.cases.some((c: any) => c.simulated)} />
    {!data.cases.length && <Empty title="No open cases">Ask your Elf to draft a claim or a return. Once you approve it, the case appears here.</Empty>}
    {open.length > 0 && <section><CaseList cases={open} /></section>}{done.length > 0 && <section><h2>Closed</h2><CaseList cases={done} /></section>}</>;
}

export function CasePage({ id, me }: { id: string; me: Me }) {
  const { data: c, error, reload } = useApi(`/cases/${id}`), [busy, run] = useBusy(), [say, setSay] = useState(""), [close, setClose] = useState(false);
  if (!c) return <Loading error={error} retry={reload} />;
  const open = ["waiting", "your_turn"].includes(c.status), post = (p: string, body: object = {}, ok?: string) => run(() => api(`/cases/${id}/${p}`, { body }), ok), d = c.deadline, p = c.promise;
  return <div data-demo-block={c.simulated || undefined}>
    <Link to="/cases" className="back"><ArrowLeft size={16} aria-hidden />All cases</Link>
    <header className="page"><h1>{c.title}</h1><p><em className={`tag ${c.status === "your_turn" ? "warn" : ""}`}>{state(c)}</em> Day {c.day} with {c.company}</p></header>
    {c.simulated && <p className="notice"><strong>This case is a simulation.</strong> The company is fictional, its emails were written for this demo, and nothing was sent. In a real workspace, your Elf reads actual replies.</p>}
    {c.status === "waiting" && c.next_check && !(p && p.days >= 0) && <p className="notice calm">I check for a reply every time I wake up. If {c.company} stays quiet, I'll draft a reminder on {day(c.next_check)}.</p>}
    {!open && <p className="notice calm">{OUTCOME[c.outcome] ?? "Closed"}{c.amount && `, with ${money(c.amount, c.currency)} back`}. <button className="textbtn" disabled={busy} onClick={() => post("wait", {}, "Case reopened.")}>Reopen</button></p>}
    {d && <section className="panel"><h2>They want an answer by {day(d.due_date)}</h2><p>{d.explanation} {inDays(d.days)}.</p>{!!d.needs_confirmation && <ConfirmDate date={d.due_date} busy={busy} save={(date) => post("date", { date }, "Date confirmed.")} />}</section>}
    {p && <section className="panel"><h2>{p.title}</h2><p><strong>{p.days < 0 ? "Was promised by" : "Promised by"} {day(p.due_date)}, {inDays(p.days).toLowerCase()}.</strong> {p.explanation}</p>{!!p.needs_confirmation && <ConfirmDate label="Date they promised" date={p.due_date} busy={busy} save={(date) => post("date", { date, promise: true }, "Date confirmed.")} />}{open && !close && <div className="row" style={{ marginTop: 14 }}><button className="btn primary" onClick={() => setClose(true)}>It has arrived</button></div>}</section>}
    {c.draft && <section><h2>Waiting for your approval</h2><DraftCard key={c.draft.id + c.draft.updated_at} action={c.draft} demo={me.kind === "demo"} /></section>}
    <section><h2>What's happened so far</h2><ol className="mails">{[...c.events].reverse().map((e: any) => <li key={e.id} data-kind={e.kind}><span className="dot">{e.kind === "sent" ? <Send size={15} aria-hidden /> : <Reply size={15} aria-hidden />}</span><div>
      <p className="mail-head"><strong>{e.kind === "sent" ? `You wrote to ${c.company}` : `${c.company} replied`}</strong><time>{stamp(e.at)}</time></p>
      {e.kind === "reply" && !e.known_sender && <p className="notice">This came from {e.address}, not the address you wrote to. Make sure it's really them.</p>}
      {e.kind === "reply" && (e.summary ? <p><em className="tag">{VERDICT[e.verdict]}</em> {e.summary}</p> : <p className="quiet">{e.state === "new" ? "I haven't been able to work through this yet. I'll try again on my next shift." : "I couldn't work through this one. Please read it yourself."}</p>)}
      {e.asks.length > 0 && <ul className="asks">{e.asks.map((a: string) => <li key={a}>{a}</li>)}</ul>}
      {e.attachments.length > 0 && <p className="quiet">Attached, not opened: {e.attachments.join(", ")}</p>}
      <details data-demo-ok><summary>{e.kind === "sent" ? "Read what was sent" : "Read their email"}</summary><p className="quiet">{e.kind === "sent" ? "To" : "From"} {e.address}</p><pre>{e.body || "(no text)"}</pre></details></div></li>)}</ol></section>
    {c.documents.length > 0 && <div className="row">{c.documents.map((x: any) => <DocChip key={x.id} id={x.id} title={x.title} type={x.doc_type} />)}</div>}
    {open && (!c.draft || c.simulated) && <form className="panel" onSubmit={async (e: FormEvent) => { e.preventDefault(); if (await post("draft", { say }, "Drafted. Please check it before it goes out.")) setSay(""); }}><h2>Write to {c.company}</h2><label htmlFor="say">What do you want to say?</label><textarea id="say" required rows={3} maxLength={1500} value={say} onChange={(e) => setSay(e.target.value)} placeholder="Tuesday works for the collection" /><button className="btn" disabled={busy}><Mail size={16} aria-hidden />{busy ? "Drafting" : "Draft it for me"}</button></form>}
    {open && <section className="panel"><h2>How did it end?</h2>{close ? <Settle c={c} busy={busy} save={(b) => post("settle", b, "Case closed.")} /> : <div className="row"><button className="btn primary" onClick={() => setClose(true)}>Close this case</button>{c.status === "your_turn" && <button className="btn" disabled={busy} onClick={() => post("wait", {}, "I'll keep watching.")}>Nothing to do, keep watching</button>}</div>}</section>}
  </div>;
}
function ConfirmDate({ date, busy, save, label = "Date they want an answer by" }: { label?: string; date: string; busy: boolean; save: (d: string) => void }) {
  const [v, set] = useState(date);
  return <form onSubmit={(e) => { e.preventDefault(); save(v); }}><p className="notice">I worked this date out from their words, so please check it.</p><div className="row"><input type="date" aria-label={label} required value={v} onChange={(e) => set(e.target.value)} /><button className="btn" disabled={busy}>That's right</button></div></form>;
}
function Settle({ c, busy, save }: { c: any; busy: boolean; save: (b: object) => void }) {
  const [outcome, setOutcome] = useState("refunded"), [amount, setAmount] = useState(c.offer?.amount ?? ""), [currency, setCurrency] = useState(c.offer?.currency ?? ""), paid = !["declined", "gave_up"].includes(outcome);
  return <form onSubmit={(e) => { e.preventDefault(); save({ outcome, ...(paid && amount ? { amount, currency } : {}) }); }}>
    <label htmlFor="oc">What happened?</label><select id="oc" value={outcome} onChange={(e) => setOutcome(e.target.value)}>{Object.entries(OUTCOME).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
    {paid && <><label htmlFor="am">Money you got back (optional)</label><div className="row"><input id="am" inputMode="decimal" pattern="\d{1,9}(\.\d{1,2})?" title="Digits only, such as 229.00" value={amount} onChange={(e) => setAmount(e.target.value)} /><input aria-label="Currency" placeholder="GBP" pattern="[A-Za-z]{3}" title="Three letters, such as GBP" maxLength={3} required={!!amount} value={currency} onChange={(e) => setCurrency(e.target.value.toUpperCase())} /></div><p className="quiet">Only add money that has actually reached you.</p></>}
    <button className="btn primary" disabled={busy}>Close this case</button></form>;
}
