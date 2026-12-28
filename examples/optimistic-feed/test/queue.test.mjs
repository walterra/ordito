/**
 * Unit tests for the optimistic store (src/store.js) — no DOM involved.
 *
 * A fake transport hands us every mutation as a deferred promise, so the
 * tests decide exactly when each ack lands and which ones fail. The store is
 * driven the same way the app drives it: loadMore(), toggleLike(),
 * toggleFollow(), setOnline().
 */

import test from "node:test";
import assert from "node:assert/strict";
import { createStore, MAX_ATTEMPTS } from "../src/store.js";
import { createDemoServer } from "../src/feed-data.js";

class NetworkError extends Error {
  constructor(message) {
    super(message);
    this.name = "NetworkError";
  }
}
class OfflineError extends Error {
  constructor() {
    super("offline");
    this.name = "OfflineError";
  }
}

/** Transport whose mutate() calls are parked until the test releases them. */
function makeFakeTransport(demo) {
  const sent = []; // { op } in the order mutate() was called
  const parked = []; // { op, resolve, reject } awaiting release
  let online = true;
  let inFlight = 0;
  let maxInFlight = 0;

  return {
    sent,
    parked,
    stats: () => ({ inFlight, maxInFlight }),
    setOnline(v) {
      online = Boolean(v);
    },
    isOnline: () => online,

    async fetchPage(cursor, limit) {
      if (!online) throw new OfflineError();
      return demo.page(cursor, limit);
    },

    mutate(op) {
      if (!online) return Promise.reject(new OfflineError());
      sent.push({ op });
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      return new Promise((resolve, reject) => {
        parked.push({
          op,
          resolve: (ack) => {
            inFlight -= 1;
            resolve(ack ?? demo.mutate(op));
          },
          reject: (err) => {
            inFlight -= 1;
            reject(err);
          },
        });
      });
    },
  };
}

/** Poll a condition with real timers until true or the deadline passes. */
async function waitFor(fn, { timeout = 2000, interval = 5 } = {}) {
  const deadline = Date.now() + timeout;
  for (;;) {
    if (fn()) return;
    if (Date.now() > deadline) {
      assert.fail("waitFor: condition never became true");
    }
    await new Promise((r) => setTimeout(r, interval));
  }
}

async function boot(overrides = {}) {
  const demo = createDemoServer({ totalPosts: 30, seed: 7 });
  const transport = makeFakeTransport(demo);
  const store = createStore({
    transport,
    retryBaseDelay: 5,
    flushDebounce: 1,
    pageSize: 12,
    ...overrides,
  });
  await store.loadMore();
  return { store, transport, demo };
}

test("first page loads and the optimistic view starts at server truth", async () => {
  const { store } = await boot();
  assert.equal(store.posts().length, 12);
  assert.equal(store.users().length, 12);
  const p = store.posts()[0];
  const view = store.peekLike(p.id);
  assert.deepEqual(view, { likes: p.likes, liked: false });
  assert.equal(store.status.peek(), "synced");
});

test("a like applies optimistically, the ack confirms, nothing flickers", async () => {
  const { store, transport } = await boot();
  const p = store.posts()[0];
  const before = store.peekLike(p.id);

  store.toggleLike(p.id);

  // Instant: display flips before any request could have landed.
  const view = store.likeView(p.id);
  assert.equal(view().liked, true);
  assert.equal(view().likes, before.likes + 1);
  assert.equal(store.pendingCount.peek(), 1);
  assert.equal(store.status.peek(), "syncing");

  // Release the mutation: the ack is authoritative and the intent clears.
  await waitFor(() => transport.parked.length === 1);
  transport.parked[0].resolve();
  await waitFor(() => store.queue.peek().length === 0);
  assert.equal(store.status.peek(), "synced");
  const after = store.peekLike(p.id);
  assert.equal(after.liked, true);
  assert.equal(after.likes, before.likes + 1);
});

test("the ack is authoritative: a divergent server snapshot wins", async () => {
  const { store, transport } = await boot();
  const p = store.posts()[0];
  store.toggleLike(p.id); // optimistic: likes + 1
  await waitFor(() => transport.parked.length === 1);

  // Server says someone else liked it too: 99 likes, liked.
  transport.parked[0].resolve({ post: { ...p, likes: 99, liked: true } });
  await waitFor(() => store.queue.peek().length === 0);

  const view = store.peekLike(p.id);
  assert.equal(view.likes, 99); // server truth, not our +1 math
  assert.equal(view.liked, true);
});

test("canceling a like (net zero) sends nothing", async () => {
  const { store, transport } = await boot();
  const p = store.posts()[0];
  const before = store.peekLike(p.id);

  store.toggleLike(p.id); // like
  store.toggleLike(p.id); // ...and unlike, before anything went out

  await waitFor(() => store.status.peek() === "synced");
  await new Promise((r) => setTimeout(r, 20)); // give any stray runner a chance
  assert.equal(store.queue.peek().length, 0);
  assert.equal(transport.sent.length, 0); // zero requests on the wire
  assert.deepEqual(store.peekLike(p.id), before); // clean rollback
});

test("toggling like → unlike → like coalesces into one op", async () => {
  const { store, transport } = await boot();
  const p = store.posts()[0];
  const before = store.peekLike(p.id);

  store.toggleLike(p.id);
  store.toggleLike(p.id);
  store.toggleLike(p.id); // net: liked

  await waitFor(() => transport.parked.length === 1);
  assert.equal(transport.sent.length, 1);
  assert.deepEqual(transport.sent[0].op, { kind: "like", targetId: p.id, value: true });
  assert.equal(store.pendingCount.peek(), 1);

  transport.parked[0].resolve();
  await waitFor(() => store.queue.peek().length === 0);
  assert.equal(store.peekLike(p.id).liked, true);
  assert.equal(store.peekLike(p.id).likes, before.likes + 1);
});

test("the queue is strict FIFO with exactly one op in flight", async () => {
  const { store, transport } = await boot();
  store.setOnline(false);

  store.toggleLike(store.posts()[0].id);
  store.toggleLike(store.posts()[2].id);
  store.toggleFollow(store.users()[1].id);

  await new Promise((r) => setTimeout(r, 20));
  assert.equal(store.queue.peek().length, 3);
  assert.equal(transport.sent.length, 0); // offline: nothing leaves

  store.setOnline(true); // reconnect resumes the queue
  // Strict FIFO: exactly one op leaves at a time; each ack releases the next.
  await waitFor(() => transport.sent.length === 1);
  transport.parked[0].resolve();
  await waitFor(() => transport.sent.length === 2);
  transport.parked[1].resolve();
  await waitFor(() => transport.sent.length === 3);
  transport.parked[2].resolve();

  assert.deepEqual(
    transport.sent.map((s) => `${s.op.kind}:${s.op.targetId}`),
    [
      `like:${store.posts()[0].id}`,
      `like:${store.posts()[2].id}`,
      `follow:${store.users()[1].id}`,
    ],
  );
  assert.equal(transport.stats().maxInFlight, 1);

  await waitFor(() => store.queue.peek().length === 0);
  assert.equal(store.status.peek(), "synced");
  assert.equal(store.peekFollow(store.users()[1].id).following, true);
});

test("a transient failure retries and then succeeds — no rollback", async () => {
  const { store, transport } = await boot();
  const p = store.posts()[0];
  const before = store.peekLike(p.id);

  store.toggleLike(p.id);
  await waitFor(() => transport.parked.length === 1);
  transport.parked[0].reject(new NetworkError("boom"));

  // Retry comes back on its own (backoff), still carrying the same op.
  await waitFor(() => transport.parked.length === 2);
  assert.deepEqual(transport.parked[1].op, transport.parked[0].op);
  transport.parked[1].resolve();

  await waitFor(() => store.queue.peek().length === 0);
  assert.equal(store.peekLike(p.id).likes, before.likes + 1);
  assert.equal(store.notices.peek().length, 0);
});

test(`after ${MAX_ATTEMPTS} failures the op rolls back and a notice appears`, async () => {
  const { store, transport } = await boot();
  const p = store.posts()[0];
  const before = store.peekLike(p.id);

  store.toggleLike(p.id);
  assert.equal(store.peekLike(p.id).liked, true); // optimistic first

  let seen = 0;
  for (let i = 0; i < MAX_ATTEMPTS; i += 1) {
    await waitFor(() => transport.sent.length >= seen + 1);
    seen = transport.sent.length;
    transport.parked[transport.parked.length - 1].reject(new NetworkError("down"));
  }

  await waitFor(() => store.queue.peek().length === 0);
  await waitFor(() => store.notices.peek().length === 1);

  // Rollback: the intent is forgotten, so the view shows server truth again.
  assert.deepEqual(store.peekLike(p.id), before);
  assert.equal(store.likeView(p.id)().liked, false);
  assert.equal(transport.sent.length, MAX_ATTEMPTS); // exactly, no extra sends
  assert.match(store.notices.peek()[0].text, /rolled back/i);

  // Dismissing clears the notice.
  store.dismissNotice(store.notices.peek()[0].id);
  assert.equal(store.notices.peek().length, 0);
});

test("going offline parks the queue mid-flight; reconnecting drains it", async () => {
  const { store, transport } = await boot();
  const p1 = store.posts()[1].id;
  const p2 = store.posts()[3].id;

  store.toggleLike(p1);
  await waitFor(() => transport.parked.length === 1); // one op in flight

  store.setOnline(false);
  store.toggleLike(p2); // queued, can't go out
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(store.status.peek(), "offline");
  assert.equal(store.pendingCount.peek(), 2);

  // The in-flight op fails because the connection dropped.
  transport.parked[0].reject(new OfflineError());
  await waitFor(() => store.queue.peek().length === 2); // parked, not dropped
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(transport.sent.length, 1); // nothing new while offline

  store.setOnline(true);
  // The parked op re-sends (attempt without backoff); when it acks, the
  // queued op follows.
  await waitFor(() => transport.parked.length === 2);
  transport.parked[1].resolve();
  await waitFor(() => transport.parked.length === 3);
  transport.parked[2].resolve();
  await waitFor(() => store.queue.peek().length === 0);

  assert.equal(store.peekLike(p1).liked, true);
  assert.equal(store.peekLike(p2).liked, true);
  assert.equal(store.status.peek(), "synced");
});

test("feed pagination appends pages and reports the end", async () => {
  const { store } = await boot();
  assert.equal(store.posts().length, 12);
  await store.loadMore();
  assert.equal(store.posts().length, 24);
  assert.equal(store.pageError.peek(), null);

  // Exhaust the 30-post demo dataset.
  await store.loadMore();
  await store.loadMore();
  assert.equal(store.posts().length, 30);
  assert.equal(store.hasMore.peek(), false);

  // Paging past the end is a no-op, and offline paging surfaces an error.
  await store.loadMore();
  assert.equal(store.posts().length, 30);
  store.setOnline(false);
  await store.loadMore();
  assert.match(store.pageError.peek(), /offline/i);
});