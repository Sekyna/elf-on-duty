import { useState } from "react";
import { Briefcase, LifeBuoy, Reply, AlertCircle, Bell, Brain, Check, CircleCheck, Eye, FileText, FolderCheck, Link2, Mail, Moon, PencilLine, ScanText, Sunrise, Trash2, type LucideIcon } from "lucide-react";
import { api, clock, dayHeading, lasted, useApi } from "../api.ts";
import { DocChip, Empty, Loading, toast } from "../ui.tsx";

const ICON: Record<string, LucideIcon> = { wake: Sunrise, check: Eye, document: FileText, reading: ScanText, backup: LifeBuoy, case: Briefcase, reply: Reply, extracted: ScanText, uncertain: AlertCircle, link: Link2, deadline: Bell, noticed: Eye, reminder: Bell, notify: Mail, box: FolderCheck, done: CircleCheck, corrected: PencilLine, completed: Check, draft: PencilLine, approved: Check, sent: Mail, memory: Brain, deleted: Trash2, recovered: Moon };
export function EventRow({ e }: { e: any }) { const I = ICON[e.kind] ?? FileText; return <li className="event" data-status={e.status}><span className="dot"><I size={15} aria-hidden /></span><div><p>{e.message}</p>{e.document_id && !["reading", "document"].includes(e.kind) && <DocChip id={e.document_id} title={e.document_title} />}</div><time dateTime={e.created_at}>{clock(e.created_at)}</time></li>; }

const TRIGGER: Record<string, string> = { schedule: "Scheduled shift", manual: "Check you asked for", upload: "Upload" };
export function ActivityPage() {
  const { data, error, reload } = useApi("/activity"), [older, setOlder] = useState<any[]>([]), [end, setEnd] = useState(false);
  if (!data) return <Loading error={error} retry={reload} />;
  const seen = new Set(data.events.map((e: any) => e.id)), events = [...data.events, ...older.filter((e) => !seen.has(e.id))], runs = new Map<string, any>(data.runs.map((r: any) => [r.id, r]));
  const groups: { run: any; day: string; items: any[] }[] = [];
  for (const e of events) { const g = groups.at(-1), d = dayHeading(e.created_at), run = e.run_id ? runs.get(e.run_id) ?? { id: e.run_id } : null; if (g && g.day === d && (g.run?.id ?? null) === (run?.id ?? null)) g.items.push(e); else groups.push({ run, day: d, items: [e] }); }
  const more = async () => { try { const d = await api(`/activity?before=${events.at(-1).id}`); setOlder((o) => [...o, ...d.events]); if (d.events.length < 80) setEnd(true); } catch (e) { toast((e as Error).message, true); } };
  return <>
    <header className="page"><h1>Activity</h1><p>What your Elf has actually done, as it happened.</p></header>
    {!events.length && <Empty title="A clean slate">Upload a document or wait for the next check, and it will be logged here.</Empty>}
    {groups.map((g, i) => <div key={g.items[0].id}>{g.day !== groups[i - 1]?.day && <h2 className="dayhead">{g.day}</h2>}
      {g.run ? <section className="shift"><header><strong>{TRIGGER[g.run.trigger] ?? "Shift"}</strong><span>{g.run.slept_seconds && g.run.trigger === "schedule" ? `Woke after ${lasted(g.run.slept_seconds)} asleep. ` : ""}{g.run.finished_at ? `Took ${Math.max(1, Math.round((Date.parse(g.run.finished_at) - Date.parse(g.run.started_at)) / 1000))} s` : g.run.status === "running" ? "In progress" : ""}</span>{["failed", "interrupted"].includes(g.run.status) && <em className="tag warn">{g.run.status === "failed" ? "Stopped early" : "Interrupted"}</em>}</header><ul className="feed">{g.items.map((e) => <EventRow key={e.id} e={e} />)}</ul></section> : <ul className="feed loose">{g.items.map((e) => <EventRow key={e.id} e={e} />)}</ul>}</div>)}
    {data.events.length >= 80 && !end && <button data-demo-ok className="btn" onClick={more}>Show older</button>}
  </>;
}
