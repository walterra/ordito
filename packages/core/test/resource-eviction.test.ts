/**
 * resource-eviction.test.ts: per-entry cache eviction (#120).
 *
 * Covers evictResource (single-entry drop, optimistic-hold refusal, inflight
 * abort) and evictOldestResources (bounded per-prefix population by updatedAt,
 * never-settled entries evicted first, ties, keep budget), plus the
 * unchanged clearResourceCache behavior.
 */
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";

import {
  clearResourceCache,
  evictOldestResources,
  evictResource,
  getEntry,
  peekEntry,
  restoreEntry,
  acquireOptimisticHold,
  releaseOptimisticHold,
  type CacheEntry,
} from "../src/resource/cache.ts";

beforeEach(() => {
  clearResourceCache();
});

/** Register a settled entry with the given updatedAt via restoreEntry. */
function settle(key: string, updatedAt: number): void {
  restoreEntry<unknown>(key, {
    status: "fresh",
    data: { key, updatedAt },
    error: undefined,
    updatedAt,
  });
}

test("evictResource removes one entry and leaves others untouched", () => {
  settle("todos:a", 100);
  settle("todos:b", 200);
  settle("other:c", 300);

  assert.equal(evictResource("todos:a"), true);
  assert.equal(peekEntry("todos:a"), undefined);
  assert.ok(peekEntry("todos:b"));
  assert.ok(peekEntry("other:c"));

  assert.equal(evictResource("todos:b"), true);
  assert.equal(evictResource("todos:b"), false, "second eviction reports not removed");
  assert.ok(peekEntry("other:c"));
});

test("evictResource refuses while an optimistic hold is live, succeeds after it drains", () => {
  settle("todos:held", 100);
  acquireOptimisticHold("todos:held");

  assert.equal(evictResource("todos:held"), false, "held entry must not be evicted");
  assert.ok(peekEntry("todos:held"), "refused eviction leaves the entry in place");

  releaseOptimisticHold("todos:held", false);
  assert.equal(evictResource("todos:held"), true, "eviction succeeds once the hold drains");
  assert.equal(peekEntry("todos:held"), undefined);
});

test("evictResource aborts an inflight fetch and drops the entry", async () => {
  const entry = getEntry<unknown>("todos:loading", {
    status: "pending",
    data: undefined,
    error: undefined,
    updatedAt: 0,
  });
  const controller = new AbortController();
  let settled = false;
  entry.inflight = new Promise<never>((_resolve, reject) => {
    controller.signal.addEventListener("abort", () => {
      settled = true;
      reject(new Error("aborted"));
    });
  });
  entry.controller = controller;
  entry.forced = true;
  // Keep the test process from reporting the swallowed rejection.
  entry.inflight.catch(() => {});

  assert.equal(evictResource("todos:loading"), true);
  assert.equal(peekEntry("todos:loading"), undefined);
  assert.equal(settled, true, "the inflight fetch is aborted");
  assert.equal(entry.inflight, undefined, "inflight bookkeeping is cleared");
  assert.equal(entry.controller, undefined);
  assert.equal(entry.forced, false);
});

test("evictOldestResources keeps the keep most-recent entries by updatedAt", () => {
  settle("range:a", 10);
  settle("range:b", 30);
  settle("range:c", 20);
  settle("range:d", 40);

  assert.equal(evictOldestResources("range:", 2), 2);
  assert.equal(peekEntry("range:a"), undefined);
  assert.equal(peekEntry("range:c"), undefined);
  assert.ok(peekEntry("range:b"), "second most recent survives");
  assert.ok(peekEntry("range:d"), "most recent survives");
});

test("evictOldestResources only touches keys with the prefix", () => {
  settle("range:a", 10);
  settle("range:b", 20);
  settle("other:a", 10);
  settle("other:b", 20);

  assert.equal(evictOldestResources("range:", 0), 2);
  assert.equal(peekEntry("range:a"), undefined);
  assert.equal(peekEntry("range:b"), undefined);
  assert.ok(peekEntry("other:a"));
  assert.ok(peekEntry("other:b"));
});

test("evictOldestResources: keep=0, keep beyond the population, empty prefix", () => {
  settle("range:a", 10);
  settle("range:b", 20);
  assert.equal(evictOldestResources("range:", 5), 0, "keep beyond population evicts nothing");
  assert.ok(peekEntry("range:a"));
  assert.ok(peekEntry("range:b"));

  assert.equal(evictOldestResources("range:", 0), 2, "keep=0 evicts the whole prefix");
  assert.equal(peekEntry("range:a"), undefined);
  assert.equal(peekEntry("range:b"), undefined);

  settle("x:1", 1);
  settle("x:2", 2);
  settle("y:1", 3);
  assert.equal(evictOldestResources("", 1), 2, "empty prefix matches every key");
  assert.ok(peekEntry("y:1"), "only the single most recent of all keys survives");
});

test("evictOldestResources breaks updatedAt ties by insertion order (later insert kept)", () => {
  settle("tie:first", 100);
  settle("tie:second", 100);
  settle("tie:third", 100);

  assert.equal(evictOldestResources("tie:", 1), 2);
  assert.equal(peekEntry("tie:first"), undefined);
  assert.equal(peekEntry("tie:second"), undefined);
  assert.ok(peekEntry("tie:third"), "the later-inserted entry wins the tie");
});

test("evictOldestResources evicts never-settled entries first, outside the keep budget", () => {
  settle("mixed:a", 10);
  settle("mixed:b", 20);
  settle("mixed:c", 30);
  // Two never-settled entries (updatedAt 0), like provisional optimistic writes.
  getEntry<unknown>("mixed:new1", { status: "pending", data: undefined, error: undefined, updatedAt: 0 });
  getEntry<unknown>("mixed:new2", { status: "pending", data: undefined, error: undefined, updatedAt: 0 });

  assert.equal(evictOldestResources("mixed:", 2), 3, "2 unsettled + 1 overflow settled");
  assert.equal(peekEntry("mixed:new1"), undefined);
  assert.equal(peekEntry("mixed:new2"), undefined);
  assert.equal(peekEntry("mixed:a"), undefined, "oldest settled entry is overflow");
  assert.ok(peekEntry("mixed:b"));
  assert.ok(peekEntry("mixed:c"));
});

test("evictOldestResources protects held entries and does not count them against keep", () => {
  settle("held:a", 10);
  settle("held:b", 20);
  settle("held:c", 30);
  acquireOptimisticHold("held:c");

  // The held entry is skipped entirely: with keep=1 the budget goes to the
  // unprotected settled entries, so only held:a (the older one) is evicted.
  // If the held entry consumed budget, b and a would both be evicted.
  assert.equal(evictOldestResources("held:", 1), 1, "the held entry is skipped, not counted");
  assert.equal(peekEntry("held:a"), undefined);
  assert.ok(peekEntry("held:b"));
  assert.ok(peekEntry("held:c"), "the held entry survives untouched");

  releaseOptimisticHold("held:c", false);
  assert.equal(evictResource("held:c"), true);
});

test("evictOldestResources aborts inflight fetches of evicted entries", () => {
  settle("fetch:a", 10);
  const entry = getEntry<unknown>("fetch:b", {
    status: "pending",
    data: undefined,
    error: undefined,
    updatedAt: 0,
  });
  const controller = new AbortController();
  entry.controller = controller;
  entry.inflight = new Promise<never>(() => {});
  entry.inflight.catch(() => {});

  assert.equal(evictOldestResources("fetch:", 0), 2);
  assert.equal(controller.signal.aborted, true);
  assert.equal(peekEntry("fetch:a"), undefined);
  assert.equal(peekEntry("fetch:b"), undefined);
});

test("negative keep is clamped to zero", () => {
  settle("neg:a", 10);
  settle("neg:b", 20);
  assert.equal(evictOldestResources("neg:", -3), 2);
  assert.equal(peekEntry("neg:a"), undefined);
  assert.equal(peekEntry("neg:b"), undefined);
});

test("clearResourceCache behavior is unchanged: everything goes, inflight aborts", () => {
  settle("all:a", 10);
  const entry = getEntry<unknown>("all:b", {
    status: "pending",
    data: undefined,
    error: undefined,
    updatedAt: 0,
  }) as CacheEntry<unknown>;
  const controller = new AbortController();
  entry.controller = controller;
  entry.inflight = new Promise<never>(() => {});
  entry.inflight.catch(() => {});

  clearResourceCache();
  assert.equal(evictResource("all:a"), false, "registry is empty after clear");
  assert.equal(evictResource("all:b"), false);
  assert.equal(controller.signal.aborted, true);
  assert.equal(evictOldestResources("", 0), 0);
});

test("eviction functions are exported from the resource barrel", async () => {
  const barrel = (await import("../src/resource/index.ts")) as Record<string, unknown>;
  assert.equal(typeof barrel["evictResource"], "function");
  assert.equal(typeof barrel["evictOldestResources"], "function");
  assert.equal(typeof barrel["clearResourceCache"], "function");
});