/**
 * table.ts: construction, column borrowing, zero-copy slices, versioned
 * handle shape. Pure Node, no DOM.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { table } from "../src/data/table.ts";

test("table(): columns are borrowed, never copied", () => {
  const xs = [1, 2, 3];
  const ys = ["a", "b", "c"];
  const t = table({ x: xs, y: ys });
  assert.equal(t.rowCount, 3);
  assert.deepEqual(t.columnNames, ["x", "y"]);
  // Identity: the view IS the input array.
  assert.equal(t.column("x").values, xs);
  assert.equal(t.column("y").values, ys);
  assert.equal(t.column("x").name, "x");
  assert.equal(t.column("x").length, 3);
  assert.equal(t.column("x").values[2], 3);
});

test("table(): column handles are stable (cached per table)", () => {
  const t = table({ x: [1, 2] });
  assert.equal(t.column("x"), t.column("x"));
});

test("table(): ragged columns throw", () => {
  assert.throws(
    () => table({ x: [1, 2, 3], y: [1, 2] }),
    /ragged table/,
  );
  // Explicit rowCount: every column must match it.
  assert.throws(() => table({ x: [1, 2] }, 3), /ragged table/);
  // Zero-length columns are fine when they agree.
  const empty = table({ x: [] as unknown[], y: [] as unknown[] });
  assert.equal(empty.rowCount, 0);
});

test("table(): rowCount defaults to the first column, must be a valid integer", () => {
  const t = table({ a: [1, 2, 3], b: [4, 5, 6] });
  assert.equal(t.rowCount, 3);
  assert.throws(() => table({ x: [1, 2] }, -1), RangeError);
  assert.throws(() => table({ x: [1, 2] }, 1.5), RangeError);
  assert.throws(() => table({}), /explicit rowCount/);
  const explicit = table({}, 0);
  assert.equal(explicit.rowCount, 0);
  assert.throws(() => table({ x: "nope" as unknown as readonly unknown[] }), TypeError);
});

test("table(): unknown column throws", () => {
  const t = table({ x: [1] });
  assert.throws(() => t.column("nope"), /unknown column "nope"/);
});

test("table(): slice is a zero-copy offset/length view (offset semantics)", () => {
  const xs = [1, 2, 3, 4, 5];
  const ys = ["a", "b", "c", "d", "e"];
  const t = table({ x: xs, y: ys });
  const s = t.slice(1, 3);
  assert.equal(s.rowCount, 2);
  const view = s.column("x").values;
  // Offset semantics (documented choice): the view sees the window, not a copy.
  assert.equal(view.length, 2);
  assert.equal(view[0], xs[1]); // 2 — index 0 of the window is base index 1
  assert.equal(view[1], xs[2]);
  assert.equal(view[2], undefined); // past the window
  // Zero-copy proof: the view reads THROUGH to the same array — mutating
  // the borrowed source is visible through the window (no copy was made).
  // view[1] of slice(1,3) is base index 2.
  const before = view[1] as number;
  xs[2] = before + 100;
  assert.equal(view[1], before + 100);
  xs[2] = before; // restore
  assert.equal(s.column("y").values[0], "b");
  // Array methods through the view see only the window.
  assert.deepEqual([...view], [2, 3]);
  // Full-range slice returns the same handle.
  assert.equal(t.slice(0, 5), t);
  assert.equal(t.slice(3).rowCount, 2);
  // Slices compose (slice of a slice keeps the offset chain).
  const nested = t.slice(1, 5).slice(1, 2);
  assert.equal(nested.column("x").values[0], 3); // base index 2
  assert.equal(nested.rowCount, 1);
});

test("table(): slice bounds are validated", () => {
  const t = table({ x: [1, 2, 3] });
  assert.throws(() => t.slice(-1), RangeError);
  assert.throws(() => t.slice(1.5), RangeError);
  assert.throws(() => t.slice(0, 4), RangeError);
  assert.throws(() => t.slice(2, 1), RangeError);
});

test("table(): versioned handle shape — creation-stamped, subscribe returns unsubscribe", () => {
  const t = table({ x: [1, 2] });
  // Immutable in v0.2: version is stamped at creation.
  assert.equal(t.version, 0);
  assert.equal(t.column("x").version, 0);

  const fired: number[] = [];
  const offTable = t.subscribe(() => fired.push(1));
  const offColumn = t.column("x").subscribe(() => fired.push(2));
  assert.equal(typeof offTable, "function");
  assert.equal(typeof offColumn, "function");
  // Nothing fires on an immutable table today (adapter lands with Arrow).
  assert.deepEqual(fired, []);
  offTable();
  offColumn();
  // Unsubscribing is idempotent.
  offTable();
  offColumn();
});