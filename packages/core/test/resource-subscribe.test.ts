/**
 * resource-subscribe.test.ts: the Versioned subscription surface (#113).
 *
 * Pins what external framework adapters rely on: a Resource (and a
 * Mutation's `pending`) implements Versioned — `subscribe()` + monotonic
 * live `version` — passed through from the internal kernel signal, so
 * adapters can do `useSyncExternalStore(res.subscribe, res.peek)` directly.
 * Also pins the deliberate writer exclusion: neither `Resource` nor
 * `pending` exposes `set`/`update` (type-level; enforced by
 * `pnpm run typecheck`).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  resource,
  updateResource,
  type Resource,
  type ResourceState,
} from "../src/resource/resource.ts";
import { mutation, type Mutation } from "../src/resource/mutation.ts";
import { clearResourceCache } from "../src/resource/cache.ts";
import { untrack } from "../src/kernel/signal.ts";

/** Let all pending microtasks (fetch settles + effect flushes) run. */
const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

test("resource.subscribe: fires on first settle, refresh, and updateResource; unsubscribe stops it", async () => {
  let n = 0;
  const r = resource(() => {
    n += 1;
    return Promise.resolve(n);
  }, { key: "sub-lifecycle" });

  let fires = 0;
  const unsub = r.subscribe(() => {
    fires += 1;
  });

  // Read kicks off the fetch; the settle commits and wakes the listener.
  r();
  await tick();
  assert.equal(r.peek().data, 1);
  assert.ok(fires >= 1, "subscribe fired on first settle");
  const afterSettle = fires;

  // refresh() revalidates and commits a new state.
  await r.refresh();
  assert.ok(fires > afterSettle, "subscribe fired on refresh");
  const afterRefresh = fires;

  // updateResource() is a synchronous committed write: the listener fires
  // synchronously with the write (no scheduler hop for listeners).
  updateResource<number>("sub-lifecycle", (prev) => (prev ?? 0) + 100);
  assert.ok(fires > afterRefresh, "subscribe fired on updateResource");
  assert.equal(r.peek().data, 102);

  // Unsubscribe: no further notifications.
  unsub();
  const afterUnsub = fires;
  updateResource<number>("sub-lifecycle", (prev) => (prev ?? 0) + 1);
  await tick();
  assert.equal(fires, afterUnsub, "no fires after unsubscribe");
  assert.equal(r.peek().data, 103, "the write itself still landed");
});

test("resource.version: monotonic and live (a getter over the kernel stamp, not a snapshot)", async () => {
  const r = resource(() => Promise.resolve("v"), { key: "sub-version" });
  const v0 = r.version;
  assert.equal(typeof v0, "number");

  r();
  await tick();
  const v1 = r.version;
  assert.ok(v1 > v0, "version advanced across the first settle");

  await r.refresh();
  const v2 = r.version;
  assert.ok(v2 > v1, "version advanced across refresh");

  updateResource("sub-version", () => "w");
  const v3 = r.version;
  assert.ok(v3 > v2, "version advanced across updateResource");

  // Live: reading the property again later reflects the newest stamp —
  // a snapshot captured at attach time would keep returning v0 here.
  assert.equal(r.version, v3);
  assert.ok(Object.getOwnPropertyDescriptor(r, "version")?.get, "version is a getter");
});

test("resource.subscribe: the adapter shape useSyncExternalStore(subscribe, peek) is type-valid and peek is a stable snapshot", async () => {
  const r = resource(() => Promise.resolve([1, 2, 3]), { key: "sub-adapter" });

  // The exact structural shape React's useSyncExternalStore takes. If the
  // pass-throughs drift (wrong listener signature, non-function members),
  // `pnpm run typecheck` fails on these two call sites.
  function useSyncExternalStoreLike<T>(
    subscribe: (onStoreChange: () => void) => () => void,
    getSnapshot: () => T,
  ): () => T {
    return getSnapshot;
  }
  const getSnapshot = useSyncExternalStoreLike(r.subscribe, r.peek);

  // Runtime: the shape works, and between commits peek() returns the SAME
  // state object — the identity stability useSyncExternalStore requires to
  // avoid tearing / infinite re-render loops.
  r();
  await tick();
  const snap1 = getSnapshot();
  const snap2 = getSnapshot();
  assert.equal(snap1, snap2, "peek() is identity-stable between commits");
  assert.equal(snap1.status, "fresh");

  // A commit swaps the object exactly once; subsequent reads hold identity.
  const snapBefore = getSnapshot();
  updateResource<number[]>("sub-adapter", (prev) => [...(prev ?? []), 4]);
  const snapAfter = getSnapshot();
  assert.notEqual(snapAfter, snapBefore, "the committed write swapped the snapshot");
  assert.equal(getSnapshot(), snapAfter, "identity holds again after the commit");
  assert.deepEqual(untrack(() => r.peek()).data, [1, 2, 3, 4]);
});

test("mutation.pending: Versioned surface — subscribe fires false->true->false around a run; pending carries no writer", async () => {
  let release!: () => void;
  const gate = new Promise<void>((res) => {
    release = res;
  });
  const m = mutation(async () => {
    await gate;
    return "done";
  }, { key: "pending-sub" });

  // Type + surface checks: the full read surface is present.
  assert.equal(typeof m.pending, "function", "pending is callable (tracked read)");
  assert.equal(typeof m.pending.peek, "function");
  assert.equal(typeof m.pending.subscribe, "function");
  assert.equal(typeof m.pending.version, "number");

  const seen: Array<{ pending: boolean; version: number }> = [];
  const unsub = m.pending.subscribe(() => {
    seen.push({ pending: m.pending.peek(), version: m.pending.version });
  });
  const v0 = m.pending.version;

  const run = m.run(undefined);
  assert.equal(m.pending.peek(), true);
  release();
  await run;
  await tick();
  assert.equal(m.pending.peek(), false);

  assert.ok(seen.length >= 2, "subscribe fired on start and end of the run");
  assert.equal(seen[0]?.pending, true, "first notification carries pending=true");
  assert.equal(seen.at(-1)?.pending, false, "last notification carries pending=false");
  // Monotonic and live version across the transitions.
  assert.ok(seen.every((s) => s.version > v0), "version advanced on every transition");

  unsub();
  const afterUnsub = seen.length;
  const run2 = m.run(undefined);
  release();
  await run2;
  await tick();
  assert.equal(seen.length, afterUnsub, "no notifications after unsubscribe");
});

// ---------------------------------------------------------------------------
// Writer exclusion (type-level; enforced by `pnpm run typecheck`). Neither
// surface exposes a writer: resource state is written only by the fetch
// pipeline and updateResource(); pending is owned by the mutation itself.
// These functions are never called at runtime.
// ---------------------------------------------------------------------------
function _resourceExposesNoWriter(r: Resource<number>): void {
  const state: ResourceState<number> = { status: "fresh", data: 1, error: undefined, updatedAt: 0 };
  // @ts-expect-error — Resource exposes no `set`: state is written only via the fetch pipeline and updateResource().
  r.set(state);
}

function _pendingExposesNoWriter(p: Mutation<never, void>["pending"]): void {
  // @ts-expect-error — pending exposes no `set`: the mutation owns its transitions.
  p.set(true);
  // @ts-expect-error — pending exposes no `update`: the mutation owns its transitions.
  p.update(() => true);
}

void _resourceExposesNoWriter;
void _pendingExposesNoWriter;

test("clearResourceCache between the subscribe tests keeps entries isolated", async () => {
  clearResourceCache();
  const r = resource(() => Promise.resolve("isolated"), { key: "sub-isolated" });
  assert.equal(r.peek().status, "pending");
  r();
  await tick();
  assert.equal(r.peek().data, "isolated");
});