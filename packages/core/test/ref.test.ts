/**
 * ref.test.ts: the `ref` binding directive on `html` templates (and the
 * compile factory): the callback receives the element when the template is
 * instantiated, fires exactly once per element per instantiation (per
 * appearance in keyed lists), and cleans up exactly once on disposal —
 * either the callback with `null`, or the cleanup function it returned.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { signal } from "../src/kernel/signal.ts";
import { batch } from "../src/kernel/scheduler.ts";
import { html } from "../src/dom/template.ts";
import { mount } from "../src/dom/mount.ts";
import { keyed } from "../src/dom/keyed.ts";
import { compile } from "../src/compiler/compile.ts";

const { JSDOM } = createRequire(import.meta.url)("jsdom") as {
  JSDOM: new (markup?: string) => {
    window: Window & { DOMParser: typeof DOMParser; Event: typeof Event };
  };
};

/** The interpolation sentinel the compile factory takes in markup. */
const S = "\uE000";

interface Env {
  host: Element;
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
    fire: (el, type) => {
      el.dispatchEvent(new window.Event(type, { bubbles: true }));
    },
  };
}

test("ref fires with the element when the template renders — nested elements included", () => {
  const env = setup();
  const seen: Element[] = [];
  const result = html`<div ref=${(el: Element) => seen.push(el)}><span ref=${(el: Element) => seen.push(el)}></span></div>`;
  mount(result, env.host);

  assert.equal(seen.length, 2);
  // Outer fires before the inner one (document order of slot application).
  assert.equal(seen[0]?.tagName, "DIV");
  assert.equal(seen[1]?.tagName, "SPAN");
  // The refs are the mounted nodes themselves — the callback shape solves
  // the "element inside the template" case without querySelector.
  assert.equal(seen[0], env.host.firstElementChild);
  assert.equal(seen[1], env.host.querySelector("span"));
  // The ref attribute is a directive, not markup: it never reaches the DOM.
  assert.ok(!env.host.innerHTML.includes("ref"));
});

test("disposal calls the callback with null exactly once; dispose is idempotent", () => {
  const env = setup();
  const events: string[] = [];
  const result = html`<i ref=${(el: Element | null) => events.push(el === null ? "null" : "set")}></i>`;
  mount(result, env.host);
  result.dispose();
  result.dispose();
  assert.deepEqual(events, ["set", "null"]);
});

test("a cleanup function returned by the callback runs at disposal instead of the null call", () => {
  const env = setup();
  let cleanups = 0;
  let sets = 0;
  const result = html`<b ref=${() => { sets += 1; return () => { cleanups += 1; }; }}></b>`;
  mount(result, env.host);
  result.dispose();
  result.dispose();
  assert.equal(sets, 1);
  assert.equal(cleanups, 1);
});

test("disposal cascades: a parent template disposes nested refs' callbacks", () => {
  const env = setup();
  const events: string[] = [];
  const inner = html`<em ref=${(el: Element | null) => events.push(el === null ? "inner:null" : "inner:set")}></em>`;
  const outer = html`<section><div ref=${(el: Element | null) => events.push(el === null ? "outer:null" : "outer:set")}>${inner}</div></section>`;
  mount(outer, env.host);
  // The inner template is built before it is nested into outer, so its ref
  // fires first; disposal cascades parent-first (inner is disposed as part
  // of outer's owned templates, then outer's own ref cleans up).
  assert.deepEqual(events, ["inner:set", "outer:set"]);
  outer.dispose();
  assert.deepEqual(events, ["inner:set", "outer:set", "inner:null", "outer:null"]);
});

test("keyed lists: refs fire per appearance and clean up exactly once on eviction", () => {
  const env = setup();
  const rows = signal([{ id: "a" }, { id: "b" }]);
  const log: string[] = [];
  const list = keyed(
    rows,
    { key: (row) => row.id },
    (row) =>
      html`<li ref=${(el: Element | null) => {
        log.push(`${row.id}:${el === null ? "detach" : "attach"}`);
        return el === null ? undefined : () => log.push(`${row.id}:detach`);
      }}>${row.id}</li>`,
  );
  mount(list, env.host);
  assert.deepEqual(log, ["a:attach", "b:attach"]);

  // Replace "a" with "c": "c" is a fresh appearance (its ref fires while
  // the new list is resolved), then "a" is evicted (cleanup fires exactly
  // once); "b" keeps its node.
  batch(() => rows.set([{ id: "b" }, { id: "c" }]));
  assert.deepEqual(log, ["a:attach", "b:attach", "c:attach", "a:detach"]);

  // A pure reorder keeps surviving nodes: no ref re-fires.
  batch(() => rows.set([{ id: "c" }, { id: "b" }]));
  assert.deepEqual(log, ["a:attach", "b:attach", "c:attach", "a:detach"]);

  // Empty the list: every surviving item's cleanup fires exactly once.
  batch(() => rows.set([]));
  assert.deepEqual(log, [
    "a:attach",
    "b:attach",
    "c:attach",
    "a:detach",
    "b:detach",
    "c:detach",
  ]);

  // "a" reappears: the ref fires again (a new template, a new element).
  batch(() => rows.set([{ id: "a" }]));
  assert.equal(log.filter((entry) => entry === "a:attach").length, 2);

  // Disposing the keyed result itself disposes surviving items.
  list.dispose();
  assert.deepEqual(log.slice(-1), ["a:detach"]);
  assert.equal(log.filter((entry) => entry.endsWith(":detach")).length, 4);
});

test("ref wires a listener on an internally rendered element (the scroll-viewport shape)", () => {
  const env = setup();
  let scrolls = 0;
  const result = html`<div
    class="table-scroll"
    ref=${(el: Element) => {
      el.addEventListener("scroll", () => {
        scrolls += 1;
      });
      return () => el.removeEventListener("scroll", () => {});
    }}
  ></div>`;
  mount(result, env.host);
  const scroller = env.host.querySelector(".table-scroll");
  assert.ok(scroller !== null);
  env.fire(scroller, "scroll");
  assert.equal(scrolls, 1);
});

test("compile() factories support ref with the same contract", () => {
  const env = setup();
  const events: string[] = [];
  const factory = compile(
    `<div ref="${S}0${S}"><span ref="${S}1${S}"></span></div>`,
  );
  const result = factory([
    (el: Element | null) => events.push(el === null ? "div:null" : "div:set"),
    (el: Element | null) => events.push(el === null ? "span:null" : "span:set"),
  ]);
  mount(result, env.host);
  assert.deepEqual(events, ["div:set", "span:set"]);
  result.dispose();
  assert.deepEqual(events, ["div:set", "span:set", "div:null", "span:null"]);
});

test("a non-function ref value throws (signal, list, plain value)", () => {
  const env = setup();
  const sig = signal("x");
  assert.throws(() => html`<div ref=${sig}>x</div>`, /ref attribute requires a plain callback/);
  assert.throws(() => html`<div ref=${42}>x</div>`, /ref attribute requires a plain callback/);
  assert.throws(() => html`<div ref=${["a"]}>x</div>`, /ref attribute requires a plain callback/);
  assert.ok(env.host.childNodes.length === 0);
});

test("a template that throws after a ref fired still cleans the ref up", () => {
  const env = setup();
  const events: string[] = [];
  assert.throws(() => {
    // Attribute slots apply in document order: <div>'s ref fires first,
    // then <i>'s invalid ref value throws while the template renders.
    return html`<div ref=${(el: Element | null) => events.push(el === null ? "null" : "set")}><i ref=${42}></i></div>`;
  }, /ref attribute requires a plain callback/);
  // The failed template's scope was disposed; the ref it already fired is
  // cleaned up — no leaked callback.
  assert.deepEqual(events, ["set", "null"]);
  assert.ok(env.host.childNodes.length === 0);
});