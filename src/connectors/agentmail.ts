import { call, connector } from "./gateway.ts";
import { getMeta, setMeta } from "../db.ts";

export interface Mail { to: string; subject: string; text: string; html?: string; replyTo?: string; attachments?: { filename: string; content_type: string; content: string }[] }

export const mailStatus = (fresh = false) => connector("agentmail", fresh);
export const mailReady = async () => (await mailStatus()).state === "connected";

/** The Elf's own address. `client_id` makes creation idempotent, so a lost response can't create a second inbox. */
export async function elfInbox(): Promise<string> {
  const known = getMeta("agentmail_inbox");
  if (known) return known;
  const r = await call("agentmail", "/v0/inboxes", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_id: "elf-on-duty", display_name: "Your Elf on Duty" }),
  });
  const id = ((await r.json()) as { inbox_id: string }).inbox_id;
  setMeta("agentmail_inbox", id);
  return id;
}

export async function sendMail(m: Mail): Promise<string> { return (await post("messages/send", { to: m.to, subject: m.subject, text: m.text, html: m.html, reply_to: m.replyTo, attachments: m.attachments })).id; }

export interface Sent { id: string; thread: string | null }
/** Mail to a company. Replies come back to the Elf's own inbox, in the same thread when it answers something. */
export const sendToCompany = (m: Mail, answering: string | null): Promise<Sent> =>
  answering ? post(`messages/${encodeURIComponent(answering)}/reply`, { to: [m.to], text: m.text, attachments: m.attachments })
    : post("messages/send", { to: m.to, subject: m.subject, text: m.text, attachments: m.attachments });

async function post(path: string, body: object): Promise<Sent> {
  const inbox = await elfInbox();
  const r = await call("agentmail", `/v0/inboxes/${encodeURIComponent(inbox)}/${path}`, {
    method: "POST", headers: { "content-type": "application/json" }, timeout: 45_000,
    body: JSON.stringify(body),
  });
  const j = (await r.json()) as { message_id: string; thread_id?: string };
  return { id: j.message_id, thread: j.thread_id ?? null };
}

export interface Incoming {
  message_id: string; thread_id: string; labels: string[]; timestamp: string; from: string; subject?: string; text?: string; html?: string; extracted_text?: string;
  in_reply_to?: string; references?: string[]; attachments?: { filename?: string }[];
}
/** Newest first. Spam and unauthenticated senders are left out by AgentMail unless asked for. */
export async function listMail(after: string): Promise<Incoming[]> {
  const inbox = await elfInbox(), out: Incoming[] = [];
  let page: string | undefined;
  for (let i = 0; i < 4; i++) {
    const q = new URLSearchParams({ limit: "50", after, ...(page ? { page_token: page } : {}) });
    const j = (await (await call("agentmail", `/v0/inboxes/${encodeURIComponent(inbox)}/messages?${q}`)).json()) as { messages?: Incoming[]; next_page_token?: string };
    out.push(...(j.messages ?? []));
    if (!(page = j.next_page_token)) break;
  }
  return out;
}
export async function getMail(id: string): Promise<Incoming> {
  return (await (await call("agentmail", `/v0/inboxes/${encodeURIComponent(await elfInbox())}/messages/${encodeURIComponent(id)}`)).json()) as Incoming;
}
