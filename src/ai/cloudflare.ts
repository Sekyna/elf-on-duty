import { config } from "../config.ts";
import { connectionTo, ConnectorError } from "../connectors/gateway.ts";
import { AiError, spendNeurons } from "./client.ts";
import { CantRead, hasText, onBehalfOf, type Message } from "./openrouter.ts";

/**
 * The last backup: an open model on Cloudflare Workers AI, with a free daily allowance of its own. Cloudflare doesn't
 * train on what it is sent. In tests it answered well but missed a return window on a paper, so it reads
 * papers only when nothing else can, and its dates are marked for checking.
 */
const connection = (fresh = false) => connectionTo("api.cloudflare.com", fresh);
export const usesCloudflare = async (fresh = false) => config.onSprite && !!config.cloudflareModel && !!(await connection(fresh));

async function post(path: string, body: BodyInit, json: boolean): Promise<any> {
  const base = await connection();
  if (!base) throw new ConnectorError("The Cloudflare connector isn't connected.", 0);
  const user = onBehalfOf.getStore();
  if (user) spendNeurons(user, 0); // stops visitors before the request
  let r: Response, j: any;
  try {
    r = await fetch(base + path, { method: "POST", ...(json ? { headers: { "content-type": "application/json" } } : {}), body, signal: AbortSignal.timeout(60_000) });
    j = await r.json();
  } catch (e) { throw new ConnectorError(`cloudflare did not answer: ${(e as Error).message}`, 0); }
  if (user) spendNeurons(user, Number(r.headers.get("cf-ai-neurons")) || 0);
  if (!r.ok) throw new ConnectorError(`cloudflare answered ${r.status}: ${JSON.stringify(j.errors ?? j).replace(/[0-9a-f]{32}/g, "[id]").slice(0, 300)}`, r.status);
  return j;
}

/** This model sometimes writes the inputs of several calls one after another in a single call: {"a":1}{"b":2}. */
export function eachInput(args: unknown): string[] {
  if (typeof args !== "string") return [JSON.stringify(args ?? {})];
  const out: string[] = []; let depth = 0, from = 0, quoted = false;
  for (let i = 0; i < args.length; i++) {
    const ch = args[i];
    if (quoted) { if (ch === "\\") i++; else if (ch === '"') quoted = false; continue; }
    if (ch === '"') quoted = true;
    else if (ch === "{") { if (!depth++) from = i; }
    else if (ch === "}" && depth && !--depth) out.push(args.slice(from, i + 1));
  }
  const good = out.filter((s) => { try { JSON.parse(s); return true; } catch { return false; } });
  return good.length ? good : ["{}"];
}

export async function askCloudflare(messages: Message[], _quick = false, extra: { tools?: object[] } = {}): Promise<Message> {
  // Left to itself, it may answer from an earlier message without looking. So the first step is always a lookup.
  const look = extra.tools && messages.at(-1)?.role !== "tool" ? { tool_choice: "required" } : {};
  const j = await post("/v1/chat/completions", JSON.stringify({ model: config.cloudflareModel, messages, max_tokens: 6000, chat_template_kwargs: { enable_thinking: false }, ...extra, ...look }), true);
  const c = j.choices?.[0], m = c?.message;
  if (c?.finish_reason === "content_filter") throw new AiError("The AI declined to process this one.");
  if (!m || c.finish_reason === "length") throw new Error(`cloudflare ended with ${c?.finish_reason}`);
  const calls = (m.tool_calls ?? []).flatMap((t: any) => eachInput(t.function.arguments).map((a, i) => ({ ...t, id: i ? `${t.id}-${i}` : t.id, function: { ...t.function, arguments: a } })));
  return { role: "assistant", content: m.content ?? "", ...(calls.length ? { tool_calls: calls } : {}) };
}

export async function cloudflareForm(system: string, text: string, schema: object, paper?: { mime: string; bytes: Buffer }): Promise<unknown> {
  const content: object[] = [];
  if (paper?.mime === "application/pdf") {
    const f = new FormData(); f.append("files", new Blob([new Uint8Array(paper.bytes)], { type: paper.mime }), "paper.pdf");
    const words = String((await post("/tomarkdown", f, false)).result?.[0]?.data ?? "");
    if (!hasText([{ type: "file", file: { content: [{ type: "text", text: words }] } }])) throw new CantRead("This PDF looks like a scan, and I can't read the words in it. Try a PDF with real text, or a clear photo.");
    content.push({ type: "text", text: `<document>\n${words}\n</document>` });
  } else if (paper) content.push({ type: "image_url", image_url: { url: `data:${paper.mime};base64,${paper.bytes.toString("base64")}` } });
  const m = await askCloudflare([
    { role: "system", content: `${system}\n\nReply with one JSON object only, no code fences, matching this JSON Schema:\n${JSON.stringify(schema)}` },
    { role: "user", content: [...content, { type: "text", text }] },
  ]);
  const s = String(m.content ?? "");
  return JSON.parse(s.slice(s.indexOf("{"), s.lastIndexOf("}") + 1));
}
