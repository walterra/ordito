/**
 * swr:0 vs optimistic mutations — mutation-aware revalidation (#78).
 *
 * `resource()` defaults to swr: 0: cached data is stale the moment it settles,
 * so every tracked read outside the zero-length window fires a background
 * refetch. A refetch that resolves after an optimistic write clobbers it —
 * the "my optimistic update randomly reverts" failure mode. A mutation run
 * with `holdRevalidation` (the default) suppresses that revalidation while
 * its optimistic write is live: invalidations mark-stale-without-refetch,
 * the entry revalidates when the run settles, rollbacks revalidate to restore
 * the truth, and `holdRevalidation: false` restores the old immediate
 * behavior (clobber included).
 *
 * Every case runs against a deterministic injectable fetch + clock.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { resource, invalidateResource, invalidateResources } from "../src/resource/resource.ts";
import { mutation } from "../src/resource/mutation.ts";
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

test("mutation-aware: swr:0 read during a live optimistic write neither refetches nor clobbers; the entry revalidates when the run settles", async () => {
  clearResourceCache();
  let t = 1000;
  let calls = 0;
  const truthGate = deferred<string>();
  const r = resource<string>(() => {
    calls += 1;
    return calls === 1 ? Promise.resolve("server-v1") : truthGate.promise;
  }, { key: "hold-read", swr: 0, now: () => t });

  r();
  await tick();
  assert.equal(r.peek().data, "server-v1"); // settled at t=1000

  // The mutation run starts; the optimistic hook writes the key.
  const gate = deferred<string>();
  const m = mutation<void, string>(() => gate.promise, {
    optimistic: (_input, ctx) => ctx.update("hold-read", () => "optimistic"),
  });
  const running = m.run();
  assert.equal(r.peek().data, "optimistic");

  // A tracked read outside the swr:0 window: the stale mark stands, but the
  // background refetch is held — no clobber source mid-run.
  t = 1001;
  assert.equal(r().status, "stale");
  assert.equal(calls, 1); // suppressed: no refetch while the write is live
  assert.equal(r.peek().data, "optimistic");

  // The run settles (commit): the held revalidation fires now.
  gate.resolve("ok");
  await running;
  assert.equal(calls, 2); // revalidation fires on settle
  assert.equal(r.peek().data, "optimistic"); // still visible while refetching

  // Server truth lands over the committed optimistic value.
  truthGate.resolve("server-v2");
  await tick();
  assert.equal(r.peek().status, "fresh");
  assert.equal(r.peek().data, "server-v2");
  clearResourceCache();
});

test("mutation-aware: a fetch inflight when the optimistic write lands is neutralized, not left to clobber", async () => {
  clearResourceCache();
  let t = 1000;
  let calls = 0;
  const inflightGate = deferred<string>();
  const truthGate = deferred<string>();
  const r = resource<string>(() => {
    calls += 1;
    if (calls === 1) return Promise.resolve("server-v1");
    return calls === 2 ? inflightGate.promise : truthGate.promise;
  }, { key: "hold-inflight", swr: 0, now: () => t });

  r();
  await tick();

  // A background refetch goes inflight BEFORE the optimistic write.
  t = 1001;
  r();
  assert.equal(calls, 2);

  // The optimistic write lands: the inflight refetch is aborted and its
  // late settle is discarded.
  const gate = deferred<string>();
  const m = mutation<void, string>(() => gate.promise, {
    optimistic: (_input, ctx) => ctx.update("hold-inflight", () => "optimistic"),
  });
  const running = m.run();
  assert.equal(r.peek().data, "optimistic");

  inflightGate.resolve("server-v1"); // the aborted refetch settles late
  await tick();
  assert.equal(r.peek().data, "optimistic"); // NOT clobbered
  assert.equal(m.pending.peek(), true);

  gate.resolve("ok");
  await running;
  assert.equal(calls, 3); // settle-triggered revalidation starts fresh
  truthGate.resolve("server-v2");
  await tick();
  assert.equal(r.peek().data, "server-v2");
  clearResourceCache();
});

test("mutation-aware: rollback revalidates — the rolled-back entry re-settles with server truth", async () => {
  clearResourceCache();
  let calls = 0;
  const revalidateGate = deferred<string>();
  const r = resource<string>(() => {
    calls += 1;
    return calls === 1 ? Promise.resolve("server-v1") : revalidateGate.promise;
  }, { key: "hold-rollback", now: () => 1000 });
  r();
  await tick();
  assert.equal(calls, 1);

  const m = mutation(
    () => Promise.reject(new Error("server down")),
    { optimistic: (_input, ctx) => ctx.update("hold-rollback", () => "optimistic") },
  );
  await assert.rejects(() => m.run(0), /server down/);
  assert.deepEqual(r.peek().data, "server-v1"); // rolled back to the baseline

  // The rollback's revalidation restores the truth.
  revalidateGate.resolve("server-v1-latest");
  await tick();
  assert.equal(calls, 2); // revalidated after the rollback
  assert.equal(r.peek().status, "fresh");
  assert.equal(r.peek().data, "server-v1-latest");
  clearResourceCache();
});

test("mutation-aware: invalidation while the write is live marks stale without refetching; the refetch fires on settle", async () => {
  clearResourceCache();
  let calls = 0;
  const truthGate = deferred<string>();
  const r = resource<string>(() => {
    calls += 1;
    return calls === 1 ? Promise.resolve("server-v1") : truthGate.promise;
  }, { key: "hold-invalidate", swr: 0, now: () => 1000 });
  r();
  await tick();

  const gate = deferred<string>();
  const m = mutation<void, string>(() => gate.promise, {
    optimistic: (_input, ctx) => ctx.update("hold-invalidate", () => "optimistic"),
    invalidates: [r],
  });
  const running = m.run();

  // Invalidation mid-run: stale mark stands, refetch suppressed.
  invalidateResource("hold-invalidate");
  assert.equal(r.peek().status, "stale");
  assert.equal(calls, 1); // no refetch while the write is live
  assert.equal(r.peek().data, "optimistic");

  // Same for prefix invalidation.
  invalidateResources(["hold-invalidate"]);
  assert.equal(calls, 1);

  // Settle: the run's own invalidates refresh fires the held revalidation.
  gate.resolve("ok");
  await running;
  assert.equal(calls, 2);
  truthGate.resolve("server-v2");
  await tick();
  assert.equal(r.peek().data, "server-v2");
  clearResourceCache();
});

test("mutation-aware: holdRevalidation: false opts out — reads refetch immediately and the late settle clobbers the optimistic value (old behavior)", async () => {
  clearResourceCache();
  let t = 1000;
  let calls = 0;
  const refetchGate = deferred<string>();
  const r = resource<string>(() => {
    calls += 1;
    return calls === 1 ? Promise.resolve("server-v1") : refetchGate.promise;
  }, { key: "no-hold", swr: 0, now: () => t });

  r();
  await tick();

  const gate = deferred<string>();
  const m = mutation<void, string>(
    () => gate.promise,
    {
      holdRevalidation: false,
      optimistic: (_input, ctx) => ctx.update("no-hold", () => "optimistic"),
    },
  );
  const running = m.run();
  assert.equal(r.peek().data, "optimistic");

  // Opted out: the swr:0 read fires the refetch immediately...
  t = 1001;
  r();
  assert.equal(calls, 2);

  // ...and its late settle clobbers the live optimistic value, exactly as
  // before mutation-aware revalidation existed.
  refetchGate.resolve("server-v1");
  await tick();
  assert.equal(r.peek().data, "server-v1");
  assert.equal(m.pending.peek(), true);

  // Rollback of an opted-out run does not revalidate either.
  gate.resolve("ok");
  await running;
  await tick();
  assert.equal(calls, 2);
  clearResourceCache();
});

test("mutation-aware: concurrent runs — a rollback's held revalidation stays held until the last live write settles", async () => {
  clearResourceCache();
  let calls = 0;
  const r = resource<string[]>(() => {
    calls += 1;
    return Promise.resolve(["base"]);
  }, { key: "hold-compose", now: () => 1000 });
  r();
  await tick();
  assert.equal(calls, 1);

  const gateA = deferred<string>();
  const gateB = deferred<string>();
  const append =
    (tag: string) =>
    (_input: number, ctx: { update(key: string, patcher: (prev: string[] | undefined) => string[] | undefined): void }): void => {
      ctx.update("hold-compose", (prev) => [...(prev ?? []), tag]);
    };

  const mA = mutation(() => gateA.promise, { optimistic: append("A") });
  const mB = mutation(() => gateB.promise, { optimistic: append("B") });

  const pA = mA.run(0);
  const pB = mB.run(0);
  assert.deepEqual(r.peek().data, ["base", "A", "B"]);

  // B fails: rollback restores A's still-live write; B's revalidation is
  // held while A's write is live.
  gateB.reject(new Error("b down"));
  await assert.rejects(() => pB, /b down/);
  assert.deepEqual(r.peek().data, ["base", "A"]);
  assert.equal(calls, 1); // no revalidation while A still holds the key

  // A fails: rollback restores the baseline; now the last hold drains and
  // the deferred revalidation fires exactly once.
  gateA.reject(new Error("a down"));
  await assert.rejects(() => pA, /a down/);
  assert.deepEqual(r.peek().data, ["base"]);
  assert.equal(calls, 2); // the held revalidation fired at the last settle
  await tick();
  assert.equal(r.peek().status, "fresh");
  assert.deepEqual(r.peek().data, ["base"]);
  clearResourceCache();
});

test("mutation-aware: standalone updateResource is not held — a background refetch may still settle over it", async () => {
  clearResourceCache();
  let t = 1000;
  let calls = 0;
  const refetchGate = deferred<number>();
  const r = resource<number>(() => {
    calls += 1;
    return calls === 1 ? Promise.resolve(1) : refetchGate.promise;
  }, { key: "no-protection", swr: 0, now: () => t });
  r();
  await tick();

  // A standalone write (not a transaction) gets no hold: the swr:0 read
  // still fires the refetch immediately, and it settles over the write.
  const { updateResource } = await import("../src/resource/resource.ts");
  updateResource("no-protection", () => 7);
  t = 1001;
  r();
  assert.equal(calls, 2);
  refetchGate.resolve(1);
  await tick();
  assert.equal(r.peek().data, 1);
  clearResourceCache();
});