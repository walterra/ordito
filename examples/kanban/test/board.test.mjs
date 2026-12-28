/**
 * ordito kanban — board-state tests (node --test, no browser needed).
 *
 *   node --test examples/kanban/test/
 *
 * The board module is DOM-free (it imports only @orditojs/core/kernel), so
 * the state semantics — ordering, clamped insertion, storage repair — are
 * tested directly. Effects flush on the microtask queue outside batch(),
 * hence the `await settle()` after unbatched writes.
 */

import test from "node:test";
import assert from "node:assert/strict";

import {
  COLUMNS,
  CARD_CATALOG,
  SEED_CARDS,
  STRESS_COUNT,
  STORAGE_KEY,
  createBoard,
  defaultOrders,
  makeStressCards,
  mulberry32,
} from "../src/board.js";

/** Let scheduled effects (the persistence write-through) flush. */
const settle = () => new Promise((resolve) => queueMicrotask(resolve));

/** An in-memory stand-in for localStorage. */
function fakeStorage(initial = null) {
  const map = new Map(initial === null ? [] : [[STORAGE_KEY, initial]]);
  return {
    map,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
  };
}

/** Every card id on the board, in column order. */
function boardIds(board) {
  return COLUMNS.flatMap((c) => board.columns[c.id]());
}

test("the stress catalog is deterministic and unique", () => {
  const a = makeStressCards();
  const b = makeStressCards();
  assert.equal(a.length, STRESS_COUNT);
  assert.deepEqual(a, b, "same seed, same cards");
  const ids = new Set(a.map((c) => c.id));
  assert.equal(ids.size, STRESS_COUNT, "ids are unique");
  // The full catalog = seed cards + stress cards, all reachable.
  assert.equal(CARD_CATALOG.size, SEED_CARDS.length + STRESS_COUNT);
  for (const c of SEED_CARDS) assert.equal(CARD_CATALOG.get(c.id), c);
});

test("mulberry32 stays in [0, 1)", () => {
  const rnd = mulberry32(42);
  for (let i = 0; i < 1000; i += 1) {
    const v = rnd();
    assert.ok(v >= 0 && v < 1, `got ${v}`);
  }
});

test("the default board holds every card exactly once", () => {
  const board = createBoard();
  const ids = boardIds(board);
  assert.equal(ids.length, CARD_CATALOG.size);
  assert.equal(new Set(ids).size, ids.length, "no card appears twice");
  assert.equal(board.counts.todo(), 6);
  assert.equal(board.counts.doing(), 4);
  assert.equal(board.counts.done(), 4);
  assert.equal(board.counts.stress(), STRESS_COUNT);
  assert.equal(board.columnOf("c1"), "todo");
  assert.equal(board.columnOf("stress-999"), "stress");
});

test("moveCard re-homes cards and preserves the rest of the order", () => {
  const board = createBoard();
  board.moveCard("c1", "doing"); // append
  assert.deepEqual(board.columns.doing(), ["c7", "c8", "c9", "c10", "c1"]);
  assert.deepEqual(
    board.columns.todo(),
    ["c2", "c3", "c4", "c5", "c6"],
    "todo keeps its order minus the mover",
  );
  assert.equal(board.columnOf("c1"), "doing");
});

test("moveCard inserts at a clamped index", () => {
  const board = createBoard();
  board.moveCard("stress-3", "todo", 1);
  assert.deepEqual(board.columns.todo(), ["c1", "stress-3", "c2", "c3", "c4", "c5", "c6"]);
  board.moveCard("stress-3", "todo", 999); // clamps to the end
  assert.equal(board.columns.todo().at(-1), "stress-3");
  board.moveCard("stress-3", "todo", -5); // clamps to the front
  assert.equal(board.columns.todo()[0], "stress-3");
  // Unknown columns are ignored, not thrown.
  board.moveCard("c1", "nowhere");
  assert.equal(board.columnOf("c1"), "todo");
});

test("reordering within one column works (same-column move)", () => {
  const board = createBoard();
  board.moveCard("c3", "todo", 0);
  assert.deepEqual(board.columns.todo(), ["c3", "c1", "c2", "c4", "c5", "c6"]);
});

test("persistence: moves write through and reload restores them", async () => {
  const storage = fakeStorage();
  const board = createBoard({ storage });
  board.moveCard("c2", "done", 0);
  board.moveCard("stress-7", "todo");
  await settle(); // the write-through effect flushes

  const saved = JSON.parse(storage.getItem(STORAGE_KEY));
  assert.equal(saved.v, 1);
  assert.deepEqual(saved.done, ["c2", "c11", "c12", "c13", "c14"]);
  assert.equal(saved.todo.at(-1), "stress-7");

  const reopened = createBoard({ storage });
  assert.deepEqual(reopened.columns.done(), ["c2", "c11", "c12", "c13", "c14"]);
  assert.equal(reopened.columns.todo().at(-1), "stress-7");
  assert.equal(reopened.columnOf("c2"), "done");
});

test("persistence repairs corrupt storage without losing cards", () => {
  // Valid JSON, but: unknown id, duplicate id, wrong type, missing column,
  // and a seed card that vanished entirely.
  const corrupt = JSON.stringify({
    v: 1,
    todo: ["nope", "c1", "c1", 42],
    stress: ["stress-1"],
    // doing / done absent
  });
  const board = createBoard({ storage: fakeStorage(corrupt) });
  const ids = boardIds(board);
  assert.equal(new Set(ids).size, CARD_CATALOG.size, "every card is home exactly once");
  // c1 kept its stored position; the vanished c2–c6 were re-homed after it.
  assert.deepEqual(board.columns.todo(), ["c1", "c2", "c3", "c4", "c5", "c6"]);
  assert.equal(board.columns.doing().length, 4, "missing column re-homed");
  assert.ok(board.columns.stress().includes("stress-1"));
  assert.ok(!board.columns.todo().includes("nope"));

  // Not even JSON: the factory board wins.
  const garbage = createBoard({ storage: fakeStorage("{not json") });
  assert.equal(garbage.counts.todo(), 6);
});

test("reset restores the factory board (and persists over it)", async () => {
  const storage = fakeStorage();
  const board = createBoard({ storage });
  board.moveCard("c1", "stress");
  await settle();
  board.reset();
  await settle();
  const defaults = defaultOrders();
  assert.deepEqual(boardIds(board), [
    ...defaults.todo,
    ...defaults.doing,
    ...defaults.done,
    ...defaults.stress,
  ]);
  assert.equal(board.columnOf("c1"), "todo");
  assert.deepEqual(JSON.parse(storage.getItem(STORAGE_KEY)).todo, defaultOrders().todo);
});