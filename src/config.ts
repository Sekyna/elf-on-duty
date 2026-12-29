import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");

export const config = {
  root,
  dataDir: path.resolve(process.env.ELF_DATA_DIR ?? path.join(root, "data")),
  port: Number(process.env.PORT ?? 8080),
  model: process.env.ELF_MODEL ?? "claude-opus-5-6",
  /** Which AI the owner's work goes to first when both are connected. The other one is the backup. */
  aiFirst: process.env.ELF_AI_FIRST === "gemini" ? "gemini" as const : "openrouter" as const,
  /** Free model on OpenRouter. Set ELF_OPENROUTER_MODEL to nothing to turn it off. */
  openrouterModel: process.env.ELF_OPENROUTER_MODEL ?? "particle-ai/particle-1:free",
  openrouterName: process.env.ELF_OPENROUTER_NAME ?? "Particle 1",
  /** Scales the pauses between retries; tests set it to 0. */
  retryWait: Number(process.env.ELF_RETRY_WAIT ?? 1),
  /** The larger free models were overloaded or took 40 s when measured (28 Dec 2026); Flash-Lite read the samples correctly in seconds. The next one is used when one is overloaded or out of free allowance. */
  geminiModels: (process.env.ELF_GEMINI_MODELS ?? "gemini-3.5-flash-lite,gemini-3.1-flash-lite,gemini-3.6-flash").split(","),
  /** Set to 1 once the Gemini key's project has billing. Until then the app warns against real papers. */
  geminiPaid: process.env.ELF_GEMINI_PAID === "1",
  /** True when running inside a Fly.io Sprite (the platform mounts /.fly). */
  onSprite: fs.existsSync("/.fly/bin") || process.env.ELF_ON_SPRITE === "1",
  gateway: process.env.ELF_GATEWAY ?? "http://sprite.internal/v1/gateway",
  /** The address to put in account emails, when people reach the app through a forwarder. Otherwise, the one the owner was signed in at. */
  publicUrl: process.env.ELF_PUBLIC_URL?.replace(/\/$/, "") || null as string | null,
  automationName: "elf-shift",
  maxUploadBytes: 15 * 1024 * 1024,
  maxDocsPerUser: 1000,
  /** Visitors get saved AI results unless this is set. Only set it with a paid AI plan: Gemini's free tier may not serve the public everywhere. */
  demo: { liveAi: process.env.ELF_DEMO_LIVE_AI === "1", maxDocs: 25, aiCallsPerDay: 25, aiCallsPerDayAllDemos: 300, ttlDays: 3 },
};
