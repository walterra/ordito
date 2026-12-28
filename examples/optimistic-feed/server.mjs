/**
 * Zero-dependency server for the ordito optimistic-feed example.
 *
 *   node server.mjs            # http://localhost:4181
 *   PORT=8080 node server.mjs
 *
 * Two jobs:
 *   1. Static files: index.html + src/*, with /_core/* mounted on the
 *      workspace build at packages/core/dist/ (what the import map resolves).
 *      Run `pnpm run build` at the repo root first.
 *   2. A tiny fake backend: GET /api/feed (deterministic generated pages) and
 *      POST /api/mutate (applies a like/follow, returns the authoritative
 *      snapshot). All data comes from src/feed-data.js — nothing on disk.
 *
 * Note: the demo's *failures* (latency, dropped requests) are simulated on
 * the client in src/transport.js, so the chaos knobs are tunable live without
 * restarting anything here. The server itself always answers.
 */

import { createServer } from "node:http";
import { createReadStream } from "node:fs";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { createDemoServer } from "./src/feed-data.js";

const HERE = fileURLToPath(new URL(".", import.meta.url)); // examples/optimistic-feed/
const REPO = resolve(HERE, "../..");
const PORT = Number(process.env.PORT ?? 4181);

const MOUNTS = [
  { prefix: "/_core", root: resolve(REPO, "packages/core/dist") },
  { prefix: "", root: HERE },
];

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
};

const demo = createDemoServer();

function resolveFile(pathname) {
  const path = pathname === "/" ? "/index.html" : pathname;
  const mount =
    MOUNTS.filter(
      (m) => (m.prefix && (path === m.prefix || path.startsWith(m.prefix + "/"))) || !m.prefix,
    ).sort((a, b) => b.prefix.length - a.prefix.length)[0];
  const rel = path.slice(mount.prefix.length).replace(/^\/+/, "");
  const file = resolve(mount.root, rel);
  const rootWithSep = mount.root.endsWith(sep) ? mount.root : mount.root + sep;
  if (!file.startsWith(rootWithSep)) return { error: "forbidden", status: 403 };
  return { file };
}

function sendJSON(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
    "cache-control": "no-store",
  });
  res.end(payload);
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
    const pathname = decodeURIComponent(url.pathname).split(sep).join("/");

    // --- fake backend -------------------------------------------------------
    if (pathname === "/api/feed") {
      const cursor = Math.max(0, Number(url.searchParams.get("cursor") ?? 0) || 0);
      const limit = Math.min(50, Math.max(1, Number(url.searchParams.get("limit") ?? 12) || 12));
      return sendJSON(res, 200, demo.page(cursor, limit));
    }

    if (pathname === "/api/mutate" && req.method === "POST") {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      let op;
      try {
        op = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        return sendJSON(res, 400, { error: "bad json" });
      }
      try {
        return sendJSON(res, 200, demo.mutate(op));
      } catch (err) {
        return sendJSON(res, 400, { error: String(err?.message ?? err) });
      }
    }

    // --- static files ---------------------------------------------------------
    const { file, error, status } = resolveFile(pathname);
    if (error) {
      res.writeHead(status, { "content-type": "text/plain" });
      return res.end(error);
    }
    const stream = createReadStream(file);
    stream.once("error", () => {
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("not found");
    });
    stream.once("open", () => {
      res.writeHead(200, {
        "content-type": MIME[extname(file)] ?? "application/octet-stream",
        "cache-control": "no-store",
      });
      stream.pipe(res);
    });
  } catch (err) {
    res.writeHead(500, { "content-type": "text/plain" });
    res.end(String(err));
  }
});

server.listen(PORT, () => {
  console.log(`optimistic-feed demo → http://localhost:${PORT}/`);
  console.log("(packages/core/dist must exist — run `pnpm run build` at the repo root)");
});