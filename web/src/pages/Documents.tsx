import { useEffect, useState } from "react";
import { Search } from "lucide-react";
import type { Me } from "../main.tsx";
import { DOC_LABEL, DOC_ONE, inDays, money, useApi } from "../api.ts";
import { DocIcon, Empty, Link, Loading } from "../ui.tsx";

export function DocumentsPage({ onUpload }: { me: Me; onUpload: () => void }) {
  const [q, setQ] = useState(""), [term, setTerm] = useState(""), [type, setType] = useState("");
  useEffect(() => { const t = setTimeout(() => setTerm(q), 220); return () => clearTimeout(t); }, [q]);
  const { data, error, reload } = useApi(`/documents?q=${encodeURIComponent(term)}&type=${type}`);
  const total = data ? Object.values<number>(data.counts).reduce((a, b) => a + b, 0) : 0;
  return <>
    <header className="page"><h1>Documents</h1><p>Everything your Elf remembers.</p></header>
    <div className="search" data-demo-ok><Search size={18} aria-hidden /><input type="search" aria-label="Search documents" placeholder="Search by shop, product or anything printed on them" value={q} onChange={(e) => setQ(e.target.value)} /></div>
    {data && total > 0 && <div data-demo-ok className="filters" role="group" aria-label="Filter by type"><button aria-pressed={!type} onClick={() => setType("")}>All {total}</button>{Object.entries(DOC_LABEL).filter(([k]) => data.counts[k]).map(([k, l]) => <button key={k} aria-pressed={type === k} onClick={() => setType(type === k ? "" : k)}>{l} {data.counts[k]}</button>)}</div>}
    {!data ? <Loading error={error} retry={reload} /> : data.documents.length ? <ul className="docs">{data.documents.map((d: any) => <li key={d.id}><Link to={`/documents/${d.id}`} className="doc">
      <span className="doc-icon" data-type={d.doc_type}><DocIcon type={d.doc_type} size={20} /></span>
      <span className="doc-main"><strong>{d.title}</strong><small>{[d.status === "ready" ? DOC_ONE[d.doc_type] : null, d.merchant, money(d.amount, d.currency)].filter(Boolean).join(" · ") || d.original_name}</small></span>
      <span className="doc-side">{d.status === "processing" || d.status === "queued" ? <em className="tag working">{d.status === "queued" && d.error ? "Waiting" : "Reading"}</em> : d.status === "failed" ? <em className="tag bad">Couldn't read</em> : d.unsure ? <em className="tag warn">Please check</em> : d.next ? <em className="tag">{inDays(d.next.days)}</em> : null}{["demo", "sample"].includes(d.source) && <em className="tag faint">Sample</em>}</span>
    </Link></li>)}</ul> : total ? <Empty title="No matches">Try a shop name, a product, or fewer words.</Empty> : <Empty title="No documents yet" action={<button className="btn primary" onClick={onUpload}>Upload documents</button>}>Drop files anywhere on this page, or choose them from your device.</Empty>}
  </>;
}
