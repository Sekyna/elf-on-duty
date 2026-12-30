import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");

export const config = {
  root,
  dataDir: path.resolve(process.env.ELF_DATA_DIR ?? path.join(root, "data")),
  port: Number(process.env.PORT ?? 8080),
  model: process.env.ELF_MODEL ?? "claude-opus-5-6",
  /** Gemini is off unless this is set. Its free tier may not be offered to people in the UK, the EEA or Switzerland, and visitors use the live AI. */
  gemini: process.env.ELF_GEMINI === "1",
  /** Which AI is asked first when both are on. The other one is the backup. */
  aiFirst: process.env.ELF_AI_FIRST === "gemini" ? "gemini" as const : "openrouter" as const,
  /** Free model on OpenRouter. Set ELF_OPENROUTER_MODEL to nothing to turn it off. */
  openrouterModel: process.env.ELF_OPENROUTER_MODEL ?? "particle-ai/particle-1:free",
  /** OpenRouter passes a request on to this one when the first is busy. It still counts as one request. */
  openrouterBackup: process.env.ELF_OPENROUTER_BACKUP ?? "nvidia/nemotron-3.5-super-vl:free",
  /** The last backup, on Cloudflare Workers AI. Set ELF_CLOUDFLARE_MODEL to nothing to turn it off. Its free plan allows 10,000 neurons a day (UTC). */
  cloudflareModel: process.env.ELF_CLOUDFLARE_MODEL ?? "@cf/google/gemma-4-26b-a4b-it",
  neuronsPerDay: Number(process.env.ELF_CLOUDFLARE_DAILY ?? 10_000),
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
  /** Set to 1 to let anyone create an account. Each person's papers stay separate, and everyone shares the free allowances below. */
  signups: process.env.ELF_SIGNUPS === "1",
  /** Limits for people who sign up. The mail limits stop the app from being used for spam. "Letters" are emails to companies. Set ELF_MEMBER_LETTERS=0 to stop those. */
  member: { max: 200, maxDocs: 100, maxBytes: 60 * 1024 * 1024, mailsEach: 10, mailsAll: 60, lettersEach: 3, lettersAll: Number(process.env.ELF_MEMBER_LETTERS ?? 15), unconfirmedDays: 14 },
  automationName: "elf-shift",
  maxUploadBytes: 15 * 1024 * 1024,
  maxDocsPerUser: 1000,
  /** What OpenRouter allows in a day (UTC) on free models: 50, or more once credit has been bought. Everyone shares it, so people other than the owner may use 70%, and stop while a tenth is left for the owner. */
  requestsPerDay: Number(process.env.ELF_OPENROUTER_DAILY ?? 50),
  /** Visitors see saved results and can't change anything. Set ELF_DEMO_LIVE_AI=1 to give them the live AI. The AI and voice limits below are for demos and for people who sign up. */
  demo: { liveAi: process.env.ELF_DEMO_LIVE_AI === "1", requestShare: 0.7, requestStop: 0.9, requestsEach: 15, neuronsEach: 1000,
    /** Voice spends the owner's Deepgram credit. Seconds of recording and characters read aloud, per day. Together, about a dollar at most. */
    voice: { secondsEach: 300, secondsAll: 1800, charsEach: 4000, charsAll: 20_000, maxClip: 1_200_000 }, maxDocs: 25, aiCallsPerDay: 25, aiCallsPerDayAllDemos: 300, ttlDays: 3 },
};
