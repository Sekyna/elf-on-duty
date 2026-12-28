import fs from "node:fs";
import os from "node:os";
import path from "node:path";
/** Each test file gets its own throwaway database. Import this before anything from src. */
export const dir = fs.mkdtempSync(path.join(os.tmpdir(), "elf-test-"));
process.env.ELF_DATA_DIR = dir;
