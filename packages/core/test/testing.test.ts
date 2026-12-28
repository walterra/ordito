/**
 * Tests for @orditojs/core/testing — the first-party testing utilities.
 *
 * jsdom is supplied by the test itself (createRequire, like the rest of the
 * suite): the testing layer never imports it. Each test installs a fresh
 * jsdom window as the globals the `html` runtime needs.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { signal, computed, type Signal } from "../src/kernel/signal.ts";
import { resource } from "../src/resource/resource.ts";
import { html } from "../src/dom/template.ts";
import {
  render,
  userEvent,
  settle,
  waitFor,
  startTracing,
  assertSelectiveWake,
  type HandleCollector,
} from "../src/testing/index.ts";

// jsdom ships no types of its own; require it and type the small surface
// these tests use. The DOM types come from TypeScript's default DOM lib.
const { JSDOM } = createRequire(import.meta.url)("jsdom") as {
  JSDOM: new (markup?: string) => {
    window: Window & { DOMParser: typeof DOMParser };
  };
};

/** Install a fresh jsdom window as the globals the html runtime needs. */
function setupDom(): void {
  const dom = new JSDOM("<!doctype html><html><body></body></html>");
  globalThis.document = dom.window.document;
  globalThis.DOMParser = dom.window.DOMParser;
}

// --- render + userEvent.type through a two-way binding ---

interface NameHandles {
  name: Signal<string>;
}

test("render + userEvent.type drive a two-way input: signal updated, DOM in sync", () => {
  setupDom();
  const events: string[] = [];
  const { container, name } = render<NameHandles>((h) => {
    const name = signal("");
    h.collect("name", name);
    return html`<input
      value="${name}"
      onkeydown=${() => events.push("keydown")}
      oninput=${() => events.push("input")}
    />`;
  });
  const input = container.querySelector("input") as HTMLInputElement;
  assert.equal(input.value, "");

  userEvent.type(input, "hello");

  // Real per-character keyboard + input events fired...
  assert.equal(events.filter((e) => e === "keydown").length, 5);
  assert.equal(events.filter((e) => e === "input").length, 5);
  // ...the two-way binding wrote every character back into the signal...
  assert.equal(name.peek(), "hello");
  // ...and the DOM is in sync with both.
  assert.equal(input.value, "hello");

  // A typed change flows back through the binding (signal -> DOM property).
  name.set("from the signal");
  return settle().then(() => {
    assert.equal(input.value, "from the signal");
  });
});

// --- click handler + deterministic settle() ---

interface CountHandles {
  count: Signal<number>;
}

test("click fires the handler; settle() flushes deterministically (no timers)", async () => {
  setupDom();
  let clicks = 0;
  const { container, count } = render<CountHandles>((h) => {
    const count = signal(0);
    h.collect("count", count);
    return html`<p>${count}</p><button onclick=${() => {
      clicks += 1;
      count.set(count.peek() + 1);
    }}>bump</button>`;
  });
  const button = container.querySelector("button") as Element;

  userEvent.click(button);

  // The real click event ran the listener synchronously...
  assert.equal(clicks, 1);
  assert.equal(count.peek(), 1);
  // ...but the scheduled binding effect has not flushed yet: the DOM is
  // still stale right after the interaction.
  assert.equal(container.querySelector("p")?.textContent, "0");

  await settle();

  // settle() flushed the kernel queue to quiescence: DOM now in sync.
  assert.equal(container.querySelector("p")?.textContent, "1");

  // settle() on an already-quiescent graph is a no-op that simply returns.
  await settle();
  assert.equal(container.querySelector("p")?.textContent, "1");
});

// --- waitFor + injectable deferred fetcher ---

let resourceCounter = 0;

test("waitFor resolves when an async resource lands (injectable deferred fetcher)", async () => {
  setupDom();
  let resolveFetch!: (value: string) => void;
  const gate = new Promise<string>((resolve) => {
    resolveFetch = resolve;
  });
  resourceCounter += 1;
  const greeting = resource(async () => gate, {
    key: `testing-waitfor-${String(resourceCounter)}`,
  });

  const { container } = render(() => {
    const label = computed(() => {
      const state = greeting();
      return state.status === "fresh" ? (state.data ?? "") : "loading";
    });
    return html`<p>${label}</p>`;
  });

  // The fetcher is pending: the view shows the loading state.
  await settle();
  assert.equal(container.querySelector("p")?.textContent, "loading");

  // The deferred lands; waitFor (built on settle, no sleeps) sees it.
  // Generous timeout: the default 1s watchdog is for real hangs, and loaded
  // CI machines can legitimately need more microtask turns than that.
  resolveFetch("hello from the server");
  await waitFor(
    () => container.querySelector("p")?.textContent === "hello from the server",
    { timeout: 5000 },
  );
  assert.equal(container.querySelector("p")?.textContent, "hello from the server");
});

test("waitFor sees a resource that expires during its own settle commit (regression: stuck-stale swr read)", async () => {
  setupDom();
  let resolveFetch!: (value: string) => void;
  const gate = new Promise<string>((resolve) => {
    resolveFetch = resolve;
  });
  let fetches = 0;
  // Clock that advances 1ms per call while the settle commit is observed —
  // the commit stamps updatedAt from one call, and the tracked read it wakes
  // sees the data one call (1ms) older than the swr=0 window allows. After
  // that the clock freezes.
  let ticks = 0;
  const now = (): number => {
    ticks += 1;
    return ticks <= 3 ? 1000 + ticks : 9000;
  };
  resourceCounter += 1;
  const greeting = resource(
    async () => {
      fetches += 1;
      return gate;
    },
    { key: `testing-waitfor-stuck-${String(resourceCounter)}`, swr: 0, now },
  );

  const { container } = render(() => {
    const label = computed(() => {
      const state = greeting();
      return state.status === "fresh" ? (state.data ?? "") : "loading";
    });
    return html`<p>${label}</p>`;
  });

  await settle();
  assert.equal(container.querySelector("p")?.textContent, "loading");
  assert.equal(fetches, 1);

  resolveFetch("landed");
  await waitFor(
    () => container.querySelector("p")?.textContent === "landed",
    { timeout: 2000 },
  );

  // The read the commit woke is suppressed by the settle-pass guard (#123):
  // the entry stays fresh and the DOM shows the settled data without any
  // second fetch. Before the settle-pass guard, the commit's read marked the
  // entry stale and revalidated in the background — and before the earlier
  // inflight-guard fix that revalidation was skipped and the DOM stuck on
  // "loading" forever. Either way, "landed" must arrive.
  assert.equal(fetches, 1);
  assert.equal(greeting.peek().status, "fresh");
  assert.equal(container.querySelector("p")?.textContent, "landed");
});

test("waitFor times out with a wall-clock watchdog, not a hang", async () => {
  setupDom();
  await assert.rejects(
    waitFor(() => false, { timeout: 30 }),
    /waitFor timed out after 30ms/,
  );
});

// --- tracing through the testing surface ---

test("startTracing counts the effect runs of one interaction", async () => {
  setupDom();
  const { container } = render<CountHandles>((h) => {
    const count = signal(0);
    h.collect("count", count);
    return html`<button onclick=${() => count.set(count.peek() + 1)}>x</button><output>${count}</output>`;
  });
  await settle();

  const trace = startTracing();
  userEvent.click(container.querySelector("button") as Element);
  await settle();

  // The interaction woke exactly one effect: the text binding.
  assert.equal(trace.effectRuns(), 1);
  assert.deepEqual(trace.runsPerEffect(), [1]);
  trace.stop();
});

test("assertSelectiveWake: the click woke exactly the counter text, nothing else", async () => {
  setupDom();
  let button!: Element;
  let count!: Signal<number>;

  await assertSelectiveWake({
    name: "click wakes the counter text only",
    setup: () => {
      const { container } = render<CountHandles>((h) => {
        count = signal(0);
        h.collect("count", count);
        return html`<button onclick=${() => count.update((n) => n + 1)}><output>${count}</output></button>`;
      });
      button = container.querySelector("button") as Element;
      // One key per effect created during setup, in creation order.
      return { counterText: () => count };
    },
    wake: () => {
      userEvent.click(button);
    },
    expectWoken: ["counterText"],
  });
});

// --- dispose() teardown ---

test("dispose() removes the view, stops listeners, and is idempotent", async () => {
  setupDom();
  let clicks = 0;
  const { container, dispose, count } = render<CountHandles>((h) => {
    const count = signal(0);
    h.collect("count", count);
    return html`<p>${count}</p><button onclick=${() => {
      clicks += 1;
      count.set(count.peek() + 1);
    }}>b</button>`;
  });
  const button = container.querySelector("button") as Element;
  userEvent.click(button);
  assert.equal(clicks, 1);
  await settle();
  assert.equal(container.textContent, "1b");

  dispose();

  // Every mounted node is gone...
  assert.equal(container.textContent, "");
  // ...listeners were torn down (clicking the detached button does nothing)...
  userEvent.click(button);
  assert.equal(clicks, 1);
  // ...and the effects are gone: signal writes wake nothing.
  count.set(99);
  await settle();
  assert.equal(count.peek(), 99); // the signal itself still works

  // Idempotent: disposing twice does not throw.
  dispose();
});

// --- userEvent.select / clear ---

test("userEvent.select picks an option with real events; clear resets it", () => {
  setupDom();
  const { container } = render(() => html`<select>
    <option value="a">A</option>
    <option value="b">B</option>
  </select>`);
  const select = container.querySelector("select") as HTMLSelectElement;
  const events: string[] = [];
  select.addEventListener("input", () => events.push("input"));
  select.addEventListener("change", () => events.push("change"));

  userEvent.select(select, "b");
  assert.equal(select.value, "b");
  assert.deepEqual(events, ["input", "change"]);

  userEvent.clear(select);
  assert.equal(select.value, "");
  assert.deepEqual(events, ["input", "change", "change"]);

  // A typo fails loudly instead of silently selecting nothing.
  assert.throws(() => userEvent.select(select, "c"), /no <option value="c">/);
});