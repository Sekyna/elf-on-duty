import { useEffect, useState, type ReactNode } from "react";
import { api } from "../api.ts";
import { Link } from "../ui.tsx";

/** Set to true once the GitHub repository is public and private vulnerability reporting is on. Until then these links would not open. */
const REPO_PUBLIC: boolean = true;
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
    <h2>Getting started</h2><p>Sign up with a username, an email address and a password, then upload a receipt, bill or warranty. If you don't have one to hand, Home has a sample receipt and warranty you can download and use.</p>
    <h2>Confirming your email</h2><p>Open the link in the email I send you. Check your spam folder if you can't see it. You can ask for a new link at the top of the page.</p>
    <h2>Forgot your password?</h2><p>Choose Forgot password on the sign-in page. This needs a confirmed email address.</p>
    <h2>Daily limits</h2><p>The app runs on free AI services, so everyone shares a daily allowance. When it runs out, your papers wait in the queue and questions have to wait until midnight UTC. You can approve up to three emails to companies a day.</p>
    <h2>Trying the demo</h2><p>The demo needs no account. Hand over the sample receipt and warranty on Home, then pick a question in Ask your Elf. Anything that would add, change or send something shows a "Demo only" message. To start again, open Settings and choose Start the demo again.</p>
    <h2>Deleting your account</h2><p>Open Settings, then choose Delete my account at the bottom.</p>
    <h2>Still stuck?</h2><Contact /></> },
  "/status": { label: "System status", title: "System status", body: () => <Status /> },
  "/terms": { label: "Terms of use", title: "Terms of use", body: () => <>
    <p>Elf on Duty is a personal project made for a hackathon. By using it, you agree to the points below.</p>
    <h2>Don't upload anything private</h2><p>Free AI services read what you upload, and may keep it. Leave out bank details, identity papers, medical papers and anything you wouldn't want a stranger to see.</p>
    <h2>Emails to companies</h2><p>Nothing is sent until you approve it. Only write to a company about your own business with them. Don't use the app for spam, or to pretend to be someone else.</p>
    <h2>Check anything important yourself</h2><p>AI can misread a document. Check dates, amounts and draft emails against the original before you rely on them. Nothing here is legal, financial or tax advice.</p>
    <h2>Please be fair</h2><p>Don't try to break the app, get into someone else's workspace, or overload it.</p>
    <h2>No guarantees</h2><p>The app is free and provided as it is. It may change, stop working or be taken down at any time, so keep your own copies. Accounts that break these rules can be removed. Accounts that never confirm an email address are deleted after 14 days without use, and demos after three.</p></> },
  "/security": { label: "Report a security issue", title: "Report a security issue", body: () => <>
    <p>If you find a way to see someone else's papers, get past the demo limits or make the app send something it shouldn't, please report it privately before telling anyone else.</p>
    <h2>What to include</h2><p>The page you were on, the steps you took and what happened. Leave out passwords and private documents.</p>
    <h2>Where to send it</h2><Contact security /></> },
  "/privacy": { label: "Privacy", title: "Privacy", body: () => <>
    <h2>If you sign up</h2><p>The app keeps your name, username, email address, timezone, the papers you upload and what you do in your workspace. They're on the app's own computer at Fly.io. Your password is stored only as a one-way code. Other people who use the app can't see your workspace.</p>
    <p>The person who runs the app could technically get to what is stored there, and to the Elf's email inbox, which everyone's messages to and from companies pass through.</p>
    <h2>What goes to other services</h2><p>Your papers and questions go to AI models through OpenRouter, with Cloudflare as a backup. The companies behind the OpenRouter models may use them to improve their products, and people may review them. Emails go through AgentMail. If you use the microphone or Listen, the recording or the text goes to Deepgram, and this app doesn't keep the recording.</p>
    <h2>Deleting your data</h2><p>Delete my account in Settings removes your workspace straight away. It can't take back what was already sent to other services or companies, and copies of emails stay in the Elf's inbox.</p>
    <h2>If you're trying the demo</h2><p>You don't give a name or an email address. The app creates a private workspace with sample papers and keeps your timezone and what you do there. It's deleted after about three days without use. Demo answers were saved earlier, so nothing you do in the demo is sent to an AI service, and the demo sends no email.</p>
    <h2>Tracking</h2><p>The app has no ads or visitor tracking. Fly.io hosts it, so visits pass through its network under its own privacy policy.</p></> },
  "/cookies": { label: "Cookies", title: "Cookies", body: () => <>
    <p>The app's main cookie is called <strong>elf_session</strong>. It keeps you signed in, or keeps your demo open. It lasts two days for a demo and 30 days for an account, and it's removed when you sign out.</p>
    <p>If you open the demo while signed in, a second cookie called <strong>elf_back</strong> remembers your account, so you can go back to it. It's removed when you leave the demo.</p>
    <p>If you choose dark mode, that choice is kept in this browser. It isn't a cookie and it's never sent to the app.</p>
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
