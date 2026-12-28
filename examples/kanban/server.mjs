/**
 * Zero-dependency static server for the ordito kanban example.
 *
 *   node server.mjs            # http://localhost:4173
 *   PORT=8080 node server.mjs
 *
 * Serving strategy — URL prefix → filesystem root allowlist:
 *   /_core/*    →  <repo>/packages/core/dist/*
 *   everything else  →  examples/kanban/
 *
 * The explicit allowlist keeps the example minimal: the browser resolves
 * "@orditojs/core" through the import map to the workspace build (`pnpm run
 * build` at the repo root produces dist/), and nothing else in the monorepo
 * is exposed.
 */

import { createServer } from "node:http";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url)); // examples/kanban/
const REPO = resolve(HERE, "../.."); // monorepo root
const PORT = Number(process.env.PORT ?? 4173);

// Allowlist: URL prefix → root directory. Resolution rejects anything whose
// absolute path does not start with the mapped root (plus separator).
const MOUNTS = [
  { prefix: "/_core", root: resolve(REPO, "packages/core/dist") },
  { prefix: "", root: resolve(HERE, ".") }, // no trailing slash: the guard appends "/"
];

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".map": "application/json; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
};

const HELP =
  "packages/core/dist is not built yet — run:\n  pnpm run build\n(at the repo root)\n";

/** Resolve a URL pathname to a file, or return {error, status}. */
function resolveFile(pathname) {
  const path = pathname === "/" ? "/index.html" : pathname;

  // Match the longest non-empty mount prefix first; the "" mount is the
  // fallback for everything else.
  const mount = MOUNTS.filter(
    (m) => m.prefix && (path === m.prefix || path.startsWith(m.prefix + "/")),
  ).sort((a, b) => b.prefix.length - a.prefix.length)[0] ?? MOUNTS.find((m) => m.prefix === "");
  if (!mount) return { error: HELP, status: 500 };

  const rel = mount.prefix ? path.slice(mount.prefix.length) : path;
  const file = resolve(mount.root, "." + rel);
  if (file !== mount.root && !file.startsWith(mount.root + "/")) {
    return { error: "forbidden", status: 403 };
  }
  return { file };
}

const server = createServer(async (req, res) => {
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
  } catch {
    res.writeHead(400).end("bad request");
    return;
  }

  const { file, error, status } = resolveFile(pathname);
  if (error) {
    res.writeHead(status, { "content-type": "text/plain; charset=utf-8" }).end(error);
    return;
  }

  try {
    const info = await stat(file);
    if (!info.isFile()) throw new Error("not a file");
    res.writeHead(200, {
      "content-type": MIME[extname(file)] ?? "application/octet-stream",
      "content-length": info.size,
      // The example mutates its own state freely; caching would only make
      // iteration during development confusing.
      "cache-control": "no-store",
    });
    createReadStream(file).pipe(res);
  } catch {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }).end("not found");
  }
});

server.listen(PORT, () => {
  console.log(`ordito kanban → http://localhost:${PORT}`);
});