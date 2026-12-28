import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.ELF_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "elf-beat-"));
const { beat, justSlept } = await import("../src/agent/heartbeat.ts");
const { all, db } = await import("../src/db.ts");
const { config } = await import("../src/config.ts");

test("a shift ends the sleep it woke from, so the next sleep is not overstated", () => {
  db();
  const file = path.join(config.dataDir, "heartbeat"), ago = String(Date.now() - 73_000);
  fs.writeFileSync(file, ago);
  assert.equal(Math.round(justSlept()! / 5), Math.round(73 / 5));
  beat();
  assert.ok(Date.now() - Number(fs.readFileSync(file, "utf8")) < 2_000);
  fs.writeFileSync(file, ago); // the web service noticing the same gap a moment later
  beat();
  assert.equal(all("SELECT * FROM sleep_periods").length, 1);
});
