import { useEffect, useRef, useState, type FormEvent, type ReactNode, type SyntheticEvent } from "react";
import { createRoot } from "react-dom/client";
import { Activity as ActivityIcon, Bell, CalendarClock, Files, House, LogOut, MessageCircle, Settings as Cog, Upload } from "lucide-react";
import "@fontsource-variable/bricolage-grotesque";
import "@fontsource-variable/figtree";
import "./styles.css";
import { api, changed, demoOnly, go, stamp, useApi, useLive, usePath } from "./api.ts";
import { Elf } from "./Elf.tsx";
import { Dialog, Link, Toasts, toast, uploadFiles, useBusy } from "./ui.tsx";
import { HomePage } from "./pages/Home.tsx";
import { DocumentsPage } from "./pages/Documents.tsx";
import { DocumentPage } from "./pages/Document.tsx";
import { DeadlinesPage } from "./pages/Deadlines.tsx";
import { AskPage } from "./pages/Ask.tsx";
import { CasePage, CasesPage } from "./pages/Cases.tsx";
import { ActivityPage } from "./pages/Activity.tsx";
import { ConfirmBar, ConfirmPage, EnterPage, ResetPage, USERNAME } from "./pages/Account.tsx";
import { SettingsPage } from "./pages/Settings.tsx";
import { ThemeButton } from "./theme.tsx";
import { Footer, InfoPage, infoTitle, isInfo } from "./pages/Info.tsx";

export interface Me { kind: "owner" | "member" | "demo"; back: boolean; confirm: { pending: string | null } | null; name: string; timezone: string; hasDocs: boolean; voice: boolean; savedQuestions: string[] | null }
const NAV = [["/", "Home", House], ["/documents", "Documents", Files], ["/deadlines", "Deadlines", CalendarClock], ["/ask", "Ask your Elf", MessageCircle], ["/activity", "Activity", ActivityIcon], ["/settings", "Settings", Cog]] as const;
const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

function App() {
  const [me, setMe] = useState<Me | null | undefined>(undefined), path = usePath();
  const load = () => api<Me>("/me").then(setMe).catch(() => setMe(null));
  useEffect(() => { void load(); const out = () => setMe(null); window.addEventListener("elf:signedout", out); return () => window.removeEventListener("elf:signedout", out); }, []);
  if (me === undefined) return <div className="center"><Elf mood="sleeping" /></div>;
  const out = (page: ReactNode) => <><ThemeButton corner />{page}</>;
  if (path === "/setup") return out(<Setup onDone={load} />);
  if (path === "/reset") return out(<ResetPage onDone={load} />);
  if (path === "/confirm") return out(<ConfirmPage />);
  // A demo can turn into an account. "/owner" is an earlier address of the sign-in page.
  if (["/signin", "/signup", "/owner"].includes(path) && (!me || me.kind === "demo")) return out(<EnterPage up={path === "/signup"} onDone={() => { go("/"); void load(); }} />);
  if (!me) return out(isInfo(path) ? <PublicInfo path={path} /> : <Welcome onDone={load} />);
  return <Shell me={me} path={path} onOut={() => { void api("/logout", { method: "POST" }).finally(() => { go("/"); void load(); }); }} />;
}

function Shell({ me, path, onOut }: { me: Me; path: string; onOut: () => void }) {
  useLive();
  const [trying, start] = useBusy(), demo = () => start(async () => { await api("/demo", { body: { timezone } }); location.assign("/"); });
  const [over, setOver] = useState(false), depth = useRef(0), input = useRef<HTMLInputElement>(null), at = "/" + (path.split("/")[1] ?? "");
  useEffect(() => { document.title = `${infoTitle(at) ?? (at === "/cases" ? "On the case" : NAV.find((n) => n[0] === at)?.[1] ?? "Home")} · Elf on Duty`; }, [at]);
  const saved = !!me.savedQuestions, [blocked, setBlocked] = useState(false);
  useEffect(() => { const show = () => setBlocked(true); window.addEventListener("elf:demo-only", show); return () => window.removeEventListener("elf:demo-only", show); }, []);
  // Visitors see every feature. With live AI, only controls marked data-demo-block are blocked; with saved results only, everything is, unless marked data-demo-ok. The server refuses the same actions.
  const shut = (t: Element) => saved ? !t.closest("[data-demo-ok]") : me.kind === "demo" && !!t.closest("[data-demo-block]");
  const guard = (e: SyntheticEvent) => {
    if (!(e.target as Element).closest("button, input, select, textarea, label, form, a[href^='mailto:']") || !shut(e.target as Element)) return;
    if (e.type === "click" && !(e.target as Element).closest("button, input, select, textarea, label, a")) return;
    e.preventDefault(); e.stopPropagation();
    if (e.type !== "mousedown") demoOnly();
  };
  const pick = () => saved ? demoOnly() : input.current?.click();
  const files = (e: React.DragEvent) => e.dataTransfer.types.includes("Files");
  const page = isInfo(at) ? <InfoPage key={at} path={at} /> : at === "/documents" && path.split("/")[2] ? <DocumentPage key={path} id={path.split("/")[2]!} /> : at === "/documents" ? <DocumentsPage me={me} onUpload={pick} /> : at === "/cases" ? (path.split("/")[2] ? <CasePage key={path} id={path.split("/")[2]!} me={me} /> : <CasesPage />) : at === "/deadlines" ? <DeadlinesPage /> : at === "/ask" ? <AskPage me={me} /> : at === "/activity" ? <ActivityPage /> : at === "/settings" ? <SettingsPage me={me} onOut={onOut} /> : <HomePage me={me} onUpload={pick} />;
  return (
    <div className="shell" onDragEnter={(e) => { if (files(e)) { depth.current++; setOver(true); } }} onDragLeave={(e) => { if (files(e) && --depth.current <= 0) { depth.current = 0; setOver(false); } }} onDragOver={(e) => { if (files(e)) e.preventDefault(); }}
      onDrop={(e) => { if (!files(e)) return; e.preventDefault(); depth.current = 0; setOver(false); if (saved) demoOnly(); else void uploadFiles([...e.dataTransfer.files]); }}>
      <a className="skip" href="#main">Skip to content</a>
      <input ref={input} type="file" hidden multiple accept="application/pdf,image/png,image/jpeg" onChange={(e) => { const f = [...(e.target.files ?? [])]; e.target.value = ""; if (f.length) void uploadFiles(f); }} />
      <aside>
        <Link to="/" className="brand"><img src="/elf.svg" alt="" width={36} height={36} /><span>Elf on Duty</span></Link>
        <button className="btn primary wide" onClick={pick}><Upload size={17} aria-hidden />Upload documents</button>
        <nav aria-label="Main">{NAV.map(([to, label, I]) => <Link key={to} to={to} aria-current={at === to ? "page" : undefined}><I size={19} aria-hidden /><span>{label}</span></Link>)}</nav>
        <div className="aside-foot"><span>{me.kind === "demo" ? "Demo workspace" : me.name}</span><button className="icon" onClick={onOut} title={me.kind === "demo" ? "Leave the demo" : "Sign out"} aria-label={me.kind === "demo" ? "Leave the demo" : "Sign out"}><LogOut size={17} /></button></div>
      </aside>
      <div className="column">
        {me.kind === "demo" && <p className="demo-bar"><strong>Demo workspace.</strong> Sample paperwork from fictional companies, visible only to you and removed after a few days.{saved && " What the AI read and wrote is saved from an earlier real run. Matching, dates, reminders and scheduled checks run live."} {me.back ? <button type="button" className="textbtn" onClick={onOut}>Back to my account</button> : <><Link to="/signup">Sign up</Link> to use your own papers.</>}</p>}
        {me.kind !== "demo" && <p className="demo-bar invite"><strong>Explore every feature with sample paperwork.</strong> <button type="button" className="textbtn" disabled={trying} onClick={demo}>{trying ? "Opening the demo" : "Try the demo"}</button></p>}
        {me.confirm && <ConfirmBar pending={me.confirm.pending} />}
        <div className="topbar"><Link to="/" className="brand small"><img src="/elf.svg" alt="" width={30} height={30} /><span>Elf on Duty</span></Link><div className="top-actions"><Link to="/ask" className="ask-link" aria-current={at === "/ask" ? "page" : undefined}><MessageCircle size={18} aria-hidden />Ask your Elf</Link><ThemeButton /><Bells /></div></div>
        <main id="main" tabIndex={-1} onMouseDownCapture={guard} onClickCapture={guard} onSubmitCapture={guard}>{page}</main>
        <Footer path={at} />
      </div>
      <button className="fab" onClick={pick} aria-label="Upload documents"><Upload size={22} /></button>
      {blocked && <Dialog title="Demo only" onClose={() => setBlocked(false)}><p>{saved ? "This works in your own account. In the demo, you can hand over the sample papers on Home and pick a question in Ask your Elf." : "This works in your own account. In the demo, you can upload a sample paper, ask your Elf anything and change dates or details."}</p><div className="row end"><button className="btn primary" onClick={() => { setBlocked(false); if (me.back) onOut(); else go("/signup"); }}>{me.back ? "Back to my account" : "Sign up"}</button></div></Dialog>}
      {over && <div className="drop"><div><Elf mood="working" size={130} /><h2>Hand it over</h2><p>PDF, PNG or JPG, up to 15 MB each</p></div></div>}
    </div>
  );
}

/** The footer's pages for someone who hasn't signed in or opened the demo. */
function PublicInfo({ path }: { path: string }) {
  useEffect(() => { document.title = `${infoTitle(path)} · Elf on Duty`; return () => { document.title = "Elf on Duty"; }; }, [path]);
  return <div className="outside"><div className="topbar plain-top"><Link to="/" className="brand"><img src="/elf.svg" alt="" width={34} height={34} /><span>Elf on Duty</span></Link></div><main><InfoPage key={path} path={path} /></main><Footer path={path} /></div>;
}

function Bells() {
  const { data, reload } = useApi("/notifications"), [open, setOpen] = useState(false), box = useRef<HTMLDivElement>(null);
  useEffect(() => { if (!open) return; const f = (e: Event) => { if (e instanceof KeyboardEvent ? e.key === "Escape" : !box.current?.contains(e.target as Node)) setOpen(false); }; document.addEventListener("pointerdown", f); document.addEventListener("keydown", f); return () => { document.removeEventListener("pointerdown", f); document.removeEventListener("keydown", f); }; }, [open]);
  const list = (data?.notifications ?? []) as any[];
  return <div className="bells" ref={box}>
    <button className="icon" aria-expanded={open} aria-label={`Reminders${data?.unread ? `, ${data.unread} new` : ""}`} onClick={() => { setOpen(!open); if (!open && data?.unread) void api("/notifications/read", { method: "POST" }).then(reload); }}><Bell size={20} />{data?.unread > 0 && <b key={data.unread}>{data.unread}</b>}</button>
    {open && <div className="popover"><h3>Reminders</h3>{list.length ? <ul>{list.slice(0, 20).map((n) => <li key={n.id}><button onClick={() => { setOpen(false); go(n.document_id ? `/documents/${n.document_id}` : /^(app|email):(case|chase|mail):/.test(n.dedupe_key) ? "/cases" : "/deadlines"); }}><strong>{n.subject}</strong><small>{n.channel === "email" ? ({ sent: "Emailed", pending: "Email waiting", sending: "Sending email", failed: "Email failed, will retry" } as any)[n.status] : "Shown here"} · {stamp(n.sent_at ?? n.created_at)}</small></button></li>)}</ul> : <p>No reminders yet. They'll appear here as dates get close.</p>}</div>}
  </div>;
}

function Welcome({ onDone }: { onDone: () => void }) {
  const [busy, run] = useBusy(), [open, setOpen] = useState(true);
  useEffect(() => { void api("/signin").then((r) => setOpen(r.signup)).catch(() => {}); }, []);
  const demo = () => run(async () => { await api("/demo", { body: { timezone } }); go("/"); onDone(); });
  return <div className="outside"><div className="welcome"><div className="welcome-in">
    <Elf size={190} mood={busy ? "working" : "on_duty"} />
    <h1>Your paperwork takes care of itself.</h1>
    <p className="lead">Hand your Elf a receipt, bill or warranty. It reads it, remembers it, and wakes up on its own to warn you before a date slips past.</p>
    <div className="row middle enter">{open && <button className="btn primary big" onClick={() => go("/signup")}>Sign up</button>}<button className={`btn big ${open ? "" : "primary"}`} onClick={() => go("/signin")}>Sign in</button></div>
    <button className="textbtn" disabled={busy} onClick={demo}>{busy ? "Setting out sample paperwork" : "Or try the demo, no account needed"}</button>
  </div></div><Footer /></div>;
}

function Setup({ onDone }: { onDone: () => void }) {
  const [token] = useState(() => location.hash.slice(1)), [name, setName] = useState(""), [user, setUser] = useState(""), [phrase, setPhrase] = useState(""), [err, setErr] = useState("");
  const save = async (e: FormEvent) => { e.preventDefault(); setErr(""); try { await api("/setup", { body: { token, name, username: user, password: phrase, timezone } }); go("/"); onDone(); toast("All set. Your Elf is on duty."); changed(); } catch (x) { setErr((x as Error).message); } };
  return <div className="welcome"><div className="welcome-in"><Elf size={150} /><h1>Meet your Elf</h1><p className="lead">Tell it who it's working for, and choose how you'll sign in.</p>
    <form onSubmit={save}><label htmlFor="n">Your name</label><input id="n" required maxLength={60} autoComplete="given-name" value={name} onChange={(e) => setName(e.target.value)} /><label htmlFor="un">Username</label><input id="un" required autoComplete="username" {...USERNAME} value={user} onChange={(e) => setUser(e.target.value)} /><label htmlFor="s">Password</label><input id="s" type="password" required minLength={10} autoComplete="new-password" value={phrase} onChange={(e) => setPhrase(e.target.value)} aria-describedby="sh" /><p id="sh" className="fine left">At least 10 characters. Add a recovery email in Settings afterwards.</p><p className="field-error" role="alert">{err}</p><button className="btn primary">Start</button></form></div></div>;
}

createRoot(document.getElementById("root")!).render(<><App /><Toasts /></>);
