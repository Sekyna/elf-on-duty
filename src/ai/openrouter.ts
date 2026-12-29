import { config } from "../config.ts";
import { connectionTo, ConnectorError } from "../connectors/gateway.ts";
import type { User } from "../types.ts";
import { AsyncLocalStorage } from "node:async_hooks";
import { AiError, spendRequest } from "./client.ts";

/**
 * A free model on OpenRouter. The owner and visitors share its daily allowance (see spendRequest). OpenRouter lists the
 * free version as one that may train on what it is sent, so the app asks for sample papers only. Measured on the
 * sample papers, it reads best with the JSON Schema written into the prompt rather than enforced by the API.
 */
export interface Message { role: "system" | "user" | "assistant" | "tool"; content: unknown; tool_calls?: { id: string; type: "function"; function: { name: string; arguments: string } }[]; tool_call_id?: string; annotations?: any[] }
const HOST = "openrouter.ai";

export const openrouter = (fresh = false) => connectionTo(HOST, fresh);
export async function usesOpenRouter(user: User): Promise<boolean> {
  return (user.kind === "owner" || config.demo.liveAi) && !!config.openrouterModel && !!(await openrouter());
}
/** Whose work a request is for, so it can be counted. */
export const onBehalfOf = new AsyncLocalStorage<User>();
/** This model can't open the paper, but another one might. */
export class CantRead extends AiError {}

export async function askRouter(messages: Message[], quick: boolean, extra: { tools?: object[]; plugins?: object[] } = {}): Promise<Message> {
  const base = await openrouter();
  if (!base) throw new ConnectorError("The openrouter connector isn't connected.", 0);
  const body = JSON.stringify({ model: config.openrouterModel, ...(config.openrouterBackup ? { models: [config.openrouterModel, config.openrouterBackup] } : {}), messages, max_tokens: 8000, reasoning: { effort: "low" }, ...extra });
  const waits = quick ? [3000] : [3000, 8000]; // no long waits when another AI is ready
  for (let i = 0; ; i++) {
    let r: Response, j: any;
    const user = onBehalfOf.getStore();
    if (user) spendRequest(user); // failed tries count too
    try {
      r = await fetch(`${base}/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json" }, body, signal: AbortSignal.timeout(60_000) });
      j = await r.json();
    } catch (e) { throw new ConnectorError(`openrouter did not answer: ${(e as Error).message}`, 0); }
    const status = r.ok ? Number(j.error?.code ?? 200) : r.status;
    if (status === 200) {
      if (config.openrouterBackup && j.model === config.openrouterBackup) console.log("openrouter: the backup model answered");
      const c = j.choices?.[0];
      if (c?.finish_reason === "content_filter" || c?.message?.refusal) throw new AiError("The AI declined to process this one.");
      if (!c?.message || c.finish_reason === "length") throw new Error(`openrouter ended with ${c?.finish_reason}`);
      return c.message;
    }
    // The free model is shared, so "busy" usually clears in seconds. The daily limit doesn't, and says so.
    const text = JSON.stringify(j.error ?? j).slice(0, 300);
    if (![429, 502, 503].includes(status) || /per-day/.test(text) || i === waits.length) throw new ConnectorError(`openrouter answered ${status}: ${text}`, status);
    await new Promise((ok) => setTimeout(ok, waits[i]! * config.retryWait));
  }
}

/** Fills in a form. PDFs are turned into text first (the model can't open them), so a scan without text is refused. */
export async function routerForm(quick: boolean, system: string, text: string, schema: object, paper?: { mime: string; bytes: Buffer }): Promise<unknown> {
  const pdf = paper?.mime === "application/pdf", data = paper && `data:${paper.mime};base64,${paper.bytes.toString("base64")}`;
  const file = !paper ? [] : pdf ? [{ type: "file", file: { filename: "paper.pdf", file_data: data } }] : [{ type: "image_url", image_url: { url: data } }];
  const m = await askRouter([
    { role: "system", content: `${system}\n\nReply with one JSON object only, no code fences, matching this JSON Schema:\n${JSON.stringify(schema)}` },
    { role: "user", content: [...file, { type: "text", text }] },
  ], quick, pdf ? { plugins: [{ id: "file-parser", pdf: { engine: "cloudflare-ai" } }] } : {});
  if (pdf && !hasText(m.annotations)) throw config.gemini ? new CantRead("This looks like a scan, and only Gemini can read those. I'll try again on my next shift.", true, true) : new CantRead("This PDF looks like a scan, and I can't read the words in it. Try a PDF with real text, or a clear photo.");
  const s = String(m.content ?? "");
  return JSON.parse(s.slice(s.indexOf("{"), s.lastIndexOf("}") + 1));
}

/** The parser lists the file's own details, then what the pages say under "## Contents". Without real words there, the model would be guessing. */
export function hasText(annotations: any[] | undefined): boolean {
  const parts = (annotations ?? []).flatMap((a) => (a?.type === "file" ? a.file?.content ?? [] : []));
  return parts.map((p: any) => (p?.type === "text" ? String(p.text) : "")).join("\n").replace(/^[^]*?^## Contents$/m, " ").replace(/^### Page \d+$/gm, " ").replace(/<[^>]*>/g, " ").replace(/[^\p{L}\p{N}]/gu, "").length >= 40;
}
