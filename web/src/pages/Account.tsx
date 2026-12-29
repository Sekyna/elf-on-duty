import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { api, go } from "../api.ts";
import { Elf } from "../Elf.tsx";
import { toast, useBusy } from "../ui.tsx";

export const USERNAME = { pattern: "[A-Za-z0-9][A-Za-z0-9._\\-]{2,29}", title: "3 to 30 letters, numbers, dots, dashes or underscores, starting with a letter or number", minLength: 3, maxLength: 30, autoCapitalize: "none", spellCheck: false } as const;
const Frame = ({ title, children }: { title: string; children: ReactNode }) => <div className="welcome"><div className="welcome-in"><Elf size={150} /><h1>{title}</h1>{children}</div></div>;

/** Sign in, and ask for a reset link. Until the owner has picked a username, only the password is asked for. */
export function SignIn({ onDone, onBack }: { onDone: () => void; onBack: () => void }) {
  const [mode, setMode] = useState<"in" | "forgot" | "sent">("in"), [named, setNamed] = useState(true), [user, setUser] = useState(""), [pass, setPass] = useState(""), [err, setErr] = useState(""), [busy, setBusy] = useState(false);
  useEffect(() => { void api("/signin").then((r) => setNamed(r.username)).catch(() => {}); }, []);
  const send = (f: () => Promise<void>) => async (e: FormEvent) => { e.preventDefault(); setErr(""); setBusy(true); try { await f(); } catch (x) { setErr((x as Error).message); } finally { setBusy(false); } };
  if (mode === "sent") return <div className="note" role="status"><p>If that matches an account with a confirmed recovery email, a reset link is on its way. It works once, for 30 minutes.</p><button type="button" className="btn" onClick={() => setMode("in")}>Back to sign in</button></div>;
  if (mode === "forgot") return <form onSubmit={send(async () => { await api("/forgot", { body: { who: user } }); setMode("sent"); })}><label htmlFor="w">Username or recovery email</label><input id="w" required autoFocus maxLength={200} autoCapitalize="none" spellCheck={false} autoComplete="username" value={user} onChange={(e) => setUser(e.target.value)} /><p className="field-error" role="alert">{err}</p><div className="row"><button className="btn primary" disabled={busy}>Email me a reset link</button><button type="button" className="btn ghost" onClick={() => { setErr(""); setMode("in"); }}>Back</button></div></form>;
  return <form onSubmit={send(async () => { await api("/login", { body: { username: user, password: pass } }); onDone(); })}>
    {named && <><label htmlFor="u">Username</label><input id="u" required autoFocus maxLength={200} autoCapitalize="none" spellCheck={false} autoComplete="username" value={user} onChange={(e) => setUser(e.target.value)} /></>}
    <label htmlFor="p">Password</label><input id="p" type="password" required autoComplete="current-password" value={pass} onChange={(e) => setPass(e.target.value)} aria-describedby="pe" /><p id="pe" className="field-error" role="alert">{err}</p>
    <div className="row"><button className="btn primary" disabled={busy}>Sign in</button><button type="button" className="btn ghost" onClick={onBack}>Back</button></div>{named && <button type="button" className="textbtn" onClick={() => { setErr(""); setMode("forgot"); }}>Forgot password?</button>}</form>;
}

export function ResetPage({ onDone }: { onDone: () => void }) {
  const [token] = useState(() => location.hash.slice(1)), [pass, setPass] = useState(""), [again, setAgain] = useState(""), [err, setErr] = useState(""), [busy, setBusy] = useState(false);
  const save = async (e: FormEvent) => { e.preventDefault(); if (pass !== again) return setErr("Those passwords don't match."); setErr(""); setBusy(true); try { await api("/reset", { body: { token, password: pass } }); go("/"); onDone(); toast("Password changed. Other devices were signed out."); } catch (x) { setErr((x as Error).message); } finally { setBusy(false); } };
  return <Frame title="Choose a new password"><form onSubmit={save}><label htmlFor="np">New password</label><input id="np" type="password" required autoFocus minLength={10} maxLength={200} autoComplete="new-password" value={pass} onChange={(e) => setPass(e.target.value)} aria-describedby="nh" /><p id="nh" className="fine left">At least 10 characters.</p><label htmlFor="na">New password again</label><input id="na" type="password" required autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} /><p className="field-error" role="alert">{err}</p><div className="row"><button className="btn primary" disabled={busy}>Save password</button><button type="button" className="btn ghost" onClick={() => go("/")}>Cancel</button></div></form></Frame>;
}

export function ConfirmPage() {
  const [token] = useState(() => location.hash.slice(1)), [err, setErr] = useState(""), [done, setDone] = useState(false), [busy, setBusy] = useState(false);
  const yes = async () => { setErr(""); setBusy(true); try { await api("/confirm", { body: { token } }); setDone(true); } catch (x) { setErr((x as Error).message); } finally { setBusy(false); } };
  return <Frame title={done ? "Recovery email confirmed" : "Confirm your recovery email"}><p className="lead">{done ? "If you forget your password, a reset link will go to this address." : "Reset links will go to this address if you ever forget your password."}</p><p className="field-error" role="alert">{err}</p><div className="row middle">{!done && <button className="btn primary" disabled={busy} onClick={yes}>Confirm this address</button>}<button className="btn" onClick={() => go("/")}>Go to Elf on Duty</button></div></Frame>;
}

interface Account { username: string | null; recovery_email: string | null; pending: string | null }
export function AccountPanel({ account: a, demo, reload }: { account: Account; demo: boolean; reload: () => void }) {
  const [user, setUser] = useState(a.username ?? ""), [mail, setMail] = useState(a.recovery_email ?? a.pending ?? ""), [fresh, setFresh] = useState(""), [current, setCurrent] = useState(""), [busy, run] = useBusy();
  const save = async (e: FormEvent) => {
    e.preventDefault(); let confirm = false;
    if (await run(async () => { confirm = (await api("/account", { method: "PUT", body: { current, username: user, recovery_email: mail.trim(), ...(fresh ? { password: fresh } : {}) } })).confirm; })) { setCurrent(""); setFresh(""); reload(); toast(confirm ? "Saved. Open the link I just emailed you to confirm that address." : "Account saved."); }
  };
  return <form className="panel" onSubmit={save}><h2>Your account</h2>
    {!a.username && !demo && <p className="notice">Pick a username. Until you do, your password alone signs you in.</p>}
    <label htmlFor="au">Username</label><input id="au" required autoComplete="username" {...USERNAME} value={user} onChange={(e) => setUser(e.target.value)} />
    <label htmlFor="ar">Recovery email</label><input id="ar" type="email" maxLength={200} autoComplete="email" value={mail} onChange={(e) => setMail(e.target.value)} aria-describedby="ah" />
    <p id="ah" className="quiet">{a.pending ? `Waiting for you to confirm ${a.pending}. Save again to get a new link.` : a.recovery_email ? "Confirmed. Reset links go here if you forget your password." : "Add one so you can get back in if you forget your password."}</p>
    <label htmlFor="af">New password (optional)</label><input id="af" type="password" minLength={10} maxLength={200} autoComplete="new-password" value={fresh} onChange={(e) => setFresh(e.target.value)} placeholder="At least 10 characters" />
    <label htmlFor="ac">Current password</label><input id="ac" type="password" required autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
    <div className="row savegap"><button className="btn primary" disabled={busy}>Save account</button></div></form>;
}
