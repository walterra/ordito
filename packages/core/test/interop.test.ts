import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { signal } from "../src/kernel/signal.ts";
import { batch } from "../src/kernel/scheduler.ts";
import { effectScope } from "../src/kernel/scope.ts";
import { effect } from "../src/kernel/effect.ts";
import { html } from "../src/dom/template.ts";
import { mount } from "../src/dom/mount.ts";
import {
  defineIsland,
  mountIslands,
  unmountIsland,
  isIslandMounted,
  ISLAND_ATTR,
} from "../src/interop/islands.ts";
import { adapt } from "../src/interop/adapter.ts";

// jsdom ships no types of its own; require it and type the small surface
// these tests use. The DOM types come from TypeScript's default DOM lib.
const { JSDOM } = createRequire(import.meta.url)("jsdom") as {
  JSDOM: new (markup?: string) => {
    window: Window & { DOMParser: typeof DOMParser };
  };
};

interface Env {
  document: Document;
  /** A detached container appended to the document body. */
  host: Element;
}

function setup(): Env {
  const dom = new JSDOM("<!doctype html><html><body></body></html>");
  const { window } = dom;
  globalThis.document = window.document;
  globalThis.DOMParser = window.DOMParser;
  const host = window.document.createElement("div");
  window.document.body.appendChild(host);
  return { document: window.document, host };
}

let islandSeq = 0;
/** A unique island name, so registry accumulation across tests never collides. */
function islandName(prefix = "test-island"): string {
  islandSeq += 1;
  return `${prefix}-${islandSeq}`;
}

// --- islands ---

test("islands: discovers a marker and mounts the island once", () => {
  const env = setup();
  const marker = env.document.createElement("div");
  marker.setAttribute(ISLAND_ATTR, "");
  env.host.appendChild(marker);
  const calls: Element[] = [];
  const island = defineIsland(
    (el) => {
      calls.push(el);
      el.textContent = "mounted";
      return () => {};
    },
    islandName("blank"),
  );
  const result = mountIslands(env.document, { islands: [island] });
  assert.deepEqual(calls, [marker]);
  assert.deepEqual([...result.mounted], [marker]);
  assert.equal(marker.textContent, "mounted");
  assert.ok(isIslandMounted(marker));
});

test("islands: a marker on the scan root itself is mounted (#135)", () => {
  const env = setup();
  const el = env.document.createElement("div");
  el.setAttribute(ISLAND_ATTR, "counter");
  env.document.body.appendChild(el);
  let mounts = 0;
  const island = defineIsland(
    (target) => {
      mounts += 1;
      target.textContent = "mounted";
      return () => {};
    },
    "counter",
  );
  // Scoping the scan to the element that carries the marker must still mount
  // it: querySelectorAll never includes the element it is called on, so the
  // root has to be matched explicitly.
  const result = mountIslands(el, { islands: [island] });
  assert.equal(mounts, 1);
  assert.equal(el.textContent, "mounted");
  assert.deepEqual([...result.mounted], [el]);
  assert.ok(isIslandMounted(el));
  // Re-scanning the root does not double-mount it.
  mountIslands(el, { islands: [island] });
  assert.equal(mounts, 1);
  result.dispose();
  assert.ok(!isIslandMounted(el));
});

test("islands: mounting a root marker matches a whole-document scan (#135)", () => {
  const env = setup();
  const el = env.document.createElement("div");
  el.setAttribute(ISLAND_ATTR, "parity");
  const child = env.document.createElement("span");
  child.setAttribute(ISLAND_ATTR, "parity-child");
  el.appendChild(child);
  env.document.body.appendChild(el);
  const outer = defineIsland(
    (target) => {
      // Record on the element without replacing children, so the nested
      // marker survives its parent's mount.
      target.setAttribute("data-mounted", "outer");
      return () => {};
    },
    "parity",
  );
  const inner = defineIsland(
    (target) => {
      target.textContent = "inner-mounted";
      return () => {};
    },
    "parity-child",
  );
  // mountIslands(el) must behave exactly like mountIslands() when el is a
  // marker: same elements, same document order. Islands are tracked
  // globally, so dispose between the two scans to compare what each mounts.
  const whole = mountIslands(env.document, { islands: [outer, inner] });
  const wholeMounted = [...whole.mounted];
  assert.deepEqual(wholeMounted, [el, child]);
  whole.dispose();
  const scoped = mountIslands(el, { islands: [outer, inner] });
  assert.deepEqual([...scoped.mounted], wholeMounted);
  assert.deepEqual([...scoped.mounted], [el, child]);
  assert.equal(el.getAttribute("data-mounted"), "outer");
  assert.equal(child.textContent, "inner-mounted");
  scoped.dispose();
});

test("islands: re-scan is idempotent — no double-mount", () => {
  const env = setup();
  const marker = env.document.createElement("div");
  marker.setAttribute(ISLAND_ATTR, "solo");
  env.host.appendChild(marker);
  let mounts = 0;
  const island = defineIsland(
    (el) => {
      mounts += 1;
      el.textContent = String(mounts);
      return () => {};
    },
    "solo",
  );
  mountIslands(env.document, { islands: [island] });
  const second = mountIslands(env.document, { islands: [island] });
  assert.equal(mounts, 1);
  assert.deepEqual([...second.mounted], []);
  assert.equal(marker.textContent, "1");
});

test("islands: dispose tears down the island and untracks it for re-mount", () => {
  const env = setup();
  const marker = env.document.createElement("div");
  marker.setAttribute(ISLAND_ATTR, "teardown");
  env.host.appendChild(marker);
  const count = signal(0);
  let mounts = 0;
  let teardowns = 0;
  const island = defineIsland(
    (el) => {
      mounts += 1;
      // An effect created inside the island mount lives in the island's scope.
      effect(() => {
        el.textContent = `#${count()}`;
      });
      return () => {
        teardowns += 1;
      };
    },
    "teardown",
  );
  const first = mountIslands(env.document, { islands: [island] });
  assert.equal(marker.textContent, "#0");
  first.dispose();
  assert.equal(teardowns, 1);
  assert.ok(!isIslandMounted(marker));
  // The island's effects are dead: signal changes no longer reach the DOM.
  batch(() => count.set(7));
  assert.equal(marker.textContent, "#0");
  // Disposed elements are untracked, so a fresh scan mounts them again.
  const second = mountIslands(env.document, { islands: [island] });
  assert.equal(mounts, 2);
  assert.equal(marker.textContent, "#7");
  second.dispose();
  assert.equal(teardowns, 2);
});

test("islands: unmountIsland disposes a single element", () => {
  const env = setup();
  const marker = env.document.createElement("div");
  marker.setAttribute(ISLAND_ATTR, "single");
  env.host.appendChild(marker);
  let teardowns = 0;
  const island = defineIsland(
    () => () => {
      teardowns += 1;
    },
    "single",
  );
  mountIslands(env.document, { islands: [island] });
  assert.equal(unmountIsland(marker), true);
  assert.equal(teardowns, 1);
  assert.equal(unmountIsland(marker), false);
});

test("islands: nested markers mount in document order, parent first", () => {
  const env = setup();
  const outer = env.document.createElement("section");
  outer.setAttribute(ISLAND_ATTR, "outer");
  const inner = env.document.createElement("span");
  inner.setAttribute(ISLAND_ATTR, "inner");
  outer.appendChild(inner);
  env.host.appendChild(outer);
  const order: string[] = [];
  const outerIsland = defineIsland(
    (el) => {
      order.push("outer");
      (el as HTMLElement).dataset.outer = "yes";
      return () => {};
    },
    "outer",
  );
  const innerIsland = defineIsland(
    (el) => {
      order.push("inner");
      el.textContent = "inner-ready";
      return () => {};
    },
    "inner",
  );
  const result = mountIslands(env.document, { islands: [outerIsland, innerIsland] });
  assert.deepEqual(order, ["outer", "inner"]);
  assert.equal(inner.textContent, "inner-ready");
  result.dispose();
});

test("islands: markers an island renders itself are mounted too", () => {
  const env = setup();
  const marker = env.document.createElement("div");
  marker.setAttribute(ISLAND_ATTR, "dynamic-outer");
  env.host.appendChild(marker);
  let innerMounts = 0;
  const outerIsland = defineIsland(
    (el) => {
      const slot = env.document.createElement("div");
      slot.setAttribute(ISLAND_ATTR, "dynamic-inner");
      el.appendChild(slot);
      return () => {};
    },
    "dynamic-outer",
  );
  const innerIsland = defineIsland(
    (el) => {
      innerMounts += 1;
      el.textContent = "dynamic-inner-ready";
      return () => {};
    },
    "dynamic-inner",
  );
  const result = mountIslands(env.document, { islands: [outerIsland, innerIsland] });
  assert.equal(innerMounts, 1);
  assert.equal(result.mounted.length, 2);
  // Re-scans do not double-mount the dynamically discovered island either.
  mountIslands(env.document, { islands: [outerIsland, innerIsland] });
  assert.equal(innerMounts, 1);
  result.dispose();
});

test("islands: unknown marker id throws; ambiguous valueless marker throws", () => {
  const env = setup();
  const bad = env.document.createElement("div");
  bad.setAttribute(ISLAND_ATTR, "nowhere");
  env.host.appendChild(bad);
  const island = defineIsland(() => () => {}, islandName("one"));
  assert.throws(() => mountIslands(env.document, { islands: [island] }), /no island with that id/);
  bad.setAttribute(ISLAND_ATTR, "");
  assert.throws(
    () =>
      mountIslands(env.document, {
        islands: [island, defineIsland(() => () => {}, islandName("two"))],
      }),
    /has no id/,
  );
});

test("islands: a valueless marker resolves to the sole candidate island", () => {
  const env = setup();
  const marker = env.document.createElement("div");
  marker.setAttribute(ISLAND_ATTR, "");
  env.host.appendChild(marker);
  let mounts = 0;
  const island = defineIsland(
    (el) => {
      mounts += 1;
      el.textContent = "sole";
      return () => {};
    },
    islandName("sole"),
  );
  const result = mountIslands(env.document, { islands: [island] });
  assert.equal(mounts, 1);
  assert.equal(marker.textContent, "sole");
  result.dispose();
});

test("islands: custom attribute and selector options", () => {
  const env = setup();
  const byAttr = env.document.createElement("div");
  byAttr.setAttribute("data-widget", "w");
  const bySelector = env.document.createElement("p");
  bySelector.className = "widget-slot";
  bySelector.setAttribute(ISLAND_ATTR, "w");
  env.host.append(byAttr, bySelector);
  let mounts = 0;
  const island = defineIsland(
    () => {
      mounts += 1;
      return () => {};
    },
    "w",
  );
  const byAttribute = mountIslands(env.document, {
    attribute: "data-widget",
    islands: [island],
  });
  assert.equal(mounts, 1, "only the data-widget marker matched");
  byAttribute.dispose();
  const byClass = mountIslands(env.document, { selector: ".widget-slot", islands: [island] });
  assert.equal(mounts, 2, "the .widget-slot marker matched the selector");
  byClass.dispose();
});

test("islands: the default registry is used when options.islands is absent", () => {
  const env = setup();
  const name = islandName("registry");
  let mounts = 0;
  defineIsland(
    (el) => {
      mounts += 1;
      el.textContent = "registered";
      return () => {};
    },
    name,
  );
  const marker = env.document.createElement("div");
  marker.setAttribute(ISLAND_ATTR, name);
  env.host.appendChild(marker);
  const result = mountIslands(env.document);
  assert.equal(mounts, 1);
  assert.equal(marker.textContent, "registered");
  result.dispose();
});

// --- adapter ---

test("adapter: an ordito html view renders through the adapter", () => {
  const env = setup();
  const greeting = adapt<{ text: string }>((el, props) => {
    const dispose = mount(html`<p>${props.text}</p>`, el);
    return dispose;
  });
  const result = html`<section class="view">${greeting({ text: "hello" })}</section>`;
  mount(result, env.host);
  const section = env.host.querySelector("section");
  assert.ok(section !== null);
  assert.equal(section.textContent, "hello");
  const rendered = section.querySelector("p");
  assert.ok(rendered !== null);
});

test("adapter: prop updates re-render in place via the update path", () => {
  const env = setup();
  const props = signal({ label: "a", count: 1 });
  let mounts = 0;
  let updates = 0;
  let lastChanged: readonly string[] = [];
  const widget = adapt<{ label: string; count: number }>({
    mount: (el, p) => {
      mounts += 1;
      el.textContent = p.label;
      return () => {};
    },
    update: (el, p, changed) => {
      updates += 1;
      lastChanged = changed;
      el.textContent = `${p.label}:${p.count}`;
    },
  });
  const result = html`<div>${widget(props)}</div>`;
  mount(result, env.host);
  const hostEl = env.host.firstElementChild;
  assert.ok(hostEl !== null);
  assert.equal(hostEl.textContent, "a");
  batch(() => props.set({ label: "b", count: 2 }));
  assert.equal(mounts, 1, "update-in-place never remounts");
  assert.equal(updates, 1);
  assert.deepEqual([...lastChanged].sort(), ["count", "label"]);
  assert.equal(hostEl.textContent, "b:2");
  // Shallow-equal props are a no-op.
  batch(() => props.set({ label: "b", count: 2 }));
  assert.equal(updates, 1);
});

test("adapter: a mount-only external falls back to remount on change", () => {
  const env = setup();
  const props = signal({ n: 1 });
  let mounts = 0;
  let teardowns = 0;
  const widget = adapt<{ n: number }>((el, p) => {
    mounts += 1;
    el.textContent = String(p.n);
    return () => {
      teardowns += 1;
    };
  });
  const result = html`<div>${widget(props)}</div>`;
  mount(result, env.host);
  const hostEl = env.host.firstElementChild;
  assert.ok(hostEl !== null);
  batch(() => props.set({ n: 2 }));
  assert.equal(mounts, 2);
  assert.equal(teardowns, 1);
  assert.equal(hostEl.textContent, "2");
  assert.equal(hostEl.childNodes.length, 1, "remount cleared the previous render");
});

test("adapter: remount option recreates even when an update path exists", () => {
  const env = setup();
  const props = signal({ n: 1 });
  let mounts = 0;
  let updates = 0;
  let teardowns = 0;
  const widget = adapt<{ n: number }>(
    {
      mount: (el, p) => {
        mounts += 1;
        el.textContent = String(p.n);
        return () => {
          teardowns += 1;
        };
      },
      update: (el, p) => {
        updates += 1;
        el.textContent = String(p.n);
      },
    },
    { remount: true },
  );
  const result = html`<div>${widget(props)}</div>`;
  mount(result, env.host);
  batch(() => props.set({ n: 2 }));
  assert.equal(mounts, 2);
  assert.equal(updates, 0);
  assert.equal(teardowns, 1);
});

test("adapter: plain props render once with no watcher", () => {
  const env = setup();
  let mounts = 0;
  const widget = adapt<{ text: string }>((el, p) => {
    mounts += 1;
    el.textContent = p.text;
    return () => {};
  });
  const result = html`<div>${widget({ text: "static" })}</div>`;
  mount(result, env.host);
  assert.equal(mounts, 1);
  assert.equal(env.host.textContent, "static");
});

test("adapter: owning-scope disposal cascades through the external teardown", () => {
  const env = setup();
  const props = signal({ n: 1 });
  let teardowns = 0;
  let updates = 0;
  const widget = adapt<{ n: number }>({
    mount: () => () => {
      teardowns += 1;
    },
    update: () => {
      updates += 1;
    },
  });
  const scope = effectScope();
  const result = scope.run(() => html`<div>${widget(props)}</div>`);
  assert.ok(result !== undefined);
  mount(result, env.host);
  batch(() => props.set({ n: 2 }));
  assert.equal(updates, 1);
  // Disposing the OWNING scope tears the adapter component down...
  scope.dispose();
  assert.equal(teardowns, 1);
  // ...and the prop watcher is dead: later changes do nothing.
  batch(() => props.set({ n: 3 }));
  assert.equal(updates, 1);
});

test("adapter: template disposal tears the external component down", () => {
  const env = setup();
  const props = signal({ n: 1 });
  let teardowns = 0;
  const widget = adapt<{ n: number }>(() => () => {
    teardowns += 1;
  });
  const result = html`<div>${widget(props)}</div>`;
  mount(result, env.host);
  result.dispose();
  assert.equal(teardowns, 1);
});

test("adapter: hostTag option chooses the host element", () => {
  const env = setup();
  const widget = adapt<{ text: string }>((el) => {
    el.textContent = "x";
    return () => {};
  }, { hostTag: "span" });
  const result = html`<div>${widget({ text: "" })}</div>`;
  mount(result, env.host);
  const hostEl = env.host.querySelector("span");
  assert.ok(hostEl !== null);
  assert.equal(hostEl.tagName, "SPAN");
});

// --- composition: an island containing an adapter component ---

test("interop: an island containing an adapter component composes and tears down cleanly", () => {
  const env = setup();
  const props = signal({ title: "t" });
  let mounts = 0;
  let updates = 0;
  let teardowns = 0;
  const external = adapt<{ title: string }>({
    mount: (el, p) => {
      mounts += 1;
      el.textContent = p.title;
      return () => {
        teardowns += 1;
      };
    },
    update: (el, p) => {
      updates += 1;
      el.textContent = p.title;
    },
  });
  const counter = signal(0);
  const island = defineIsland((el) => {
    // The island mounts an ordito view whose slot IS the adapted component.
    const view = html`<div class="island-body">${external(props)}<span>${counter}</span></div>`;
    return mount(view, el);
  }, islandName("composed"));
  const marker = env.document.createElement("div");
  marker.setAttribute(ISLAND_ATTR, island.id);
  env.host.appendChild(marker);

  const scan = mountIslands(env.document, { islands: [island] });
  assert.equal(mounts, 1);
  assert.equal(marker.textContent, "t0");
  // Reactive islands keep working: both the ordito binding and the adapter.
  batch(() => counter.set(5));
  assert.equal(marker.textContent, "t5");
  batch(() => props.set({ title: "t2" }));
  assert.equal(updates, 1);
  assert.equal(marker.textContent, "t25");
  // Re-scan does not double-mount.
  mountIslands(env.document, { islands: [island] });
  assert.equal(mounts, 1);
  // One dispose tears both sides down: effect counters prove no leaks.
  scan.dispose();
  assert.equal(teardowns, 1);
  batch(() => counter.set(9));
  batch(() => props.set({ title: "t3" }));
  assert.equal(marker.textContent, "t25", "both effects are dead after disposal");
  assert.equal(updates, 1);
});