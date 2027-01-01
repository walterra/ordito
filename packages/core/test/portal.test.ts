import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { effect } from "../src/kernel/effect.ts";
import { signal } from "../src/kernel/signal.ts";
import { batch } from "../src/kernel/scheduler.ts";
import { effectScope, type Scope } from "../src/kernel/scope.ts";
import { html } from "../src/dom/template.ts";
import { mount } from "../src/dom/mount.ts";
import {
  computeOverlayPosition,
  overlay,
  portal,
  type OverlayMeasurement,
  type OverlayPlacement,
  type PortalResult,
  type Rect,
} from "../src/dom/portal.ts";

// jsdom ships no types of its own; require it and type the small surface
// these tests use. The DOM types come from TypeScript's default DOM lib.
const { JSDOM } = createRequire(import.meta.url)("jsdom") as {
  JSDOM: new (markup?: string) => { window: TestWindow };
};

/** The jsdom window surface these tests use. */
type TestWindow = Window & {
  DOMParser: typeof DOMParser;
  Event: typeof Event;
};

interface Env {
  window: TestWindow;
  document: Document;
  /** A container element to mount into (attached to the document body). */
  host: Element;
  /** Dispatch a bubbling event on an element, as a user interaction would. */
  fire(el: Element, type: string): void;
}

function setup(markup = ""): Env {
  const dom = new JSDOM(
    `<!doctype html><html><body><div id="host">${markup}</div></body></html>`,
  );
  const { window } = dom;
  globalThis.document = window.document;
  globalThis.DOMParser = window.DOMParser;
  const host = window.document.getElementById("host") as Element;
  return {
    window,
    document: window.document,
    host,
    fire: (el, type) => {
      el.dispatchEvent(new window.Event(type, { bubbles: true }));
    },
  };
}

// ---------------------------------------------------------------------------
// portal
// ---------------------------------------------------------------------------

test("portal moves content into document.body by default and updates reactively", () => {
  const env = setup();
  const name = signal("world");
  const result = portal(html`<p class="tip">hello ${name}!</p>`);

  // The node lives in the body now, not in any host.
  const p = env.document.body.querySelector("p");
  assert.ok(p !== null, "expected the portal content in the body");
  assert.equal(p.textContent, "hello world!");
  assert.equal(result.nodes.length, 1);
  assert.equal(result.nodes[0], p);
  assert.equal(result.target, env.document.body);

  batch(() => name.set("ordito"));
  assert.equal(p.textContent, "hello ordito!");
  result.dispose();
});

test("portal inserts into an explicit target", () => {
  const env = setup();
  const layer = env.document.createElement("section");
  env.document.body.appendChild(layer);
  const result = portal(html`<span>escaped</span>`, { target: layer });
  assert.equal(layer.textContent, "escaped");
  assert.equal(env.host.textContent, "");
  result.dispose();
  assert.equal(layer.textContent, "");
});

test("portal applies CSS variables to top-level elements without mutating targets", (t) => {
  const env = setup();
  const target = env.document.createElement("section");
  target.style.setProperty("--target-only", "keep");
  env.document.body.appendChild(target);
  const result = portal(html`<div>one</div>text<span>two</span>`, {
    target,
    cssVariables: {
      "--theme-color": "rebeccapurple",
      "--theme-space": "8px",
    },
  });
  t.after(() => result.dispose());

  const elements = result.nodes.filter((node): node is Element => node.nodeType === 1);
  assert.equal(elements.length, 2);
  for (const element of elements) {
    assert.equal(style(element).getPropertyValue("--theme-color"), "rebeccapurple");
    assert.equal(style(element).getPropertyValue("--theme-space"), "8px");
  }
  assert.equal(target.style.getPropertyValue("--theme-color"), "");
  assert.equal(env.document.body.style.getPropertyValue("--theme-color"), "");
  assert.equal(target.style.getPropertyValue("--target-only"), "keep");
});

test("portal dispose removes the nodes, stops the effects, and is idempotent", () => {
  const env = setup();
  const count = signal(0);
  const result = portal(
    html`<div><span>${count}</span><button onclick=${() => count.update((n) => n + 1)}>go</button></div>`,
  );
  const div = result.nodes[0] as Element;
  assert.equal(div.textContent, "0go");

  result.dispose();
  assert.equal(result.disposed, true);
  assert.equal(div.parentNode, null);
  assert.equal(env.document.body.textContent, "");

  // Effects are stopped: writing the signal after disposal updates nothing
  // and throws nothing.
  batch(() => count.set(99));
  assert.equal(div.textContent, "0go");

  // Disposing twice is a no-op.
  result.dispose();
  assert.equal(result.disposed, true);
});

test("disposing the owning scope tears the portal down (nested scope disposal)", () => {
  const env = setup();
  const outer = effectScope();
  let nested!: Scope;
  let result!: PortalResult;

  outer.run(() => {
    // A nested scope inside the outer one owns the portal.
    nested = effectScope();
    nested.run(() => {
      result = portal(html`<em>do not linger</em>`, { target: env.host });
    });
  });

  assert.equal(env.host.textContent, "do not linger");
  // Disposing just the nested (owning) scope tears the portal down.
  nested.dispose();
  assert.equal(env.host.textContent, "");
  assert.equal(result.disposed, true);

  // The outer scope's disposal must not blow up on the already-disposed portal.
  outer.dispose();
});

test("a portal created outside any scope only disposes explicitly", () => {
  const env = setup();
  const result = portal(html`<i>standalone</i>`);
  assert.equal(env.document.body.textContent.includes("standalone"), true);
  // A scope disposal here has no effect on the scope-less portal...
  const unrelated = effectScope();
  unrelated.dispose();
  assert.equal(result.disposed, false);
  result.dispose();
  assert.equal(result.disposed, true);
});

test("two-way input inside a portal keeps focus after a signal update (same as in-tree)", () => {
  const env = setup();
  const name = signal("in-tree");
  const other = signal("elsewhere");
  const inTree = mount(
    html`<label>in-tree <input value=${name} /></label>`,
    env.host,
  );
  const potted = portal(
    html`<label>portal <input value=${name} /><output>${other}</output></label>`,
  );

  const treeInput = env.host.querySelector("input") as HTMLInputElement;
  const portalInput = (potted.nodes[0] as Element | null)?.querySelector("input") as HTMLInputElement;
  assert.ok(portalInput !== null, "expected an input inside the portal");

  // Focus each input, type into it, then update an unrelated signal: the
  // focused input must keep focus and its typed value, identically in-tree
  // and in-portal.
  treeInput.focus();
  assert.equal(env.document.activeElement, treeInput);
  treeInput.value = "typed in-tree";
  env.fire(treeInput, "input");
  batch(() => other.set("ping"));
  assert.equal(env.document.activeElement, treeInput);
  assert.equal(name.peek(), "typed in-tree");
  assert.equal(treeInput.value, "typed in-tree");

  portalInput.focus();
  assert.equal(env.document.activeElement, portalInput);
  portalInput.value = "typed in portal";
  env.fire(portalInput, "input");
  // Update the very signal the portal input is bound to (its effect writes
  // control.value) plus a sibling slot in the same portal.
  batch(() => {
    other.set("pong");
    name.set("typed in portal");
  });
  assert.equal(env.document.activeElement, portalInput);
  assert.equal(name.peek(), "typed in portal");
  assert.equal(portalInput.value, "typed in portal");
  assert.equal(
    (potted.nodes[0] as Element | null)?.querySelector("output")?.textContent,
    "pong",
  );

  inTree();
  potted.dispose();
});

// ---------------------------------------------------------------------------
// overlay — placement math
// ---------------------------------------------------------------------------

const ANCHOR: Rect = { top: 100, left: 150, width: 200, height: 50 };
const OVERLAY: Rect = { top: 0, left: 0, width: 120, height: 40 };
const VIEWPORT: Rect = { top: 0, left: 0, width: 1000, height: 800 };

test("computeOverlayPosition covers all placements (4 sides x 3 aligns)", () => {
  // anchor: 150,100 200x50 -> right=350, bottom=150. overlay: 120x40.
  const cases: Array<[OverlayPlacement, number, number, "top" | "bottom" | "left" | "right"]> = [
    // vertical sides
    ["top-start", 150, 60, "top"],
    ["top", 190, 60, "top"],
    ["top-end", 230, 60, "top"],
    ["bottom-start", 150, 150, "bottom"],
    ["bottom", 190, 150, "bottom"],
    ["bottom-end", 230, 150, "bottom"],
    // horizontal sides, centered on the anchor's 50px height
    ["left-start", 30, 100, "left"],
    ["left", 30, 105, "left"],
    ["left-end", 30, 110, "left"],
    ["right-start", 350, 100, "right"],
    ["right", 350, 105, "right"],
    ["right-end", 350, 110, "right"],
  ];
  for (const [placement, x, y, side] of cases) {
    const pos = computeOverlayPosition(placement, ANCHOR, OVERLAY, VIEWPORT, 0, 0);
    assert.deepEqual(
      { x: pos.x, y: pos.y, side: pos.side },
      { x, y, side },
      `placement "${placement}"`,
    );
    assert.equal(pos.flipped, false, `placement "${placement}" must not flip`);
  }
});

test("gap offsets the overlay along the main axis", () => {
  const pos = computeOverlayPosition("bottom", ANCHOR, OVERLAY, VIEWPORT, 8, 0);
  assert.equal(pos.y, 150 + 8);
  const flipped = computeOverlayPosition(
    "bottom",
    { top: 760, left: 100, width: 200, height: 30 },
    OVERLAY,
    VIEWPORT,
    8,
    0,
  );
  // bottom has no room (790 + 8 + 40 > 800) -> flip to top.
  assert.equal(flipped.flipped, true);
  assert.equal(flipped.side, "top");
  assert.equal(flipped.y, 760 - 40 - 8);
});

test("collision flips at the viewport edge; keeps the desired side when neither fits", () => {
  // Near the bottom edge: bottom overflows, top has room -> flip.
  const nearBottom = computeOverlayPosition(
    "bottom",
    { top: 760, left: 100, width: 200, height: 30 },
    OVERLAY,
    VIEWPORT,
    0,
    0,
  );
  assert.equal(nearBottom.flipped, true);
  assert.equal(nearBottom.side, "top");

  // Near the left edge: left overflows, right has room -> flip.
  const nearLeft = computeOverlayPosition(
    "left",
    { top: 100, left: 10, width: 200, height: 50 },
    OVERLAY,
    VIEWPORT,
    0,
    0,
  );
  assert.equal(nearLeft.flipped, true);
  assert.equal(nearLeft.side, "right");

  // Neither side fits (overlay taller than the whole viewport gap): the
  // desired side is kept and flagged as not flipped.
  const nowhere = computeOverlayPosition(
    "bottom",
    { top: 790, left: 100, width: 200, height: 9 },
    { top: 0, left: 0, width: 120, height: 900 },
    VIEWPORT,
    0,
    0,
  );
  assert.equal(nowhere.flipped, false);
  assert.equal(nowhere.side, "bottom");
});

test("the final position is clamped inside the padded boundary", () => {
  // "bottom-start" on an anchor flush with the viewport's left edge would
  // land at x=0; padding 8 shifts it inside on the cross axis.
  const pos = computeOverlayPosition(
    "bottom-start",
    { top: 100, left: 0, width: 200, height: 50 },
    OVERLAY,
    VIEWPORT,
    0,
    8,
  );
  assert.equal(pos.x, 8);
  assert.equal(pos.y, 150);
  // A bottom-right overflow shifts back inside on both axes.
  const corner = computeOverlayPosition(
    "bottom-end",
    { top: 700, left: 940, width: 50, height: 50 },
    OVERLAY,
    VIEWPORT,
    0,
    0,
  );
  assert.ok(corner.x + OVERLAY.width <= VIEWPORT.width);
  assert.ok(corner.y + OVERLAY.height <= VIEWPORT.height);
});

// ---------------------------------------------------------------------------
// overlay — DOM integration
// ---------------------------------------------------------------------------

/** The overlay element's inline style (overlay positions via CSSStyleDeclaration). */
function style(el: Element): CSSStyleDeclaration {
  return (el as HTMLElement).style;
}

/** Rects driven by the test; the measurement seam reads them. */
interface Injected {
  anchor: Rect;
  overlayRect: Rect;
  viewport: Rect;
}

function injectedEnv(): { env: Env; rects: Injected; anchor: Element } {
  const env = setup();
  const rects: Injected = {
    anchor: { ...ANCHOR },
    overlayRect: { ...OVERLAY },
    viewport: { ...VIEWPORT },
  };
  const anchor = env.document.createElement("button");
  anchor.textContent = "open";
  env.host.appendChild(anchor);
  return { env, rects, anchor };
}

function measureFrom(rects: Injected): () => OverlayMeasurement {
  return () => ({
    anchor: rects.anchor,
    overlay: rects.overlayRect,
    viewport: rects.viewport,
  });
}

test("overlay positions content in the body from the injected rects", () => {
  const { env, rects, anchor } = injectedEnv();
  const result = overlay(anchor, html`<div class="menu">menu</div>`, {
    placement: "bottom-start",
    measure: measureFrom(rects),
  });

  // Content escaped the host and lives in the body, wrapped in one element.
  assert.equal(env.host.textContent, "open");
  assert.equal(result.element.parentNode, env.document.body);
  assert.equal(result.element.textContent, "menu");
  assert.equal(style(result.element).position, "fixed");
  assert.equal(style(result.element).left, "150px");
  assert.equal(style(result.element).top, "150px");
  assert.deepEqual(result.position(), {
    x: 150,
    y: 150,
    side: "bottom",
    align: "start",
    flipped: false,
  });

  result.dispose();
  assert.equal(result.disposed, true);
  assert.equal(result.element.parentNode, null);
  assert.equal(env.document.body.querySelector(".menu"), null);
});

test("overlay applies CSS variables to its wrapper and content without mutating targets", (t) => {
  const { env, rects, anchor } = injectedEnv();
  const target = env.document.createElement("section");
  target.style.setProperty("--target-only", "keep");
  env.document.body.appendChild(target);
  const result = overlay(anchor, html`<div>menu</div><span>tip</span>`, {
    target,
    measure: measureFrom(rects),
    cssVariables: {
      "--theme-color": "rebeccapurple",
      "--theme-space": "8px",
    },
  });
  t.after(() => result.dispose());

  assert.equal(result.element.parentNode, target);
  const elements = [
    result.element,
    ...result.nodes.filter((node): node is Element => node.nodeType === 1),
  ];
  for (const element of elements) {
    assert.equal(style(element).getPropertyValue("--theme-color"), "rebeccapurple");
    assert.equal(style(element).getPropertyValue("--theme-space"), "8px");
  }
  assert.equal(target.style.getPropertyValue("--theme-color"), "");
  assert.equal(env.document.body.style.getPropertyValue("--theme-color"), "");
  assert.equal(target.style.getPropertyValue("--target-only"), "keep");
});

test("overlay flips at the viewport edge using the injected rects", () => {
  const { env, rects, anchor } = injectedEnv();
  const result = overlay(anchor, html`<div>tip</div>`, {
    placement: "bottom",
    measure: measureFrom(rects),
  });
  assert.equal(result.position()?.flipped, false);

  rects.anchor = { top: 760, left: 100, width: 200, height: 30 };
  env.window.dispatchEvent(new env.window.Event("resize"));
  const pos = result.position();
  assert.ok(pos !== null && pos.flipped);
  assert.equal(pos.side, "top");
  assert.equal(style(result.element).top, "720px");
  result.dispose();
});

test("overlay layers the fixed wrapper with a default z-index, overridable (#149)", (t) => {
  const { env, rects, anchor } = injectedEnv();
  // Default layer: the wrapper is the fixed stacking context, so it carries
  // a z-index of its own by default rather than painting at `auto`.
  const plain = overlay(anchor, html`<span>a</span>`, { measure: measureFrom(rects) });
  assert.equal(style(plain.element).zIndex, "1000");

  // A CSS value (e.g. a theme layer variable) lands on the wrapper — the
  // fixed wrapper is itself a stacking context, so the layer has to live
  // here for the overlay to out-paint sibling stacking contexts.
  const layered = overlay(anchor, html`<span>b</span>`, {
    measure: measureFrom(rects),
    zIndex: "var(--oc-z-dropdown)",
  });
  assert.equal(style(layered.element).zIndex, "var(--oc-z-dropdown)");

  // A raw number works too.
  const numeric = overlay(anchor, html`<span>c</span>`, {
    measure: measureFrom(rects),
    zIndex: 1005,
  });
  assert.equal(style(numeric.element).zIndex, "1005");

  t.after(() => {
    plain.dispose();
    layered.dispose();
    numeric.dispose();
  });
});

test("overlay repositions on scroll and resize, and stops after dispose", () => {
  const { env, rects, anchor } = injectedEnv();
  const result = overlay(anchor, html`<div>tip</div>`, {
    placement: "top",
    measure: measureFrom(rects),
  });
  assert.equal(style(result.element).top, "60px");

  // Scroll anywhere (capture) repositions with fresh rects.
  rects.anchor = { top: 300, left: 50, width: 100, height: 20 };
  const scroller = env.document.createElement("div");
  env.host.appendChild(scroller);
  scroller.dispatchEvent(new env.window.Event("scroll"));
  assert.equal(style(result.element).top, "260px");
  // centered "top" on a 100px-wide anchor: 50 + (100 - 120) / 2 = 40
  assert.equal(style(result.element).left, "40px");

  // So does a window resize.
  rects.anchor = { top: 400, left: 50, width: 100, height: 20 };
  env.window.dispatchEvent(new env.window.Event("resize"));
  assert.equal(style(result.element).top, "360px");

  // After dispose the listeners are gone: fresh rects no longer move it.
  result.dispose();
  rects.anchor = { top: 10, left: 10, width: 100, height: 20 };
  env.window.dispatchEvent(new env.window.Event("resize"));
  scroller.dispatchEvent(new env.window.Event("scroll"));
  assert.equal(style(result.element).top, "360px");
});

test("overlay repositions reactively when the measurement reads signals", () => {
  const { env, rects, anchor } = injectedEnv();
  const y = signal(100);
  const result = overlay(anchor, html`<div>tip</div>`, {
    placement: "bottom",
    measure: () => ({
      anchor: { top: y(), left: rects.anchor.left, width: rects.anchor.width, height: rects.anchor.height },
      overlay: rects.overlayRect,
      viewport: rects.viewport,
    }),
  });
  assert.equal(style(result.element).top, "150px");
  batch(() => y.set(200));
  assert.equal(style(result.element).top, "250px");
  // Disposing stops the effect: later writes move nothing.
  result.dispose();
  batch(() => y.set(500));
  assert.equal(style(result.element).top, "250px");
});

test("popover end-to-end: anchor + overlay + portal open and close reactively", () => {
  const { env, rects, anchor } = injectedEnv();
  const open = signal(false);
  const count = signal(0);

  // The popover lifecycle lives in its own scope: an effect watches `open`
  // and, while open, owns an overlay whose teardown is the effect cleanup.
  const scope = effectScope();
  scope.run(() => {
    effect((onCleanup) => {
      if (!open()) return;
      const tip = overlay(
        anchor,
        html`<div class="popover">clicks: ${count}</div>`,
        { placement: "bottom-start", measure: measureFrom(rects) },
      );
      assert.equal(tip.element.parentNode, env.document.body);
      onCleanup(() => tip.dispose());
    });
  });

  // not open: nothing portalled
  assert.equal(env.document.body.querySelector(".popover"), null);

  // open: the popover is portalled and positioned
  batch(() => open.set(true));
  const wrapper = env.document.body.querySelector("[data-o-overlay]") as Element;
  assert.ok(wrapper !== null, "expected the overlay wrapper in the body");
  assert.equal(wrapper.textContent, "clicks: 0");
  assert.equal(style(wrapper).left, "150px");
  assert.equal(style(wrapper).top, "150px");
  const popover = wrapper.querySelector(".popover") as Element;
  assert.ok(popover !== null, "expected the popover content inside the wrapper");

  // reactive content inside the portal updates while open
  batch(() => count.set(3));
  assert.equal(popover.textContent, "clicks: 3");

  // close: the effect cleanup tears the overlay down
  batch(() => open.set(false));
  assert.equal(env.document.body.querySelector(".popover"), null);

  // scope disposal tears the rest down cleanly
  scope.dispose();
});