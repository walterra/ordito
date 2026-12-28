/**
 * ordito — optimistic feed: the view layer.
 *
 * Every number on screen is a binding over signals: like counts are
 * "server truth merged with pending intent" computeds, the sync pill is a
 * computed over the queue, and the feed itself is a keyed list — DOM nodes
 * are created once per post and surgically updated, with no vDOM.
 *
 * The whole correctness story (optimistic apply, FIFO retry, rollback,
 * reconnect) lives in store.js; this file only draws it.
 */

import { signal, computed, effect, html, mount, keyed } from "@orditojs/core";
import { createTransport } from "./transport.js";
import { createStore } from "./store.js";
import { agoLabel } from "./feed-data.js";

const fmt = (n) => n.toLocaleString("en-US");

// Chaos knobs are URL-tunable so the smoke test can run with ?chaos=off.
const params = new URLSearchParams(globalThis.location?.search ?? "");
const chaosOff = params.get("chaos") === "off";

const transport = createTransport({
  chaos: chaosOff
    ? { failRate: 0, latencyMin: 0, latencyMax: 0 }
    : { failRate: 0.15, latencyMin: 120, latencyMax: 600 },
});
const store = createStore({
  transport,
  retryBaseDelay: chaosOff ? 10 : 400,
  flushDebounce: chaosOff ? 5 : 25,
});

// Test/console handle: poke the store while the demo is running.
globalThis.__feedDemo = { store, transport };

// ---------------------------------------------------------------------------
// Sync status pill
// ---------------------------------------------------------------------------

const statusView = computed(() => {
  const s = store.status();
  const n = store.pendingCount();
  if (s === "offline") return n > 0 ? `offline · ${n} queued` : "offline";
  if (s === "syncing") return n > 0 ? `syncing · ${n} pending` : "syncing";
  return "synced";
});
const statusClass = computed(() => `pill pill-${store.status()}`);
const onlineLabel = computed(() => (store.online() ? "Go offline" : "Reconnect"));
const onlineClass = computed(() =>
  store.online() ? "btn" : "btn btn-primary",
);

// ---------------------------------------------------------------------------
// Feed
// ---------------------------------------------------------------------------

function renderPost(post) {
  const like = store.likeView(post.id);
  const saving = store.hasPending("like", post.id);
  const heartClass = computed(() =>
    like().liked ? "heart liked" : "heart",
  );
  const likeClass = computed(() =>
    saving() ? "like saving" : "like",
  );
  const countText = computed(() => fmt(like().likes));
  const tagClass = computed(() => (saving() ? "pending-tag" : "pending-tag hidden"));

  return html`
    <article class="post">
      <div class="avatar" style=${`background: hsl(${post.hue} 55% 42%)`}>${post.authorName[0]}</div>
      <div class="post-body">
        <header class="post-head">
          <strong>${post.authorName}</strong>
          <span class="muted">@${post.handle} · ${agoLabel(post.minutesAgo)}</span>
        </header>
        <p class="post-text">${post.text}</p>
        <footer class="post-foot">
          <button class=${likeClass} onclick=${() => store.toggleLike(post.id)}>
            <span class=${heartClass}>♥</span>
            <span>${countText}</span>
            <span class=${tagClass}>saving…</span>
          </button>
        </footer>
      </div>
    </article>
  `;
}

const feedList = keyed(store.posts, { key: (p) => p.id }, renderPost);

// ---------------------------------------------------------------------------
// Infinite scroll
// ---------------------------------------------------------------------------

const sentinelClass = computed(() =>
  store.loading() ? "sentinel loading" : "sentinel",
);
const footerText = computed(() => {
  if (store.pageError()) return store.pageError();
  if (store.loading()) return "loading…";
  if (!store.hasMore() && store.posts().length > 0)
    return "you're all caught up ✨";
  return "";
});
const retryVisible = computed(() =>
  store.pageError() ? "retry visible" : "retry hidden",
);

let sentinelEl = null;
function onSentinel(el) {
  sentinelEl = el;
  if (el && typeof IntersectionObserver !== "undefined") {
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) void store.loadMore();
      },
      { rootMargin: "600px 0px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }
}

const feedSection = html`
  <section class="feed" aria-label="feed">
    ${feedList}
    <div class="feed-footer">
      <div ref=${onSentinel} class=${sentinelClass}></div>
      <p class="feed-status">${footerText}</p>
      <button class=${retryVisible} onclick=${() => void store.loadMore()}>Retry</button>
    </div>
  </section>
`;

// ---------------------------------------------------------------------------
// Suggested accounts (follows)
// ---------------------------------------------------------------------------

function renderUser(user) {
  const follow = store.followView(user.id);
  const saving = store.hasPending("follow", user.id);
  const btnClass = computed(() =>
    saving()
      ? "btn btn-small"
      : follow().following
        ? "btn btn-small btn-ghost"
        : "btn btn-small btn-primary",
  );
  const btnLabel = computed(() =>
    saving()
      ? "saving…"
      : follow().following
        ? "Following ✓"
        : "Follow",
  );
  const countText = computed(() => fmt(follow().followers));

  return html`
    <li class="user">
      <div class="avatar avatar-small" style=${`background: hsl(${user.hue} 55% 42%)`}>${user.name[0]}</div>
      <div class="user-body">
        <strong>${user.name}</strong>
        <span class="muted">@${user.handle}</span>
        <span class="muted"><span>${countText}</span> followers</span>
      </div>
      <button class=${btnClass} onclick=${() => store.toggleFollow(user.id)}>${btnLabel}</button>
    </li>
  `;
}

const sidebar = html`
  <aside class="sidebar" aria-label="suggested accounts">
    <h2>Suggested accounts</h2>
    <ul class="user-list">${keyed(store.users, { key: (u) => u.id }, renderUser)}</ul>
    <p class="muted tiny">
      Follows use the same queue as likes: optimistic apply, FIFO send,
      rollback on failure.
    </p>
  </aside>
`;

// ---------------------------------------------------------------------------
// Notices (rolled-back updates)
// ---------------------------------------------------------------------------

const notices = keyed(
  store.notices,
  { key: (n) => n.id },
  (n) =>
    html`<button
      class="notice"
      title="dismiss"
      onclick=${() => store.dismissNotice(n.id)}
    >${n.text} ✕</button>`,
);

// ---------------------------------------------------------------------------
// Chaos + connection controls
// ---------------------------------------------------------------------------

const failRate = signal(chaosOff ? 0 : 15);
const latency = signal(chaosOff ? 0 : 600);

effect(() => {
  transport.setChaos({
    failRate: failRate() / 100,
    latencyMin: Math.min(latency() / 3, 200),
    latencyMax: latency(),
  });
});

const controls = html`
  <div class="controls">
    <label class="ctl">
      failure rate
      <input type="range" min="0" max="100" step="5" value=${failRate} />
      <output>${computed(() => `${failRate()}%`)}</output>
    </label>
    <label class="ctl">
      latency
      <input type="range" min="0" max="2000" step="100" value=${latency} />
      <output>${computed(() => `${latency()}ms`)}</output>
    </label>
    <button class=${onlineClass} onclick=${() => store.setOnline(!store.online())}>
      ${onlineLabel}
    </button>
  </div>
`;

// ---------------------------------------------------------------------------
// Shell
// ---------------------------------------------------------------------------

const app = html`
  <div class="app">
    <header class="topbar">
      <div class="brand">
        <h1>optimistic feed</h1>
        <p class="muted tiny">
          instant likes &amp; follows · FIFO queue · retry + rollback · reconnect —
          on a ~1&nbsp;kB reactive core, no data-fetching library
        </p>
      </div>
      <div class="status-cluster">
        <span class=${statusClass} role="status">${statusView}</span>
        ${controls}
      </div>
    </header>
    <div class="notices">${notices}</div>
    <main class="layout">
      ${feedSection}
      ${sidebar}
    </main>
  </div>
`;

mount(app, document.getElementById("app"));

// Kick off the first page.
void store.loadMore();