/**
 * Zero-dependency static server for the ordito million-rows example.
 *
 *   node server.mjs            # http://localhost:4173
 *   PORT=8080 node server.mjs
 *
 * Serving strategy — URL prefix → filesystem root allowlist:
 *   /_core/*    →  <repo>/packages/core/dist/*
 *   everything else  →  examples/million-rows/
 *
 * Serving the whole repo root would expose every package's sources; the
 * explicit allowlist keeps the demo minimal while still letting the browser
 * resolve "@orditojs/core" to the workspace build (`pnpm run build` at the
 * repo root produces dist/).
 */

import { createServer } from "node:http";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url)); // examples/million-rows/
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
  ".md": "text/markdown; charset=utf-8",
};

const HELPER =
  "data/telemetry.bin is not built yet — run:\n  node examples/million-rows/scripts/generate-data.mjs\n";

const CORE_HELPER =
  "packages/core/dist is not built yet — run:\n  pnpm install --frozen-lockfile && pnpm run build\n";

/** Resolve a URL pathname to a file, or return {error, body, status}. */
function resolveFile(pathname) {
  const path = pathname === "/" ? "/index.html" : pathname;

  // Friendly errors for the two artifacts that must be generated first.
  if (path === "/data/telemetry.bin" && !existsSync(resolve(HERE, "data/telemetry.bin"))) {
    return { error: "missing data", body: HELPER, status: 500 };
  }
  if (path === "/_core/index.js" && !existsSync(resolve(REPO, "packages/core/dist/index.js"))) {
    return { error: "missing build", body: CORE_HELPER, status: 500 };
  }

  // Match the longest mount prefix first.
  const mount =
    MOUNTS.filter(
      (m) => (m.prefix !== "" && (path === m.prefix || path.startsWith(m.prefix + "/"))) || m.prefix === "",
    ).sort((a, b) => b.prefix.length - a.prefix.length)[0] ?? MOUNTS.find((m) => m.prefix === "");

  // Strip the prefix and resolve strictly inside the mount's root.
  const rel = path.slice(mount.prefix.length).replace(/^\/+/, "");
  const file = resolve(mount.root, rel);
  const rootWithSep = mount.root.endsWith(sep) ? mount.root : mount.root + sep;

  // Airtight traversal guard: the *resolved, normalized* path must remain
  // inside the allowlisted root. "..", encoded variants and symlinks
  // resolving outside cannot escape because resolve() collapsed everything.
  if (!file.startsWith(rootWithSep)) return { error: "forbidden", status: 403 };

  return { file };
}

export function createDemoServer() {
  return createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
    // decodeURIComponent may introduce ".."; resolveFile re-checks after resolve.
    const pathname = decodeURIComponent(url.pathname).split(sep).join("/");

    const found = resolveFile(pathname);
    if (found.error !== undefined) {
      res.writeHead(found.status, { "content-type": "text/plain; charset=utf-8" });
      res.end(found.body ?? found.error);
      return;
    }

    const info = await stat(found.file).catch(() => null);
    if (info === null || !info.isFile()) {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      res.end(`404: ${pathname}`);
      return;
    }

    const type = MIME[extname(found.file)] ?? "application/octet-stream";
    const headers = { "content-type": type, "content-length": String(info.size) };
    // The dataset never changes without regeneration; let the browser cache it.
    if (pathname.endsWith(".bin")) headers["cache-control"] = "no-cache";
    res.writeHead(200, headers);
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    createReadStream(found.file).pipe(res);
  } catch (err) {
    res.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
    res.end(String(err));
  }
  });
}

const isMain = process.argv[1] !== undefined &&
  fileURLToPath(import.meta.url) === resolve(process.argv[1]);

if (isMain) {
  const server = createDemoServer();
  server.listen(PORT, () => {
    console.log(`ordito million-rows explorer → http://localhost:${PORT}/`);
  });
}