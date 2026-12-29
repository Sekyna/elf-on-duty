import { closeDb } from "./db.ts";
import { newSetupToken } from "./auth.ts";
const origin = process.argv[2] ?? "http://localhost:8080";
console.log(`Open this link within 24 hours to set your name, username and password. It works once.\n\n${origin.replace(/\/$/, "")}/setup#${newSetupToken()}\n`);
closeDb();
