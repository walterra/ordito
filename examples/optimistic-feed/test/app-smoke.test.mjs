/**
 * Smoke test: boot the real browser app (src/app.js) inside jsdom against a
 * stubbed fetch that serves the deterministic demo backend from
 * src/feed-data.js, with ?chaos=off (no injected failures, no latency).
 *
 * Asserts the full UX story through the DOM: the feed renders from a keyed
 * list, a like applies optimistically and settles to "synced", going offline
 * queues mutations with an instant optimistic flip, and reconnecting drains
 * the queue. Follows work through the same queue.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { JSDOM } from "jsdom";
import { createDemoServer } from "../src/feed-data.js";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");

async function waitFor(fn, { timeout = 4000, interval = 10 } = {}) {
  const deadline = Date.now() + timeout;
  for (;;) {
    if (fn()) return;
    if (Date.now() > deadline) assert.fail("waitFor: condition never became true");
    await new Promise((r) => setTimeout(r, interval));
  }
}

test("the optimistic feed boots, likes optimistically, queues offline, and drains", async (t) => {
  // --- browser-shaped globals before importing the app -----------------------
  const dom = new JSDOM(
    `<!doctype html><html><body><div id="app"></div></body></html>`,
    { url: "http://localhost:4181/?chaos=off" },
  );
  const saved = {};
  for (const key of [
    "window", "document", "DOMParser", "HTMLElement", "Node", "Event",
    "MouseEvent", "location", "IntersectionObserver",
  ]) {
    saved[key] = Object.getOwnPropertyDescriptor(globalThis, key)?.value ?? globalThis[key];
    if (key === "window") globalThis.window = dom.window;
    else Object.defineProperty(globalThis, key, { value: dom.window[key], configurable: true, writable: true });
  }

  // fetch(): serve the real deterministic backend in-process.
  const demo = createDemoServer({ totalPosts: 30, seed: 7 });
  const savedFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const u = new URL(String(url), "http://localhost:4181");
    if (u.pathname === "/api/feed") {
      const cursor = Number(u.searchParams.get("cursor") ?? 0);
      const limit = Number(u.searchParams.get("limit") ?? 12);
      return Response.json(demo.page(cursor, limit));
    }
    if (u.pathname === "/api/mutate") {
      return Response.json(demo.mutate(JSON.parse(init.body)));
    }
    return new Response("not found", { status: 404 });
  };

  try {
    // --- boot ----------------------------------------------------------------
    await import(join(root, "src", "app.js"));
    const { store } = globalThis.__feedDemo;
    const doc = dom.window.document;
    const $ = (sel) => doc.querySelector(sel);
    const $$ = (sel) => [...doc.querySelectorAll(sel)];

    // First page renders as keyed post cards + suggested accounts.
    await waitFor(() => $$(".post").length === 12);
    assert.equal($$(".user").length, 12);
    assert.match($(".pill").textContent, /synced/);
    assert.ok($(".pill").classList.contains("pill-synced"));

    // --- optimistic like settles to synced ------------------------------------
    const firstPost = $(".post");
    const likeBtn = firstPost.querySelector(".like");
    assert.ok(!likeBtn.querySelector(".heart").classList.contains("liked"));

    likeBtn.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));

    // Instant: the heart is lit before/without waiting on the network.
    assert.ok(likeBtn.querySelector(".heart").classList.contains("liked"));

    await waitFor(() => $(".pill").classList.contains("pill-synced"));
    await waitFor(() => store.queue.peek().length === 0);
    assert.match($(".pill").textContent, /synced/);
    assert.equal(store.peekLike(store.posts()[0].id).liked, true);

    // --- infinite scroll: loadMore appends the next page ----------------------
    await store.loadMore();
    await waitFor(() => $$(".post").length === 24);

    // --- offline: optimistic flip + queued op ---------------------------------
    const offlineBtn = $$(".controls .btn").at(-1);
    assert.match(offlineBtn.textContent, /Go offline/);
    offlineBtn.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));

    await waitFor(() => store.status() === "offline");
    assert.ok($(".pill").classList.contains("pill-offline"));

    const secondLike = $$(".post")[1].querySelector(".like");
    const secondPostId = store.posts()[1].id;
    const wasLiked = store.peekLike(secondPostId).liked;
    secondLike.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));

    // The like shows instantly even though we are offline…
    assert.equal(store.peekLike(secondPostId).liked, !wasLiked);
    assert.equal(store.queue.peek().length, 1);
    assert.match($(".pill").textContent, /offline/);
    assert.match($(".pill").textContent, /1 queued/);

    // …and nothing reaches the wire while offline.
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(store.queue.peek().length, 1);

    // --- reconnect drains the queue -------------------------------------------
    offlineBtn.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
    await waitFor(() => store.queue.peek().length === 0);
    await waitFor(() => $(".pill").classList.contains("pill-synced"));
    assert.equal(store.peekLike(secondPostId).liked, !wasLiked);

    // --- follows use the same queue --------------------------------------------
    const followBtn = $(".user .btn");
    const firstUserId = store.users()[0].id;
    const followersBefore = store.peekFollow(firstUserId).followers;
    followBtn.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
    assert.equal(store.peekFollow(firstUserId).following, true); // instant
    await waitFor(() => store.queue.peek().length === 0 && store.status() === "synced");
    assert.equal(store.peekFollow(firstUserId).followers, followersBefore + 1);
    assert.match($(".user .btn").textContent, /Following/);
  } finally {
    globalThis.fetch = savedFetch;
    for (const key of Object.keys(saved)) {
      Object.defineProperty(globalThis, key, { value: saved[key], configurable: true, writable: true });
    }
  }

  t.diagnostic("optimistic feed smoke test passed");
});