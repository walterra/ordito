/**
 * compile() rendering tests on jsdom: the factory output must be
 * structurally and behaviorally identical to the `html` runtime for the same
 * markup and values, and dispose must cascade.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { signal } from "../src/kernel/signal.ts";
import { batch } from "../src/kernel/scheduler.ts";
import { html, type TemplateResult } from "../src/dom/template.ts";
import { mount } from "../src/dom/mount.ts";
import { compile } from "../src/compiler/compile.ts";

const { JSDOM } = createRequire(import.meta.url)("jsdom") as {
  JSDOM: new (markup?: string) => {
    window: Window & { DOMParser: typeof DOMParser; Event: typeof Event };
  };
};

const S = "\uE000";

interface Env {
  host: Element;
  document: Document;
  fire(el: Element, type: string): void;
}

function setup(): Env {
  const dom = new JSDOM("<!doctype html><html><body></body></html>");
  const { window } = dom;
  globalThis.document = window.document;
  globalThis.DOMParser = window.DOMParser;
  const host = window.document.createElement("div");
  window.document.body.appendChild(host);
  return {
    host,
    document: window.document,
    fire: (el, type) => {
      el.dispatchEvent(new window.Event(type, { bubbles: true }));
    },
  };
}

test("compile() output matches html: structure and reactive updates", () => {
  const env = setup();
  const cls = signal("");
  const name = signal("world");

  const viaCompile = compile(
    `<div class="${S}0${S}">hello ${S}1${S}!</div>`,
  )([cls, name]);
  const viaHtml = html`<div class="${cls}">hello ${name}!</div>`;

  const hostA = env.host;
  const hostB = env.document.createElement("div");
  env.host.after(hostB);
  mount(viaCompile, hostA);
  mount(viaHtml, hostB);

  assert.equal(hostA.innerHTML, hostB.innerHTML);
  assert.equal(hostA.innerHTML, `<div>hello world!</div>`);

  batch(() => {
    cls.set("btn");
    name.set("filament");
  });
  assert.equal(hostA.innerHTML, hostB.innerHTML);
  assert.equal(hostA.innerHTML, `<div class="btn">hello filament!</div>`);

  batch(() => {
    cls.set(null as unknown as string);
    name.set("");
  });
  assert.equal(hostA.innerHTML, hostB.innerHTML);
  assert.equal(hostA.innerHTML, `<div>hello !</div>`);
});

test("every factory call returns fresh nodes and fresh bindings", () => {
  const env = setup();
  const factory = compile(`<p>${S}0${S}</p>`);
  const a = factory([signal("a")]);
  const b = factory([signal("b")]);
  assert.notEqual(a.fragment, b.fragment);
  assert.notEqual(a.fragment.firstChild, b.fragment.firstChild);
  mount(a, env.host);
  const other = env.document.createElement("span");
  mount(b, other);
  assert.equal(env.host.textContent, "a");
  assert.equal(other.textContent, "b");
});

test("text binding updates when the signal changes", () => {
  const env = setup();
  const name = signal("world");
  const result = compile(`<p>hello ${S}0${S}!</p>`)([name]);
  mount(result, env.host);
  assert.equal(env.host.textContent, "hello world!");
  batch(() => name.set("filament"));
  assert.equal(env.host.textContent, "hello filament!");
});

test("attribute binding sets and removes on falsy values", () => {
  const env = setup();
  const cls = signal("");
  const result = compile(`<div class="${S}0${S}">x</div>`)([cls]);
  mount(result, env.host);
  const el = env.host.querySelector("div") as Element;
  assert.equal(el.getAttribute("class"), null);
  batch(() => cls.set("btn"));
  assert.equal(el.getAttribute("class"), "btn");
  batch(() => cls.set(null as unknown as string));
  assert.equal(el.getAttribute("class"), null);
});

test("static attribute values are set; undefined/null non-slot attrs are literals", () => {
  const env = setup();
  // "data-static" is a literal attribute (no sentinel): kept verbatim.
  const result = compile(`<div data-static="kept" data-mode='dark'>x</div>`)([]);
  mount(result, env.host);
  const el = env.host.querySelector("div") as Element;
  assert.equal(el.getAttribute("data-static"), "kept");
  assert.equal(el.getAttribute("data-mode"), "dark");
});

test("primitives stringify in text position", () => {
  const env = setup();
  const result = compile(`<p>${S}0${S} ${S}1${S} ${S}2${S} ${S}3${S}</p>`)([
    42, true, 1.5, null,
  ]);
  mount(result, env.host);
  assert.equal(env.host.textContent, "42 true 1.5 null");
});

test("two-way input: signal writes property, input event writes back", () => {
  const env = setup();
  const text = signal("hello");
  const result = compile(`<input value="${S}0${S}" />`)([text]);
  mount(result, env.host);
  const input = env.host.querySelector("input") as HTMLInputElement;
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
  const result = compile(`<button onclick="${S}0${S}">go</button>`)([
    () => (clicks += 1),
  ]);
  mount(result, env.host);
  const button = env.host.querySelector("button") as Element;
  env.fire(button, "click");
  env.fire(button, "click");
  assert.equal(clicks, 2);
  result.dispose();
  env.fire(button, "click");
  assert.equal(clicks, 2);
});

test("nested TemplateResults insert and dispose cascades", () => {
  const env = setup();
  const inner = signal("inner");
  const nested = html`<em>${inner}</em>`;
  const outer = compile(`<p><span>${S}0${S}</span></p>`)([nested]);
  mount(outer, env.host);
  assert.equal(env.host.textContent, "inner");
  batch(() => inner.set("changed"));
  assert.equal(env.host.textContent, "changed");
  // The parent's dispose tears the nested template down with it.
  outer.dispose();
  batch(() => inner.set("stale"));
  assert.equal(env.host.textContent, "changed");
  outer.dispose(); // idempotent
});

test("lists render from a signal and re-render on change", () => {
  const env = setup();
  const items = signal<unknown[]>(["a", "b"]);
  const result = compile(`<ul>${S}0${S}</ul>`)([items]);
  mount(result, env.host);
  assert.equal(env.host.textContent, "ab");
  batch(() => items.set(["x", "y", "z"]));
  assert.equal(env.host.textContent, "xyz");
  // TemplateResult items are adopted into the list.
  batch(() => items.set([html`<li>one</li>`, html`<li>two</li>`]));
  assert.equal(env.host.textContent, "onetwo");
  const ul = env.host.querySelector("ul") as Element;
  const elementChildren = () =>
    [...ul.childNodes].filter((n) => n.nodeType === 1).length;
  assert.equal(elementChildren(), 2);
  batch(() => items.set([]));
  assert.equal(env.host.textContent, "");
  assert.equal(elementChildren(), 0);
});

test("plain arrays render once without reactivity", () => {
  const env = setup();
  const result = compile(`<div>${S}0${S}</div>`)([["a", "b"]]);
  mount(result, env.host);
  assert.equal(env.host.textContent, "ab");
});

test("dispose stops text updates and is idempotent", () => {
  const env = setup();
  const count = signal(0);
  const result = compile(`<p>${S}0${S}</p>`)([count]);
  mount(result, env.host);
  assert.equal(env.host.textContent, "0");
  result.dispose();
  result.dispose();
  batch(() => count.set(9));
  assert.equal(env.host.textContent, "0");
});

test("invalid bindings throw at factory-call time", () => {
  setup();
  const fn = compile(`<p>${S}0${S}</p>`);
  assert.throws(
    () => fn([() => "nope"]),
    /event listeners on on\* attributes/,
  );
  const attr = compile(`<div title="${S}0${S}">x</div>`);
  assert.throws(
    () => attr([() => "nope"]),
    /event listeners on on\* attributes \(got "title"\)/,
  );
  const nested = compile(`<div title="${S}0${S}">x</div>`);
  assert.throws(
    () => nested([html`<em>no</em>`]),
    /only supported in text position/,
  );
});

test("malformed markup throws at compile time, before any values", () => {
  setup();
  assert.throws(() => compile(`<div><span></div>`), /mismatched closing tag/);
});