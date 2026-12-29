/**
 * Zero-dependency static server for the bench-table example.
 *
 *   node server.mjs            # http://localhost:4173
 *   PORT=8080 node server.mjs
 *
 * Serving strategy — URL prefix → filesystem root allowlist:
 *   /_core/*    →  <repo>/packages/core/dist/*
 *   everything else  →  examples/bench-table/
 *
 * The explicit allowlist keeps the served surface minimal (only core's built
 * files, not the repo sources) while letting the browser resolve
 * "@orditojs/core" through the import map to the workspace build (run
 * `pnpm run build` at the repo root first).
 */

import { createServer } from "node:http";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url)); // examples/bench-table/
const REPO = resolve(HERE, "../.."); // monorepo root
const PORT = Number(process.env.PORT ?? 4173);

// Allowlist: URL prefix → root directory. Resolution rejects anything whose
// absolute path does not start with the mapped root (plus separator).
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
  ".bin": "application/octet-stream",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".map": "application/json; charset=utf-8",
  ".ts": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
};

/** Resolve a URL pathname to a file, or return {error, status}. */
function resolveFile(pathname) {
  const path = pathname === "/" ? "/index.html" : pathname;

  // Match the longest mount prefix first.
  const mount =
    MOUNTS.filter((m) => m.prefix && (path === m.prefix || path.startsWith(m.prefix + "/")))
      .sort((a, b) => b.prefix.length - a.prefix.length)[0] ?? MOUNTS.find((m) => m.prefix === "");

  // Strip the prefix and resolve strictly inside the mount's root.
  const rel = path.slice(mount.prefix.length).replace(/^\/+/, "");
  const file = resolve(mount.root, rel);
  const rootWithSep = mount.root.endsWith(sep) ? mount.root : mount.root + sep;

  // Airtight traversal guard: the *resolved, normalized* path must remain
  // inside the allowlisted root.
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
    // Directory URLs (e.g. /bench/) serve their index.html.
    let target = file;
    let targetInfo = info;
    if (info !== null && info.isDirectory()) {
      target = resolve(file, "index.html");
      targetInfo = await stat(target).catch(() => null);
    }
    if (targetInfo === null || !targetInfo.isFile()) {
      if (file === resolve(REPO, "packages/core/dist/index.js")) {
        res.writeHead(404, { "content-type": "text/plain; charset=utf-8" })
          .end("packages/core/dist is not built yet — run: pnpm run build\n");
        return;
      }
      res.writeHead(404, { "content-type": "text/plain" }).end("not found");
      return;
    }

    const type = MIME[extname(target).toLowerCase()] ?? "application/octet-stream";
    res.writeHead(200, {
      "content-type": type,
      "content-length": targetInfo.size,
      "cache-control": "no-cache",
    });
    createReadStream(target).pipe(res);
  } catch (e) {
    res.writeHead(500, { "content-type": "text/plain" }).end(String(e));
  }
});

server.listen(PORT, () => {
  console.log(`ordito bench-table → http://localhost:${PORT}  (results: /bench/)`);
});
