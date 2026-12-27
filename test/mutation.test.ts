import { test } from "node:test";
import assert from "node:assert/strict";
import { mutation } from "../src/resource/mutation.ts";
import { resource } from "../src/resource/resource.ts";
import { clearResourceCache } from "../src/resource/cache.ts";
import { effect } from "../src/kernel/effect.ts";

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

test("mutation: run resolves with output", async () => {
  const m = mutation((input: string) => Promise.resolve(input.toUpperCase()));
  assert.equal(await m.run("hi"), "HI");
});

test("mutation: success invalidates resources (they refetch)", async () => {
  let calls = 0;
  const r = resource(() => {
    calls += 1;
    return Promise.resolve(calls);
  }, { key: "m-invalidates" });

  r();
  await tick();
  assert.equal(r.peek().data, 1);

  const m = mutation((input: number) => input * 2, { invalidates: [r] });
  const out = await m.run(21);
  assert.equal(out, 42);
  assert.equal(calls, 2); // refetch fired by invalidates

  await tick();
  assert.equal(r.peek().status, "fresh");
  assert.equal(r.peek().data, 2);
});

test("mutation: pending toggles, tracked reads wake effects", async () => {
  const seen: boolean[] = [];
  const m = mutation((n: number) => Promise.resolve(n), { key: "m-pending" });
  let effectRuns = 0;
  effect(() => {
    seen.push(m.pending());
    effectRuns += 1;
  });
  assert.deepEqual(seen, [false]);

  const running = m.run(1);
  assert.equal(m.pending.peek(), true);
  await running;
  await tick();
  assert.equal(m.pending.peek(), false);
  assert.deepEqual(seen, [false, true, false]);
  assert.equal(effectRuns, 3);
});

test("mutation: error path rethrows, does not invalidate, pending resets", async () => {
  let calls = 0;
  const r = resource(() => {
    calls += 1;
    return Promise.resolve(calls);
  }, { key: "m-error" });
  r();
  await tick();

  const pendings: boolean[] = [];
  const m = mutation(
    () => Promise.reject(new Error("nope")),
    { invalidates: [r], onPending: (p) => pendings.push(p) },
  );
  await assert.rejects(() => m.run("x"), /nope/);
  assert.equal(calls, 1); // no refetch
  assert.deepEqual(pendings, [true, false]);
  assert.equal(m.pending.peek(), false);
});

test("mutation: concurrent runs are allowed; pending spans them all", async () => {
  const gates: Array<(v: number) => void> = [];
  const pendings: boolean[] = [];
  const m = mutation((input: number) => {
    return new Promise<number>((resolve) => {
      gates.push((v) => resolve(input + v));
    });
  }, { onPending: (p) => pendings.push(p) });

  const p1 = m.run(1);
  const p2 = m.run(2);
  assert.equal(m.pending.peek(), true);

  gates[0]!(10);
  assert.equal(await p1, 11);
  assert.equal(m.pending.peek(), true); // p2 still running

  gates[1]!(20);
  assert.equal(await p2, 22);
  assert.equal(m.pending.peek(), false);
  assert.deepEqual(pendings, [true, false]); // one edge each, spanning all runs
});

test("mutation: sync fn, default key, idempotent completion", async () => {
  const m = mutation((n: number) => n + 1);
  assert.match(m.key, /^mutation:/);
  assert.equal(await m.run(1), 2);
  clearResourceCache(); // untouched, but must not affect mutations
  assert.equal(m.pending.peek(), false);
});