#!/usr/bin/env node
/**
 * copy-licenses.mjs — ship each icon set's license next to its emitted code.
 *
 * `tsc -b` only emits TypeScript output, so a vendored set's license file
 * (e.g. src/heroicons/LICENSE) would stay out of dist. This build step copies
 * every `src/<set>/LICENSE` to `dist/<set>/LICENSE`, keeping the license
 * reachable from the package's public subpath (`@orditojs/icons/heroicons`).
 *
 * Deterministic and idempotent: it always writes the same bytes it reads.
 */
import { existsSync } from "node:fs";
import { readdir, copyFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const pkg = dirname(here);
const srcDir = join(pkg, "src");
const distDir = join(pkg, "dist");

const sets = await readdir(srcDir, { withFileTypes: true });
for (const entry of sets) {
  if (!entry.isDirectory()) continue;
  const license = join(srcDir, entry.name, "LICENSE");
  if (!existsSync(license)) continue;
  const targetDir = join(distDir, entry.name);
  if (!existsSync(targetDir)) continue; // set not built (no TS there) — skip
  await copyFile(license, join(targetDir, "LICENSE"));
}