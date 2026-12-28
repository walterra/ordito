import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { signal } from "../src/kernel/signal.ts";
import { batch } from "../src/kernel/scheduler.ts";
import { html } from "../src/dom/template.ts";
import { compile } from "../src/compiler/compile.ts";
import { mount } from "../src/dom/mount.ts";

// jsdom ships no types of its own; require it and type the small surface
// these tests use (same convention as the other jsdom tests: the DOM types
// come from the global DOM declarations).
type TestWindow = Window & {
  Element: typeof Element;
  CSSStyleDeclaration: typeof CSSStyleDeclaration;
  DOMParser: typeof DOMParser;
};

const { JSDOM } = createRequire(import.meta.url)("jsdom") as {
  JSDOM: new (markup?: string) => { window: TestWindow };
};

/**
 * Simulating a strict-CSP host (style-src without 'unsafe-inline'): a real
 * browser silently refuses `setAttribute("style", …)` — no throw, no
 * console noise, the attribute write just doesn't happen.
 *
 * IMPORTANT: jsdom does NOT enforce CSP — it happily applies
 * `setAttribute("style", …)` even under a CSP meta (verified against
 * jsdom 31), so tests that rely on jsdom's own CSP behavior would pass
 * vacuously. Instead we stub `Element.prototype.setAttribute` to refuse
 * `style` writes exactly like a CSP-strict browser would, count the
 * refusals, and assert the framework never needed one: styles must land
 * through CSSOM (`element.style`). The refusal counter is the load-bearing
 * assertion — a regression to `setAttribute` for style fails even if some
 * other code path coincidentally populates the declaration.
 */
interface Refusal {
  /** How many `setAttribute("style", …)` calls were refused since install. */
  refusals(): number;
  /** Every `cssText` write, in order (the CSSOM door styles must take). */
  cssTextWrites(): string[];
  restore(): void;
}

function installStyleRefusal(win: TestWindow): Refusal {
  const proto = win.Element.prototype;
  const original = proto.setAttribute;
  let refused = 0;
  proto.setAttribute = function (this: Element, name: string, value: string): void {
    if (name === "style") {
      refused += 1;
      return; // silent refusal, exactly like a CSP-strict browser
    }
    original.call(this, name, value);
  };
  // Spy the CSSOM door too: without it the static-style test could pass
  // vacuously in jsdom, whose parser applies style attributes regardless
  // of CSP (the parsed attribute would carry the style with no cssText
  // write ever happening).
  const styleProto = win.CSSStyleDeclaration.prototype;
  const cssTextDesc = Object.getOwnPropertyDescriptor(styleProto, "cssText")!;
  const writes: string[] = [];
  Object.defineProperty(styleProto, "cssText", {
    ...cssTextDesc,
    set(this: CSSStyleDeclaration, value: string) {
      writes.push(String(value));
      cssTextDesc.set!.call(this, value);
    },
  });
  return {
    refusals: () => refused,
    cssTextWrites: () => writes,
    restore: () => {
      proto.setAttribute = original;
      Object.defineProperty(styleProto, "cssText", cssTextDesc);
    },
  };
}

function setup(): {
  refusal: Refusal;
  host: Element;
  child(): Element;
} {
  const dom = new JSDOM("<!doctype html><html><body></body></html>");
  const { window } = dom;
  globalThis.document = window.document;
  globalThis.DOMParser = window.DOMParser;
  const refusal = installStyleRefusal(window);
  const host = window.document.createElement("div");
  return {
    refusal,
    host,
    child: () => {
      const node = host.firstChild;
      assert.ok(node !== null, "expected a mounted element");
      return node as Element;
    },
  };
}

// --- `html` runtime: src/dom/template.ts ---

test("static style attribute is hoisted into CSSOM, never set via setAttribute", () => {
  const env = setup();
  try {
    const v = html`<div style="color: red; padding: 8px">hi</div>`;
    mount(v, env.host);
    const el = env.child() as HTMLElement;
    assert.equal(el.style.color, "red");
    assert.equal(el.style.padding, "8px");
    assert.equal(env.refusal.refusals(), 0, "style must not go through setAttribute");
    // The literal must have been MOVED into cssText at skeleton-build time,
    // not merely ride along as a parsed attribute jsdom's parser applies
    // regardless of CSP (a real strict-CSP host drops it there).
    assert.ok(
      env.refusal.cssTextWrites().some((w) => w.includes("color: red")),
      "the literal style must be written through cssText (hoist), got: " +
        JSON.stringify(env.refusal.cssTextWrites()),
    );
  } finally {
    env.refusal.restore();
  }
});

test("reactive style binding writes through CSSOM (initial + update)", () => {
  const env = setup();
  try {
    const color = signal("color: red");
    const v = html`<div style=${color}>hi</div>`;
    mount(v, env.host);
    assert.equal((env.child() as HTMLElement).style.color, "red");
    batch(() => color.set("color: blue; font-weight: bold"));
    assert.equal((env.child() as HTMLElement).style.color, "blue");
    assert.equal((env.child() as HTMLElement).style.fontWeight, "bold");
    assert.equal(env.refusal.refusals(), 0, "style must not go through setAttribute");
  } finally {
    env.refusal.restore();
  }
});

test("null/undefined reactive style clears the declarations", () => {
  const env = setup();
  try {
    const theme = signal<string | null | undefined>("color: red");
    const v = html`<div style=${theme}>hi</div>`;
    mount(v, env.host);
    assert.equal((env.child() as HTMLElement).style.color, "red");
    batch(() => theme.set(null));
    assert.equal((env.child() as HTMLElement).style.color, "");
    batch(() => theme.set("color: green"));
    assert.equal((env.child() as HTMLElement).style.color, "green");
    batch(() => theme.set(undefined));
    assert.equal((env.child() as HTMLElement).style.color, "");
    assert.equal(env.refusal.refusals(), 0);
  } finally {
    env.refusal.restore();
  }
});

test("static null/undefined style clears instead of removing the attribute", () => {
  const env = setup();
  try {
    const a = html`<div style=${null}>a</div>`;
    mount(a, env.host);
    assert.equal((env.child() as HTMLElement).style.cssText, "");
    const b = html`<div style=${undefined}>b</div>`;
    mount(b, env.host);
    assert.equal((env.child() as HTMLElement).style.cssText, "");
    assert.equal(env.refusal.refusals(), 0);
  } finally {
    env.refusal.restore();
  }
});

test("non-style attribute slots still use setAttribute normally", () => {
  const env = setup();
  try {
    const cls = signal("a");
    const v = html`<div class=${cls} id="x">hi</div>`;
    mount(v, env.host);
    assert.equal(env.child().getAttribute("class"), "a");
    assert.equal(env.child().getAttribute("id"), "x");
    batch(() => cls.set("b"));
    assert.equal(env.child().getAttribute("class"), "b");
    assert.equal(env.refusal.refusals(), 0, "class writes are not style writes");
  } finally {
    env.refusal.restore();
  }
});

// --- compile factories: src/compiler/compile.ts ---

test("compile: static style attribute lands in CSSOM, never setAttribute", () => {
  const env = setup();
  try {
    const factory = compile('<div style="color: red; padding: 8px">hi</div>');
    const v = factory([]);
    mount(v, env.host);
    const el = env.child() as HTMLElement;
    assert.equal(el.style.color, "red");
    assert.equal(el.style.padding, "8px");
    assert.equal(env.refusal.refusals(), 0, "style must not go through setAttribute");
    assert.ok(
      env.refusal.cssTextWrites().some((w) => w.includes("color: red")),
      "the literal style must be written through cssText, got: " +
        JSON.stringify(env.refusal.cssTextWrites()),
    );
  } finally {
    env.refusal.restore();
  }
});

test("compile: reactive style binding writes through CSSOM (initial + update + clear)", () => {
  const env = setup();
  try {
    const S = "\uE000"; // the interpolation sentinel, as compile-dom.test.ts uses
    const color = signal<string | null>("color: red");
    const factory = compile(`<div style="${S}0${S}">hi</div>`);
    const v = factory([color]);
    mount(v, env.host);
    assert.equal((env.child() as HTMLElement).style.color, "red");
    batch(() => color.set("color: blue"));
    assert.equal((env.child() as HTMLElement).style.color, "blue");
    batch(() => color.set(null));
    assert.equal((env.child() as HTMLElement).style.color, "");
    assert.equal(env.refusal.refusals(), 0, "style must not go through setAttribute");
  } finally {
    env.refusal.restore();
  }
});