/**
 * instance-guard.test.ts: dual-instance detection (#103).
 *
 * The kernel's identity is load-bearing — signals and effects only interact
 * within ONE module instance — and the dual-instance failure is silent.
 * `src/kernel/identity.ts` stamps the first core copy loaded in a runtime
 * and warns once when a second copy loads. These tests exercise the real
 * built barrel: importing `dist/index.js` from two distinct paths loads two
 * module instances; importing two entry points of the same instance
 * (same underlying modules) must NOT warn.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const distDir = new URL("../dist/", import.meta.url);

/** Collect console.warn calls around `fn` (restores the original after). */
async function captureWarnings(fn: () => Promise<void>): Promise<string[]> {
  const warnings: string[] = [];
  const original = console.warn;
  console.warn = (...args: unknown[]) => {
    warnings.push(args.map(String).join(" "));
  };
  try {
    await fn();
  } finally {
    console.warn = original;
  }
  return warnings;
}

test("two copies of the built package load as two instances — the second warns once", async (t) => {
  const tmp = mkdtempSync(join(tmpdir(), "ordito-dual-core-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));

  // A second copy of the BUILT package: whole dist tree, different paths,
  // so Node treats it as a distinct module instance.
  const copyDir = join(tmp, "core-copy");
  cpSync(new URL(".", distDir), copyDir, { recursive: true });

  const warnings = await captureWarnings(async () => {
    await import(distDir.href + "index.js"); // first instance: stamps, silent
    await import(pathToFileURL(join(copyDir, "index.js")).href); // second: warns
    await import(pathToFileURL(join(copyDir, "index.js")).href); // cached: no repeat
  });

  assert.equal(warnings.length, 1, "exactly one warning for the second copy");
  assert.match(warnings[0] ?? "", /@orditojs\/core/);
  assert.match(warnings[0] ?? "", /overrides/);
});

test("entry points of one instance do not warn", async () => {
  // `.` and `./kernel` resolve to different files but share the same
  // kernel/signal.ts module — one instance, no warning.
  const warnings = await captureWarnings(async () => {
    await import("@orditojs/core/kernel");
    await import("@orditojs/core");
  });
  assert.deepEqual(warnings, []);
});