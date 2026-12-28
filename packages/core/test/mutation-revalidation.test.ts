/**
 * swr:0 vs optimistic mutations — repro for the clobber race (#78).
 *
 * `resource()` defaults to swr: 0: cached data is stale the moment it settles,
 * so every tracked read outside the zero-length window fires a background
 * refresh. With an optimistic mutation run in flight, that refetch can resolve
 * after the optimistic write and clobber it — the "my optimistic update
 * randomly reverts" failure mode.
 *
 * This file pins the behavior with a deterministic injectable fetch + clock.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { resource } from "../src/resource/resource.ts";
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

test("repro: swr:0 — a read-triggered refetch resolves over a live optimistic write", async () => {
  clearResourceCache();
  let t = 1000;
  let calls = 0;
  const refetchGate = deferred<string>();
  const r = resource<string>(() => {
    calls += 1;
    return calls === 1 ? Promise.resolve("server-v1") : refetchGate.promise;
  }, { key: "race-read", swr: 0, now: () => t });

  r();
  await tick();
  assert.equal(r.peek().data, "server-v1"); // settled at t=1000

  // The mutation run starts; the optimistic hook writes the key.
  const gate = deferred<string>();
  const m = mutation(() => gate.promise, {
    optimistic: (_input, ctx) => ctx.update("race-read", () => "optimistic"),
  });
  const running = m.run();
  assert.equal(r.peek().data, "optimistic");

  // A tracked read outside the swr:0 window fires a background refetch
  // while the optimistic write is still live.
  t = 1001;
  r();
  assert.equal(calls, 2); // refetch fired during the optimistic window

  // The refetch resolves with (stale) server truth while the mutation runs.
  refetchGate.resolve("server-v1");
  await tick();

  // THE RACE: the late settle overwrites the live optimistic value.
  assert.equal(r.peek().data, "server-v1");
  assert.equal(m.pending.peek(), true); // the mutation is still running

  gate.resolve("ok");
  await running;
  clearResourceCache();
});