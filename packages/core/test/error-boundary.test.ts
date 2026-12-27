import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { signal } from "../src/kernel/signal.ts";
import { effect } from "../src/kernel/effect.ts";
import { batch } from "../src/kernel/scheduler.ts";
import { html } from "../src/dom/template.ts";
import { mount } from "../src/dom/mount.ts";
import { errorBoundary } from "../src/dom/error-boundary.ts";

// jsdom ships no types of its own; require it and type the small surface
// these tests use (same pattern as dom.test.ts).
const { JSDOM } = createRequire(import.meta.url)("jsdom") as {
  JSDOM: new (markup?: string) => {
    window: Window & {
      DOMParser: typeof DOMParser;
      Event: typeof Event;
    };
  };
};

function setupDom(): { host: Element } {
  const dom = new JSDOM("<!doctype html><html><body></body></html>");
  const { window } = dom;
  globalThis.document = window.document;
  globalThis.DOMParser = window.DOMParser;
  const host = window.document.createElement("div");
  window.document.body.appendChild(host);
  return { host };
}

test("error boundary: a throwing effect in one column doesn't blank the rest of the view", () => {
  const { host } = setupDom();
  const explode = signal(0);
  const healthy = signal("healthy");
  const errors: unknown[] = [];
  const boundary = errorBoundary(
    (err) =>
      html`<p class="fallback">failed: ${String((err as Error).message)}</p>`,
    () => {
      // The doomed "column": throws on any change past zero.
      effect(() => {
        if (explode() > 0) throw new Error("column exploded");
      });
      return html`<div class="column">column content</div>`;
    },
    { onError: (e) => errors.push(e) },
  );
  mount(html`<span class="healthy">${healthy}</span>`, host);
  mount(boundary, host);
  assert.ok(host.textContent?.includes("column content"));

  // One flush wakes the doomed column AND the healthy span; the throw must
  // not stop the rest of the flush.
  batch(() => {
    explode.set(1);
    healthy.set("still alive");
  });

  const fallback = host.querySelector("p.fallback");
  assert.ok(fallback !== null, "fallback must render");
  assert.equal(fallback.textContent, "failed: column exploded");
  assert.equal(host.querySelector("div.column"), null, "failed subtree replaced");
  assert.equal(
    host.querySelector("span.healthy")?.textContent,
    "still alive",
    "everything outside the boundary keeps working",
  );
  assert.equal(boundary.failed, true);
  assert.equal(errors.length, 1, "onError fires once with the error");
  assert.ok(errors[0] instanceof Error);
  assert.equal((errors[0] as Error).message, "column exploded");
});

test("error boundary: onError fires once per failure even with several throwing effects", () => {
  const { host } = setupDom();
  const explode = signal(0);
  const errors: unknown[] = [];
  const boundary = errorBoundary(
    () => html`<p class="fallback">down</p>`,
    () => {
      effect(() => {
        if (explode() > 0) throw new Error("first");
      });
      effect(() => {
        if (explode() > 0) throw new Error("second");
      });
      return html`<div>content</div>`;
    },
    { onError: (e) => errors.push(e) },
  );
  mount(boundary, host);
  batch(() => explode.set(1));
  assert.equal(errors.length, 1);
  assert.equal((errors[0] as Error).message, "first");
  assert.equal(boundary.failed, true);
  assert.ok(host.querySelector("p.fallback") !== null);
});

test("error boundary: retry() re-mounts cleanly — the failed scope is disposed", () => {
  const { host } = setupDom();
  const explode = signal(0);
  let mounts = 0;
  let runs = 0;
  const errors: unknown[] = [];
  const boundary = errorBoundary(
    () => html`<p class="fallback">fallback</p>`,
    () => {
      mounts += 1;
      effect(() => {
        runs += 1;
        const v = explode();
        if (v > 0) throw new Error("boom");
      });
      return html`<div class="content">v${mounts}</div>`;
    },
    { onError: (e) => errors.push(e) },
  );
  mount(boundary, host);
  assert.equal(host.querySelector("div.content")?.textContent, "v1");
  assert.equal(mounts, 1);
  assert.equal(runs, 1);

  batch(() => explode.set(1));
  assert.equal(boundary.failed, true);
  assert.equal(errors.length, 1);
  assert.equal(runs, 2, "the scheduled re-run threw and was contained");
  assert.ok(host.querySelector("p.fallback") !== null);
  assert.equal(host.querySelector("div.content"), null);

  // Clearing the trigger must NOT wake the failed effect: entering the
  // fallback disposed the failed scope.
  explode.set(0);
  assert.equal(runs, 2, "disposed effects never re-run");

  // Retry: fresh render, fresh scope.
  boundary.retry();
  assert.equal(boundary.failed, false);
  assert.equal(boundary.error, null);
  assert.equal(mounts, 2, "retry re-renders the subtree");
  assert.equal(runs, 3, "the fresh scope's effect runs once");
  assert.equal(host.querySelector("div.content")?.textContent, "v2");
  assert.equal(host.querySelector("p.fallback"), null);

  // The retried subtree is live again — and can fail (and be reported) once more.
  batch(() => explode.set(1));
  assert.equal(errors.length, 2);
  assert.equal(boundary.failed, true);
  assert.ok(host.querySelector("p.fallback") !== null);

  // After a failure, retry() is live again; retry() while healthy is a no-op.
  explode.set(0);
  boundary.retry();
  assert.equal(mounts, 3);
  boundary.retry();
  assert.equal(mounts, 3, "retry() while healthy does nothing");
});

test("error boundary: a passed-in fallback TemplateResult renders on failure", () => {
  const { host } = setupDom();
  const explode = signal(0);
  const direct = html`<p class="fallback">direct instance</p>`;
  const boundary = errorBoundary(direct, () => {
    effect(() => {
      if (explode() > 0) throw new Error("nope");
    });
    return html`<div>content</div>`;
  });
  mount(boundary, host);
  batch(() => explode.set(1));
  assert.equal(host.querySelector("p.fallback")?.textContent, "direct instance");
  assert.equal(boundary.failed, true);
  assert.ok(boundary.error instanceof Error);
});

test("error boundary: a synchronous render throw is contained too", () => {
  const { host } = setupDom();
  const errors: unknown[] = [];
  const boundary = errorBoundary(
    () => html`<p class="fallback">static fallback</p>`,
    () => {
      throw new Error("render boom");
    },
    { onError: (e) => errors.push(e) },
  );
  mount(boundary, host);
  assert.equal(boundary.failed, true);
  assert.equal(errors.length, 1);
  assert.equal(
    host.querySelector("p.fallback")?.textContent,
    "static fallback",
  );
  boundary.dispose();
  boundary.dispose(); // idempotent
});

test("error boundary: works inside a parent template (anchor placement after mount)", () => {
  const { host } = setupDom();
  const explode = signal(0);
  const inner = errorBoundary(
    () => html`<p class="fallback">inner failed</p>`,
    () => {
      effect(() => {
        if (explode() > 0) throw new Error("y");
      });
      return html`<span class="ok">ok</span>`;
    },
  );
  mount(html`<section class="wrap">${inner}</section>`, host);
  assert.ok(host.querySelector("section.wrap > span.ok") !== null);
  batch(() => explode.set(1));
  assert.equal(host.querySelector("section.wrap > span.ok"), null);
  assert.equal(
    host.querySelector("section.wrap > p.fallback")?.textContent,
    "inner failed",
  );
});

test("error boundary: nested boundaries — the innermost contains, the outer stays healthy", () => {
  const { host } = setupDom();
  const explode = signal(0);
  const inner = errorBoundary(
    () => html`<p class="inner-fb">inner down</p>`,
    () => {
      effect(() => {
        if (explode() > 0) throw new Error("inner");
      });
      return html`<span>inner ok</span>`;
    },
  );
  const outer = errorBoundary(
    () => html`<p class="outer-fb">outer down</p>`,
    () => html`<div class="outer">${inner}</div>`,
  );
  mount(outer, host);
  batch(() => explode.set(1));
  assert.equal(outer.failed, false, "outer boundary untouched");
  assert.equal(inner.failed, true);
  assert.equal(host.querySelector("p.outer-fb"), null);
  assert.equal(host.querySelector("p.inner-fb")?.textContent, "inner down");
});

test("error boundary: errors outside any boundary still surface to the host", () => {
  const s = signal(0);
  effect(() => {
    if (s() === 1) throw new Error("uncontained");
  });
  // The scheduled re-run drains synchronously inside batch(), so the error
  // surfaces to the caller instead of being swallowed anywhere.
  assert.throws(() => batch(() => s.set(1)), /uncontained/);
});