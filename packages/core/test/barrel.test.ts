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
 * Three checks, all requiring a prior build (the repo's `pnpm test` runs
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
 *
 * 3. Type-export drift guard (the #71 class): checks 1 and 2 only pin
 *    VALUE exports; a `type` export missing from the barrel disappears
 *    from both dist outputs together and consumers get TS2305 with no
 *    legal deep-import workaround. REQUIRED_TYPE_EXPORTS pins the public
 *    type surface as of the #71 fix (mirroring REQUIRED_EXPORTS).
 *
 * 4. Data-module drift guard (the #71 AND #101 classes): checks 1–3 pin the
 *    top-level surface, but an export missing from the barrel disappears
 *    from every dist output together, so no pinned list can notice it was
 *    never there. This check derives the same guarantee from dist/data/*.d.ts:
 *    every type declared in a data public module must be re-exported by the
 *    top-level index.d.ts (#71), and every VALUE declared there must be
 *    re-exported from the top-level barrel (#101 — `DEFAULT_ROW_ID_COLUMN`
 *    was declared in data/grid.ts and missing from src/index.ts, a gap no
 *    other check could see).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";

const DIST_DTS = new URL("../dist/index.d.ts", import.meta.url);
const DIST_JS = new URL("../dist/index.js", import.meta.url);
const DIST_DATA_DIR = new URL("../dist/data/", import.meta.url);

/**
 * The public value surface of @orditojs/core (every runtime export of
 * dist/index.js as of the #66 fix, plus nothing internal). Deletions and
 * renames of these names must update this list on purpose.
 */
const REQUIRED_EXPORTS = [
  "DEFAULT_ITEM_SIZE",
  "DEFAULT_ROW_ID_COLUMN",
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

/**
 * The public TYPE surface of @orditojs/core: every `type X` entry in the
 * export clauses of dist/index.d.ts as of the #71 fix. Type-only names
 * cannot be pinned at runtime (they do not exist there), so this list is
 * checked against the parsed type-export set of dist/index.d.ts.
 *
 * To update deliberately: add the `type X` to the matching export clause
 * in src/index.ts (the exports map only exposes "." and "./testing", so
 * a type missing from the barrel is unnameable by consumers), then
 * re-sort and paste the full type list back here. Removing or renaming a
 * public type is allowed — it must then be a deliberate edit to this
 * list, in the same commit.
 */
const REQUIRED_TYPE_EXPORTS = [
  "AdaptedComponent",
  "AdapterOptions",
  "ArrayFieldApi",
  "ArrayItemApi",
  "ArraySchema",
  "BooleanSchema",
  "BoundaryParse",
  "BoundaryParseResult",
  "Collector",
  "ColumnView",
  "Computed",
  "CreateFormOptions",
  "Effect",
  "ElementNode",
  "EncodeOptions",
  "ErrorBoundaryOptions",
  "ErrorBoundaryResult",
  "EventStreamHandle",
  "EventStreamHandlers",
  "EventStreamOptions",
  "ExternalComponent",
  "ExternalRenderer",
  "FieldApi",
  "FieldApiFor",
  "FieldAsyncValidator",
  "FormApi",
  "Grid",
  "GridColumnDef",
  "GridFilter",
  "GridGroupBy",
  "GridGroupItem",
  "GridOptions",
  "GridRow",
  "GridRowItem",
  "GridWindowed",
  "GridWindowedItem",
  "IslandDefinition",
  "IslandMountResult",
  "Issue",
  "KeyOptions",
  "LazyBoundary",
  "LazyComponent",
  "LazyLoader",
  "LazyModule",
  "LazyOptions",
  "LazyState",
  "LazyStatus",
  "MountIslandsOptions",
  "Mutation",
  "MutationOptions",
  "NumberSchema",
  "ObjectFieldApi",
  "ObjectItemApi",
  "ObjectSchema",
  "OptimisticContext",
  "OverlayAlign",
  "OverlayMeasurement",
  "OverlayOptions",
  "OverlayPlacement",
  "OverlayPosition",
  "OverlayResult",
  "OverlaySide",
  "ParseCacheStats",
  "PortalOptions",
  "PortalResult",
  "Program",
  "Query",
  "Rect",
  "Resource",
  "ResourceKeyPrefix",
  "ResourceOptions",
  "ResourceState",
  "ResourceStatus",
  "Result",
  "SSEParser",
  "SSEvent",
  "ScalarItemApi",
  "Schema",
  "Scope",
  "Signal",
  "SlotNode",
  "SortDirection",
  "SortState",
  "Stream",
  "StreamOptions",
  "StreamStatus",
  "StringSchema",
  "SubmitResult",
  "Surface",
  "SurfaceOptions",
  "Table",
  "TemplateRef",
  "TemplateResult",
  "TextNode",
  "Trace",
  "Versioned",
  "Viewport",
  "VirtualOptions",
  "VirtualSource",
  "WakeCase",
  "WindowedSource",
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

test("type-drift guard: every pinned public type is exported from dist/index.d.ts", () => {
  assert.ok(
    existsSync(DIST_DTS),
    "dist/index.d.ts must exist — run the build first " +
      "(`pnpm --filter @orditojs/core build`)"
  );

  const { types } = parseDts(readFileSync(DIST_DTS, "utf8"));
  assert.ok(
    types.length > 0,
    "parsed no type-only exports from dist/index.d.ts — did the build output change shape?"
  );

  const missing = REQUIRED_TYPE_EXPORTS.filter((name) => !types.includes(name));
  assert.deepEqual(
    missing,
    [],
    "public type-surface regression: " +
      missing.join(", ") +
      " missing from the type exports of dist/index.d.ts. Consumers cannot " +
      "name a type the barrel does not re-export (TS2305, and the exports " +
      "map exposes no legal deep import) — this is the #71 failure mode: " +
      "Grid.windowed returned a GridWindowed no consumer could annotate. If " +
      "this removal is intentional, update REQUIRED_TYPE_EXPORTS in " +
      "test/barrel.test.ts; otherwise add the `type X` to the matching " +
      "export clause in src/index.ts."
  );
});

test("data-module drift guard: every type AND value declared in dist/data/*.d.ts is re-exported by the barrel", () => {
  assert.ok(
    existsSync(DIST_DTS) && existsSync(DIST_DATA_DIR),
    "dist/index.d.ts and dist/data/ must exist — run the build first " +
      "(`pnpm --filter @orditojs/core build`)"
  );

  const { values: topLevelValues, types: topLevelTypes } = parseDts(
    readFileSync(DIST_DTS, "utf8")
  );

  const dataDtsFiles = readdirSync(DIST_DATA_DIR).filter((f) => f.endsWith(".d.ts"));
  assert.ok(dataDtsFiles.length > 0, "no dist/data/*.d.ts found — did the build output move?");

  const missingTypes: string[] = [];
  const missingValues: string[] = [];
  for (const file of dataDtsFiles) {
    const { values: moduleValues, types: moduleTypes } = parseDts(
      readFileSync(new URL(file, DIST_DATA_DIR), "utf8")
    );
    for (const name of moduleTypes) {
      if (!topLevelTypes.includes(name)) missingTypes.push(`${file}: ${name}`);
    }
    for (const name of moduleValues) {
      if (!topLevelValues.includes(name)) missingValues.push(`${file}: ${name}`);
    }
  }
  assert.deepEqual(
    missingTypes,
    [],
    "data-module type drift: " +
      missingTypes.join(", ") +
      " declared in a dist/data module but not re-exported from the " +
      "top-level index.d.ts. Every public type of the data modules " +
      "(grid/table/query) must be nameable by consumers (see #71). Add the " +
      "`type X` to the matching export clause in src/index.ts."
  );
  assert.deepEqual(
    missingValues,
    [],
    "data-module value drift: " +
      missingValues.join(", ") +
      " declared in a dist/data module but not re-exported from the " +
      "top-level barrel (src/index.ts). Every public value of the data " +
      "modules (grid/table/query) must be importable by consumers (see " +
      "#101: DEFAULT_ROW_ID_COLUMN). Add it to the matching export " +
      "clause in src/index.ts."
  );
});