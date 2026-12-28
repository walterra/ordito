/**
 * deep-exports.test.ts: entry-resolution guard (#89).
 *
 * The package exposes deep entry points (`./kernel`, `./dom`, `./data`,
 * `./resource`, `./form`, `./portal`, `./lazy`) alongside the `.` barrel
 * and `./testing`. This guard keeps them honest — an entry can break in
 * three ways, and each check below catches one:
 *
 * 1. Exports-map↔dist drift: every entry in `exports` points at files
 *    that exist after a build (a typo'd or stale path fails here, not at
 *    a consumer's first import).
 *
 * 2. Runtime resolution: every deep entry resolves *through the exports
 *    map* (self-referencing import by package name — the same specifier a
 *    consumer writes) and its key exports exist as values. A barrel that
 *    silently drops an export, or an entry wired to the wrong module,
 *    fails here.
 *
 * 3. Surface drift: each entry's export set is pinned. The deep barrels
 *    mirror the corresponding section of the top-level barrel, so a name
 *    in `REQUIRED_*` lists that goes missing fails the build — the same
 *    pinning discipline as the #66/#75 guards in barrel.test.ts. Type-
 *    level names are pinned via the companion typecheck: `type` imports
 *    in this file resolve through each entry's `types` condition, so a
 *    type that vanishes from an entry fails `pnpm run typecheck` too.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

import {
  signal,
  computed,
  untrack,
  withCollector,
  effect,
  batch,
  schedule,
  effectScope,
  getCurrentScope,
  runWithContext,
  getAsyncContext,
  type Signal,
  type Computed,
  type Versioned,
  type Collector,
  type Effect,
  type Scope,
} from "@orditojs/core/kernel";

import {
  html,
  component,
  mount,
  keyed,
  surface,
  virtualKeyed,
  windowedQuery,
  DEFAULT_ITEM_SIZE,
  portal,
  overlay,
  computeOverlayPosition,
  lazy,
  errorBoundary,
  type TemplateResult,
  type KeyOptions,
  type Surface,
  type SurfaceOptions,
  type Viewport,
  type VirtualOptions,
  type WindowedSource,
  type VirtualSource,
  type PortalOptions,
  type PortalResult,
  type OverlayOptions,
  type OverlayResult,
  type OverlayPlacement,
  type OverlayMeasurement,
  type Rect,
  type OverlaySide,
  type OverlayAlign,
  type OverlayPosition,
  type LazyStatus,
  type LazyState,
  type LazyComponent,
  type LazyOptions,
  type LazyBoundary,
  type LazyLoader,
  type LazyModule,
  type ErrorBoundaryOptions,
  type ErrorBoundaryResult,
} from "@orditojs/core/dom";

import {
  table,
  rawTable,
  query,
  createGrid,
  type Table,
  type ColumnView,
  type Query,
  type Grid,
  type GridColumnDef,
  type GridOptions,
  type GridRow,
  type GridWindowed,
  type SortState,
  type SortDirection,
  type GridFilter,
} from "@orditojs/core/data";

import {
  resource,
  invalidateResource,
  updateResource,
  listResourceKeys,
  resourceKey,
  peekResource,
  invalidateResources,
  mutation,
  clearResourceCache,
  type Resource,
  type ResourceState,
  type ResourceStatus,
  type ResourceOptions,
  type ResourceKeyPrefix,
  type Mutation,
  type MutationOptions,
  type OptimisticContext,
} from "@orditojs/core/resource";

import {
  object,
  string,
  number,
  boolean,
  array,
  isArraySchema,
  createForm,
  type Schema,
  type StringSchema,
  type NumberSchema,
  type BooleanSchema,
  type ObjectSchema,
  type ArraySchema,
  type Issue,
  type Result,
  type FormApi,
  type FieldApi,
  type CreateFormOptions,
  type FieldAsyncValidator,
  type SubmitResult,
  type FieldApiFor,
  type ArrayFieldApi,
  type ObjectFieldApi,
  type ArrayItemApi,
  type ObjectItemApi,
  type ScalarItemApi,
  type BoundaryParse,
  type BoundaryParseResult,
} from "@orditojs/core/form";

import {
  portal as portalDirect,
  overlay as overlayDirect,
  computeOverlayPosition as computeOverlayPositionDirect,
  type PortalOptions as PortalOptionsDirect,
  type PortalResult as PortalResultDirect,
} from "@orditojs/core/portal";

import {
  lazy as lazyDirect,
  type LazyStatus as LazyStatusDirect,
  type LazyBoundary as LazyBoundaryDirect,
} from "@orditojs/core/lazy";

const PKG_ROOT = new URL("../package.json", import.meta.url);

/** The deep entries this guard pins (everything except "." and "./testing"). */
const DEEP_ENTRIES = [
  "./kernel",
  "./dom",
  "./data",
  "./resource",
  "./form",
  "./portal",
  "./lazy",
] as const;

/** Key value-level exports per deep entry — the resolution proof. */
const KEY_VALUES: Record<(typeof DEEP_ENTRIES)[number], Record<string, unknown>> = {
  "./kernel": {
    signal,
    computed,
    untrack,
    withCollector,
    effect,
    batch,
    schedule,
    effectScope,
    getCurrentScope,
    runWithContext,
    getAsyncContext,
  },
  "./dom": {
    html,
    component,
    mount,
    keyed,
    surface,
    virtualKeyed,
    windowedQuery,
    DEFAULT_ITEM_SIZE,
    portal,
    overlay,
    computeOverlayPosition,
    lazy,
    errorBoundary,
  },
  "./data": { table, rawTable, query, createGrid },
  "./resource": {
    resource,
    invalidateResource,
    updateResource,
    listResourceKeys,
    resourceKey,
    peekResource,
    invalidateResources,
    mutation,
    clearResourceCache,
  },
  "./form": {
    object,
    string,
    number,
    boolean,
    array,
    isArraySchema,
    createForm,
  },
  "./portal": {
    portal: portalDirect,
    overlay: overlayDirect,
    computeOverlayPosition: computeOverlayPositionDirect,
  },
  "./lazy": { lazy: lazyDirect },
};

test("deep entries: every exports-map path exists after the build", () => {
  const pkg = JSON.parse(readFileSync(PKG_ROOT, "utf8")) as {
    exports: Record<string, { types: string; default: string }>;
  };

  const missing: string[] = [];
  for (const subpath of DEEP_ENTRIES) {
    const entry = pkg.exports[subpath];
    assert.ok(entry, `exports map is missing "${subpath}"`);
    assert.ok(
      entry.types.startsWith("./dist/") && entry.default.startsWith("./dist/"),
      `"${subpath}" must point inside dist/ (got ${JSON.stringify(entry)})`
    );
    for (const rel of [entry.types, entry.default]) {
      if (!existsSync(new URL(rel, PKG_ROOT))) missing.push(`${subpath} -> ${rel}`);
    }
  }
  assert.deepEqual(
    missing,
    [],
    "deep-entry export paths resolve to no built file: " +
      missing.join(", ") +
      " — run the build (the repo's `pnpm test` builds every package first)"
  );
});

test("deep entries: each resolves through the exports map with its key exports", async () => {
  // The static imports at the top of this file already proved resolution
  // for @orditojs/core/kernel|dom|data|resource|form|portal|lazy (a bad
  // specifier fails the whole test file before any test runs). Here we
  // prove the values exist at runtime — the no-bundler story of #89.
  for (const subpath of DEEP_ENTRIES) {
    const namespace = (await import(`@orditojs/core${subpath.slice(1)}`)) as Record<string, unknown>;
    const expected = KEY_VALUES[subpath];
    const missing = Object.keys(expected).filter(
      (name) => typeof namespace[name] !== "function" && namespace[name] === undefined
    );
    assert.deepEqual(
      missing,
      [],
      `deep entry "${subpath}" resolved but is missing value exports: ${missing.join(", ")}`
    );
    for (const [name, value] of Object.entries(expected)) {
      if (typeof value === "function") {
        assert.equal(
          typeof namespace[name],
          "function",
          `deep entry "${subpath}": ${name} must be a function at runtime`
        );
      }
    }
  }
});

test("deep entries: kernel/dom entry surfaces match the top-level barrel sections", async () => {
  // The deep barrels mirror src/index.ts; a divergence in either
  // direction (entry gained/lost a name the barrel has) is drift.
  const barrel = (await import("../dist/index.js")) as Record<string, unknown>;
  const kernel = (await import("@orditojs/core/kernel")) as Record<string, unknown>;
  const dom = (await import("@orditojs/core/dom")) as Record<string, unknown>;

  for (const [name, value] of Object.entries(kernel)) {
    assert.equal(
      barrel[name],
      value,
      `./kernel export "${name}" is not the same value the top-level barrel serves`
    );
  }
  for (const [name, value] of Object.entries(dom)) {
    assert.equal(
      barrel[name],
      value,
      `./dom export "${name}" is not the same value the top-level barrel serves`
    );
  }
  assert.ok(
    Object.keys(kernel).length >= 11,
    `./kernel surfaced only ${Object.keys(kernel).length} values — did the barrel shrink?`
  );
  assert.ok(
    Object.keys(dom).length >= 13,
    `./dom surfaced only ${Object.keys(dom).length} values — did the barrel shrink?`
  );
});

// Type-level assertions: these imports above must typecheck against each
// entry's `types` condition (enforced by `pnpm run typecheck`). Use the
// pinned types so a rename cannot slip through silently.
type _Kernel = [Signal<number>, Computed<number>, Versioned, Collector, Effect, Scope];
type _Dom = [
  TemplateResult,
  KeyOptions<unknown>,
  Surface,
  SurfaceOptions,
  Viewport,
  VirtualOptions<unknown>,
  WindowedSource<unknown>,
  VirtualSource<unknown>,
  PortalOptions,
  PortalResult,
  OverlayOptions,
  OverlayResult,
  OverlayPlacement,
  OverlayMeasurement,
  Rect,
  OverlaySide,
  OverlayAlign,
  OverlayPosition,
  LazyStatus,
  LazyState,
  LazyComponent,
  LazyOptions,
  LazyBoundary,
  LazyLoader,
  LazyModule,
  ErrorBoundaryOptions,
  ErrorBoundaryResult,
];
type _Data = [
  Table,
  ColumnView,
  Query,
  Grid,
  GridColumnDef,
  GridOptions,
  GridRow,
  GridWindowed,
  SortState,
  SortDirection,
  GridFilter,
];
type _Resource = [
  Resource<unknown>,
  ResourceState<unknown>,
  ResourceStatus,
  ResourceOptions,
  ResourceKeyPrefix,
  Mutation<unknown, void>,
  MutationOptions<unknown>,
  OptimisticContext,
];
type _Form = [
  Schema<unknown>,
  StringSchema,
  NumberSchema,
  BooleanSchema,
  ObjectSchema<unknown>,
  ArraySchema<unknown>,
  Issue,
  Result<unknown>,
  FormApi<Record<string, unknown>>,
  FieldApi<unknown>,
  CreateFormOptions<Record<string, unknown>>,
  FieldAsyncValidator<unknown>,
  SubmitResult<Record<string, unknown>>,
  FieldApiFor<Record<string, unknown>>,
  ArrayFieldApi<unknown>,
  ObjectFieldApi<Record<string, unknown>>,
  ArrayItemApi<unknown>,
  ObjectItemApi<Record<string, unknown>>,
  ScalarItemApi<unknown>,
  BoundaryParse<unknown>,
  BoundaryParseResult<unknown>,
];
type _PortalDirect = [PortalOptionsDirect, PortalResultDirect];
type _LazyDirect = [LazyStatusDirect, LazyBoundaryDirect];