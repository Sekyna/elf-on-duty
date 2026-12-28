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

export async function sendMail(m: Mail): Promise<string> {
  const inbox = await elfInbox();
  const r = await call("agentmail", `/v0/inboxes/${encodeURIComponent(inbox)}/messages/send`, {
    method: "POST", headers: { "content-type": "application/json" }, timeout: 45_000,
    body: JSON.stringify({ to: m.to, subject: m.subject, text: m.text, html: m.html, reply_to: m.replyTo, attachments: m.attachments }),
  });
  return ((await r.json()) as { message_id: string }).message_id;
}
