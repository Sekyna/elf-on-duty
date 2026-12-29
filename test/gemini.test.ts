import "./helpers.ts";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
/** A stand-in for the gateway and Gemini. It proves our plumbing, not Gemini's judgement. */
const seen: any[] = [], models: string[] = []; let script: ((b: any) => { steps?: any[]; status?: number })[] = [];
const srv = http.createServer(async (req, res) => {
  const ch: Buffer[] = []; for await (const c of req) ch.push(c as Buffer);
  res.setHeader("content-type", "application/json");
  if (req.url === "/gw/list") return void res.end(JSON.stringify({ connections: [{ provider: "gemini", gateway_base_url: `${origin}/gem` }], restricted: [], available: [] }));
  const model = /^\/gem\/v1beta\/models\/([\w.-]+):generateContent$/.exec(req.url!)![1]; models.push(model!);
  const b = JSON.parse(Buffer.concat(ch).toString()); seen.push(b);
  const r = script.shift()!(b);
  res.statusCode = r.status ?? 200;
  res.end(JSON.stringify(r.status ? { error: { message: "RESOURCE_EXHAUSTED" } } : { candidates: [{ content: { role: "model", parts: r.steps }, finishReason: "STOP" }] }));
});
await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
const origin = `http://127.0.0.1:${(srv.address() as any).port}`;
Object.assign(process.env, { ELF_DEMO_LIVE_AI: "1", ELF_GEMINI: "1", ELF_ON_SPRITE: "1", ELF_GATEWAY: `${origin}/gw` });
after(() => srv.close());
const { all, get } = await import("../src/db.ts");
const { createUser } = await import("../src/demo.ts");
const { ingest, processDocument } = await import("../src/documents.ts");
const { ask } = await import("../src/ai/chat.ts");
const { explainGemini } = await import("../src/ai/think.ts");
const { ConnectorError } = await import("../src/connectors/gateway.ts");
const { buildSamples, renderSample } = await import("../src/samples.ts");
const u = createUser("demo", "Sam", "UTC"), s = buildSamples("2026-12-28").find((x) => x.key === "laptop-receipt")!;
const out = (t: string) => ({ text: t }), thought = { text: "hmm", thought: true, thoughtSignature: "sig" };
let receipt = "";

test("Gemini reads a PDF into the same checked fields, using the next model when the first is busy", async () => {
  receipt = ingest(u, s.file, await renderSample(s), "upload").doc.id;
  script = [() => ({ status: 503 }), () => ({ steps: [thought, out(JSON.stringify({ doc_type: s.type, title: s.title, summary: s.summary, text: "x", fields: Object.entries(s.fields).map(([key, value]) => ({ key, value, confidence: "high", evidence: value, note: null })) }))] })];
  assert.equal(await processDocument(u, receipt), true);
  const b = seen.at(-1);
  assert.equal(new Set(models).size, 2); assert.equal(b.contents[0].parts[0].inlineData.mimeType, "application/pdf"); assert.equal(b.generationConfig.responseJsonSchema.type, "object"); assert.equal(b.tools, undefined);
});
test("Gemini uses tools, gets its own steps back unchanged, and a bad call doesn't end the answer", async () => {
  const fc = (name: string, args: object, id: string) => ({ functionCall: { name, args, id }, thoughtSignature: id });
  script = [() => ({ steps: [thought, fc("search_documents", { query: "laptop" }, "a"), fc("get_document", {}, "b")] }),
    (b) => {
      assert.deepEqual(b.contents.at(-2).parts[0], thought);
      const [first, second] = b.contents.at(-1).parts.map((p: any) => p.functionResponse); assert.equal(first.id, "a"); assert.ok(second.response.error);
      return { steps: [out(`Bought [[${JSON.parse(first.response.result).documents[0].ref}]].`)] };
    }];
  const r = await ask(u, "My laptop?", () => {}); assert.equal(r.refs[0]!.id, receipt);
});
test("a Gemini draft waits for approval, and there is no tool that sends", async () => {
  script = [() => ({ steps: [{ functionCall: { name: "draft_email", id: "d", args: { kind: "warranty_claim", refs: [receipt.slice(0, 8)], details: "screen flickers" } } }] }),
    () => ({ steps: [out(JSON.stringify({ subject: "Claim", body: "Hello" }))] }), () => ({ steps: [out("Ready to check.")] })];
  const r = await ask(u, "Draft a claim", () => {});
  assert.equal(get<any>("SELECT * FROM actions WHERE id=?", r.actionId!).status, "awaiting_approval");
  assert.ok(!seen.at(-1).tools[0].functionDeclarations.some((t: any) => /send|approve|pay/.test(t.name)));
});
test("the free limit is explained and costs the document no tries", () => {
  const e = explainGemini(new ConnectorError("gemini answered 429", 429)); assert.match(e.message, /free allowance/); assert.equal(e.setup, true);
  assert.equal(all("SELECT 1 FROM documents WHERE status='failed'").length, 0);
});
