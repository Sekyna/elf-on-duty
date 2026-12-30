import { ArrowRight, Moon, RefreshCw, X } from "lucide-react";
import type { Me } from "../main.tsx";
import { ago, api, clock, go, inDays, lasted, useApi } from "../api.ts";
import { Elf, MOOD, type Mood } from "../Elf.tsx";
import { DocChip, Empty, Link, Loading, toast, useBusy } from "../ui.tsx";
import { EventRow } from "./Activity.tsx";
import { CaseList, Won } from "./Cases.tsx";
import { DraftCard } from "./Draft.tsx";

const greeting = () => { const h = new Date().getHours(); return h < 5 ? "Still up" : h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening"; };

export function HomePage({ me, onUpload }: { me: Me; onUpload: () => void }) {
  const { data: h, error, reload } = useApi("/home"), [busy, run] = useBusy();
  if (!h) return <Loading error={error} retry={reload} />;
  const mood = (busy ? "working" : h.status) as Mood;
  return <>
    <section className="hero">
      <Elf mood={mood} size={148} />
      <div>
        <p className="status" data-mood={mood}><i />{MOOD[mood]}</p>
        <h1>{greeting()}{h.kind !== "demo" ? `, ${h.name}` : ""}. <span>{h.briefing ?? "I'm ready when you are. Hand me a receipt, bill or warranty and I'll take it from there."}</span></h1>
        <div className="facts">
          <Link to="/documents"><b>{h.documents}</b> {h.documents === 1 ? "document" : "documents"} remembered</Link>
          <Link to="/deadlines"><b>{h.upcomingCount}</b> {h.upcomingCount === 1 ? "deadline" : "deadlines"} ahead</Link>
          <span>{h.nextRun ? <>Next check at <b>{clock(h.nextRun)}</b></> : h.lastRun ? <>Last check <b>{ago(h.lastRun.started_at)}</b></> : "No checks yet"}</span>
          <button className="textbtn" disabled={busy} onClick={() => run(() => api("/agent/run", { method: "POST" }), "All checked.")}><RefreshCw size={15} aria-hidden className={busy ? "spin" : ""} />{busy ? "Checking" : "Check now"}</button>
        </div>
      </div>
    </section>

    {h.away && <section className="away"><header><Moon size={20} aria-hidden /><h2>While you were away</h2><p>{h.away.shifts} {h.away.shifts === 1 ? "check" : "checks"} since {ago(h.away.since)}{h.away.wakes > 0 && `, waking from sleep ${h.away.wakes === 1 ? "once" : `${h.away.wakes} times`}`}{h.lastRun?.slept_seconds ? ` (last time after ${lasted(h.lastRun.slept_seconds)})` : ""}.</p></header>
      {h.away.events.length ? <ul>{h.away.events.map((e: any) => <EventRow key={e.id} e={e} />)}</ul> : <p className="quiet">Nothing new came up. Everything was in order each time.</p>}</section>}

    {h.kind === "demo" && <HandsOn saved={!!me.savedQuestions} />}

    {h.drafts.length > 0 && <section><h2>Waiting for your approval</h2>{h.drafts.map((a: any) => <DraftCard key={a.id} action={a} demo={me.kind === "demo"} />)}</section>}

    {(h.cases.length > 0 || h.won.length > 0) && <section><header className="between"><h2>On the case</h2><Link to="/cases" className="more">All cases <ArrowRight size={15} aria-hidden /></Link></header><Won won={h.won} sample={h.kind === "demo"} /><CaseList cases={h.cases.slice(0, 3)} /></section>}

    <section>
      <h2>Your Elf noticed something</h2>
      {h.insights.length ? <ul className="slips">{h.insights.map((i: any) => <Slip key={i.id} i={i} days={h.upcoming.find((d: any) => d.id === i.deadline_id)?.days} />)}</ul>
        : h.documents ? <Empty title="Nothing needs you right now">I'll keep checking, and I'll say so here the moment something does.</Empty>
        : <Empty title="Your desk is clear" action={<button className="btn primary" onClick={onUpload}>Upload your first document</button>}>Start with a recent receipt or a bill that's coming up. {me.kind === "owner" ? "You can also drop files into the Elf on Duty inbox in Box." : <>Nothing to hand? Download a <a href="/api/samples/laptop-receipt" download>sample receipt</a> and its <a href="/api/samples/laptop-warranty" download>warranty</a>, then upload them both.</>}</Empty>}
    </section>

    <div className="two">
      <section><header className="between"><h2>Coming up</h2><Link to="/deadlines" className="more">All deadlines <ArrowRight size={15} aria-hidden /></Link></header>
        {h.upcoming.length ? <ul className="plain">{h.upcoming.map((d: any) => <li key={d.id}><button data-demo-ok className="line" onClick={() => go(d.document_id ? `/documents/${d.document_id}` : "/deadlines")}><span>{d.title}</span><b data-soon={d.days <= 3}>{inDays(d.days)}</b></button></li>)}</ul> : <p className="quiet">No dates to track yet.</p>}</section>
      <section><header className="between"><h2>Recent activity</h2><Link to="/activity" className="more">Full log <ArrowRight size={15} aria-hidden /></Link></header>
        {h.activity.length ? <ul className="feed small">{h.activity.map((e: any) => <EventRow key={e.id} e={e} />)}</ul> : <p className="quiet">The Elf hasn't done anything yet.</p>}</section>
    </div>
  </>;
}

function Slip({ i, days }: { i: any; days?: number }) {
  const [, run] = useBusy();
  return <li className="slip" data-level={i.severity}>
    <div className="count" aria-hidden>{days === undefined ? <b>{i.kind === "case" ? "!" : "?"}</b> : days < 0 ? <><b>{-days}</b><small>{days === -1 ? "day late" : "days late"}</small></> : days === 0 ? <><b>0</b><small>today</small></> : <><b>{days}</b><small>{days === 1 ? "day" : "days"}</small></>}</div>
    <div className="slip-body"><h3>{i.title}</h3><p>{i.body}</p>{i.next_step && <p className="next">{i.next_step}</p>}
      <div className="row">{i.document_id && <DocChip id={i.document_id} title={i.document_title} />}{i.kind === "case" && <Link to={`/cases/${i.dedupe_key.split(":")[1]}`} className="chip strong"><span>Open the case</span></Link>}{i.kind === "setup" && <Link to="/settings" className="chip"><span>Open Settings</span></Link>}{i.kind === "uncertain" && <Link to={`/documents/${i.document_id}`} className="chip strong"><span>Check it</span></Link>}</div></div>
    <button className="icon" aria-label={`Dismiss: ${i.title}`} title="Dismiss" onClick={() => run(() => api(`/insights/${i.id}/dismiss`, { method: "POST" }))}><X size={16} /></button>
  </li>;
}

function HandsOn({ saved }: { saved: boolean }) {
  const { data } = useApi("/documents?q=auralis"), [busy, run] = useBusy();
  const have = (t: string) => (data?.documents ?? []).some((d: any) => d.source === "sample" && d.original_name === `laptop-${t}.pdf`);
  if (!data) return null;
  const give = (t: string) => run(async () => { const r = await api(`/samples/laptop-${t}/use`, { method: "POST" }); toast(saved ? "Handed over. Opening the saved reading." : "Handed over. Reading it now."); go(`/documents/${r.id}`); });
  if (have("receipt") && have("warranty")) return <section className="handson" data-demo-ok><div><h2>Now ask about the laptop</h2><p>The Elf has read both documents and matched them. Ask what you should know, then have it draft a warranty claim.</p></div><div className="row"><button className="btn primary" onClick={() => go("/ask")}>Ask your Elf</button></div></section>;
  return <section className="handson" data-demo-ok><div><h2>See it read something new</h2><p>Hand over a sample laptop receipt, then its warranty. {saved ? "You'll see what the AI read from each one in an earlier run, then the Elf works out live that they belong together." : "The Elf reads each one for real and works out that they belong together."}</p></div>
    <div className="row"><button className="btn primary" disabled={busy || have("receipt")} onClick={() => give("receipt")}>{have("receipt") ? "Receipt handed over" : "Hand over the receipt"}</button><button className="btn" disabled={busy || have("warranty")} onClick={() => give("warranty")}>{have("warranty") ? "Warranty handed over" : "Hand over the warranty"}</button></div></section>;
}
