import { call, connector, ConnectorError } from "./gateway.ts";
import { getMeta, setMeta } from "../db.ts";
import { config } from "../config.ts";

/** Official Box connector: `/2.0` is the Box API and `/upload` is Box's upload host. Deletion is not forwarded. */
interface Item { id: string; type: "file" | "folder"; name: string; size?: number }
const MAX_PAGES = 20;

export const boxStatus = (fresh = false) => connector("box", fresh);
export const boxReady = async () => (await boxStatus()).state === "connected";

async function items(folder: string): Promise<Item[]> {
  const out: Item[] = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const r = await call("box", `/2.0/folders/${encodeURIComponent(folder)}/items?limit=200&offset=${page * 200}&fields=id,type,name,size`);
    const j = (await r.json()) as { entries: Item[]; total_count: number };
    out.push(...j.entries);
    if (out.length >= j.total_count || j.entries.length === 0) break;
  }
  return out;
}

async function ensureFolder(name: string, parent: string): Promise<string> {
  const key = `box_folder:${parent}:${name}`;
  const known = getMeta(key);
  if (known) {
    try { await call("box", `/2.0/folders/${known}?fields=id`); return known; }
    catch (e) { if (!(e instanceof ConnectorError) || e.status !== 404) throw e; }
  }
  let id = (await items(parent)).find((i) => i.type === "folder" && i.name === name)?.id;
  if (!id) {
    const r = await call("box", "/2.0/folders", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name, parent: { id: parent } }) });
    id = ((await r.json()) as Item).id;
  }
  setMeta(key, id);
  return id;
}

export const rootFolder = () => ensureFolder("Elf on Duty", "0");
export const inboxFolder = async () => ensureFolder("Inbox", await rootFolder());

const FOLDERS: Record<string, string> = {
  receipt: "Receipts", warranty: "Warranties", invoice: "Invoices", utility_bill: "Bills", insurance: "Insurance",
  rental_agreement: "Agreements", subscription: "Subscriptions", other: "Other",
};

export async function uploadToBox(docType: string, name: string, bytes: Buffer, mime: string): Promise<string> {
  const folder = await ensureFolder(FOLDERS[docType] ?? "Other", await rootFolder());
  const send = async (fileName: string) => {
    const form = new FormData();
    form.append("attributes", JSON.stringify({ name: fileName, parent: { id: folder } })); // Box requires attributes first
    form.append("file", new Blob([new Uint8Array(bytes)], { type: mime }), fileName);
    const r = await call("box", "/upload/files/content", { method: "POST", body: form, timeout: 60_000 });
    return ((await r.json()) as { entries: Item[] }).entries[0]!.id;
  };
  try {
    return await send(name);
  } catch (e) {
    if (!(e instanceof ConnectorError) || e.status !== 409) throw e;
    const dot = name.lastIndexOf(".");
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    return send(dot > 0 ? `${name.slice(0, dot)} (${stamp})${name.slice(dot)}` : `${name} (${stamp})`);
  }
}

export async function listInbox(): Promise<Item[]> {
  return (await items(await inboxFolder())).filter((i) => i.type === "file");
}
export async function downloadFromBox(item: Item): Promise<Buffer> {
  if ((item.size ?? 0) > config.maxUploadBytes) throw new ConnectorError("File is over the 15 MB limit", 413);
  const r = await call("box", `/2.0/files/${encodeURIComponent(item.id)}/content`, { timeout: 60_000 });
  return Buffer.from(await r.arrayBuffer());
}
