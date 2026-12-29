import { useEffect, useState, type ReactNode } from "react";
import { api } from "../api.ts";
import { Link } from "../ui.tsx";

/** Set to true once the GitHub repository is public and private vulnerability reporting is on. Until then these links would not open. */
const REPO_PUBLIC: boolean = false;
const REPO = "https://github.com/Sekyna/elf-on-duty";

const Contact = ({ security = false }: { security?: boolean }) => !REPO_PUBLIC
  ? <p>There's no public place to report this yet. For now, tell the person who shared this app with you.</p>
  : security
    ? <p>Use the <a href={`${REPO}/security/advisories/new`} target="_blank" rel="noreferrer">private report form on GitHub</a>. Only the owner can see it. You need a GitHub account.</p>
    : <p>Open an issue on <a href={`${REPO}/issues`} target="_blank" rel="noreferrer">the GitHub issues page</a>. Issues are public, so leave out private details. You need a GitHub account.</p>;

function Status() {
  const [state, setState] = useState<"checking" | "up" | "down">("checking"), [at, setAt] = useState("");
  const check = () => { setState("checking"); void api("/health").then((r) => setState(r.ok ? "up" : "down")).catch(() => setState("down")).finally(() => setAt(new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }))); };
  useEffect(check, []);
  return <>
    <p role="status"><span className={`tag ${state === "up" ? "" : state === "down" ? "bad" : "faint"}`}>{state === "up" ? "The app is answering" : state === "down" ? "The app isn't answering" : "Checking"}</span>{at && state !== "checking" && ` Checked at ${at}.`}</p>
    <p>This is a live check of the web app only. It doesn't test scheduled checks or email. When you're signed in, Activity lists every check your Elf made and anything that went wrong.</p>
    <p>The app sleeps when nobody is using it, so the first page can take a few seconds to open.</p>
    <p>It runs on Fly.io. If nothing loads, look at <a href="https://status.flyio.net" target="_blank" rel="noreferrer">Fly.io's status page</a>.</p>
    <button type="button" data-demo-ok className="btn" disabled={state === "checking"} onClick={check}>Check again</button>
  </>;
}

const PAGES: Record<string, { label: string; title: string; body: () => ReactNode }> = {
  "/support": { label: "Support", title: "Support", body: () => <>
    <h2>Trying the demo</h2><p>Choose Try the demo, hand over the sample receipt and warranty on Home, then ask your Elf about them. You can also upload a sample paper of your own. Sending email, the wake-up times and account settings show a "Demo only" message.</p>
    <h2>If an answer says it was saved</h2><p>Visitors share a daily allowance for live answers. When it runs out, the sample papers and suggested questions open results saved from an earlier real run, and say so. The allowance starts again at midnight UTC.</p>
    <h2>Starting over</h2><p>Open Settings and choose Start the demo again. You get a fresh set of sample papers.</p>
    <h2>Getting an account</h2><p>Sign-ups aren't open yet. For now, only the owner has an account.</p>
    <h2>Still stuck?</h2><Contact /></> },
  "/status": { label: "System status", title: "System status", body: () => <Status /> },
  "/terms": { label: "Terms of use", title: "Terms of use", body: () => <>
    <p>Elf on Duty is a personal project made for a hackathon. By using it, you agree to the points below.</p>
    <h2>Use the demo for looking around</h2><p>It uses made-up companies and sample papers. Please don't upload private documents or type private details into it, because they go to a free AI service.</p>
    <h2>Check anything important yourself</h2><p>AI can misread a document. Check dates, amounts and draft emails against the original before you rely on them. Nothing here is legal, financial or tax advice.</p>
    <h2>Please be fair</h2><p>Don't try to break the app, get into someone else's workspace, or overload it.</p>
    <h2>No guarantees</h2><p>The app is free and provided as it is. It may change, stop working or be taken down at any time, and demo workspaces are deleted.</p></> },
  "/security": { label: "Report a security issue", title: "Report a security issue", body: () => <>
    <p>If you find a way to see someone else's papers, get past the demo limits or make the app send something it shouldn't, please report it privately before telling anyone else.</p>
    <h2>What to include</h2><p>The page you were on, the steps you took and what happened. Leave out passwords and private documents.</p>
    <h2>Where to send it</h2><Contact security /></> },
  "/privacy": { label: "Privacy", title: "Privacy", body: () => <>
    <h2>If you're trying the demo</h2><p>You don't give a name or an email address. The app creates a private workspace with sample papers and keeps your timezone, so dates are right, and what you do in that workspace. It's deleted after about three days without use.</p>
    <p>Papers you hand over and questions you ask are sent to free outside AI services. Some may keep them, use them to improve its products and have people review them. Please use sample papers only. If you use the microphone or Listen, the recording or answer goes to a speech service, which is told not to train on it. This app doesn't keep recordings. The demo sends no email.</p>
    <h2>The owner's account</h2><p>Documents and history are kept on the app's own computer at Fly.io. To do its work, the app also sends documents, questions and approved emails to outside AI, storage, email and speech services. Voice recordings aren't kept by this app.</p>
    <h2>Tracking</h2><p>The app has no ads or visitor tracking. Fly.io hosts it, so visits pass through its network under its own privacy policy.</p></> },
  "/cookies": { label: "Cookies", title: "Cookies", body: () => <>
    <p>The app uses one cookie, called <strong>elf_session</strong>. It keeps you signed in, or keeps your demo open. It lasts two days for a demo and 30 days for an account, and it's removed when you sign out.</p>
    <p>There are no advertising or tracking cookies, so there's nothing to switch off.</p></> },
};
export const isInfo = (path: string) => path in PAGES;
export const infoTitle = (path: string) => PAGES[path]?.title;

export function InfoPage({ path }: { path: string }) {
  const p = PAGES[path]!;
  return <article className="info"><h1>{p.title}</h1>{p.body()}</article>;
}

export function Footer({ path }: { path?: string }) {
  return <footer className="site-foot"><ul>{Object.entries(PAGES).map(([to, p]) => <li key={to}><Link to={to} aria-current={path === to ? "page" : undefined}>{p.label}</Link></li>)}<li>© 2026 Elf on Duty</li></ul></footer>;
}
