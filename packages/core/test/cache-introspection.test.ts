import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { effect } from "../src/kernel/effect.ts";
import {
  invalidateResources,
  listResourceKeys,
  peekResource,
  resource,
  resourceKey,
  updateResource,
} from "../src/resource/resource.ts";
import { clearResourceCache } from "../src/resource/cache.ts";

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/** A promise whose settlement the test controls. */
function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

interface Todo {
  id: number;
  text: string;
}

beforeEach(() => {
  clearResourceCache();
});

/** The three cached week ranges of the app's date-range resource set. */
const RANGES = [
  ["2026-01-01", "2026-01-08"],
  ["2026-01-08", "2026-01-15"],
  ["2026-01-15", "2026-02-01"],
] as const;

const TODOS_BY_RANGE: Record<string, Todo[]> = {
  "2026-01-01": [
    { id: 1, text: "a" },
    { id: 2, text: "b" },
    { id: 3, text: "c" }, // id 3 appears in two ranges: dedupes in placeholders
  ],
  "2026-01-08": [
    { id: 3, text: "c" },
    { id: 4, text: "d" },
  ],
  "2026-01-15": [{ id: 5, text: "e" }],
};

/** One factory builds every range resource; each entry gets its own fetcher. */
function makeRangeResource(
  start: string,
  end: string,
  counts: Record<string, number>,
): ReturnType<typeof resource<Todo[]>> {
  const key = resourceKey("todos", "byDueDate", start, end);
  return resource<Todo[]>(
    () => {
      counts[key] = (counts[key] ?? 0) + 1;
      return Promise.resolve(TODOS_BY_RANGE[start] ?? []);
    },
    { key, now: () => 1000 },
  );
}

const rangeKey = (start: string, end: string): string => resourceKey("todos", "byDueDate", start, end);

test("listResourceKeys: enumerates keys, filtered by array prefix, string prefix, or nothing", async () => {
  const counts: Record<string, number> = {};
  const ranges = RANGES.map(([start, end]) => makeRangeResource(start, end, counts));
  const doneList = resource(() => Promise.resolve([{ id: 9, text: "z" }]), {
    key: resourceKey("todos", "doneList"),
    now: () => 1000,
  });
  const users = resource(() => Promise.resolve(["ada"]), {
    key: resourceKey("users", "list"),
    now: () => 1000,
  });
  for (const r of [...ranges, doneList, users]) r();
  await tick();

  // No prefix: every key, in insertion order.
  assert.deepEqual(listResourceKeys(), [
    rangeKey("2026-01-01", "2026-01-08"),
    rangeKey("2026-01-08", "2026-01-15"),
    rangeKey("2026-01-15", "2026-02-01"),
    resourceKey("todos", "doneList"),
    resourceKey("users", "list"),
  ]);

  // Array prefix matches a leading segment sequence.
  assert.deepEqual(listResourceKeys(["todos", "byDueDate"]), [
    rangeKey("2026-01-01", "2026-01-08"),
    rangeKey("2026-01-08", "2026-01-15"),
    rangeKey("2026-01-15", "2026-02-01"),
  ]);
  assert.equal(listResourceKeys(["todos"]).length, 4); // ranges + doneList
  // A pre-serialized string prefix behaves identically.
  assert.deepEqual(listResourceKeys(resourceKey("todos")), listResourceKeys(["todos"]));

  // No partial-segment matches, and unknown prefixes yield nothing.
  assert.deepEqual(listResourceKeys(["todo"]), []);
  assert.deepEqual(listResourceKeys(["todos", "byDueDate", "nope"]), []);
});

test("invalidateResources: a changes-feed prefix hit invalidates the whole date-range set; each entry revalidates with its own fetcher", async () => {
  const counts: Record<string, number> = {};
  const ranges = RANGES.map(([start, end]) => makeRangeResource(start, end, counts));
  for (const r of ranges) r();
  await tick();
  assert.equal(Object.values(counts).filter((n) => n === 1).length, 3);

  // An unrelated entry under the same first segment but a different sub-path.
  let userFetches = 0;
  const users = resource<string[]>(
    () => {
      userFetches += 1;
      return Promise.resolve(["ada"]);
    },
    { key: resourceKey("users", "list"), now: () => 1000 },
  );
  users();
  await tick();

  // A PouchDB changes-feed effect invalidates every cached range wholesale.
  const invalidated = invalidateResources(["todos", "byDueDate"]);
  assert.equal(invalidated, 3);
  for (const r of ranges) assert.equal(r.peek().status, "stale");

  await tick();
  // Each hit revalidated with its OWN fetcher (the factory gave each range its own).
  for (const key of Object.keys(counts)) assert.equal(counts[key], 2, key);
  for (const r of ranges) {
    assert.equal(r.peek().status, "fresh");
    assert.equal(r.peek().error, undefined);
  }
  assert.equal(userFetches, 1); // outside the prefix: untouched

  // A shallower prefix hits the whole subtree; unknown prefixes hit nothing.
  assert.equal(invalidateResources(["todos"]), 3);
  await tick();
  assert.equal(invalidateResources(["todos", "byDueDate", "2099-01-01", "2099-01-08"]), 0);
  assert.equal(invalidateResources(["nope"]), 0);
});

test("invalidateResources: pending entries with no data are skipped, not counted", async () => {
  const d = deferred<Todo[]>();
  const r = resource<Todo[]>(() => d.promise, {
    key: resourceKey("todos", "byDueDate", "pending", "range"),
    now: () => 1000,
  });
  r(); // pending, inflight, no data yet

  assert.equal(invalidateResources(["todos", "byDueDate", "pending"]), 0);
  d.resolve([{ id: 1, text: "a" }]);
  await tick();
  assert.equal(r.peek().data?.[0]?.id, 1);
});

test("peekResource: untracked snapshot read of cached data; undefined when absent", async () => {
  const d = deferred<Todo[]>();
  const r = resource<Todo[]>(() => d.promise, { key: rangeKey("2026-01-01", "2026-01-08"), now: () => 1000 });
  r();
  await tick();

  // Untracked: reading via peekResource never subscribes the effect.
  let runs = 0;
  effect(() => {
    runs += 1;
    peekResource<Todo[]>(rangeKey("2026-01-01", "2026-01-08"));
  });
  assert.equal(runs, 1);
  d.resolve([{ id: 1, text: "a" }]);
  await tick();
  assert.equal(r.peek().status, "fresh");
  assert.equal(runs, 1); // settle did not wake the effect

  assert.deepEqual(peekResource<Todo[]>(rangeKey("2026-01-01", "2026-01-08")), [{ id: 1, text: "a" }]);
  assert.equal(peekResource("unknown-key"), undefined);
});

test("placeholder derivation across cached ranges is expressible with the public API alone", async () => {
  // The Eddo week-view pattern: flatten all cached ranges, dedupe by id, and
  // show the union as placeholder data while a new range loads.
  const counts: Record<string, number> = {};
  const ranges = RANGES.map(([start, end]) => makeRangeResource(start, end, counts));
  for (const r of ranges) r();
  await tick();

  const keys = listResourceKeys(["todos", "byDueDate"]);
  const flattened = keys.flatMap((key) => peekResource<Todo[]>(key) ?? []);
  const placeholder = [...new Map(flattened.map((todo) => [todo.id, todo])).values()];
  assert.deepEqual(
    placeholder.map((todo) => todo.id),
    [1, 2, 3, 4, 5], // id 3 appeared in two ranges and deduped
  );

  // Seed a brand-new range provisionally from the placeholder — then the real
  // resource joins the entry, the provisional data shows immediately, and the
  // server truth takes over when it settles.
  const d = deferred<Todo[]>();
  updateResource(rangeKey("2026-02-01", "2026-02-08"), () => placeholder);
  const next = resource<Todo[]>(() => d.promise, {
    key: rangeKey("2026-02-01", "2026-02-08"),
    now: () => 1000,
  });
  const loading = next();
  assert.equal(loading.status, "pending");
  assert.deepEqual(loading.data, placeholder);

  d.resolve([{ id: 6, text: "f" }]);
  await tick();
  assert.equal(next.peek().status, "fresh");
  assert.deepEqual(next.peek().data, [{ id: 6, text: "f" }]);

  // The new range is part of the prefix set now.
  assert.equal(listResourceKeys(["todos", "byDueDate"]).length, 4);
  assert.equal(invalidateResources(["todos", "byDueDate"]), 4);
});