/**
 * grid groupBy (#100): grouped windowed items (headers + rows), group
 * order following the sorted set, aggregate labels, filter interaction,
 * collapse/expand, groupBy validation, the no-groupBy back-compat
 * contract, and a jsdom-level proof that a grouped windowed source feeds
 * virtualKeyed with stable keys. Pure Node + jsdom, no real viewport.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { table } from "../src/data/table.ts";
import {
  createGrid,
  DEFAULT_ROW_ID_COLUMN,
  type GridRow,
  type GridWindowedItem,
  type GridGroupItem,
  type GridColumnDef,
} from "../src/data/grid.ts";
import { batch } from "../src/kernel/scheduler.ts";
import { signal } from "../src/kernel/signal.ts";
import { virtualKeyed, DEFAULT_ITEM_SIZE, type Viewport } from "../src/dom/virtual.ts";
import { html } from "../src/dom/template.ts";
import { mount } from "../src/dom/mount.ts";

interface Task extends Record<string, unknown> {
  id: number;
  title: string;
  context: string;
  minutes: number;
  done: boolean;
}

function tasks(): ReturnType<typeof table> {
  return table({
    id: [0, 1, 2, 3, 4, 5],
    title: ["write report", "groceries", "dishes", "review PRs", "water plants", "plan week"],
    context: ["work", "errands", "home", "work", "home", "work"],
    minutes: [50, 20, 15, 30, 5, 25],
    done: [false, false, true, false, false, false],
  }) as ReturnType<typeof table>;
}

const DEFS: readonly GridColumnDef[] = [
  { id: "id" },
  { id: "title" },
  { id: "context" },
  { id: "minutes" },
  { id: "done" },
];

/** A 500-row worklist cycling three contexts, for the virtual interop. */
function worklist(): ReturnType<typeof table> {
  const n = 500;
  const contexts = ["work", "home", "errands"];
  const id: number[] = new Array(n);
  const title: string[] = new Array(n);
  const context: string[] = new Array(n);
  const minutes: number[] = new Array(n);
  const done: boolean[] = new Array(n);
  for (let i = 0; i < n; i += 1) {
    id[i] = i;
    title[i] = `task-${i}`;
    context[i] = contexts[i % 3]!;
    minutes[i] = i % 60;
    done[i] = i % 2 === 0;
  }
  return table({ id, title, context, minutes, done }) as ReturnType<typeof table>;
}

/** The items' `kind` sequence — the shape a renderer switches on. */
function kindsOf(items: readonly GridWindowedItem[]): string[] {
  return items.map((item) => item.kind);
}

/** All group headers of a slice, in order. */
function groupsOf(items: readonly GridWindowedItem[]): GridGroupItem[] {
  return items.filter(
    (item): item is GridGroupItem => item.kind === "group",
  );
}

test("grouped windowed: count = rows + groups; headers and rows window together", () => {
  const grid = createGrid(tasks(), DEFS, { groupBy: { column: "context" } });
  // Source order: work(0), errands(1), home(2), work(3), home(4), work(5)
  // -> groups by first appearance: work[0,3,5], errands[1], home[2,4].
  const all = grid.windowed.slice(0, grid.windowed.count());
  assert.equal(grid.windowed.count(), 9); // 6 rows + 3 headers
  assert.deepEqual(kindsOf(all), [
    "group", "row", "row", "row", // work header + its members
    "group", "row", // errands
    "group", "row", "row", // home
  ]);
  assert.deepEqual(
    groupsOf(all).map((g) => [g.key, g.label, g.rowIds]),
    [
      ["work", "work", [0, 3, 5]],
      ["errands", "errands", [1]],
      ["home", "home", [2, 4]],
    ],
  );
  // Row items carry exactly the plain row shape (projected row + id column).
  const rows = all.filter((i) => i.kind === "row");
  assert.equal(rows.length, 6);
  assert.equal(rows[0]!.kind === "row" ? rows[0]!.row[DEFAULT_ROW_ID_COLUMN] : -1, 0);

  // Windows cut across headers and rows alike; the boundaries clamp.
  assert.deepEqual(kindsOf(grid.windowed.slice(0, 2)), ["group", "row"]);
  assert.deepEqual(kindsOf(grid.windowed.slice(2, 3)), ["row"]);
  assert.deepEqual(kindsOf(grid.windowed.slice(4, 5)), ["group"]); // errands header
  assert.deepEqual(kindsOf(grid.windowed.slice(6, 9)), ["group", "row", "row"]); // home header + members
  assert.deepEqual(grid.windowed.slice(4, 4), []);
  assert.deepEqual(grid.windowed.slice(9, 12), []);

  // Sort by the group column: group order follows the sorted set.
  grid.toggleSort("context"); // asc: errands, home, work
  const sorted = groupsOf(grid.windowed.slice(0, 9)).map((g) => g.key);
  assert.deepEqual(sorted, ["errands", "home", "work"]);

  // Keys and membership are STABLE across sort changes: a group is
  // identified by String(groupColumnValue) regardless of where it sits.
  grid.toggleSort("context"); // desc: work, home, errands
  assert.deepEqual(
    groupsOf(grid.windowed.slice(0, 9)).map((g) => [g.key, g.rowIds]),
    [
      ["work", [0, 3, 5]],
      ["home", [2, 4]],
      ["errands", [1]],
    ],
  );
});

test("grouped windowed: aggregate computes the header label from the group rows", () => {
  const grid = createGrid(tasks(), DEFS, {
    groupBy: {
      column: "context",
      aggregate: (rows) =>
        `${rows.reduce((sum, row) => sum + (row.minutes as number), 0)}m`,
    },
  });
  grid.toggleSort("context"); // asc: errands, home, work
  assert.deepEqual(
    groupsOf(grid.windowed.slice(0, 9)).map((g) => [g.key, g.label]),
    [
      ["errands", "20m"],
      ["home", "20m"],
      ["work", "105m"],
    ],
  );
});

test("grouped windowed: filtered-out rows neither count nor form groups", () => {
  const grid = createGrid(tasks(), DEFS, { groupBy: { column: "context" } });
  // Only the done row survives (id 2, home): one group + one row only.
  batch(() => {
    grid.filters.done!.set((value) => value === true);
  });
  assert.equal(grid.windowed.count(), 2);
  const items = grid.windowed.slice(0, 2);
  assert.deepEqual(kindsOf(items), ["group", "row"]);
  assert.deepEqual(groupsOf(items).map((g) => [g.key, g.rowIds]), [["home", [2]]]);

  // Relaxing the filter restores the full set reactively.
  batch(() => {
    grid.filters.done!.set(null);
  });
  assert.equal(grid.windowed.count(), 9);
});

test("grouped windowed: toggleGroup collapses a group to its header and back", () => {
  const grid = createGrid(tasks(), DEFS, { groupBy: { column: "context" } });
  assert.equal(grid.windowed.count(), 9);
  assert.deepEqual(grid.collapsedGroups.peek(), new Set());

  grid.toggleGroup("work"); // its 3 member rows collapse away
  assert.equal(grid.windowed.count(), 6);
  assert.deepEqual(grid.collapsedGroups.peek(), new Set(["work"]));
  const items = grid.windowed.slice(0, 6);
  // Source order: work(collapsed, header only), errands, home.
  assert.deepEqual(kindsOf(items), [
    "group",
    "group", "row",
    "group", "row", "row",
  ]);
  const workHeader = groupsOf(items).find((g) => g.key === "work");
  assert.ok(workHeader, "the collapsed group still emits its header");
  assert.deepEqual(workHeader!.rowIds, [0, 3, 5], "members stay listed on the header");
  const rowIds = items
    .filter((i) => i.kind === "row")
    .map((i) => (i.kind === "row" ? i.row[DEFAULT_ROW_ID_COLUMN] : -1));
  assert.ok(!rowIds.includes(0) && !rowIds.includes(3) && !rowIds.includes(5), "no member rows of a collapsed group");

  grid.toggleGroup("work"); // expand again
  assert.equal(grid.windowed.count(), 9);
});

test("groupBy validation: unknown column, malformed config, non-function aggregate", () => {
  assert.throws(
    () => createGrid(tasks(), DEFS, { groupBy: { column: "nope" } }),
    /groupBy\.column .* is not a column def/,
  );
  assert.throws(
    () => createGrid(tasks(), DEFS, { groupBy: { column: "" } }),
    /groupBy must be an object/,
  );
  assert.throws(
    () =>
      createGrid(tasks(), DEFS, {
        groupBy: { column: "context", aggregate: 42 as unknown as (rows: readonly GridRow[]) => unknown },
      }),
    /groupBy\.aggregate must be a function/,
  );
  // toggleGroup on an ungrouped grid throws.
  const plain = createGrid(tasks(), DEFS);
  assert.throws(() => plain.toggleGroup("work"), /only available on a grid created with groupBy/);
});

test("back-compat: without groupBy the windowed source emits exactly the plain rows", () => {
  const grid = createGrid(tasks(), DEFS);
  grid.pageSize.set(4);
  grid.toggleSort("title"); // asc: dishes(2), groceries(1), plan week(5), review PRs(3), water plants(4), write report(0)

  // count() is the filtered row count (no headers), and slice() returns
  // plain GridRow objects — the pre-#100 shape, exactly.
  assert.equal(grid.windowed.count(), grid.filteredCount.peek());
  const items = grid.windowed.slice(0, 6);
  assert.equal(items.length, 6);
  for (const item of items) {
    assert.equal((item as { kind?: unknown }).kind, undefined, "no union tags on plain rows");
    assert.equal(typeof item, "object");
    assert.equal(DEFAULT_ROW_ID_COLUMN in item, true);
  }
  assert.deepEqual(
    items.map((row) => row.title),
    ["dishes", "groceries", "plan week", "review PRs", "water plants", "write report"],
  );

  // The old structural annotation still compiles and holds.
  const legacy: { count(): number; slice(start: number, end: number): readonly GridRow[] } =
    grid.windowed;
  assert.equal(legacy.count(), 6);
  // collapsedGroups exists but stays empty on an ungrouped grid.
  assert.deepEqual(grid.collapsedGroups.peek(), new Set());
});

// --- virtualKeyed interop (jsdom) ---

const { JSDOM } = createRequire(import.meta.url)("jsdom") as {
  JSDOM: new (markup?: string) => { window: Window & { DOMParser: typeof DOMParser } };
};

function setup(): { host: Element; children(): Element[] } {
  const dom = new JSDOM("<!doctype html><html><body></body></html>");
  globalThis.document = dom.window.document;
  globalThis.DOMParser = dom.window.DOMParser;
  const host = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(host);
  return { host, children: () => [...host.children] };
}

test("a grouped grid.windowed feeds virtualKeyed with stable keys (jsdom)", () => {
  const env = setup();
  const viewport: Viewport = { scrollTop: signal(0), height: signal(96) };
  const grid = createGrid(worklist(), DEFS, {
    groupBy: { column: "context", aggregate: (rows) => `${rows.length} tasks` },
  });
  batch(() => {
    grid.toggleSort("context"); // asc: errands(166), home(167), work(167)
  });

  const keyOf = (item: GridWindowedItem): string =>
    item.kind === "group" ? `group:${item.key}` : `row:${String(item.row[DEFAULT_ROW_ID_COLUMN])}`;

  const result = virtualKeyed(grid.windowed, {
    viewport,
    key: keyOf,
  }, (item) =>
    item.kind === "group"
      ? html`<div data-kind="group" data-key="${item.key}">${String(item.label)}</div>`
      : html`<div data-kind="row">${String(item.row.title)}</div>`
  );
  mount(result, env.host);

  /** Per-window rendered keys, from the DOM: group headers by data-key,
   *  rows by their (unique) title. */
  const renderedKeys = (children: Element[]): string[] =>
    children.map((el) =>
      el.getAttribute("data-kind") === "group"
        ? `group:${el.getAttribute("data-key")}`
        : `row:${el.textContent}`,
    );

  const total = grid.windowed.count();
  assert.equal(total, 503); // 500 rows + 3 headers
  const first = env.children();
  assert.ok(first.length < 20, `bounded window (got ${first.length})`);
  // First visible item: the errands group header (asc), then its rows.
  assert.equal(first[0]!.getAttribute("data-kind"), "group");
  assert.equal(first[0]!.getAttribute("data-key"), "errands");
  assert.equal(first[0]!.textContent, "166 tasks");
  assert.equal(first[1]!.getAttribute("data-kind"), "row");
  assert.equal(first[1]!.textContent, "task-2"); // contexts cycle i%3: 2 is the first errands row
  const firstKeys = renderedKeys(first);
  assert.equal(new Set(firstKeys).size, firstKeys.length, "no duplicate keys in the first window");

  // Scroll: the window moves; every window keys its items uniquely.
  batch(() => viewport.scrollTop.set(DEFAULT_ITEM_SIZE * 180));
  const scrolled = env.children();
  assert.ok(scrolled.length < 20, `still bounded (got ${scrolled.length})`);
  assert.notEqual(scrolled[0], first[0], "the window moved");
  const scrolledKeys = renderedKeys(scrolled);
  assert.equal(new Set(scrolledKeys).size, scrolledKeys.length, "no duplicate keys after scrolling");
  assert.ok(!scrolledKeys.some((k) => k === "group:errands"), "the errands header scrolled out");

  // A sort flip re-windows through the same key identities: the group
  // keys survive (same strings, new order) — virtualKeyed keys its
  // entries by them. Back to the top first, so the window starts at
  // index 0.
  batch(() => viewport.scrollTop.set(0));
  batch(() => {
    grid.toggleSort("context"); // desc: work, home, errands
  });
  const respinned = env.children();
  assert.equal(respinned[0]!.getAttribute("data-kind"), "group");
  assert.equal(respinned[0]!.getAttribute("data-key"), "work");
  assert.equal(respinned[0]!.textContent, "167 tasks");
  const respinKeys = renderedKeys(respinned);
  assert.equal(new Set(respinKeys).size, respinKeys.length, "no duplicate keys after the sort flip");
  const allKeys = new Set([...firstKeys, ...scrolledKeys, ...respinKeys]);
  for (const key of ["group:work", "group:home", "group:errands"]) {
    assert.ok(
      allKeys.has(key) || grid.windowed.slice(0, total).some((i) => keyOf(i) === key),
      `group identity ${key} survives the sort flip`,
    );
  }

  // An empty filtered set counts 0 and renders nothing.
  batch(() => {
    grid.filters.minutes!.set((value) => (value as number) === -1);
  });
  assert.equal(grid.windowed.count(), 0);
  assert.equal(env.children().length, 0);
});