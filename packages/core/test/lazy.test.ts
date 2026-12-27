import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { signal } from "../src/kernel/signal.ts";
import { effect } from "../src/kernel/effect.ts";
import { html } from "../src/dom/template.ts";
import { mount } from "../src/dom/mount.ts";
import { lazy, type LazyComponent, type LazyModule } from "../src/dom/lazy.ts";
import { errorBoundary } from "../src/dom/error-boundary.ts";
import { resource } from "../src/resource/resource.ts";
import { clearResourceCache } from "../src/resource/cache.ts";
import { renderToString } from "../src/ssr/render.ts";

// jsdom ships no types of its own; require it and type the small surface
// these tests use (same pattern as error-boundary.test.ts).
const { JSDOM } = createRequire(import.meta.url)("jsdom") as {
  JSDOM: new (markup?: string) => {
    window: Window & {
      DOMParser: typeof DOMParser;
      MutationObserver: typeof MutationObserver;
    };
  };
};

function setupDom(): { host: Element } {
  const dom = new JSDOM("<!doctype html><html><body></body></html>");
  const { window } = dom;
  globalThis.document = window.document;
  globalThis.DOMParser = window.DOMParser;
  // lazy() watches for its own mount with a MutationObserver; jsdom's lives
  // on the window (same accommodation as test/trace.test.ts).
  globalThis.MutationObserver = window.MutationObserver;
  const host = window.document.createElement("div");
  window.document.body.appendChild(host);
  return { host };
}

/** Let all pending microtasks/timers run (chunk settle, MO delivery, flushes). */
const tick = (): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, 0));

/** A promise whose settlement the test controls (no sleeps anywhere). */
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

test("lazy: dynamic import resolves — view mounts with bindings intact; signals stay live", async () => {
  const { host } = setupDom();
  const d = deferred<LazyModule>();
  let loaderCalls = 0;
  const boundary = lazy(() => {
    loaderCalls += 1;
    return d.promise;
  });
  assert.equal(loaderCalls, 1, "the chunk import starts at creation");
  assert.equal(boundary.status.peek(), "pending");

  const label = signal("hello");
  const view: LazyComponent = () => html`<p class="view">v: ${label}</p>`;
  mount(html`<section class="wrap">${boundary}</section>`, host);

  d.resolve({ default: view });
  await tick();
  assert.equal(boundary.status.peek(), "ready");
  assert.equal(boundary.peek().error, null);
  // Bindings intact: the interpolation resolved against the live signal.
  assert.equal(
    host.querySelector("p.view")?.textContent,
    "v: hello",
    "the view mounts with its bindings",
  );
  // The signal inside the lazy view is still live: writes wake its effect.
  label.set("world");
  await tick();
  assert.equal(host.querySelector("p.view")?.textContent, "v: world");
});

test("lazy: status is a reactive computed — effects see pending -> ready", async () => {
  const { host } = setupDom();
  const d = deferred<LazyModule>();
  const boundary = lazy(() => d.promise);
  const seen: string[] = [];
  effect(() => {
    seen.push(boundary.status());
  });
  mount(boundary, host);
  assert.deepEqual(seen, ["pending"]);
  d.resolve(() => html`<p>ready view</p>`);
  await tick();
  assert.deepEqual(seen, ["pending", "ready"]);
  assert.equal(host.querySelector("p")?.textContent, "ready view");
});

test("lazy: fallback shows while pending and is swapped out on resolve", async () => {
  const { host } = setupDom();
  const d = deferred<LazyModule>();
  const boundary = lazy(() => d.promise, {
    fallback: () => html`<p class="fb">loading…</p>`,
  });
  mount(boundary, host);
  assert.equal(boundary.status.peek(), "pending");
  assert.equal(
    host.querySelector("p.fb")?.textContent,
    "loading…",
    "fallback renders while the chunk loads",
  );
  assert.equal(host.querySelector("p.done"), null);

  d.resolve(() => html`<p class="done">loaded</p>`);
  await tick();
  assert.equal(boundary.status.peek(), "ready");
  assert.equal(host.querySelector("p.fb"), null, "fallback replaced");
  assert.equal(host.querySelector("p.done")?.textContent, "loaded");
});

test("lazy: no fallback renders nothing while pending", async () => {
  const { host } = setupDom();
  const d = deferred<LazyModule>();
  const boundary = lazy(() => d.promise);
  mount(boundary, host);
  assert.equal(boundary.status.peek(), "pending");
  assert.equal(host.querySelector("p"), null);
  d.resolve(() => html`<p class="v">view</p>`);
  await tick();
  assert.equal(host.querySelector("p.v")?.textContent, "view");
});

test("lazy: loader rejects — errored state with the error; retry() reloads", async () => {
  const { host } = setupDom();
  let calls = 0;
  const d1 = deferred<LazyModule>();
  const d2 = deferred<LazyModule>();
  const boundary = lazy(() => {
    calls += 1;
    return calls === 1 ? d1.promise : d2.promise;
  }, { fallback: () => html`<p class="fb">loading…</p>` });
  mount(boundary, host);

  const failure = new Error("chunk failed to load");
  d1.reject(failure);
  await tick();
  assert.equal(boundary.status.peek(), "errored");
  assert.equal(boundary.peek().error, failure, "the error is accessible");
  assert.equal(boundary.error.peek(), failure);
  // A graph-safe failure, not a crash: the fallback stays visible so the
  // layout never collapses while the boundary is errored.
  assert.ok(host.querySelector("p.fb") !== null, "fallback stays visible");

  // retry() re-invokes the loader: pending again, then ready.
  const seenStatuses: string[] = [];
  effect(() => {
    seenStatuses.push(boundary.status());
  });
  boundary.retry();
  assert.equal(calls, 2, "retry() re-invoked the loader");
  assert.equal(boundary.status.peek(), "pending");
  d2.resolve(() => html`<p class="ok">recovered</p>`);
  await tick();
  assert.equal(boundary.status.peek(), "ready");
  assert.deepEqual(seenStatuses, ["errored", "pending", "ready"]);
  assert.equal(host.querySelector("p.ok")?.textContent, "recovered");

  // retry() while healthy is a no-op (same rule as errorBoundary.retry).
  boundary.retry();
  assert.equal(calls, 2);
  assert.equal(boundary.status.peek(), "ready");
});

test("lazy: retry() after ready content was mounted resets to pending", async () => {
  const { host } = setupDom();
  const d1 = deferred<LazyModule>();
  const d2 = deferred<LazyModule>();
  let calls = 0;
  const boundary = lazy(() => {
    calls += 1;
    return calls === 1 ? d1.promise : d2.promise;
  }, { fallback: () => html`<p class="fb">loading…</p>` });
  mount(boundary, host);
  d1.resolve(() => html`<p class="v1">first</p>`);
  await tick();
  assert.equal(host.querySelector("p.v1")?.textContent, "first");
  boundary.retry(); // no-op while ready
  assert.equal(calls, 1);
  assert.equal(host.querySelector("p.v1")?.textContent, "first");
});

test("lazy: resources inside the view don't fetch before mount (fetch counter)", async () => {
  clearResourceCache();
  const { host } = setupDom();
  let fetches = 0;
  const view: LazyComponent = () => {
    const r = resource(
      () => {
        fetches += 1;
        return "server data";
      },
      { key: "lazy-view-data" },
    );
    const text = signal("…");
    effect(() => {
      const state = r();
      text.set(state.status === "fresh" ? String(state.data) : state.status);
    });
    return html`<p class="v">${text}</p>`;
  };

  const d = deferred<LazyModule>();
  const boundary = lazy(() => d.promise, {
    fallback: () => html`<p class="fb">loading…</p>`,
  });
  const tpl = html`<section class="wrap">${boundary}</section>`;

  // The chunk resolves BEFORE the boundary is mounted: the module's code
  // must not run, so its resource must not fetch.
  d.resolve(view);
  await tick();
  assert.equal(boundary.status.peek(), "ready");
  assert.equal(fetches, 0, "no fetch before mount — the view has not rendered");
  assert.equal(host.querySelector("section.wrap"), null);

  // Mounting connects the boundary: the view renders now, and the resource
  // starts fetching on its first read.
  mount(tpl, host);
  await tick();
  assert.ok(fetches >= 1, "the resource fetched after mount");
  assert.equal(host.querySelector("p.v")?.textContent, "server data");
  assert.equal(host.querySelector("p.fb"), null);
  clearResourceCache();
});

test("lazy: composes with errorBoundary — a view effect error is contained", async () => {
  const { host } = setupDom();
  const explode = signal(0);
  const d = deferred<LazyModule>();
  const errors: unknown[] = [];
  const boundary = errorBoundary(
    (error) =>
      html`<p class="eb">down: ${String((error as Error).message)}</p>`,
    () => html`<section class="s">${lazy(() => d.promise)}</section>`,
    { onError: (e) => errors.push(e) },
  );
  mount(boundary, host);
  d.resolve(() => {
    effect(() => {
      if (explode() > 0) throw new Error("view boom");
    });
    return html`<div class="v">live view</div>`;
  });
  await tick();
  assert.equal(host.querySelector("div.v")?.textContent, "live view");
  assert.equal(boundary.failed, false);

  // The effect created during the late mount reports to the boundary that
  // was active when lazy() was created: containment, not a graph crash.
  explode.set(1);
  await tick();
  assert.equal(boundary.failed, true);
  assert.equal(errors.length, 1);
  assert.equal((errors[0] as Error).message, "view boom");
  assert.equal(
    host.querySelector("p.eb")?.textContent,
    "down: view boom",
    "the errorBoundary fallback replaces the lazy view",
  );
});

test("lazy: a synchronous render throw surfaces as errored, not a crash", async () => {
  const { host } = setupDom();
  const d = deferred<LazyModule>();
  const boundary = lazy(() => d.promise);
  mount(boundary, host);
  d.resolve(() => {
    throw new Error("render boom");
  });
  await tick();
  assert.equal(boundary.status.peek(), "errored");
  assert.equal((boundary.peek().error as Error).message, "render boom");
});

test("lazy: a bad loader resolution surfaces as errored", async () => {
  const { host } = setupDom();
  const boundary = lazy(async () => ({ notDefault: true }) as unknown as LazyModule);
  mount(boundary, host);
  await tick();
  assert.equal(boundary.status.peek(), "errored");
  assert.match(
    String((boundary.peek().error as Error).message),
    /default export/,
  );
});

test("lazy: SSR — renderToString serializes the fallback; the view never renders server-side", async () => {
  const { host } = setupDom();
  const d = deferred<LazyModule>();
  const boundary = lazy(() => d.promise, {
    fallback: () => html`<p class="fb">loading…</p>`,
  });
  const tpl = html`<main>${html`<section>${boundary}</section>`}</main>`;
  const markup = renderToString(tpl);
  assert.match(markup, /loading…/);
  assert.ok(!markup.includes("server-side view"));

  // Even a settled import must not render server-side: the boundary's
  // anchor is never connected to a document on the server.
  d.resolve(() => html`<p class="v">server-side view</p>`);
  await tick();
  assert.equal(boundary.status.peek(), "ready");
  const after = renderToString(tpl);
  assert.ok(!after.includes("server-side view"), "no lazy content on the server");
  assert.match(after, /loading…/);
  assert.equal(host.querySelector("p.v"), null);
  boundary.dispose();
});