/**
 * query.ts: lazy plan composition, the columnar engine (filter/select/
 * sort/limit/aggregate), window short-circuit, builder immutability, and
 * the resource-shaped integration proof (signal-held tables, effect
 * re-runs on swap). Pure Node, no DOM.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { table } from "../src/data/table.ts";
import { query } from "../src/data/query.ts";
import { signal } from "../src/kernel/signal.ts";
import { effect } from "../src/kernel/effect.ts";
import { batch } from "../src/kernel/scheduler.ts";

// A type alias (not an interface) so it satisfies `Record<string, unknown>`.
type Person = {
  name: string;
  age: number;
  city: string;
}

function people(): ReturnType<typeof table> {
  return table({
    name: ["Ada", "Grace", "Alan", "Edsger"],
    age: [36, 45, 41, 72],
    city: ["London", "New York", "London", "Austin"],
  }) as ReturnType<typeof table>;
}

/** Column values of a result table, as a plain array of rows. */
function rowsOf(t: ReturnType<typeof table>): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (let i = 0; i < t.rowCount; i += 1) {
    const row: Record<string, unknown> = {};
    for (const name of t.columnNames) row[name] = t.column(name).values[i];
    out.push(row);
  }
  return out;
}

test("where + select + orderBy + limit chain", () => {
  const result = query<Person>(people())
    .where((row) => row.age > 40)
    .select("name", "age")
    .orderBy("age", "desc")
    .limit(2)
    .run();
  assert.deepEqual(result.columnNames, ["name", "age"]);
  assert.deepEqual(rowsOf(result), [
    { name: "Edsger", age: 72 },
    { name: "Grace", age: 45 },
  ]);
});

test("predicate after select sees the projected row; before, the source row", () => {
  const projected = query<Person>(people())
    .select("name")
    .where((row) => row.name === "Ada")
    .run();
  assert.deepEqual(rowsOf(projected), [{ name: "Ada" }]);

  const filtered = query<Person>(people())
    .where((row) => row.city === "London")
    .run();
  assert.equal(filtered.rowCount, 2);
});

test("aggregate: sum/avg/min/max/count", () => {
  const q = query<Person>(people());
  const sum = q.aggregate("sum", "age", "totalAge").run();
  assert.deepEqual(sum.columnNames, ["totalAge"]);
  assert.equal(sum.column("totalAge").values[0], 36 + 45 + 41 + 72);

  const avg = q.aggregate("avg", "age").run();
  assert.deepEqual(avg.columnNames, ["avg"]);
  assert.equal(avg.column("avg").values[0], (36 + 45 + 41 + 72) / 4);

  const min = q.aggregate("min", "age", "youngest").run();
  assert.equal(min.column("youngest").values[0], 36);
  const max = q.aggregate("max", "age").run();
  assert.equal(max.column("max").values[0], 72);
  const count = q.aggregate("count", "age").run();
  assert.equal(count.column("count").values[0], 4);
});

test("aggregate over an empty set: sum 0, avg/min/max NaN, count 0", () => {
  const q = query<Person>(people()).where(() => false);
  assert.equal(q.aggregate("sum", "age").run().column("sum").values[0], 0);
  assert.ok(Number.isNaN(q.aggregate("avg", "age").run().column("avg").values[0] as number));
  assert.ok(Number.isNaN(q.aggregate("min", "age").run().column("min").values[0] as number));
  assert.ok(Number.isNaN(q.aggregate("max", "age").run().column("max").values[0] as number));
  assert.equal(q.aggregate("count", "age").run().column("count").values[0], 0);
});

test("aggregate streams: works with where/limit before it, no materialization of rows", () => {
  const t = people();
  const result = query<Person>(t)
    .where((row) => row.age >= 41)
    .limit(2)
    .aggregate("sum", "age")
    .run();
  // Grace (45) + Alan (41): limit applies to the stream feeding the sum.
  assert.equal(result.column("sum").values[0], 86);
});

test("window() short-circuits: the counting predicate stops at the window end", () => {
  const size = 1000;
  const big = table({
    i: Array.from({ length: size }, (_, n) => n),
    keep: Array.from({ length: size }, () => true),
  });
  let calls = 0;
  const q = query<{ i: number; keep: boolean }>(big).where((row) => {
    calls += 1;
    return row.keep;
  });
  const window = q.window(900, 905); // rows 900..904
  assert.equal(window.rowCount, 5);
  assert.deepEqual(
    window.column("i").values.slice(0, 5),
    [900, 901, 902, 903, 904],
  );
  // Predicate ran for rows 0..904 only — never past the window end.
  assert.equal(calls, 905);
});

test("window() over a sorted plan materializes (documented), run() is full", () => {
  const t = people();
  const sorted = query<Person>(t).orderBy("age").window(0, 2);
  assert.deepEqual(
    sorted.column("name").values,
    ["Ada", "Alan"],
  );
  const all = query<Person>(t).orderBy("age", "desc").run();
  assert.deepEqual(all.column("name").values, ["Edsger", "Grace", "Alan", "Ada"]);
});

test("window() bounds are validated", () => {
  const q = query<Person>(people());
  assert.throws(() => q.window(-1), RangeError);
  assert.throws(() => q.window(1.5), RangeError);
  assert.throws(() => q.window(3, 2), RangeError);
  assert.throws(() => q.window(0, -1), RangeError);
});

test("builders are immutable: every combinator returns a new plan", () => {
  const t = people();
  const base = query<Person>(t).where((row) => row.age > 40);
  const more = base.where((row) => row.city === "London");
  assert.notEqual(base, more);
  // base is unaffected by branching off more.
  assert.equal(base.run().rowCount, 3); // Grace, Alan, Edsger
  assert.equal(more.run().rowCount, 1); // Alan
  assert.equal(base.limit(1).run().rowCount, 1);
  assert.equal(base.run().rowCount, 3); // still 3 after deriving more plans
});

test("column errors: unknown, duplicate, empty select; unknown order/aggregate keys", () => {
  const q = query<Person>(people());
  assert.throws(() => q.select("nope" as "name"), /unknown column/);
  assert.throws(() => q.select("name", "name"), /duplicate column names/);
  assert.throws(() => q.select(), /at least one column/);
  assert.throws(() => q.orderBy("nope" as "name"), /unknown column/);
  assert.throws(() => q.aggregate("sum", "nope" as "name"), /unknown column/);
  // After a select, the shape narrows: age is no longer selectable.
  assert.throws(() => q.select("name").select("age" as "name"), /unknown column/);
});

test("run() over an empty result keeps the plan's column shape", () => {
  const result = query<Person>(people())
    .where(() => false)
    .select("name", "age")
    .run();
  assert.equal(result.rowCount, 0);
  assert.deepEqual(result.columnNames, ["name", "age"]);
});

test("integration proof: a Query result adapted into signal-held table state re-runs effects", () => {
  // resource-shaped state today = a signal holding the current table;
  // swapping in a NEW table (as a refetch would) re-runs kernel effects.
  const first = query<Person>(people()).where((row) => row.age > 40).run();
  const current = signal(first);
  const seen: unknown[] = [];

  const handle = effect(() => {
    const t = current();
    seen.push(t.column("name").values);
  });

  // Initial run observed table #1.
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0], ["Grace", "Alan", "Edsger"]);

  // Swap in a NEW table built by a different query (refetch simulation).
  // batch() flushes the scheduler synchronously; outside a batch the
  // re-run would land on the microtask queue instead.
  const second = query<Person>(people()).where((row) => row.city === "London").run();
  batch(() => current.set(second));
  assert.equal(seen.length, 2);
  assert.deepEqual(seen[1], ["Ada", "Alan"]);

  // Setting the same table again is a no-op (signal identity check).
  batch(() => current.set(second));
  assert.equal(seen.length, 2);
  handle.dispose();
});