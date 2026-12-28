import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { signal, computed } from "../src/kernel/signal.ts";
import { batch } from "../src/kernel/scheduler.ts";
import { html, type TemplateResult } from "../src/dom/template.ts";
import { component, mount } from "../src/dom/mount.ts";

// jsdom ships no types of its own; require it and type the small surface
// these tests use. The DOM types come from TypeScript's default DOM lib.
const { JSDOM } = createRequire(import.meta.url)("jsdom") as {
  JSDOM: new (markup?: string) => {
    window: Window & {
      DOMParser: typeof DOMParser;
      Event: typeof Event;
    };
  };
};

interface Env {
  document: Document;
  /** A container element to mount into. */
  host: Element;
  /** Dispatch a bubbling event on an element, as a user interaction would. */
  fire(el: Element, type: string): void;
  /** The single mounted child of the host, if the template rendered one. */
  child(): Element;
}

function setup(): Env {
  const dom = new JSDOM("<!doctype html><html><body></body></html>");
  const { window } = dom;
  globalThis.document = window.document;
  globalThis.DOMParser = window.DOMParser;
  const host = window.document.createElement("div");
  return {
    document: window.document,
    host,
    fire: (el, type) => {
      el.dispatchEvent(new window.Event(type, { bubbles: true }));
    },
    child: () => {
      const node = host.firstChild;
      assert.ok(node !== null, "expected a mounted element");
      return node as Element;
    },
  };
}

test("text binding updates when the signal changes", () => {
  const env = setup();
  const name = signal("world");
  const result = html`<p>hello ${name}!</p>`;
  mount(result, env.host);
  assert.equal(env.host.textContent, "hello world!");
  batch(() => name.set("ordito"));
  assert.equal(env.host.textContent, "hello ordito!");
});

test("table-only roots (tr/td/tbody) parse into their intended nodes", () => {
  const env = setup();
  const id = signal(1);
  const cls = signal("");
  const row = html`<tr class=${cls}><td class="col-md-1">${id}</td><td><a>x</a></td></tr>`;
  const host = env.document.createElement("tbody");
  env.host.appendChild(host);
  mount(row, host);
  assert.equal(host.children.length, 1);
  const tr = host.firstElementChild as HTMLElement;
  assert.equal(tr.tagName, "TR");
  assert.equal(tr.children.length, 2);
  assert.equal(tr.children[0]?.textContent, "1");
  batch(() => id.set(2));
  assert.equal(tr.children[0]?.textContent, "2");

  const cells = html`<td>${1}</td><td>${2}</td>`;
  const host2 = env.document.createElement("tbody");
  env.host.appendChild(host2);
  mount(cells, host2);
  assert.equal(host2.querySelectorAll("td").length, 2);

  const body = html`<tbody><tr><td>y</td></tr></tbody>`;
  const host3 = env.document.createElement("table");
  env.host.appendChild(host3);
  mount(body, host3);
  assert.equal(host3.firstElementChild?.tagName, "TBODY");
});

test("attribute binding sets and removes on falsy values", () => {
  const env = setup();
  const cls = signal("");
  const result = html`<div class="${cls}">x</div>`;
  mount(result, env.host);
  const el = env.child();
  assert.equal(el.getAttribute("class"), null);
  batch(() => cls.set("btn"));
  assert.equal(el.getAttribute("class"), "btn");
  batch(() => cls.set(null as unknown as string));
  assert.equal(el.getAttribute("class"), null);
});

test("undefined and null attribute values remove the attribute", () => {
  const env = setup();
  const result = html`<div data-a=${undefined} data-b=${null}>x</div>`;
  mount(result, env.host);
  const el = env.child();
  assert.equal(el.getAttribute("data-a"), null);
  assert.equal(el.getAttribute("data-b"), null);
});

test("primitives stringify in text position", () => {
  const env = setup();
  const result = html`<p>${42} ${true} ${1.5} ${null}</p>`;
  mount(result, env.host);
  assert.equal(env.host.textContent, "42 true 1.5 null");
});

test("two-way input: signal writes property, input event writes back", () => {
  const env = setup();
  const text = signal("hello");
  const result = html`<input value="${text}" />`;
  mount(result, env.host);
  const input = env.child() as HTMLInputElement;
  assert.equal(input.value, "hello");
  batch(() => text.set("updated"));
  assert.equal(input.value, "updated");
  input.value = "typed by user";
  env.fire(input, "input");
  assert.equal(text.peek(), "typed by user");
  assert.equal(input.value, "typed by user");
});

test("event listener fires and is removed after dispose", () => {
  const env = setup();
  let clicks = 0;
  const result = html`<button onclick=${() => (clicks += 1)}>go</button>`;
  mount(result, env.host);
  const button = env.child();
  env.fire(button, "click");
  env.fire(button, "click");
  assert.equal(clicks, 2);
  result.dispose();
  env.fire(button, "click");
  assert.equal(clicks, 2);
});

test("nested templates render and update independently", () => {
  const env = setup();
  const inner = signal("inner");
  const nested = html`<em>${inner}</em>`;
  const outer = html`<p>${nested}</p>`;
  mount(outer, env.host);
  assert.equal(env.host.textContent, "inner");
  batch(() => inner.set("changed"));
  assert.equal(env.host.textContent, "changed");
  nested.dispose();
  batch(() => inner.set("stale"));
  assert.equal(env.host.textContent, "changed");
  outer.dispose();
});

test("list re-renders when the array signal changes", () => {
  const env = setup();
  const items = signal<unknown[]>(["a", "b"]);
  const result = html`<ul>${items}</ul>`;
  mount(result, env.host);
  assert.equal(env.host.textContent, "ab");
  batch(() => items.set(["x", "y", "z"]));
  assert.equal(env.host.textContent, "xyz");
  // TemplateResult items are adopted into the list.
  batch(() => items.set([html`<li>one</li>`, html`<li>two</li>`]));
  assert.equal(env.host.textContent, "onetwo");
  // Re-render replaces all nodes (no keyed diffing): the old <li>s are gone.
  const ul = env.child();
  const elementChildren = () =>
    [...ul.childNodes].filter((n) => n.nodeType === 1).length;
  assert.equal(elementChildren(), 2);
  batch(() => items.set([]));
  assert.equal(env.host.textContent, "");
  assert.equal(elementChildren(), 0);
});

test("plain arrays render once without reactivity", () => {
  const env = setup();
  const result = html`<div>${["a", "b"]}</div>`;
  mount(result, env.host);
  assert.equal(env.host.textContent, "ab");
});

test("dispose stops text updates and is idempotent", () => {
  const env = setup();
  const count = signal(0);
  const result = html`<p>${count}</p>`;
  mount(result, env.host);
  assert.equal(env.host.textContent, "0");
  result.dispose();
  result.dispose(); // idempotent
  batch(() => count.set(9));
  assert.equal(env.host.textContent, "0");
});

test("plain function in text position throws", () => {
  setup();
  assert.throws(
    () => html`<p>${() => "nope"}</p>`,
    /event listeners on on\* attributes/,
  );
});

test("every invocation returns distinct DOM nodes", () => {
  const env = setup();
  // Reuse one template literal's strings array to exercise the skeleton cache.
  const strings = ["<p>", "</p>"] as unknown as TemplateStringsArray;
  const a: TemplateResult = html(strings, signal("a"));
  const b: TemplateResult = html(strings, signal("b"));
  assert.notEqual(a.fragment, b.fragment);
  assert.notEqual(a.fragment.firstChild, b.fragment.firstChild);
  const other = env.document.createElement("span");
  mount(a, env.host);
  mount(b, other);
  assert.equal(env.host.textContent, "a");
  assert.equal(other.textContent, "b");
});

test("component() is an identity wrapper and composes with mount", () => {
  const env = setup();
  const count = signal(0);
  const Counter = component(() => html`<output>${count}</output>`);
  const result = Counter();
  const dispose = mount(result, env.host);
  assert.equal(env.host.textContent, "0");
  batch(() => count.set(3));
  assert.equal(env.host.textContent, "3");
  dispose();
  batch(() => count.set(4));
  assert.equal(env.host.textContent, "3");
});
// --- lifecycle ownership (integration review) ---

test("disposal cascades: parent template disposes nested templates", () => {
  const { document, host } = setup();
  const inner = signal("a");
  const nested = html`<p>${inner}</p>`;
  const parent = html`<div>${nested}</div>`;
  mount(parent, host);
  assert.equal(host.querySelector("p")?.textContent, "a");
  parent.dispose();
  inner.set("b");
  // the nested binding was torn down with the parent: no update, no error
  return new Promise((resolve) =>
    queueMicrotask(() => {
      assert.equal(host.querySelector("p")?.textContent, "a");
      resolve();
    }),
  );
});

test("list re-render disposes replaced TemplateResult items", async () => {
  const { document, host } = setup();
  const data = signal([{ id: "1", label: "a" }]);
  let disposed = 0;
  const rows = computed(() =>
    data().map((row) => {
      const inner = html`<li>${row.label}</li>`;
      const originalDispose = inner.dispose;
      return {
        fragment: inner.fragment,
        dispose: (): void => {
          disposed += 1;
          originalDispose();
        },
      };
    }),
  );
  const view = html`<ul>${rows}</ul>`;
  mount(view, host);
  assert.equal(host.querySelectorAll("li").length, 1);
  data.set([{ id: "1", label: "a" }, { id: "2", label: "b" }]);
  await new Promise<void>((resolve) => queueMicrotask(() => resolve()));
  assert.equal(host.querySelectorAll("li").length, 2);
  assert.ok(disposed >= 1, "the replaced item's template was disposed");
  view.dispose();
  assert.ok(disposed >= 2, "the current item's template is disposed with the view");
});
