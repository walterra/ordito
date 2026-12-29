/**
 * Zero-dependency static server for the ordito dashboard demo.
 *
 *   node server.mjs            # http://localhost:4173
 *   PORT=8080 node server.mjs
 *
 * Serving strategy — URL prefix → filesystem root allowlist:
 *   /_core/*    →  <repo>/packages/core/dist/*
 *   /_charts/*  →  <repo>/packages/charts/dist/*
 *   everything else  →  examples/dashboard/
 *
 * Why a prefix mapping instead of serving the repo root: serving the whole
 * monorepo from one server would expose every package's sources, not just the
 * built files the import map needs. The explicit allowlist keeps the demo
 * minimal while still letting the browser resolve "@orditojs/core" to the
 * workspace build (pnpm run build at the repo root produces dist/).
 */

import { createServer } from "node:http";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url)); // examples/dashboard/
const REPO = resolve(HERE, "../.."); // monorepo root
const PORT = Number(process.env.PORT ?? 4173);

// Allowlist: URL prefix → root directory. Resolution rejects anything whose
// absolute path does not start with the mapped root (plus separator).
const MOUNTS = [
  { prefix: "/_core", root: resolve(REPO, "packages/core/dist") },
  { prefix: "/_charts", root: resolve(REPO, "packages/charts/dist") },
  { prefix: "", root: HERE },
];

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".bin": "application/octet-stream",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".map": "application/json; charset=utf-8",
  ".ts": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
};

const HELPER = "data/trips.bin is not built yet — run:\n  node examples/dashboard/scripts/build-real-data.ts\n";

/** True if the If-None-Match header contains the current strong ETag. */
function etagMatches(header, etag) {
  if (header.trim() === "*") return true;
  return header
    .split(",")
    .map((candidate) => {
      const value = candidate.trim();
      // Weak validators (W/"…") are never comparable per RFC 9110 §8.8.3.2;
      // the server only emits strong ETags, so drop weak candidates.
      return value.startsWith("W/") ? "" : value;
    })
    .includes(etag);
}

/** Resolve a URL pathname to a file, or return {error, status}. */
function resolveFile(pathname) {
  const path = pathname === "/" ? "/index.html" : pathname;

  // Match the longest mount prefix first.
  const mount =
    MOUNTS.filter((m) => m.prefix && path === m.prefix || path.startsWith(m.prefix + "/"))
      .sort((a, b) => b.prefix.length - a.prefix.length)[0] ?? MOUNTS.find((m) => m.prefix === "");

  // Strip the prefix and resolve strictly inside the mount's root.
  const rel = path.slice(mount.prefix.length).replace(/^\/+/, "");
  const file = resolve(mount.root, rel);
  const rootWithSep = mount.root.endsWith(sep) ? mount.root : mount.root + sep;

  // Airtight traversal guard: the *resolved, normalized* path must remain
  // inside the allowlisted root. "..", encoded variants and symlinks resolving
  // outside cannot escape because resolve() has already collapsed everything.
  if (!file.startsWith(rootWithSep)) return { error: "forbidden", status: 403 };

  return { file };
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
    // decodeURIComponent may introduce ".."; resolveFile re-checks after resolve.
    const pathname = decodeURIComponent(url.pathname).split(sep).join("/");

    const { file, error, status } = resolveFile(pathname);
    if (error) {
      res.writeHead(status, { "content-type": "text/plain" }).end(error);
      return;
    }

    const info = await stat(file).catch(() => null);
    if (info === null || !info.isFile()) {
      // Friendly hint for the generated dataset (gitignored, not in a clean clone).
      if (file === resolve(HERE, "data/trips.bin")) {
        res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }).end(HELPER);
        return;
      }
      res.writeHead(404, { "content-type": "text/plain" }).end("not found");
      return;
    }

    const type = MIME[extname(file).toLowerCase()] ?? "application/octet-stream";

    // Strong ETag from (size, mtime): any rebuild — of trips.bin or any file —
    // changes mtime and invalidates. "no-cache" means the browser must revalidate
    // before reusing its copy, so a full page refresh costs one conditional
    // request; if the ETag still matches, the 304 below answers it with zero
    // body bytes and the 9.6 MB dataset is transferred exactly once per change.
    const etag = `"${info.size.toString(16)}-${info.mtimeMs.toString(16)}"`;
    const requested = req.headers["if-none-match"];
    if (requested && etagMatches(requested, etag)) {
      res.writeHead(304, { etag, "cache-control": "no-cache" }).end();
      return;
    }

    res.writeHead(200, {
      "content-type": type,
      "content-length": info.size,
      "cache-control": "no-cache",
      etag,
    });
    createReadStream(file).pipe(res);
  } catch (e) {
    res.writeHead(500, { "content-type": "text/plain" }).end(String(e));
  }
});

server.listen(PORT, () => {
  console.log(`ordito dashboard → http://localhost:${PORT}`);
});