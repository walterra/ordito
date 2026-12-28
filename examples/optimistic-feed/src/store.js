/**
 * The optimistic store: signals model the feed, the pending intents, and a
 * FIFO mutation queue with retry, rollback, and reconnect handling.
 *
 * This module is deliberately DOM-free — it imports only the reactive kernel
 * (signal / computed / batch), so it can be unit-tested under plain node:test
 * with a fake transport, and it could just as well run in a worker.
 *
 * ---------------------------------------------------------------------------
 * The model, in one paragraph:
 *
 * The server state (`posts`, `users`) is *truth as last acknowledged*. Each
 * target a user has touched but not yet had acked for holds an *intent* in
 * `pendingLikes` / `pendingFollows` (last value wins). The UI never renders
 * raw server state — it renders `server merged with intent` via computeds,
 * which is what makes a like feel instant. Every intent change also enqueues
 * a mutation in the FIFO `queue`. The queue runner sends exactly one op at a
 * time, in order; an ack replaces the server fields with the server's
 * authoritative snapshot and drops the intent (an ack reconciles, it does not
 * re-apply the client's math). A failed op retries with exponential backoff;
 * after MAX_ATTEMPTS it is dropped, and dropping the intent — the rollback —
 * happens by simply forgetting it, so the optimistic value disappears with no
 * separate "undo" code path. Going offline parks the queue; reconnecting
 * resumes it.
 * ---------------------------------------------------------------------------
 */

import { signal, computed, batch } from "@orditojs/core";

/** Attempts before an op is given up on and rolled back. */
export const MAX_ATTEMPTS = 3;

let uid = 0;
const nextId = () => `op-${++uid}`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * @param {object} opts
 * @param {{fetchPage(cursor, limit): Promise<object>, mutate(op): Promise<object>,
 *          setOnline(v): void, isOnline(): boolean}} opts.transport
 * @param {number} [opts.retryBaseDelay] ms for the first retry backoff step
 * @param {number} [opts.flushDebounce] ms to let rapid toggles coalesce before
 *   the first queued op actually goes out
 * @param {number} [opts.pageSize]
 */
export function createStore({
  transport,
  retryBaseDelay = 400,
  flushDebounce = 25,
  pageSize = 12,
}) {
  // --- server truth (last acknowledged) --------------------------------------
  const posts = signal([]);
  const users = signal([]);
  const cursor = signal(0);
  const hasMore = signal(true);
  const loading = signal(false);
  const pageError = signal(null);

  // --- pending intents (optimistic layer): targetId -> desired value ----------
  const pendingLikes = signal(new Map());
  const pendingFollows = signal(new Map());

  // --- the FIFO queue: [{ id, kind, targetId, value, attempts, status }] ------
  const queue = signal([]);
  const online = signal(true);
  const notices = signal([]);

  // --- derived views ----------------------------------------------------------

  function mergeLike(p, intent) {
    if (intent !== undefined && intent !== p.liked) {
      return { likes: Math.max(0, p.likes + (intent ? 1 : -1)), liked: intent };
    }
    return { likes: p.likes, liked: p.liked };
  }

  function mergeFollow(u, intent) {
    if (intent !== undefined && intent !== u.following) {
      return {
        followers: Math.max(0, u.followers + (intent ? 1 : -1)),
        following: intent,
      };
    }
    return { followers: u.followers, following: u.following };
  }

  /** Untracked read of the displayed like state for a post. */
  function peekLike(postId) {
    const p = posts.peek().find((x) => x.id === postId);
    return p ? mergeLike(p, pendingLikes.peek().get(postId)) : null;
  }

  /** Untracked read of the displayed follow state for a user. */
  function peekFollow(userId) {
    const u = users.peek().find((x) => x.id === userId);
    return u ? mergeFollow(u, pendingFollows.peek().get(userId)) : null;
  }

  const likeComputeds = new Map();
  /** Reactive like state { likes, liked } for a post (stable per post id).
   *  Tracked reads only — peek() inside a computed records no dependency. */
  function likeView(postId) {
    let c = likeComputeds.get(postId);
    if (!c) {
      c = computed(() => {
        const p = posts().find((x) => x.id === postId);
        return p ? mergeLike(p, pendingLikes().get(postId)) : null;
      });
      likeComputeds.set(postId, c);
    }
    return c;
  }

  const followComputeds = new Map();
  /** Reactive follow state { followers, following } for a user. */
  function followView(userId) {
    let c = followComputeds.get(userId);
    if (!c) {
      c = computed(() => {
        const u = users().find((x) => x.id === userId);
        return u ? mergeFollow(u, pendingFollows().get(userId)) : null;
      });
      followComputeds.set(userId, c);
    }
    return c;
  }

  const hasPendingComputeds = new Map();
  /** Reactive: does an un-acked op exist for this target? */
  function hasPending(kind, targetId) {
    const key = `${kind}:${targetId}`;
    let c = hasPendingComputeds.get(key);
    if (!c) {
      c = computed(() =>
        queue().some((e) => e.kind === kind && e.targetId === targetId),
      );
      hasPendingComputeds.set(key, c);
    }
    return c;
  }

  const status = computed(() => {
    if (!online()) return "offline";
    return queue().length > 0 ? "syncing" : "synced";
  });
  const pendingCount = computed(() => queue().length);

  // --- intents ---------------------------------------------------------------

  function setPending(kind, targetId, value) {
    const sig = kind === "like" ? pendingLikes : pendingFollows;
    sig.update((m) => {
      const next = new Map(m);
      next.set(targetId, value);
      return next;
    });
  }

  function clearPending(kind, targetId) {
    const sig = kind === "like" ? pendingLikes : pendingFollows;
    sig.update((m) => {
      if (!m.has(targetId)) return m;
      const next = new Map(m);
      next.delete(targetId);
      return next;
    });
  }

  const sameTarget = (e, kind, targetId) =>
    e.kind === kind && e.targetId === targetId;

  /**
   * Record a new desired value for a target. Queuing policy:
   *  - desired === server truth → net zero: drop unsent ops for the target
   *    and forget the intent (the rollback path doubles as the cancel path).
   *    If one is already in flight we cannot cancel it, so a correction op is
   *    queued behind it — the queue stays strictly FIFO and the ack will make
   *    the server truth match again.
   *  - otherwise, coalesce into the first unsent op for the target if there
   *    is one (a queued like flip-flopped twice is one op, not two), else
   *    append a new op.
   */
  function requestToggle(kind, targetId, value) {
    const serverLiked =
      kind === "like"
        ? posts.peek().find((p) => p.id === targetId)?.liked
        : users.peek().find((u) => u.id === targetId)?.following;
    if (serverLiked === undefined) return;

    batch(() => {
      setPending(kind, targetId, value);
      const list = queue.peek();
      const inflight = list.some((e) => sameTarget(e, kind, targetId) && e.status === "inflight");
      const firstQueued = list.find((e) => sameTarget(e, kind, targetId) && e.status !== "inflight");

      if (value === serverLiked) {
        const rest = list.filter((e) => !(sameTarget(e, kind, targetId) && e.status !== "inflight"));
        if (!inflight) {
          queue.set(rest);
          clearPending(kind, targetId); // nothing in flight: pure rollback, zero requests
        } else {
          // A correction op re-asserts server truth after the in-flight ack.
          queue.set([...rest, { id: nextId(), kind, targetId, value: serverLiked, attempts: 0, status: "queued" }]);
        }
      } else if (firstQueued && !inflight) {
        queue.set(list.map((e) => (e === firstQueued ? { ...e, value } : e)));
      } else {
        queue.set([...list, { id: nextId(), kind, targetId, value, attempts: 0, status: "queued" }]);
      }
    });
    flush();
  }

  // Toggles flip the *displayed* state (server truth merged with any
  // pending intent), so a second click can cancel a first, not-yet-acked one.
  const toggleLike = (postId) => {
    const cur = peekLike(postId);
    if (cur) requestToggle("like", postId, !cur.liked);
  };
  const toggleFollow = (userId) => {
    const cur = peekFollow(userId);
    if (cur) requestToggle("follow", userId, !cur.following);
  };

  // --- the queue runner: strict FIFO, one op in flight ------------------------

  let running = false;
  let flushTimer = null;

  function settle(entry, ack) {
    batch(() => {
      if (entry.kind === "like" && ack.post) {
        const s = ack.post; // authoritative server snapshot
        posts.update((list) =>
          list.map((p) => (p.id === s.id ? { ...p, likes: s.likes, liked: s.liked } : p)),
        );
      }
      if (entry.kind === "follow" && ack.user) {
        const s = ack.user;
        users.update((list) =>
          list.map((u) => (u.id === s.id ? { ...u, followers: s.followers, following: s.following } : u)),
        );
      }
      const rest = queue.peek().filter((e) => e.id !== entry.id);
      queue.set(rest);
      if (!rest.some((e) => sameTarget(e, entry.kind, entry.targetId))) {
        clearPending(entry.kind, entry.targetId); // ack fully covers the intent
      }
    });
  }

  function giveUp(entry) {
    batch(() => {
      const rest = queue.peek().filter((e) => e.id !== entry.id);
      queue.set(rest);
      const verb =
        entry.kind === "like"
          ? entry.value ? "like" : "unlike"
          : entry.value ? "follow" : "unfollow";
      const notice = {
        id: nextId(),
        kind: entry.kind,
        text: `Couldn't ${verb} — the update was rolled back.`,
      };
      notices.update((ns) => [...ns.slice(-2), notice]);
      const t = setTimeout(() => dismissNotice(notice.id), 6000);
      t.unref?.(); // never hold the process open in tests
      if (!rest.some((e) => sameTarget(e, entry.kind, entry.targetId))) {
        clearPending(entry.kind, entry.targetId); // ← rollback: forget the intent
      }
    });
  }

  async function runLoop() {
    for (;;) {
      if (!online.peek()) return;
      const list = queue.peek();
      if (list.length === 0) return;
      const entry = list[0]; // head of the FIFO is the only one allowed out

      queue.update((l) => l.map((e, i) => (i === 0 ? { ...e, status: "inflight" } : e)));
      try {
        const ack = await transport.mutate({
          kind: entry.kind,
          targetId: entry.targetId,
          value: entry.value,
        });
        settle(entry, ack);
      } catch (err) {
        if (err?.name === "OfflineError") {
          // Park: back to queued, wait for reconnect. Attempts are kept.
          queue.update((l) => l.map((e, i) => (i === 0 ? { ...e, status: "queued" } : e)));
          return;
        }
        const attempts = entry.attempts + 1;
        if (attempts >= MAX_ATTEMPTS) {
          giveUp(entry);
        } else {
          queue.update((l) =>
            l.map((e, i) => (i === 0 ? { ...e, attempts, status: "queued" } : e)),
          );
          await sleep(retryBaseDelay * 2 ** (attempts - 1));
        }
      }
    }
  }

  function startLoop() {
    if (running) return;
    running = true;
    void runLoop().finally(() => {
      running = false;
      // Something may have arrived (or connectivity returned) while we exited.
      if (online.peek() && queue.peek().length > 0) flush();
    });
  }

  /**
   * Debounced kick: a short window lets rapid toggles on the same target
   * coalesce (or cancel out entirely) before anything hits the wire.
   */
  function flush() {
    if (running || flushTimer !== null) return;
    flushTimer = setTimeout(() => {
      flushTimer = null;
      startLoop();
    }, flushDebounce);
    flushTimer.unref?.(); // never hold the process open in tests
  }

  function setOnline(v) {
    online.set(Boolean(v));
    transport.setOnline(Boolean(v));
    if (v) flush(); // reconnect: resume the queue where it parked
  }

  // --- feed loading -----------------------------------------------------------

  async function loadMore() {
    if (!online.peek()) {
      pageError.set("You're offline — reconnect to load more.");
      return;
    }
    if (loading.peek() || !hasMore.peek()) return;
    loading.set(true);
    pageError.set(null);
    try {
      const page = await transport.fetchPage(cursor.peek(), pageSize);
      batch(() => {
        posts.update((list) => [...list, ...page.posts]);
        if (page.users) users.set(page.users);
        cursor.set(page.nextCursor);
        hasMore.set(page.hasMore);
      });
    } catch (err) {
      pageError.set(
        err?.name === "OfflineError"
          ? "You're offline — reconnect to load more."
          : "Couldn't load more posts.",
      );
    } finally {
      loading.set(false);
    }
  }

  function dismissNotice(id) {
    notices.update((ns) => ns.filter((n) => n.id !== id));
  }

  return {
    // state
    posts,
    users,
    queue,
    online,
    notices,
    // derived
    status,
    pendingCount,
    loading,
    pageError,
    hasMore,
    likeView,
    followView,
    hasPending,
    peekLike,
    peekFollow,
    // actions
    toggleLike,
    toggleFollow,
    setOnline,
    loadMore,
    dismissNotice,
  };
}