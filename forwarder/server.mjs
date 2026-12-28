// Gives the Sprite a short address. It only passes requests through: no data, no secrets, no logic.
import http from "node:http";
import https from "node:https";
const target = new URL(process.env.TARGET), own = process.env.PUBLIC_ORIGIN;
const send = target.protocol === "https:" ? https : http;
const HOP = ["connection", "keep-alive", "transfer-encoding", "upgrade", "te", "trailer", "proxy-authorization", "proxy-connection"];

http.createServer((req, res) => {
  const headers = { ...req.headers };
  for (const h of [...HOP, "x-forwarded-for", "forwarded"]) delete headers[h];
  if (req.headers["transfer-encoding"]) headers["transfer-encoding"] = "chunked";
  headers.host = headers["x-forwarded-host"] = target.host;
  headers["x-forwarded-proto"] = "https";
  // The app refuses writes from other sites. Only our own address is translated, so that check still works.
  if (headers.origin === own) headers.origin = target.origin;
  const up = send.request(new URL(target.origin), { method: req.method, path: req.url, headers }, (r) => {
    const out = { ...r.headers };
    for (const h of HOP) delete out[h];
    if (typeof out.location === "string" && out.location.startsWith(target.origin)) out.location = own + out.location.slice(target.origin.length);
    res.writeHead(r.statusCode, out);
    res.flushHeaders();
    r.pipe(res);
    r.on("error", () => res.destroy());
  });
  up.on("error", () => { if (res.headersSent) res.destroy(); else res.writeHead(502, { "content-type": "text/plain" }).end("The Elf isn't answering. Please try again in a moment."); });
  res.on("close", () => up.destroy());
  req.pipe(up);
}).listen(Number(process.env.PORT ?? 8080), "0.0.0.0", () => console.log("Forwarding to", target.host));
