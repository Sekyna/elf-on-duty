import { get, now, run, tx } from "./db.ts";
import { log } from "./activity.ts";
import { reserveMail } from "./allowance.ts";
import { UserError } from "./storage.ts";
import { attachmentsFor } from "./notifications.ts";
import { recordSent } from "./cases.ts";
import { mailReady, sendToCompany } from "./connectors/agentmail.ts";
import { ConnectorError } from "./connectors/gateway.ts";
import type { Action, User } from "./types.ts";

export function mustAction(user: User, id: string): Action {
  const a = get<Action>("SELECT * FROM actions WHERE id = ? AND user_id = ?", id, user.id);
  if (!a) throw new UserError("I can't find that draft.", 404);
  return a;
}

/** The only path by which mail reaches a company. Called from the Approve button's route and nowhere else. */
export async function approveAndSend(user: User, id: string, seenAt: string): Promise<Action> {
  const a = mustAction(user, id);
  if (user.kind === "demo") throw new UserError("Demo workspaces can't send real email. In your own workspace, this is where it would go out.", 403);
  if (user.kind === "member" && !get("SELECT 1 FROM users WHERE id=? AND recovery_email IS NOT NULL", user.id)) throw new UserError("Confirm your email address first. The link is in the email I sent you, and you can ask for a new one at the top of the page.", 403);
  if (a.updated_at !== seenAt) throw new UserError("This draft changed since you opened it. Please read it again before approving.", 409);
  if (!a.to_email) throw new UserError("Add who this should go to first.");
  if (/\[[^\]]+\]/.test(a.body + a.subject)) throw new UserError("There's still a [placeholder] to fill in before this can go out.");
  if (!(await mailReady())) throw new UserError("The email connector isn't connected yet, so I can't send this. You can open it in your own email app instead.", 503);
  tx(() => {
    if (!run("UPDATE actions SET status='sending', approved_at=?, updated_at=? WHERE id=? AND status IN ('awaiting_approval','failed') AND updated_at=?", now(), now(), id, seenAt)) throw new UserError("This one has already been handled.", 409);
    reserveMail(user, true); // over the limit, the draft goes back to how it was
  });
  log(user.id, "approved", `You approved "${a.subject}".`);
  try {
    const files = attachmentsFor(user.id, JSON.parse(a.document_ids));
    if (files.left.length) throw new ConnectorError(`Too large to attach: ${files.left.join(", ")}. Remove it from the draft or send it yourself.`, 413);
    const sent = await sendToCompany({ to: a.to_email, subject: a.subject, text: a.body, attachments: files.list }, a.reply_to_id);
    run("UPDATE actions SET status='sent', provider_id=?, error=NULL, updated_at=? WHERE id=?", sent.id, now(), id);
    log(user.id, "sent", `Sent "${a.subject}" to ${a.to_email}.`);
    try { recordSent(user, a, sent); } catch (e) { console.error("opening the case failed:", e); } // it has gone out: never mark it as failed
  } catch (e) {
    // If we can't tell whether it went out, say so. Never risk sending a claim twice.
    const unsure = e instanceof ConnectorError && e.ambiguous;
    const msg = unsure ? "I lost contact while sending, so I can't tell if it went out. Please check before sending it again." : e instanceof ConnectorError ? e.message : "It couldn't be prepared for sending.";
    run("UPDATE actions SET status=?, error=?, updated_at=? WHERE id=?", unsure ? "unknown" : "failed", msg, now(), id);
    log(user.id, "sent", unsure ? `Not sure whether "${a.subject}" was sent.` : `Couldn't send "${a.subject}".`, { status: "error" });
  }
  return mustAction(user, id);
}
