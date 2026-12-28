import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { effect } from "../src/kernel/effect.ts";
import { resource, updateResource, type ResourceState } from "../src/resource/resource.ts";
import { mutation, type OptimisticContext } from "../src/resource/mutation.ts";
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
  done: boolean;
}

const TODO_KEY = "opt-todos";

beforeEach(() => {
  clearResourceCache();
});

test("updateResource: patches an existing entry synchronously and wakes tracked readers", async () => {
  const r = resource<Todo[]>(() => Promise.resolve([{ id: 1, done: false }]), { key: TODO_KEY, now: () => 1000 });
  r();
  await tick();
  assert.deepEqual(r.peek().data, [{ id: 1, done: false }]);

  const seen: Array<boolean | undefined> = [];
  effect(() => {
    seen.push(r().data?.[0]?.done);
  });
  assert.deepEqual(seen, [false]);

  // Synchronous write: the state flips before the scheduler flush.
  updateResource<Todo[]>(TODO_KEY, (prev) => prev?.map((t) => (t.id === 1 ? { ...t, done: true } : t)));
  assert.equal(r.peek().data?.[0]?.done, true);
  assert.equal(r.peek().status, "fresh"); // optimistic value renders as fresh

  await tick(); // the effect wakes
  assert.deepEqual(seen, [false, true]);
});

test("updateResource: unknown key creates a provisional entry; a later resource joins and the server truth takes over", async () => {
  const d = deferred<Todo[]>();
  // Write before anything registers the key.
  updateResource<Todo[]>(TODO_KEY, () => [{ id: 1, done: true }]);

  const r = resource<Todo[]>(() => d.promise, { key: TODO_KEY, now: () => 1000 });
  const state = r() as ResourceState<Todo[]>;
  assert.equal(state.status, "pending"); // provisional: not server data yet
  assert.deepEqual(state.data, [{ id: 1, done: true }]); // but visible immediately

  d.resolve([{ id: 1, done: false }]);
  await tick();
  const settled = r.peek();
  assert.equal(settled.status, "fresh");
  assert.deepEqual(settled.data, [{ id: 1, done: false }]); // server truth wins
});

test("mutation: optimistic write flips the UI synchronously, reverts on error, and reconciles after revalidation", async () => {
  let serverTodos: Todo[] = [
    { id: 1, done: false },
    { id: 2, done: false },
  ];
  let fetches = 0;
  const r = resource<Todo[]>(() => {
    fetches += 1;
    return Promise.resolve(serverTodos);
  }, { key: TODO_KEY, now: () => 1000 });

  r();
  await tick();
  assert.equal(fetches, 1);

  const seen: Array<boolean | undefined> = [];
  effect(() => {
    seen.push(r().data?.[0]?.done);
  });
  assert.deepEqual(seen, [false]);

  const toggle =
    (id: number) =>
    (prev: Todo[] | undefined): Todo[] =>
      (prev ?? []).map((t) => (t.id === id ? { ...t, done: !t.done } : t));

  // --- Run 1: the server rejects -> the optimistic write is rolled back. ---
  const gate1 = deferred<string>();
  const m1 = mutation(
    () => gate1.promise,
    {
      optimistic: (_input, ctx) => {
        ctx.update(TODO_KEY, toggle(1));
      },
      invalidates: [r],
    },
  );

  const running1 = m1.run(1);
  // UI flips synchronously, before the server has answered.
  assert.equal(r.peek().data?.[0]?.done, true);

  gate1.reject(new Error("server down"));
  await assert.rejects(() => running1, /server down/);
  assert.deepEqual(r.peek().data, serverTodos); // rolled back to pre-mutation state
  assert.equal(r.peek().data?.[0]?.done, false);

  // --- Run 2: the server accepts -> revalidation ends with server truth. ---
  const gate2 = deferred<string>();
  const m2 = mutation(
    () => gate2.promise,
    {
      optimistic: (_input, ctx) => {
        ctx.update(TODO_KEY, toggle(1));
      },
      invalidates: [r],
    },
  );

  const running2 = m2.run(1);
  assert.equal(r.peek().data?.[0]?.done, true); // optimistic value still visible
  // While the revalidation is inflight, the optimistic value stays (no flicker).
  serverTodos = [
    { id: 1, done: true },
    { id: 2, done: false },
  ];
  gate2.resolve("ok");
  assert.equal(await running2, "ok");
  await tick();

  // 3 fetches: run 1's rollback revalidates to restore the truth, run 2's
  // `invalidates` revalidate settles the committed value over the optimistic one.
  assert.equal(fetches, 3);
  const settled = r.peek();
  assert.equal(settled.status, "fresh");
  assert.deepEqual(settled.data, serverTodos); // server truth overwrote the optimistic value

  // The effect observed: initial, optimistic flip, rollback, the rollback's
  // revalidation settling (same value, a fresh state object re-runs it),
  // the post-run-2 optimistic flip, and the post-revalidation settle.
  assert.deepEqual(seen, [false, true, false, false, true, true]);
});

test("mutation: concurrent optimistic mutations compose; rollback restores the snapshot as of the failing run's start", async () => {
  const r = resource<string[]>(() => Promise.resolve(["base"]), { key: "compose", now: () => 1000 });
  r();
  await tick();
  assert.deepEqual(r.peek().data, ["base"]);

  const gateA = deferred<string>();
  const gateB = deferred<string>();
  const append =
    (tag: string) =>
    (_input: number, ctx: OptimisticContext): void => {
      ctx.update<string[]>("compose", (prev) => [...(prev ?? []), tag]);
    };

  const mA = mutation(() => gateA.promise, { optimistic: append("A") });
  const mB = mutation(() => gateB.promise, { optimistic: append("B") });

  const pA = mA.run(0);
  const pB = mB.run(0);
  // Last-writer semantics: B's write landed after A's.
  assert.deepEqual(r.peek().data, ["base", "A", "B"]);

  // B fails first: its rollback restores the state as of B's start — which
  // includes A's optimistic value, not the original baseline.
  gateB.reject(new Error("b down"));
  await assert.rejects(() => pB, /b down/);
  assert.deepEqual(r.peek().data, ["base", "A"]);

  // A fails: its rollback restores A's own pre-run snapshot.
  gateA.reject(new Error("a down"));
  await assert.rejects(() => pA, /a down/);
  assert.deepEqual(r.peek().data, ["base"]);
});

test("mutation: rollback of a provisional key resets the entry to empty pending", async () => {
  const d = deferred<number>();
  let calls = 0;

  const m = mutation(
    () => Promise.reject(new Error("nope")),
    {
      optimistic: (_input, ctx) => {
        ctx.update("prov-mut", () => 42);
      },
    },
  );
  await assert.rejects(() => m.run(0), /nope/);

  // The key exists again but as an empty pending entry: a resource joining it
  // fetches from scratch, seeing no provisional data.
  const r = resource<number>(() => {
    calls += 1;
    return d.promise;
  }, { key: "prov-mut", now: () => 1000 });
  const state = r();
  assert.equal(state.status, "pending");
  assert.equal(state.data, undefined);
  assert.equal(calls, 1);
  d.resolve(1);
  await tick();
  assert.equal(r.peek().data, 1);
});

test("updateResource: an optimistic write on a stale entry pins it fresh; a late fetch settle then overwrites it", async () => {
  let t = 1000;
  let calls = 0;
  const d = deferred<number>();
  const r = resource<number>(() => {
    calls += 1;
    return calls === 1 ? Promise.resolve(1) : d.promise;
  }, { key: "stale-pin", swr: 100, now: () => t });
  r();
  await tick();

  t = 1200; // outside the swr window: stale + one background refresh (inflight)
  assert.equal(r().status, "stale");
  await tick();
  assert.equal(calls, 2);
  assert.equal(r.peek().status, "stale"); // the background refresh is still inflight

  // An optimistic write pins the entry fresh with the patched data.
  updateResource("stale-pin", () => 7);
  assert.equal(r.peek().status, "fresh");
  assert.equal(r.peek().data, 7);

  d.resolve(1);
  await tick();
  assert.equal(r.peek().data, 1); // the server truth overwrites afterwards
});