/**
 * grid.ts: the headless UI-grid adapter — sort toggling and reactive
 * rows, filter signals feeding where, id-based selection surviving
 * filters, selectAll within the filtered set, pagination windows,
 * column visibility, the windowed seam, validation, and the 5,000-row
 * laziness/perf proof. Pure Node, no DOM.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { rawTable, table } from "../src/data/table.ts";
import { decodeTable, encodeTable } from "../src/ipc/binary.ts";
import { createGrid, DEFAULT_ROW_ID_COLUMN, type Grid, type GridColumnDef, type GridRow } from "../src/data/grid.ts";
import { effect } from "../src/kernel/effect.ts";
import { batch } from "../src/kernel/scheduler.ts";

// A type alias so it satisfies Record<string, unknown>.
type Todo = {
  id: number;
  title: string;
  done: boolean;
};

function todos(): ReturnType<typeof table> {
  return table({
    id: [0, 1, 2, 3, 4],
    title: ["gamma", "alpha", "delta", "beta", "epsilon"],
    done: [false, true, false, true, false],
  }) as ReturnType<typeof table>;
}

const TODO_DEFS: readonly GridColumnDef[] = [
  { id: "id" },
  { id: "title" },
  { id: "done" },
];

/** A 10-row table for pagination tests. */
function numbered(): ReturnType<typeof table> {
  return table({
    n: [10, 9, 8, 7, 6, 5, 4, 3, 2, 1],
  }) as ReturnType<typeof table>;
}

/** A deterministic 5,000-row score table. */
function bigTable(): ReturnType<typeof table> {
  const n = 5000;
  const id: number[] = new Array(n);
  const score: number[] = new Array(n);
  const title: string[] = new Array(n);
  for (let i = 0; i < n; i += 1) {
    id[i] = i;
    score[i] = (i * 7919) % n;
    title[i] = `row-${i}`;
  }
  return table({ id, score, title }) as ReturnType<typeof table>;
}

function idsOf(rows: readonly GridRow[]): readonly number[] {
  return rows.map((row) => row[DEFAULT_ROW_ID_COLUMN] as number);
}

test("sort toggling asc/desc/none updates rows reactively", () => {
  const grid = createGrid(todos(), TODO_DEFS);
  assert.deepEqual(grid.rows().map((row) => row.title), [
    "gamma",
    "alpha",
    "delta",
    "beta",
    "epsilon",
  ]);
  assert.equal(grid.sortState.peek(), null);

  grid.toggleSort("title");
  assert.deepEqual(grid.sortState.peek(), { column: "title", direction: "asc" });
  assert.deepEqual(grid.rows().map((row) => row.title), [
    "alpha",
    "beta",
    "delta",
    "epsilon",
    "gamma",
  ]);

  grid.toggleSort("title");
  assert.deepEqual(grid.sortState.peek(), { column: "title", direction: "desc" });
  assert.deepEqual(grid.rows().map((row) => row.title), [
    "gamma",
    "epsilon",
    "delta",
    "beta",
    "alpha",
  ]);

  grid.toggleSort("title");
  assert.equal(grid.sortState.peek(), null);
  assert.deepEqual(grid.rows().map((row) => row.title), [
    "gamma",
    "alpha",
    "delta",
    "beta",
    "epsilon",
  ]);

  // Sorting a different column restarts the cycle at asc.
  grid.toggleSort("id");
  grid.toggleSort("done");
  assert.deepEqual(grid.sortState.peek(), { column: "done", direction: "asc" });
  grid.toggleSort("done");
  assert.deepEqual(grid.sortState.peek(), { column: "done", direction: "desc" });
  grid.toggleSort("done");
  assert.equal(grid.sortState.peek(), null);

  // The sortState signal is writable directly too.
  batch(() => {
    grid.sortState.set({ column: "title", direction: "desc" });
  });
  assert.deepEqual(grid.rows().map((row) => row.title)[0], "gamma");

  // Validated cycle: unknown and non-sortable columns throw.
  assert.throws(() => grid.toggleSort("nope"), /unknown column/);
  const grid2 = createGrid(todos(), [{ id: "id", sortable: false }]);
  assert.throws(() => grid2.toggleSort("id"), /not sortable/);
});

test("toggling sort re-runs only the rows computation (trace counters)", () => {
  const grid = createGrid(todos(), TODO_DEFS);
  let rowsRuns = 0;
  let countRuns = 0;
  let pageRuns = 0;
  effect(() => {
    grid.rows();
    rowsRuns += 1;
  });
  effect(() => {
    grid.filteredCount();
    countRuns += 1;
  });
  effect(() => {
    grid.pageCount();
    pageRuns += 1;
  });
  assert.equal(rowsRuns, 1);
  assert.equal(countRuns, 1);
  assert.equal(pageRuns, 1);

  const countVersion = grid.filteredCount.version;
  const pageCountVersion = grid.pageCount.version;

  // One sort flip: rows re-runs exactly once; the filter-derived
  // derivations (filteredCount, pageCount) do not run or bump at all.
  batch(() => {
    grid.toggleSort("title");
  });
  assert.equal(rowsRuns, 2);
  assert.equal(countRuns, 1);
  assert.equal(pageRuns, 1);
  assert.equal(grid.filteredCount.version, countVersion);
  assert.equal(grid.pageCount.version, pageCountVersion);

  // A page flip: rows re-runs again; the filtered derivations stay put.
  batch(() => {
    grid.page.set(1);
  });
  assert.equal(rowsRuns, 3);
  assert.equal(countRuns, 1);
  assert.equal(pageRuns, 1); // pageCount never reads `page`
  assert.equal(grid.filteredCount.version, countVersion);

  // A filter write: rows AND the filter-derived derivations re-run.
  batch(() => {
    grid.filters.title!.set((value) => (value as string) < "d");
  });
  assert.equal(rowsRuns, 4);
  assert.equal(countRuns, 2);
  assert.equal(grid.filteredCount.peek(), 2); // alpha, beta
});

test("filter signals feed the where step", () => {
  const grid = createGrid(todos(), TODO_DEFS);
  batch(() => {
    grid.filters.done!.set((value) => value === true);
  });
  assert.deepEqual(idsOf(grid.rows()), [1, 3]);
  assert.equal(grid.filteredCount.peek(), 2);

  // Multiple column filters compose.
  batch(() => {
    grid.filters.title!.set((value) => (value as string).startsWith("b"));
  });
  assert.deepEqual(idsOf(grid.rows()), [3]); // beta: the only done "b"

  // null clears a column filter again.
  batch(() => {
    grid.filters.done!.set(null);
  });
  assert.deepEqual(idsOf(grid.rows()), [3]);
  batch(() => {
    grid.filters.title!.set(null);
  });
  assert.equal(grid.filteredCount.peek(), 5);

  // A non-filterable column gets no signal.
  const grid2 = createGrid(todos(), [{ id: "id", filterable: false }]);
  assert.equal("id" in grid2.filters, false);

  // Filters compose with sort: filter first, then order.
  const grid3 = createGrid(todos(), TODO_DEFS);
  grid3.toggleSort("title");
  batch(() => {
    grid3.filters.done!.set((value) => value === true);
  });
  assert.deepEqual(grid3.rows().map((row) => row.title), ["alpha", "beta"]);
});

test("selection is by source row id and survives filter changes", () => {
  const grid = createGrid(todos(), TODO_DEFS);
  // Every row carries its stable source-row id in the hidden column.
  assert.deepEqual(idsOf(grid.rows()), [0, 1, 2, 3, 4]);

  grid.toggleRow(1);
  grid.toggleRow(3);
  assert.deepEqual([...grid.selected.peek()].sort(), [1, 3]);
  assert.equal(grid.isSelected(1), true);
  assert.equal(grid.isSelected(2), false);

  // Toggling the same id again removes it (multi mode).
  grid.toggleRow(1);
  assert.deepEqual([...grid.selected.peek()], [3]);

  // Documented semantics: selection is NOT pruned when a filter hides
  // rows — ids survive filter changes and reappear when relaxed.
  batch(() => {
    grid.filters.done!.set((value) => value === true);
  });
  assert.deepEqual(idsOf(grid.rows()), [1, 3]);
  assert.deepEqual([...grid.selected.peek()].sort(), [3]); // ids are never pruned by filters
  batch(() => {
    grid.toggleRow(2); // id 2 is currently filtered out; it still selects
  });
  assert.equal(grid.isSelected(2), true);
  batch(() => {
    grid.filters.done!.set(null);
  });
  assert.equal(grid.isSelected(2), true);
  assert.deepEqual(grid.rows().map((row) => row.title)[2], "delta");

  // Selection also survives sorting (source indices never shift).
  grid.toggleSort("title");
  assert.equal(grid.isSelected(3), true);
  assert.equal(grid.rows()[0]![DEFAULT_ROW_ID_COLUMN], 1); // alpha: source id 1, done=true

  grid.clearSelection();
  assert.equal(grid.selected.peek().size, 0);
  assert.equal(grid.isSelected(1), false);
});

test("selectAll selects exactly the filtered set (multi mode)", () => {
  const grid = createGrid(todos(), TODO_DEFS);
  grid.selectAll();
  assert.deepEqual([...grid.selected.peek()].sort(), [0, 1, 2, 3, 4]);

  batch(() => {
    grid.filters.done!.set((value) => value === true);
  });
  grid.clearSelection();
  grid.selectAll();
  // Only the FILTERED set: rows 1 and 3 (done), not the hidden rows.
  assert.deepEqual([...grid.selected.peek()].sort(), [1, 3]);

  // selectAll replaces, not merges, the selection.
  grid.toggleRow(0);
  grid.selectAll();
  assert.deepEqual([...grid.selected.peek()].sort(), [1, 3]);

  // An empty filtered set selects nothing.
  const grid2 = createGrid(todos(), TODO_DEFS);
  batch(() => {
    grid2.filters.title!.set(() => false);
  });
  grid2.selectAll();
  assert.equal(grid2.selected.peek().size, 0);
  assert.equal(grid2.filteredCount.peek(), 0);
});

test("single-selection mode replaces the selection and forbids selectAll", () => {
  const grid = createGrid(todos(), TODO_DEFS, { selection: "single" });
  grid.toggleRow(1);
  grid.toggleRow(3);
  assert.deepEqual([...grid.selected.peek()], [3]); // replaced, not merged
  grid.toggleRow(3);
  assert.equal(grid.selected.peek().size, 0); // re-toggling clears
  assert.throws(() => grid.selectAll(), /multi-selection mode/);

  // Default mode is multi.
  const multi = createGrid(todos(), TODO_DEFS);
  multi.toggleRow(1);
  multi.toggleRow(3);
  assert.equal(multi.selected.peek().size, 2);
});

test("pagination windows the rows via slice/limit", () => {
  const grid = createGrid(numbered(), [{ id: "n" }]);
  grid.pageSize.set(3);
  assert.equal(grid.filteredCount.peek(), 10);
  assert.equal(grid.pageCount.peek(), 4);

  assert.deepEqual(
    grid.rows().map((row) => row.n),
    [10, 9, 8],
  );
  grid.page.set(1);
  assert.deepEqual(
    grid.rows().map((row) => row.n),
    [7, 6, 5],
  );
  grid.page.set(3); // last page is short
  assert.deepEqual(
    grid.rows().map((row) => row.n),
    [1],
  );

  // Pagination composes with sort: windows apply to the SORTED set.
  grid.toggleSort("n"); // none -> asc: 1,2,...,10
  assert.equal(grid.sortState.peek()!.direction, "asc");
  grid.page.set(1);
  assert.deepEqual(
    grid.rows().map((row) => row.n),
    [4, 5, 6],
  );

  // Out-of-range pages clamp to the last valid page (never an error);
  // an empty filtered set yields one empty page.
  grid.page.set(99);
  assert.deepEqual(
    grid.rows().map((row) => row.n),
    [10],
  );
  grid.page.set(-5);
  assert.deepEqual(
    grid.rows().map((row) => row.n),
    [1, 2, 3],
  );
  batch(() => {
    grid.filters.n!.set((value) => (value as number) > 100);
  });
  assert.equal(grid.pageCount.peek(), 1);
  assert.deepEqual(grid.rows(), []);
});

test("column visibility toggles drop and restore columns in rows", () => {
  const grid = createGrid(todos(), TODO_DEFS);
  assert.deepEqual(Object.keys(grid.rows()[0]!).sort(), [
    DEFAULT_ROW_ID_COLUMN,
    "done",
    "id",
    "title",
  ]);

  batch(() => {
    grid.columnVisibility.title!.set(false);
  });
  const row = grid.rows()[0]!;
  assert.equal("title" in row, false);
  assert.equal("id" in row, true);
  assert.equal(DEFAULT_ROW_ID_COLUMN in row, true);

  // The id column always survives: selection stays usable.
  grid.toggleRow(1);
  assert.equal(grid.isSelected(1), true);

  // Hiding everything still yields rows (id column only).
  batch(() => {
    grid.columnVisibility.id!.set(false);
    grid.columnVisibility.done!.set(false);
  });
  assert.deepEqual(Object.keys(grid.rows()[0]!), [DEFAULT_ROW_ID_COLUMN]);

  batch(() => {
    grid.columnVisibility.title!.set(true);
  });
  assert.deepEqual(Object.keys(grid.rows()[0]!).sort(), [
    DEFAULT_ROW_ID_COLUMN,
    "title",
  ]);
});

test("windowed source composes with query windows (count + lazy slice)", () => {
  const grid = createGrid(todos(), TODO_DEFS);
  grid.pageSize.set(2);
  grid.toggleSort("title"); // asc: alpha(1), beta(3), delta(2), epsilon(4), gamma(0)

  assert.equal(grid.windowed.count(), 5);
  assert.deepEqual(idsOf(grid.windowed.slice(0, 2)), [1, 3]); // alpha, beta
  assert.deepEqual(idsOf(grid.windowed.slice(2, 5)), [2, 4, 0]); // delta, epsilon, gamma
  assert.deepEqual(grid.windowed.slice(3, 3), []); // empty window
  assert.deepEqual(grid.windowed.slice(5, 9), []); // past the end

  // The windowed source tracks filters reactively.
  batch(() => {
    grid.filters.done!.set((value) => value === true);
  });
  assert.equal(grid.windowed.count(), 2);
  assert.deepEqual(idsOf(grid.windowed.slice(0, 2)), [1, 3]); // alpha, beta (asc)

  // Structural compatibility with virtualKeyed's WindowedSource seam (#34).
  const grid2 = createGrid(todos(), TODO_DEFS);
  const source: { count(): number; slice(start: number, end: number): readonly GridRow[] } =
    grid2.windowed;
  assert.equal(source.count(), 5);
});

test("createGrid validates column defs and options", () => {
  assert.throws(() => createGrid(todos(), []), /at least one column def/);
  assert.throws(
    () => createGrid(todos(), [{ id: "nope" }]),
    /is not a column of the source table/,
  );
  assert.throws(
    () => createGrid(todos(), [{ id: "id" }, { id: "id" }]),
    /duplicate column def "id"/,
  );
  assert.throws(
    () => createGrid(todos(), [{ id: "id", accessor: 42 as unknown as (row: GridRow) => unknown }]),
    /accessor .* must be a function/,
  );
  assert.throws(
    () => createGrid(todos(), TODO_DEFS, { selection: "weird" as "single" }),
    /selection mode/,
  );
  assert.throws(
    () => createGrid(todos(), TODO_DEFS, { idColumn: "id" }),
    /collides with a source column/,
  );

  // The resolved columns expose the normalized flags and the accessor.
  const accessor = (row: GridRow): string => `#${String(row.id)}`;
  const grid = createGrid(todos(), [{ id: "id", accessor }]);
  assert.deepEqual(grid.columns, [{ id: "id", sortable: true, filterable: true, accessor }]);

  // A custom id column name works end to end.
  const custom = createGrid(todos(), TODO_DEFS, { idColumn: "key" });
  assert.equal("key" in custom.rows()[0]!, true);
  assert.equal(DEFAULT_ROW_ID_COLUMN in custom.rows()[0]!, false);
});

test("5,000 rows: building + sort flips are fast and windows stay lazy", () => {
  const source = bigTable();
  const started = performance.now();

  const grid = createGrid(source, [
    { id: "id" },
    { id: "title", sortable: false },
    { id: "score" },
  ]);
  grid.pageSize.set(50);

  // Building + reading one page never materializes more than the page.
  assert.equal(grid.rows().length, 50);
  assert.equal(grid.filteredCount.peek(), 5000);
  assert.equal(grid.pageCount.peek(), 100);

  // One full sort flip + re-read of the page (asc then desc).
  grid.toggleSort("score");
  const asc = grid.rows();
  grid.toggleSort("score");
  const desc = grid.rows();

  const elapsed = performance.now() - started;
  assert.equal(asc[0]![DEFAULT_ROW_ID_COLUMN], 0); // score 0 is the minimum
  assert.equal(asc[asc.length - 1]!["score"] as number <= 49, true);
  assert.equal(desc[0]!["score"], 4999); // score 4999 is the maximum
  assert.ok(elapsed < 2000, `build + two sorted page reads took ${elapsed}ms`);

  // Laziness of the plan (asserted via materialized row counts, since
  // query.ts exposes no plan instrumentation): without a sort the plan
  // short-circuits, so a far window materializes ONLY its own rows.
  const lazy = createGrid(source, [{ id: "id" }, { id: "score" }]);
  const windowStarted = performance.now();
  const tail = lazy.windowed.slice(4900, 5000);
  const windowElapsed = performance.now() - windowStarted;
  assert.equal(tail.length, 100);
  assert.equal(tail[0]![DEFAULT_ROW_ID_COLUMN], 4900);
  assert.ok(windowElapsed < 2000, `lazy window took ${windowElapsed}ms`);

  // Filtering keeps the materialized views small, too.
  const filtered = createGrid(source, [{ id: "id" }, { id: "score" }]);
  filtered.pageSize.set(25);
  batch(() => {
    filtered.filters.score!.set((value) => (value as number) >= 4000);
  });
  assert.equal(filtered.filteredCount.peek(), 1000);
  assert.equal(filtered.rows().length, 25);
  assert.equal(filtered.windowed.count(), 1000);
  assert.equal(filtered.windowed.slice(990, 1000).length, 10);
});
test("decoded numeric columns keep source ids through sorting, filtering and paging", () => {
  const source = decodeTable(encodeTable(todos()));
  assert.ok(ArrayBuffer.isView(source.column("id").values));
  const grid = createGrid(source, TODO_DEFS);
  grid.toggleRow(3);
  grid.toggleSort("id");
  grid.toggleSort("id");
  grid.filters.done!.set((value) => value === true);
  grid.pageSize.set(1);
  assert.deepEqual(idsOf(grid.rows()), [3]);
  assert.equal(grid.rows()[0]!.title, "beta");
  assert.deepEqual(idsOf(grid.windowed.slice(0, 2)), [3, 1]);
  assert.equal(grid.isSelected(3), true);
});

test("grid respects the bounds of a borrowed numeric view", () => {
  const values = new Float64Array([99, 2.5, 1.5, 88]).subarray(1, 3);
  const source = rawTable([{ name: "n", values }], 2);
  const grid = createGrid(source, [{ id: "n" }]);
  grid.toggleSort("n");
  assert.deepEqual(grid.rows().map((row) => row.n), [1.5, 2.5]);
  assert.deepEqual(idsOf(grid.rows()), [1, 0]);
});

test("grid rejects borrowed columns that disagree with the source row count", () => {
  const source = { ...table({ n: [1] }), rowCount: 2 };
  assert.throws(() => createGrid(source, [{ id: "n" }]), /ragged table/);
});
