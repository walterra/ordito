import { test } from "node:test";
import assert from "node:assert/strict";
import { computed } from "../src/kernel/signal.ts";
import { effect } from "../src/kernel/effect.ts";
import {
  resource,
  invalidateResource,
  type ResourceState,
} from "../src/resource/resource.ts";
import { clearResourceCache } from "../src/resource/cache.ts";

/** Let all pending microtasks (fetch settles + effect flushes) run. */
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

test("resource: pending on first read, fresh after settle; effect re-runs", async () => {
  const d = deferred<number>();
  const r = resource(() => d.promise, { key: "p2f", now: () => 1000 });

  const seen: Array<ResourceState<number>["status"]> = [];
  effect(() => {
    seen.push(r().status);
  });

  assert.equal(seen[0], "pending");
  const state = r.peek();
  assert.equal(state.status, "pending");
  assert.equal(state.data, undefined);
  assert.equal(state.updatedAt, 0);

  d.resolve(42);
  await tick();
  assert.deepEqual(seen, ["pending", "fresh"]);
  const fresh = r.peek();
  assert.equal(fresh.status, "fresh");
  assert.equal(fresh.data, 42);
  assert.equal(fresh.updatedAt, 1000);
  assert.equal(fresh.error, undefined);
});

test("resource: peek is untracked and does not trigger the first fetch", async () => {
  let calls = 0;
  const r = resource(() => {
    calls += 1;
    return calls;
  }, { key: "peek-untracked" });
  let runs = 0;
  effect(() => {
    runs += 1;
    r.peek();
  });
  await tick();
  assert.equal(runs, 1); // peek must not subscribe
  assert.equal(calls, 0); // and must not kick off the fetch
});

test("resource: errored keeps last good data", async () => {
  let n = 0;
  const r = resource<number>(() => {
    n += 1;
    return n === 1 ? Promise.resolve(1) : Promise.reject(new Error("boom"));
  }, { key: "err-keeps-data" });

  r();
  await tick();
  assert.equal(r.peek().status, "fresh");

  const settled = await r.refresh();
  assert.equal(settled.status, "errored");
  assert.equal(settled.data, 1); // SWR: prior data kept
  assert.ok(settled.error instanceof Error);
  assert.equal(r.peek().data, 1);
  assert.equal(r.peek().error instanceof Error, true);
});

test("resource: same key dedupes — one fetcher call, shared state", async () => {
  const d = deferred<string>();
  let calls = 0;
  const make = (): Promise<string> => {
    calls += 1;
    return d.promise;
  };
  const a = resource(make, { key: "shared", now: () => 1000 });
  const b = resource(make, { key: "shared", now: () => 1000 });

  assert.equal(a().status, "pending"); // tracked read starts the fetch
  assert.equal(a.key, "shared");
  assert.equal(b.key, "shared");
  assert.equal(b().status, "pending"); // b joins a's inflight fetch

  d.resolve("hello");
  await tick();
  assert.equal(calls, 1);
  assert.equal(a.peek().data, "hello");
  assert.equal(b.peek().data, "hello");
  assert.equal(calls, 1);
});

test("resource: refresh aborts an inflight fetch; concurrent refreshes share one promise", async () => {
  const signals: AbortSignal[] = [];
  const gates: Array<(v: number) => void> = [];
  const r = resource((signal) => {
    signals.push(signal);
    return new Promise<number>((resolve) => {
      gates.push((v) => resolve(v));
    });
  }, { key: "abort-refresh" });

  r(); // tracked read: auto fetch 1
  assert.equal(signals.length, 1);
  assert.equal(signals[0]!.aborted, false);

  const p1 = r.refresh(); // aborts the auto fetch, starts refresh fetch 2
  const p2 = r.refresh(); // shares p1's promise
  assert.equal(signals.length, 2);
  assert.equal(signals[0]!.aborted, true);
  assert.equal(signals[1]!.aborted, false);
  assert.equal(p1, p2);

  gates[0]!(999); // late settle of the aborted fetch must be ignored
  gates[1]!(1);
  const settled = await p1;
  assert.equal(settled.status, "fresh");
  assert.equal(settled.data, 1);
  assert.equal(r.peek().data, 1);
});

test("resource: refresh keeps old data visible while revalidating", async () => {
  const d = deferred<number>();
  let n = 0;
  const r = resource(() => {
    n += 1;
    return n === 1 ? Promise.resolve(1) : d.promise;
  }, { key: "refresh-keeps-data" });

  r();
  await tick();
  assert.equal(r.peek().data, 1);

  const pending = r.refresh();
  assert.equal(r.peek().data, 1); // old data still visible
  assert.equal(r.peek().status, "fresh");

  d.resolve(2);
  await pending;
  assert.equal(r.peek().data, 2);
});

test("resource: swr window — reads outside it go stale and trigger one background refresh", async () => {
  let t = 1000;
  let calls = 0;
  const r = resource(() => {
    calls += 1;
    return Promise.resolve(calls);
  }, { key: "swr", swr: 100, now: () => t });

  r();
  await tick();
  assert.equal(r.peek().status, "fresh");
  assert.equal(r.peek().updatedAt, 1000);

  // Inside the window: fresh, no revalidation.
  t = 1050;
  assert.equal(r().status, "fresh");
  assert.equal(calls, 1);

  // Outside the window: stale + one background refresh (the second read must not double-fire).
  t = 1200;
  assert.equal(r().status, "stale");
  assert.equal(r().status, "stale");
  assert.equal(calls, 2);
  await tick();
  const settled = r.peek();
  assert.equal(settled.status, "fresh");
  assert.equal(settled.data, 2);
  assert.equal(settled.updatedAt, 1200);

  // Within the new window: fresh again.
  t = 1250;
  assert.equal(r().status, "fresh");
  assert.equal(calls, 2);
});

test("resource: the read woken on the settle commit does not revalidate, and the entry never sticks stale (#123)", async () => {
  const d = deferred<string>();
  let fetches = 0;
  // A clock that advances 1ms per call while the settle commit is observed:
  // the entry stamps updatedAt from one call, and the tracked read the commit
  // wakes sees the data one call (1ms) older than the swr=0 window allows —
  // expired exactly during the commit. Afterwards the clock freezes.
  let ticks = 0;
  const now = (): number => {
    ticks += 1;
    return ticks <= 3 ? 1000 + ticks : 9000;
  };
  const r = resource(
    async () => {
      fetches += 1;
      return d.promise;
    },
    { key: "settle-commit-read", swr: 0, now },
  );

  // The computed wakes on every commit and recomputes eagerly inside the
  // state write — so its resource read runs synchronously during the commit,
  // while the fetch's own bookkeeping is still being torn down.
  const label = computed(() => r().status);
  const seen: string[] = [];
  effect(() => {
    seen.push(label());
  });

  assert.equal(fetches, 1);
  d.resolve("landed");
  await tick();

  // The read of the settle pass must not fire a background refetch (#123):
  // the pass the settle commit wakes re-reads data that just settled, so it
  // answers with zero extra fetches. The entry stays fresh — it never sticks
  // at "stale" with no inflight fetch to revalidate it (the pre-#123 guard
  // bug), and the commit's wake never chains into a second fetch.
  assert.equal(fetches, 1);
  assert.deepEqual(seen, ["pending", "fresh"]);
  const settled = r.peek();
  assert.equal(settled.status, "fresh");
  assert.equal(settled.data, "landed");

  // Any read after the settle pass still revalidates: the frozen clock sits
  // far outside the swr=0 window, so a later read goes stale and fires one
  // background refresh — the entry cannot stick stale un-revalidated.
  const after = r();
  assert.equal(after.status, "stale");
  assert.equal(fetches, 2);
  await tick();
  const revalidated = r.peek();
  assert.equal(revalidated.status, "fresh");
  assert.equal(revalidated.data, "landed");
});

test("resource: default swr — one fetch, no settle-triggered refetch loop (#123)", async () => {
  // A clock that advances 1ms per call: every read woken by a settle commit
  // sees expired data. With the default swr of 0, each such read used to
  // answer the settle with a background refetch whose own settle woke the
  // effect again — an unbounded refetch loop. The settle pass must answer
  // with zero extra fetches.
  let ticks = 0;
  const now = (): number => 1000 + ++ticks;
  let calls = 0;
  const r = resource(
    async () => {
      calls += 1;
      return calls;
    },
    { key: "settle-no-refetch", now },
  );
  const seen: string[] = [];
  effect(() => {
    seen.push(r().status);
  });

  await tick();
  await tick();
  assert.equal(calls, 1);
  assert.deepEqual(seen, ["pending", "fresh"]);

  // Reads after the settle pass still revalidate per the swr window.
  const state = r();
  assert.equal(state.status, "stale");
  await tick();
  assert.equal(calls, 2);
  assert.equal(r.peek().status, "fresh");
});

test("resource: explicit invalidation still forces revalidation with default swr (#123)", async () => {
  let calls = 0;
  const r = resource(
    async () => {
      calls += 1;
      return calls;
    },
    { key: "invalidate-after-settle" },
  );
  const seen: number[] = [];
  effect(() => {
    seen.push(r().data ?? 0);
  });
  await tick();
  assert.equal(calls, 1);
  assert.deepEqual(seen, [0, 1]);

  // invalidateResource() bypasses the tracked read path: it marks stale and
  // revalidates immediately, regardless of the settle-pass suppression.
  invalidateResource(r.key);
  await tick();
  assert.equal(calls, 2);
  assert.deepEqual(seen, [0, 1, 1, 2]);
  assert.equal(r.peek().status, "fresh");
});

test("resource: nonzero swr is unchanged by settle-pass suppression", async () => {
  let ticks = 0;
  // Every clock call burns 10ms of a 50ms window: reads inside the settle
  // pass stay inside the window, exactly as before #123.
  const now = (): number => 1000 + 10 * ++ticks;
  let calls = 0;
  const r = resource(
    async () => {
      calls += 1;
      return calls;
    },
    { key: "swr-unchanged", swr: 50, now },
  );
  const seen: string[] = [];
  effect(() => {
    seen.push(r().status);
  });
  await tick();
  assert.equal(calls, 1);
  assert.deepEqual(seen, ["pending", "fresh"]);

  // Inside the window: fresh, no revalidation. Outside it: stale + one
  // background refresh; the refresh's settle pass stays quiet too.
  const inside = r();
  assert.equal(inside.status, "fresh");
  assert.equal(calls, 1);
  // Burn past the 50ms window (each r() call moves the clock 10ms).
  for (let i = 0; i < 6; i += 1) r();
  assert.equal(calls, 2);
  await tick();
  assert.equal(r.peek().status, "fresh");
  assert.equal(calls, 2);
});

test("resource: initialData seeds the entry as fresh", async () => {
  let calls = 0;
  const r = resource(() => {
    calls += 1;
    return Promise.resolve("fetched");
  }, { key: "seeded", swr: 100, now: () => 500, initialData: "ssr" });

  const state = r();
  assert.equal(state.status, "fresh");
  assert.equal(state.data, "ssr");
  assert.equal(state.updatedAt, 500);
  await tick();
  assert.equal(calls, 0); // not outside the window: no fetch
  assert.equal(r().data, "ssr");
});

test("invalidateResource: marks stale and revalidates in the background", async () => {
  let calls = 0;
  const r = resource(() => {
    calls += 1;
    return Promise.resolve(calls);
  }, { key: "inv" });

  r();
  await tick();
  assert.equal(r.peek().data, 1);

  invalidateResource("inv");
  assert.equal(r.peek().status, "stale");
  await tick();
  assert.equal(r.peek().status, "fresh");
  assert.equal(r.peek().data, 2);

  invalidateResource("does-not-exist"); // no-op
});

test("resource: fetching is true while a fetch is inflight, false once it settles (#122)", async () => {
  const d = deferred<number>();
  const r = resource(() => d.promise, { key: "fetching-initial" });

  // Before any read, no fetch is inflight.
  assert.equal(r.fetching(), false);

  const seen: Array<[string, boolean]> = [];
  effect(() => {
    const state = r();
    seen.push([state.status, r.fetching()]);
  });

  // The tracked read started the initial fetch: fetching is up.
  assert.equal(r.peek().status, "pending");
  assert.equal(r.fetching(), true);

  d.resolve(42);
  await tick();
  assert.equal(r.fetching(), false);
  // The effect observed the whole arc: inflight while pending, idle once fresh.
  assert.deepEqual(seen.at(-1), ["fresh", false]);
  assert.ok(seen.some(([status, fetching]) => status === "pending" && fetching === true));
});

test("resource: background revalidation flips fetching without data identity churn (#122)", async () => {
  const payload = { todos: 1 };
  const d = deferred<typeof payload>();
  let n = 0;
  const r = resource(() => {
    n += 1;
    return n === 1 ? Promise.resolve(payload) : d.promise;
  }, { key: "fetching-revalidate" });

  r();
  await tick();
  assert.equal(r.fetching(), false);

  // Background revalidation over fresh data: fetching goes up...
  const pending = r.refresh();
  assert.equal(r.fetching(), true);
  assert.equal(r.peek().data, payload); // old data still visible

  d.resolve(payload);
  await pending;
  // ...and comes back down once it settles over fresh data — with the data
  // reference stable across the revalidation (no identity churn).
  assert.equal(r.fetching(), false);
  assert.equal(r.peek().data, payload);
  assert.equal(r.peek().data, payload); // same object, twice
});

test("resource: fetching clears on the error path too (#122)", async () => {
  const d = deferred<number>();
  let n = 0;
  const r = resource(() => {
    n += 1;
    return n === 1 ? Promise.resolve(1) : d.promise;
  }, { key: "fetching-error" });

  r();
  await tick();
  assert.equal(r.fetching(), false);

  const pending = r.refresh();
  assert.equal(r.fetching(), true);

  d.reject(new Error("boom"));
  const settled = await pending;
  assert.equal(settled.status, "errored");
  assert.equal(r.fetching(), false);
});

test("resource: fetching.peek() is untracked and does not trigger a fetch (#122)", async () => {
  let calls = 0;
  const r = resource(() => {
    calls += 1;
    return Promise.resolve(calls);
  }, { key: "fetching-peek" });

  let runs = 0;
  effect(() => {
    runs += 1;
    r.peek();
    r.fetching.peek();
  });
  await tick();
  assert.equal(runs, 1); // peek must not subscribe
  assert.equal(calls, 0); // and must not kick off the fetch

  // An explicit refresh flips fetching both ways; the peek-only effect
  // never re-runs (its reads record no dependency).
  await r.refresh();
  assert.equal(r.fetching.peek(), false);
  assert.equal(r.peek().data, 1);
  assert.equal(runs, 1);
});

test("clearResourceCache: drops entries; a new resource with the same key refetches", async () => {
  let calls = 0;
  const r = resource(() => {
    calls += 1;
    return Promise.resolve(calls);
  }, { key: "cleared" });

  r();
  await tick();
  assert.equal(r.peek().data, 1);

  clearResourceCache();
  clearResourceCache(); // idempotent

  const r2 = resource(() => {
    calls += 1;
    return Promise.resolve(calls * 10);
  }, { key: "cleared" });
  assert.equal(r2().status, "pending");
  await tick();
  assert.equal(r2.peek().data, 20);
  assert.equal(calls, 2);
});