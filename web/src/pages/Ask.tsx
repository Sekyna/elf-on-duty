import { useEffect, useRef, useState, type ReactNode } from "react";
import { SendHorizontal } from "lucide-react";
import type { Me } from "../main.tsx";
import { api, changed } from "../api.ts";
import { Elf } from "../Elf.tsx";
import { DocChip, toast } from "../ui.tsx";
import { ListenButton, MicButton } from "../voice.tsx";
import { DraftCard } from "./Draft.tsx";

const IDEAS = ["What should I know about my laptop?", "Can I still return my headphones?", "What's due this week?", "How much did I spend on electronics?", "What documents am I missing?", "Draft a warranty claim for my television"];
const DEMO_IDEAS = ["What should I know about my laptop?", "Can I still return my headphones?", "Draft a warranty claim for my laptop. The screen flickers.", "What's due this week?", "How much did I spend on electronics?"];
function Text({ text, refs }: { text: string; refs: any[] }) {
  const inline = (s: string): ReactNode[] => s.split(/(\[\[[0-9a-f-]{36}\]\])/).map((p, i) => { const id = /^\[\[(.+)\]\]$/.exec(p)?.[1], n = refs.findIndex((r) => r.id === id); return id ? (n >= 0 ? <sup key={i} title={refs[n].title}>{n + 1}</sup> : null) : p; });
  const out: ReactNode[] = []; let list: string[] = [];
  const flush = () => { if (list.length) out.push(<ul key={out.length}>{list.map((l, i) => <li key={i}>{inline(l)}</li>)}</ul>); list = []; };
  for (const l of text.split("\n")) { if (/^\s*[-•] /.test(l)) list.push(l.replace(/^\s*[-•] /, "")); else { flush(); if (l.trim()) out.push(<p key={out.length}>{inline(l)}</p>); } }
  flush(); return <>{out}</>;
}
export function AskPage({ me }: { me: Me }) {
  const [msgs, setMsgs] = useState<any[] | null>(null), [text, setText] = useState(""), [steps, setSteps] = useState<string[]>([]), [busy, setBusy] = useState(false), end = useRef<HTMLDivElement>(null), demo = me.kind === "demo", voice = me.voice || demo;
  useEffect(() => { api("/chat").then((d) => setMsgs(d.messages)).catch((e) => { setMsgs([]); toast(e.message, true); }); }, []);
  useEffect(() => { end.current?.scrollIntoView({ block: "end", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }); }, [msgs, steps]);
  const send = async (q: string) => {
    q = q.trim(); if (!q || busy) return;
    setBusy(true); setText(""); setSteps([]); setMsgs((m) => [...(m ?? []), { id: `u${Date.now()}`, role: "user", text: q, refs: [] }]);
    const fail = (m: string) => setMsgs((l) => [...(l ?? []), { id: `e${Date.now()}`, role: "assistant", text: m, refs: [], bad: true }]);
    // The Elf keeps working when the connection drops, so wait for the answer it saves.
    const recover = async () => {
      for (let i = 0; i < 40; i++) {
        await new Promise((ok) => setTimeout(ok, 3000));
        const c = await api("/chat").catch(() => null);
        if (!c || c.busy) continue;
        if (c.messages.at(-1)?.role === "assistant" && c.messages.at(-2)?.text === q) { setMsgs(c.messages); return; }
        break;
      }
      fail("The connection dropped before I finished. Please ask again.");
    };
    try {
      const r = await fetch("/api/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: q }) });
      if (!r.ok) { fail((await r.json().catch(() => ({}))).error ?? "Something went wrong."); return; }
      const reader = r.body!.pipeThrough(new TextDecoderStream()).getReader(); let buf = "", got = false;
      for (;;) { const { done, value } = await reader.read(); if (done) break; buf += value; let i; while ((i = buf.indexOf("\n\n")) >= 0) { const b = buf.slice(0, i); buf = buf.slice(i + 2); const ev = /^event: (.*)$/m.exec(b)?.[1], data = /^data: (.*)$/m.exec(b)?.[1]; if (!data) continue; const d = JSON.parse(data);
        if (ev === "step") setSteps((s) => [...s, d]); if (ev === "answer") { got = true; setMsgs((l) => [...(l ?? []), { id: `a${Date.now()}`, role: "assistant", ...d }]); } if (ev === "problem") { got = true; fail(d); } } }
      if (!got) await recover();
    } catch { await recover(); } finally { setBusy(false); setSteps([]); changed(); }
  };
  return <div className="ask-page">
    <header className="page between"><div><h1>Ask your Elf</h1><p>{me.savedQuestions ? "Pick a question to see how it answers." : "It looks in your documents before it answers."}</p></div>{!!msgs?.length && !busy && <button className="textbtn" onClick={() => api("/chat", { method: "DELETE" }).then(() => setMsgs([]))}>Clear conversation</button>}</header>
    <div className="thread" aria-live="polite">
      {msgs?.length === 0 && !busy && <div className="starters" data-demo-ok><Elf size={120} /><h2>What would you like to know?</h2><div>{(me.savedQuestions ?? (demo ? DEMO_IDEAS : IDEAS)).filter((i) => demo || !/laptop|headphones|television/.test(i)).map((i) => <button key={i} onClick={() => send(i)}>{i}</button>)}</div></div>}
      {msgs?.map((m) => m.role === "user" ? <div key={m.id} className="msg me"><p>{m.text}</p></div> : <div key={m.id} className={`msg elf-says${m.bad ? " bad" : ""}`}><Elf size={40} mood={m.bad ? "attention" : "on_duty"} /><div><Text text={m.text} refs={m.refs} />{m.refs.length > 0 && <ol className="refs">{m.refs.map((r: any, i: number) => <li key={r.id}><span>{i + 1}</span><DocChip id={r.id} title={r.title} type={r.doc_type} /></li>)}</ol>}{voice && !m.bad && <div data-demo-block={!me.voice || undefined}><ListenButton text={m.text} /></div>}{m.action && <DraftCard demo={demo} action={m.action} />}</div></div>)}
      {busy && <div className="msg elf-says"><Elf size={40} mood="working" /><div className="steps">{steps.length ? steps.map((s, i) => <p key={i} data-now={i === steps.length - 1}>{s}</p>) : <p data-now>Thinking</p>}</div></div>}<div ref={end} />
    </div>
    {me.savedQuestions ? <div className="saved-asks" data-demo-ok><p>These answers were saved from an earlier real run, with dates updated for today.</p>{!!msgs?.length && <div>{me.savedQuestions.map((q) => <button key={q} className="btn" disabled={busy} onClick={() => send(q)}>{q}</button>)}</div>}</div> : null}
    <form className="composer" onSubmit={(e) => { e.preventDefault(); void send(text); }}><textarea rows={1} aria-label="Your question" placeholder="Ask about your papers" maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(text); } }} />{voice && <span data-demo-block={!me.voice || undefined}><MicButton disabled={busy && me.voice} onText={(t) => setText((old) => `${old.trim()} ${t}`.trim().slice(0, 2000))} /></span>}<button className="btn primary" disabled={!me.savedQuestions && (busy || !text.trim())} aria-label="Send"><SendHorizontal size={18} /></button></form>
  </div>;
}
