import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { config } from "./config.ts";

export class UserError extends Error {
  status: 400 | 401 | 403 | 404 | 409 | 413 | 415 | 429 | 502 | 503;
  constructor(message: string, status: UserError["status"] = 400) { super(message); this.status = status; }
}

/** Trusts the bytes, never the name or the declared type. */
export function sniff(b: Buffer): { mime: string; ext: string } | null {
  if (b.subarray(0, 1024).includes("%PDF-")) return { mime: "application/pdf", ext: "pdf" };
  if (b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { mime: "image/png", ext: "png" };
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { mime: "image/jpeg", ext: "jpg" };
  return null;
}

export function cleanName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "";
  const s = base.replace(/[\u0000-\u001f\u007f"<>|:*?]/g, "").trim().slice(0, 120);
  return s && !/^\.+$/.test(s) ? s : "document";
}

export function saveFile(id: string, bytes: Buffer) {
  if (bytes.length === 0) throw new UserError("That file is empty.");
  if (bytes.length > config.maxUploadBytes) throw new UserError("That file is over the 15 MB limit.", 413);
  const type = sniff(bytes);
  if (!type) throw new UserError("I can read PDF, PNG and JPG files. This looks like something else.", 415);
  const file = `${id}.${type.ext}`;
  fs.writeFileSync(path.join(config.dataDir, "files", file), bytes, { mode: 0o600 });
  return { ...type, file, sha256: createHash("sha256").update(bytes).digest("hex") };
}
const resolve = (file: string) => path.join(config.dataDir, "files", path.basename(file));
export const readFile = (file: string) => fs.readFileSync(resolve(file));
export const deleteFile = (file: string) => fs.rmSync(resolve(file), { force: true });
