/**
 * barrel.test.ts: build-time barrel-drift guard.
 *
 * Guards against the #66 class of bug: a name declared in the package's
 * type surface (dist/index.d.ts) that is missing from the runtime barrel
 * (dist/index.js) — consumers typecheck against @orditojs/core and crash
 * at runtime with "TypeError: x is not a function", with no legal
 * deep-import workaround (the exports map only exposes "." and
 * "./testing").
 *
 * Two checks, both requiring a prior build (the repo's `pnpm test` runs
 * `pnpm -r build` first; fails loudly if dist is absent):
 *
 * 1. Declaration↔runtime drift: every value-level name in dist/index.d.ts
 *    must be defined in dist/index.js (type-only names are legal to miss
 *    at runtime and are skipped), and every runtime export must be
 *    declared in dist/index.d.ts. Catches mixed/stale dist output.
 *
 * 2. Public-surface regression anchor: dist/index.d.ts is generated from
 *    the same src/index.ts as the JS barrel, so check 1 alone cannot
 *    notice an export line being *deleted* from the barrel (both outputs
 *    lose the name together). REQUIRED_EXPORTS pins the public value
 *    surface as of the #66 fix, so any later silent removal or rename of
 *    a public export fails the build. Removing or renaming a public
 *    export is allowed — it must then be a deliberate edit to this list.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

const DIST_DTS = new URL("../dist/index.d.ts", import.meta.url);
const DIST_JS = new URL("../dist/index.js", import.meta.url);

/**
 * The public value surface of @orditojs/core (every runtime export of
 * dist/index.js as of the #66 fix, plus nothing internal). Deletions and
 * renames of these names must update this list on purpose.
 */
const REQUIRED_EXPORTS = [
  "DEFAULT_ITEM_SIZE",
  "ISLAND_ATTR",
  "adapt",
  "array",
  "assertDomWriteBudget",
  "assertSelectiveWake",
  "batch",
  "boolean",
  "clearResourceCache",
  "compile",
  "component",
  "computeOverlayPosition",
  "computed",
  "createForm",
  "createGrid",
  "createSSEParser",
  "decodeTable",
  "defineIsland",
  "dehydrate",
  "effect",
  "effectScope",
  "encodeTable",
  "errorBoundary",
  "eventStream",
  "getAsyncContext",
  "getCurrentScope",
  "html",
  "hydrate",
  "invalidateResource",
  "invalidateResources",
  "isArraySchema",
  "isIslandMounted",
  "keyed",
  "lazy",
  "listResourceKeys",
  "mount",
  "mountIslands",
  "mutation",
  "number",
  "object",
  "overlay",
  "parseCacheStats",
  "parseMarkup",
  "peekResource",
  "portal",
  "query",
  "rawTable",
  "rehydrate",
  "renderToString",
  "resetParseCacheStats",
  "resource",
  "resourceKey",
  "roundTripTable",
  "runWithContext",
  "schedule",
  "signal",
  "startTracing",
  "stream",
  "string",
  "surface",
  "table",
  "unmountIsland",
  "untrack",
  "updateResource",
  "virtualKeyed",
  "windowedQuery",
  "withCollector",
];

/** Regex group accessor: match groups are `string | undefined` under noUncheckedIndexedAccess. */
function group(m: RegExpMatchArray, i: number): string {
  return m[i] ?? "";
}

/** Extract the names from an `export { ... }` clause body. */
function clauseNames(body: string): string[] {
  return body
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((entry) => {
      // Accepts "Foo", "type Foo", "Foo as Bar", "type Foo as Bar".
      const m = /^(?:type\s+)?([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/.exec(entry);
      return m ? (m[2] ?? m[1]) : null;
    })
    .filter((n): n is string => n !== null);
}

interface DtsSurface {
  /** Names exported as values — must exist at runtime. */
  values: string[];
  /** Names exported type-only — absence at runtime is legal. */
  types: string[];
}

/** Parse the export surface of a declaration file. */
function parseDts(source: string): DtsSurface {
  const values = new Set<string>();
  const types = new Set<string>();
  // Strip comments so doc examples can't confuse the parser.
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");

  // `export { ... } [from "..."]` — names prefixed with `type` are
  // type-only; a name in `export type { ... }` is always type-only.
  for (const m of code.matchAll(/\bexport\s+(type\s+)?\{([^}]*)\}/g)) {
    const typeOnly = group(m, 1) !== "";
    for (const entry of group(m, 2).split(",").map((s) => s.trim()).filter(Boolean)) {
      const names = clauseNames(entry);
      const name = names[0];
      if (names.length !== 1 || name === undefined) continue;
      const isType = typeOnly || /^type\s+/.test(entry);
      if (isType) {
        types.add(name);
        values.delete(name);
      } else {
        values.add(name);
        types.delete(name);
      }
    }
  }

  // Top-level declaration forms in a .d.ts.
  for (const m of code.matchAll(
    /\bexport\s+declare\s+(?:async\s+)?(?:function|class|const|let|var|enum|namespace)\s+([A-Za-z_$][\w$]*)/g
  )) {
    const name = group(m, 1);
    if (name === "") continue;
    values.add(name);
    types.delete(name);
  }
  for (const m of code.matchAll(/\bexport\s+(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/g)) {
    const name = group(m, 1);
    if (name === "") continue;
    values.add(name);
    types.delete(name);
  }
  for (const m of code.matchAll(/\bexport\s+(?:interface|type)\s+([A-Za-z_$][\w$]*)/g)) {
    const name = group(m, 1);
    if (name === "") continue;
    types.add(name);
    values.delete(name);
  }

  return { values: [...values].sort(), types: [...types].sort() };
}

test("barrel-drift guard: every value export in dist/index.d.ts exists at runtime", async () => {
  assert.ok(
    existsSync(DIST_DTS) && existsSync(DIST_JS),
    "dist/index.d.ts and dist/index.js must exist — run the build first " +
      "(`pnpm --filter @orditojs/core build`, or `pnpm test` from the repo root, " +
      "which builds every package before testing)"
  );

  const { values } = parseDts(readFileSync(DIST_DTS, "utf8"));
  assert.ok(
    values.length > 0,
    "parsed no value exports from dist/index.d.ts — did the build output change shape?"
  );

  const runtime = (await import(DIST_JS.href)) as Record<string, unknown>;

  const missing = values.filter((name) => runtime[name] === undefined);
  assert.deepEqual(
    missing,
    [],
    `barrel drift: declared in dist/index.d.ts but undefined at runtime in ` +
      `dist/index.js: ${missing.join(", ")}. Every value export needs a matching ` +
      `export { ... } line in src/index.ts (see #66).`
  );

  // Reverse: a runtime export with no declaration is invisible to
  // consumers and equally broken.
  const { types } = parseDts(readFileSync(DIST_DTS, "utf8"));
  const undeclared = Object.keys(runtime).filter((name) => !values.includes(name) && !types.includes(name));
  assert.deepEqual(
    undeclared,
    [],
    `reverse drift: exported at runtime but absent from dist/index.d.ts: ${undeclared.join(", ")}`
  );
});

test("barrel-drift guard: the pinned public surface is all still exported at runtime", async () => {
  assert.ok(
    existsSync(DIST_JS),
    "dist/index.js must exist — run the build first (`pnpm --filter @orditojs/core build`)"
  );

  const runtime = (await import(DIST_JS.href)) as Record<string, unknown>;
  const missing = REQUIRED_EXPORTS.filter((name) => runtime[name] === undefined);
  assert.deepEqual(
    missing,
    [],
    `public-surface regression: ${missing.join(", ")} missing from the runtime ` +
      `barrel (dist/index.js). If this removal is intentional, update ` +
      `REQUIRED_EXPORTS in test/barrel.test.ts; otherwise restore the export ` +
      `in src/index.ts (this is the #66 failure mode: typechecks, crashes at ` +
      `runtime).`
  );
});