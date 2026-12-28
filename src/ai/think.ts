import { z } from "zod";
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import type { BetaRunnableTool } from "@anthropic-ai/sdk/lib/tools/BetaRunnableTool";
import { config } from "../config.ts";
import { call, ConnectorError, connector } from "../connectors/gateway.ts";
import { AiError, checkStop, claude, explainAiError } from "./client.ts";

/**
 * The three ways the Elf uses a model: fill in a form, write a line, or work with tools.
 * Gemini is used when its connector is connected, otherwise Claude. Everything around the model stays the same.
 */
export interface Paper { mime: string; bytes: Buffer }
interface Job { system: string; text: string; effort: "low" | "medium"; maxTokens: number }
type Tool = BetaRunnableTool<any>;
export interface Turn { role: "user" | "assistant"; text: string }

export const usesGemini = async () => config.onSprite && (await connector("gemini")).state === "connected";

/* ---------- Gemini (generateContent, the endpoint Fly's connector forwards) ---------- */
interface Part { text?: string; thought?: boolean; inlineData?: { mimeType: string; data: string }; functionCall?: { id?: string; name: string; args?: unknown }; functionResponse?: object; [k: string]: unknown }
interface Content { role: "user" | "model"; parts: Part[] }
interface Answer { content: Content; model: string }
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function explainGemini(e: unknown): AiError {
  if (e instanceof AiError) return e;
  console.error("gemini error:", e instanceof Error ? e.message : e);
  if (e instanceof ConnectorError) {
    if (e.status === 429) return new AiError("Gemini's free allowance is used up for now. I'll try again on my next shift.", true, true);
    if (e.status === 401 || e.status === 403 || /API key/i.test(e.message)) return new AiError("Gemini turned down the connection. Check its connector.", true, true);
    if (e.status === 400) return new AiError("Gemini couldn't open this file. It may be damaged, password-protected or too long.");
    return new AiError("I couldn't reach Gemini. I'll try again on my next shift.", true);
  }
  return new AiError("I couldn't make sense of the result. Trying again usually helps.", true);
}

/** Tries each model in turn when one is overloaded or its free allowance is used up. `only` keeps a tool conversation on the model that started it. */
async function gemini(system: string, contents: Content[], effort: Job["effort"], extra: { config?: object; tools?: object[] } = {}, only?: string): Promise<Answer> {
  const body = JSON.stringify({ systemInstruction: { parts: [{ text: system }] }, contents, tools: extra.tools, generationConfig: { thinkingConfig: { thinkingLevel: effort }, ...extra.config } });
  const models = only ? [only] : config.geminiModels;
  for (let round = 1; ; round++) {
    for (const model of models) {
      try {
        const r = await call("gemini", `/v1beta/models/${model}:generateContent`, { method: "POST", headers: { "content-type": "application/json" }, body, timeout: 40_000 });
        const j = (await r.json()) as { candidates?: { content?: Content; finishReason?: string }[]; promptFeedback?: { blockReason?: string } };
        const c = j.candidates?.[0];
        if (j.promptFeedback?.blockReason || ["SAFETY", "PROHIBITED_CONTENT", "BLOCKLIST", "SPII", "RECITATION"].includes(c?.finishReason ?? "")) throw new AiError("Gemini declined to process this one.");
        if (c?.finishReason === "MAX_TOKENS") throw new AiError("This one is too long for me to work through in one go.");
        if (!c?.content?.parts?.length) throw new Error(`gemini ended with ${c?.finishReason}`);
        return { content: { role: "model", parts: c.content.parts }, model };
      } catch (e) {
        const busy = e instanceof ConnectorError && [0, 429, 500, 503].includes(e.status); // 0: no answer in time
        if (!busy || (round === 2 && model === models.at(-1))) throw e;
      }
    }
    await pause(round * 4000);
  }
}
const textOf = (a: Answer) => a.content.parts.filter((p) => !p.thought).map((p) => p.text ?? "").join("").trim();
function schemaOf(s: z.ZodType) { const { $schema: _, ...rest } = z.toJSONSchema(s) as Record<string, unknown>; return rest; }

/* ---------- What the rest of the app calls ---------- */
export async function fillIn<T extends z.ZodType>(job: Job & { shape: T; paper?: Paper }): Promise<z.infer<T>> {
  if (await usesGemini()) {
    try {
      const paper: Part[] = job.paper ? [{ inlineData: { mimeType: job.paper.mime, data: job.paper.bytes.toString("base64") } }] : [];
      const a = await gemini(job.system, [{ role: "user", parts: [...paper, { text: job.text }] }], job.effort, { config: { responseMimeType: "application/json", responseJsonSchema: schemaOf(job.shape) } });
      return job.shape.parse(JSON.parse(textOf(a)));
    } catch (e) { throw explainGemini(e); }
  }
  try {
    const { client, base } = await claude();
    const p = job.paper, data = p?.bytes.toString("base64") ?? "";
    const file: Anthropic.Beta.BetaContentBlockParam[] = !p ? [] : p.mime === "application/pdf"
      ? [{ type: "document", source: { type: "base64", media_type: "application/pdf", data } }]
      : [{ type: "image", source: { type: "base64", media_type: p.mime as "image/png" | "image/jpeg", data } }];
    const r = await client.beta.messages.parse({
      ...base, max_tokens: job.maxTokens, system: job.system, output_config: { effort: job.effort, format: betaZodOutputFormat(job.shape) },
      messages: [{ role: "user", content: [...file, { type: "text", text: job.text }] }],
    });
    checkStop(r.stop_reason);
    if (!r.parsed_output) throw new Error("empty result");
    return r.parsed_output as z.infer<T>;
  } catch (e) { throw explainAiError(e); }
}

export async function writeLine(job: Job): Promise<string> {
  if (await usesGemini()) {
    try { return textOf(await gemini(job.system, [{ role: "user", parts: [{ text: job.text }] }], job.effort)); }
    catch (e) { throw explainGemini(e); }
  }
  try {
    const { client, base } = await claude();
    const r = await client.beta.messages.create({ ...base, max_tokens: job.maxTokens, output_config: { effort: job.effort }, system: job.system, messages: [{ role: "user", content: job.text }] });
    checkStop(r.stop_reason);
    return r.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("").trim();
  } catch (e) { throw explainAiError(e); }
}

const MAX_ROUNDS = 12;
/** Lets the model look things up with the given tools until it answers. Returns "" if it never does. */
export async function workWithTools(system: string, context: string, turns: Turn[], tools: Tool[]): Promise<string> {
  if (await usesGemini()) {
    try {
      const contents: Content[] = turns.map((t) => ({ role: t.role === "user" ? "user" : "model", parts: [{ text: t.text }] }));
      const functionDeclarations = tools.map((tool) => {
        const t = tool as unknown as { name: string; description: string; input_schema: Record<string, unknown> }, { $schema: _, ...schema } = t.input_schema;
        return { name: t.name, description: t.description, parametersJsonSchema: schema };
      });
      let model: string | undefined;
      for (let round = 0; round < MAX_ROUNDS; round++) {
        const a: Answer = await gemini(`${system}\n\n${context}`, contents, "medium", { tools: [{ functionDeclarations }] }, model);
        model = a.model;
        contents.push(a.content); // unchanged: it carries signatures the next request needs
        const calls = a.content.parts.flatMap((p) => (p.functionCall ? [p.functionCall] : []));
        if (!calls.length) return textOf(a);
        const results: Part[] = [];
        for (const c of calls) {
          let response: object;
          try {
            const tool = tools.find((t) => "name" in t && t.name === c.name);
            if (!tool) throw new Error(`There is no tool called ${c.name}.`);
            response = { result: String(await tool.run(tool.parse(c.args ?? {}))) };
          } catch (e) {
            if (e instanceof AiError) throw e;
            response = { error: e instanceof Error ? e.message.slice(0, 500) : "That didn't work." };
          }
          results.push({ functionResponse: { ...(c.id ? { id: c.id } : {}), name: c.name, response } });
        }
        contents.push({ role: "user", parts: results });
      }
      return "";
    } catch (e) { throw explainGemini(e); }
  }
  try {
    const { client, base } = await claude();
    const final = await client.beta.messages.toolRunner({
      ...base, max_tokens: 16_000, max_iterations: MAX_ROUNDS, thread: false, tools, output_config: { effort: "medium" },
      system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }, { type: "text", text: context }],
      messages: turns.map((t) => ({ role: t.role, content: t.text })),
    });
    checkStop(final.stop_reason);
    return final.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("").trim();
  } catch (e) { throw explainAiError(e); }
}
