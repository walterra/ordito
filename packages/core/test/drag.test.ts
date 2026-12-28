/**
 * drag.test.ts — the draggable/dropZone primitives on jsdom.
 *
 * jsdom ships NO DragEvent and no DataTransfer (verified: `typeof
 * window.DragEvent === "undefined"` in jsdom 31), so the native drag
 * pipeline cannot be exercised here. Strategy (mirrors the CSP fix's
 * split): these tests drive the primitive's state machine directly —
 * dispatching plain bubbling Events of type dragstart/dragenter/
 * dragover/dragleave/dragend with a small `dataTransfer` stub attached —
 * which covers every transition the handlers make (payload resolution
 * via the token registry AND its active-drag fallback, highlight-class
 * lifecycle, accept filtering, keyboard grab/move/commit/cancel, and
 * listener cleanup counted through spied add/removeEventListener).
 * The end-to-end path with REAL DragEvent/DataTransfer and a native
 * mouse-driven drag is covered by test/browser-drag-verify.mjs.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { effectScope } from "../src/kernel/scope.ts";
import { html } from "../src/dom/template.ts";
import {
  draggable,
  dropZone,
  DROPZONE_HIGHLIGHT_CLASS,
  DRAGGED_CLASS,
  GRABBED_CLASS,
  type DraggableResult,
  type DropZoneResult,
} from "../src/dom/drag.ts";

// jsdom ships no types of its own; require it and type the small surface
// these tests use. The DOM types come from TypeScript's default DOM lib.
const { JSDOM } = createRequire(import.meta.url)("jsdom") as {
  JSDOM: new (markup?: string) => { window: TestWindow };
};

/** The jsdom window surface these tests use. */
type TestWindow = Window & {
  DOMParser: typeof DOMParser;
  Event: typeof Event;
  KeyboardEvent: typeof KeyboardEvent;
  Element: typeof Element;
};

/** A minimal `dataTransfer` stand-in: string store + effect knobs. */
interface FakeDataTransfer {
  effectAllowed: string;
  dropEffect: string;
  setData(format: string, data: string): void;
  getData(format: string): string;
}

function fakeDataTransfer(): FakeDataTransfer {
  const store = new Map<string, string>();
  return {
    effectAllowed: "uninitialized",
    dropEffect: "none",
    setData: (format, data) => {
      store.set(format, String(data));
    },
    getData: (format) => store.get(format) ?? "",
  };
}

interface Env {
  window: TestWindow;
  document: Document;
  host: Element;
  /** Dispatch a drag event of `type` on `el` with the stub dataTransfer. */
  drag(el: Element, type: string, dt?: FakeDataTransfer): Event;
  /** Dispatch a keydown with `key` on `el` (as a focused element would). */
  key(el: Element, key: string): KeyboardEvent;
}

function setup(markup = ""): Env {
  const dom = new JSDOM(
    `<!doctype html><html><body><div id="host">${markup}</div></body></html>`,
  );
  const { window } = dom;
  const document = window.document;
  globalThis.document = document;
  globalThis.DOMParser = window.DOMParser;
  const host = document.getElementById("host") as Element;
  return {
    window,
    document,
    host,
    drag: (el, type, dt) => {
      const event = new window.Event(type, { bubbles: true, cancelable: true });
      if (dt) Object.defineProperty(event, "dataTransfer", { value: dt });
      el.dispatchEvent(event);
      return event;
    },
    key: (el, k) => {
      const event = new window.KeyboardEvent("keydown", {
        key: k,
        bubbles: true,
        cancelable: true,
      });
      el.dispatchEvent(event);
      return event;
    },
  };
}

/** Counts add/removeEventListener calls on the window's Element.prototype. */
function spyListeners(win: TestWindow): { added: number; removed: number; restore(): void } {
  let added = 0;
  let removed = 0;
  const targets: Array<[object, string, Function | undefined]> = [];
  const spyOn = (obj: object, method: string, counter: () => void): void => {
    const original = (obj as Record<string, unknown>)[method] as Function;
    (obj as Record<string, unknown>)[method] = function (this: unknown, ...args: unknown[]) {
      counter();
      return original.apply(this, args);
    };
    targets.push([obj, method, original]);
  };
  spyOn(win.Element.prototype, "addEventListener", () => {
    added += 1;
  });
  spyOn(win.Element.prototype, "removeEventListener", () => {
    removed += 1;
  });
  return {
    get added() {
      return added;
    },
    get removed() {
      return removed;
    },
    restore(): void {
      for (const [obj, method, original] of targets) {
        if (original) (obj as Record<string, unknown>)[method] = original;
      }
    },
  };
}

// ---------------------------------------------------------------------------
// wiring
// ---------------------------------------------------------------------------

test("draggable stamps its attributes and honors the handle selector", () => {
  const env = setup(
    `<div class="card"><span class="grip">⋮⋮</span><button class="act">open</button></div>`,
  );
  const card = env.host.firstElementChild as Element;
  const grip = card.querySelector(".grip") as Element;

  const handle = draggable(card, { payload: "c1", handle: ".grip" });
  assert.equal(card.getAttribute("data-o-draggable"), "");
  assert.equal(card.getAttribute("tabindex"), "0"); // keyboard fallback default
  assert.equal(grip.getAttribute("draggable"), "true"); // handle, not the card
  assert.equal(card.getAttribute("draggable"), null);

  // Fallback: an unmatched selector makes the whole element the source.
  const other = env.document.createElement("div");
  env.host.appendChild(other);
  draggable(other, { handle: ".nope" });
  assert.equal(other.getAttribute("draggable"), "true");

  handle.dispose();
  assert.equal(card.getAttribute("data-o-draggable"), null);
  assert.equal(card.hasAttribute("tabindex"), false); // only what we added
  assert.equal(grip.hasAttribute("draggable"), false);
});

test("dropZone stamps data-o-dropzone and drops with default highlight", () => {
  const env = setup(`<section id="col"></section>`);
  const col = env.host.firstElementChild as Element;
  const drops: unknown[] = [];
  const zone = dropZone(col, { onDrop: (p) => drops.push(p) });
  assert.equal(col.getAttribute("data-o-dropzone"), "");
  assert.equal(DROPZONE_HIGHLIGHT_CLASS, "o-drop-active");
  assert.equal(zone.isActive(), false);
  zone.dispose();
  assert.equal(col.hasAttribute("data-o-dropzone"), false);
});

// ---------------------------------------------------------------------------
// the pointer state machine (with dataTransfer stubs)
// ---------------------------------------------------------------------------

test("start → hover → leave → drop lifecycle with highlight and payload", () => {
  const env = setup(
    `<div class="card">card</div><section class="col" id="a"></section><section class="col" id="b"></section>`,
  );
  const [card, colA, colB] = [...env.host.children] as [Element, Element, Element];
  const drops: Array<{ payload: unknown; via: string }> = [];
  const zoneA = dropZone(colA, {
    onDrop: (p, e) => drops.push({ payload: p, via: e.type }),
  });
  const zoneB = dropZone(colB, {
    onDrop: (p, e) => drops.push({ payload: p, via: e.type }),
  });
  const dt = fakeDataTransfer();
  const started = draggable(card, {
    payload: () => ({ id: "c1", done: false }),
    onDragEnd: () => drops.push({ payload: null, via: "dragend" }),
  });

  // dragstart: payload registered, token on the wire, dragging class on.
  env.drag(card, "dragstart", dt);
  assert.match(dt.getData("text/plain"), /^o-dnd-\d+-/);
  assert.equal(dt.effectAllowed, "move");
  assert.ok(card.classList.contains(DRAGGED_CLASS));

  // hover B: highlighted (and stays highlighted across repeated dragover).
  env.drag(colB, "dragenter", dt);
  env.drag(colB, "dragover", dt);
  env.drag(colB, "dragover", dt);
  assert.ok(colB.classList.contains(DROPZONE_HIGHLIGHT_CLASS));
  assert.equal(zoneB.isActive(), true);
  assert.equal(zoneA.isActive(), false);

  // leave B (to a non-child): highlight cleared.
  env.drag(colB, "dragleave", dt);
  assert.equal(colB.classList.contains(DROPZONE_HIGHLIGHT_CLASS), false);
  assert.equal(zoneB.isActive(), false);

  // hover B again, then drop: payload delivered by identity, class cleared.
  env.drag(colB, "dragover", dt);
  const dropEvent = env.drag(colB, "drop", dt);
  assert.equal(dropEvent.defaultPrevented, true);
  assert.equal(drops.length, 1);
  assert.deepEqual(drops[0]?.payload, { id: "c1", done: false });
  assert.equal(drops[0]?.via, "drop");
  assert.equal(colB.classList.contains(DROPZONE_HIGHLIGHT_CLASS), false);

  // dragend clears the dragging class and the registry.
  env.drag(card, "dragend", dt);
  assert.equal(card.classList.contains(DRAGGED_CLASS), false);
  assert.equal(drops[1]?.via, "dragend");

  // After dragend the token is dead: a stale drop resolves to nothing.
  env.drag(colB, "drop", dt);
  assert.equal(drops.length, 2); // no second onDrop

  started.dispose();
  zoneA.dispose();
  zoneB.dispose();
});

test("dragleave into a child node does not clear the highlight", () => {
  const env = setup(
    `<div class="card">card</div><section class="col"><span class="inner">x</span></section>`,
  );
  const card = env.host.firstElementChild as Element;
  const col = env.host.lastElementChild as Element;
  const inner = col.firstElementChild as Element;
  const dt = fakeDataTransfer();
  draggable(card, { payload: 1 });
  dropZone(col, { onDrop: () => {} });

  env.drag(card, "dragstart", dt);
  env.drag(col, "dragover", dt);
  assert.ok(col.classList.contains(DROPZONE_HIGHLIGHT_CLASS));

  const leave = new env.window.Event("dragleave", {
    bubbles: true,
    cancelable: true,
  });
  Object.defineProperty(leave, "dataTransfer", { value: dt });
  Object.defineProperty(leave, "relatedTarget", { value: inner });
  col.dispatchEvent(leave);
  assert.ok(col.classList.contains(DROPZONE_HIGHLIGHT_CLASS)); // still inside

  env.drag(col, "dragleave", dt); // relatedTarget absent: a real exit
  assert.equal(col.classList.contains(DROPZONE_HIGHLIGHT_CLASS), false);
  env.drag(card, "dragend", dt);
});

test("accept filter: incompatible drags are inert, compatible ones land", () => {
  const env = setup(
    `<div class="card">card</div><section class="col"></section>`,
  );
  const card = env.host.firstElementChild as Element;
  const col = env.host.lastElementChild as Element;
  const drops: unknown[] = [];
  dropZone(col, {
    onDrop: (p) => drops.push(p),
    accept: (p) => typeof p === "object" && p !== null && (p as { kind?: string }).kind === "task",
  });

  // A wrong-kind payload: no highlight, and a synthetic drop is refused.
  const wrong = fakeDataTransfer();
  draggable(card, { payload: { kind: "note" } });
  env.drag(card, "dragstart", wrong);
  const over = env.drag(col, "dragover", wrong);
  assert.equal(over.defaultPrevented, false); // zone did not arm the drop
  assert.equal(col.classList.contains(DROPZONE_HIGHLIGHT_CLASS), false);
  env.drag(col, "drop", wrong);
  assert.equal(drops.length, 0);
  env.drag(card, "dragend", wrong);

  // The right payload: highlight, drop delivered.
  const right = fakeDataTransfer();
  draggable(card, { payload: { kind: "task", id: 7 } });
  env.drag(card, "dragstart", right);
  env.drag(col, "dragover", right);
  assert.ok(col.classList.contains(DROPZONE_HIGHLIGHT_CLASS));
  env.drag(col, "drop", right);
  assert.deepEqual(drops[0], { kind: "task", id: 7 });
});

test("payload resolves via the active-drag fallback when dataTransfer is absent", () => {
  const env = setup(`<div class="card">card</div><section class="col"></section>`);
  const card = env.host.firstElementChild as Element;
  const col = env.host.lastElementChild as Element;
  const drops: unknown[] = [];
  dropZone(col, { onDrop: (p) => drops.push(p) });
  draggable(card, { payload: () => new Date(0) });

  // No dataTransfer stub at all (the jsdom-native shape): dragstart still
  // registers the active drag, and the drop resolves through it.
  env.drag(card, "dragstart");
  env.drag(col, "drop");
  assert.equal(drops.length, 1);
  assert.ok(drops[0] instanceof Date);
});

test("a second drag supersedes a stale registration (single-flight)", () => {
  const env = setup(
    `<div class="a">a</div><div class="b">b</div><section class="col"></section>`,
  );
  const a = env.host.firstElementChild as Element;
  const b = a!.nextElementSibling as Element;
  const col = env.host.lastElementChild as Element;
  const drops: unknown[] = [];
  dropZone(col, { onDrop: (p) => drops.push(p) });
  draggable(a, { payload: "from-a" });
  draggable(b, { payload: "from-b" });
  const dt = fakeDataTransfer();

  env.drag(a, "dragstart", dt); // never dragged-end (e.g. page teardown)
  const dt2 = fakeDataTransfer();
  env.drag(b, "dragstart", dt2);
  env.drag(col, "drop", dt); // STALE token from the superseded drag
  assert.equal(drops.length, 0); // stale token is dead, active drag is b's
  env.drag(col, "drop", dt2);
  assert.equal(drops.length, 1);
  assert.equal(drops[0], "from-b");
  env.drag(a, "dragend", dt);
  env.drag(b, "dragend", dt2);
});

// ---------------------------------------------------------------------------
// keyboard fallback
// ---------------------------------------------------------------------------

test("keyboard scheme: grab → arrows target zones → Enter commits", () => {
  const env = setup(
    `<div class="card">card</div><section id="a"></section><section id="b"></section><section id="c"></section>`,
  );
  const card = env.host.firstElementChild as Element;
  const [colA, colB, colC] = [...env.host.children].slice(1) as [Element, Element, Element];
  const drops: Array<{ zone: string; payload: unknown }> = [];
  const zones: DropZoneResult[] = [colA, colB, colC].map((col, i) =>
    dropZone(col, {
      onDrop: (p, e) => drops.push({ zone: `col${"ABC"[i]}`, payload: p }),
    }),
  );
  const drag = draggable(card, { payload: () => ({ id: "card-9" }) });

  // Before grab: unrelated keys pass through untouched.
  const click = env.key(card, "a");
  assert.equal(click.defaultPrevented, false);
  assert.equal(drag.grabbed, false);

  // Space grabs.
  const grab = env.key(card, " ");
  assert.equal(grab.defaultPrevented, true);
  assert.equal(drag.grabbed, true);
  assert.ok(card.classList.contains(GRABBED_CLASS));
  assert.equal(card.getAttribute("aria-grabbed"), "true");

  // Enter also grabs from the resting state.
  drag.dispose();
  const drag2 = draggable(card, { payload: () => ({ id: "card-9" }) });
  env.key(card, "Enter");
  assert.equal(drag2.grabbed, true);

  // ArrowDown walks the zones in document order, one highlight at a time.
  env.key(card, "ArrowDown");
  assert.ok(colA.classList.contains(DROPZONE_HIGHLIGHT_CLASS));
  assert.equal(zones[0]?.isActive(), true);
  env.key(card, "ArrowRight");
  assert.equal(colA.classList.contains(DROPZONE_HIGHLIGHT_CLASS), false);
  assert.ok(colB.classList.contains(DROPZONE_HIGHLIGHT_CLASS));
  assert.equal(zones[1]?.isActive(), true);
  assert.equal(zones[2]?.isActive(), false);

  // ArrowUp steps back; clamps at the first zone.
  env.key(card, "ArrowUp");
  assert.ok(colA.classList.contains(DROPZONE_HIGHLIGHT_CLASS));
  env.key(card, "ArrowUp");
  assert.ok(colA.classList.contains(DROPZONE_HIGHLIGHT_CLASS)); // clamped

  // Enter commits into the targeted zone and releases the grab.
  const commit = env.key(card, "Enter");
  assert.equal(drag2.grabbed, false);
  assert.equal(card.classList.contains(GRABBED_CLASS), false);
  assert.equal(card.hasAttribute("aria-grabbed"), false);
  assert.equal(zones[0]?.isActive(), false); // highlight cleared
  assert.equal(drops.length, 1);
  assert.equal(drops[0]?.zone, "colA");
  assert.deepEqual(drops[0]?.payload, { id: "card-9" });
  assert.equal(commit.key, "Enter");

  // Escape cancels: no drop, no leftover state.
  env.key(card, " ");
  env.key(card, "ArrowDown");
  env.key(card, "ArrowDown");
  assert.ok(colB.classList.contains(DROPZONE_HIGHLIGHT_CLASS));
  env.key(card, "Escape");
  assert.equal(drag2.grabbed, false);
  assert.equal(colB.classList.contains(DROPZONE_HIGHLIGHT_CLASS), false);
  assert.equal(drops.length, 1);

  // Space from the grabbed state releases without dropping.
  env.key(card, " ");
  assert.equal(drag2.grabbed, true);
  env.key(card, " ");
  assert.equal(drag2.grabbed, false);
  assert.equal(drops.length, 1);

  drag.dispose();
  drag2.dispose();
  for (const z of zones) z.dispose();
});

test("keyboard target walk skips zones whose accept rejects the payload", () => {
  const env = setup(
    `<div class="card">card</div><section id="a"></section><section id="b"></section><section id="c"></section>`,
  );
  const card = env.host.firstElementChild as Element;
  const [colA, colB, colC] = [...env.host.children].slice(1) as [Element, Element, Element];
  const drops: string[] = [];
  const zoneA = dropZone(colA, {
    onDrop: () => drops.push("a"),
    accept: (p) => (p as { kind: string }).kind === "task",
  });
  const zoneB = dropZone(colB, {
    onDrop: () => drops.push("b"),
    accept: (p) => (p as { kind: string }).kind === "note",
  });
  const zoneC = dropZone(colC, { onDrop: () => drops.push("c") });
  const drag = draggable(card, { payload: () => ({ kind: "task" }) });

  env.key(card, " ");
  env.key(card, "ArrowDown");
  assert.ok(colA.classList.contains(DROPZONE_HIGHLIGHT_CLASS)); // accepts tasks
  env.key(card, "ArrowDown");
  assert.equal(colB.classList.contains(DROPZONE_HIGHLIGHT_CLASS), false); // notes only
  assert.ok(colC.classList.contains(DROPZONE_HIGHLIGHT_CLASS)); // skipped over b
  env.key(card, "Enter");
  assert.deepEqual(drops, ["c"]);
  drag.dispose();
  for (const z of [zoneA, zoneB, zoneC]) z.dispose();
});

test("keydown from a nested interactive control never grabs (#106)", () => {
  const env = setup(
    `<div class="card"><button class="act">done</button><input class="cb" type="checkbox"></div><section class="col"></section>`,
  );
  const card = env.host.firstElementChild as Element;
  const button = card.querySelector(".act") as Element;
  const checkbox = card.querySelector(".cb") as Element;
  const drag = draggable(card, { payload: () => ({ id: "card-106" }) });

  // The issue repro: Enter on the card's button bubbles to the card, but
  // must not start a grab — activation belongs to the button.
  const enter = env.key(button, "Enter");
  assert.equal(drag.grabbed, false);
  assert.equal(card.classList.contains(GRABBED_CLASS), false);
  assert.equal(card.hasAttribute("aria-grabbed"), false);
  // The card must not swallow the key either: preventDefault here would
  // suppress the control's own activation.
  assert.equal(enter.defaultPrevented, false);

  // Space on a checkbox inside the card behaves the same way.
  const space = env.key(checkbox, " ");
  assert.equal(drag.grabbed, false);
  assert.equal(space.defaultPrevented, false);

  // While a grab IS active, keys from nested controls still don't steer it
  // or commit through it — only the card itself operates the move mode.
  env.key(card, " ");
  assert.equal(drag.grabbed, true);
  env.key(button, "ArrowDown");
  env.key(button, "Enter"); // would commit if nested keys reached the handler
  assert.equal(drag.grabbed, true); // still grabbed, nothing committed
  env.key(card, "Escape");
  assert.equal(drag.grabbed, false);

  drag.dispose();
});

test("keydown originating on the focused card itself still grabs", () => {
  const env = setup(
    `<div class="card"><button class="act">done</button></div>`,
  );
  const card = env.host.firstElementChild as Element;
  const drag = draggable(card, { payload: () => ({ id: "card-focus" }) });

  // Keyboard users tab to the card (not its controls) and press Space:
  // the keydown's target IS the draggable element, so the grab arms.
  const space = env.key(card, " ");
  assert.equal(space.defaultPrevented, true);
  assert.equal(drag.grabbed, true);
  assert.ok(card.classList.contains(GRABBED_CLASS));
  assert.equal(card.getAttribute("aria-grabbed"), "true");

  env.key(card, "Escape");
  assert.equal(drag.grabbed, false);
  drag.dispose();
});

test("full keyboard contract holds on a card with nested controls", () => {
  const env = setup(
    `<div class="card"><button class="act">done</button></div><section id="a"></section><section id="b"></section>`,
  );
  const card = env.host.firstElementChild as Element;
  const [colA, colB] = [...env.host.children].slice(1) as [Element, Element];
  const drops: string[] = [];
  const zoneA = dropZone(colA, { onDrop: () => drops.push("a") });
  const zoneB = dropZone(colB, { onDrop: () => drops.push("b") });
  const drag = draggable(card, { payload: () => ({ id: "contract" }) });

  // Space grabs (card itself focused).
  env.key(card, " ");
  assert.equal(drag.grabbed, true);

  // Arrows walk the drop zones.
  env.key(card, "ArrowDown");
  assert.ok(colA.classList.contains(DROPZONE_HIGHLIGHT_CLASS));
  env.key(card, "ArrowDown");
  assert.ok(colB.classList.contains(DROPZONE_HIGHLIGHT_CLASS));

  // Enter commits into the targeted zone.
  env.key(card, "Enter");
  assert.equal(drag.grabbed, false);
  assert.deepEqual(drops, ["b"]);

  // Escape cancels.
  env.key(card, " ");
  env.key(card, "ArrowDown");
  env.key(card, "Escape");
  assert.equal(drag.grabbed, false);
  assert.equal(colA.classList.contains(DROPZONE_HIGHLIGHT_CLASS), false);
  assert.deepEqual(drops, ["b"]); // nothing extra dropped

  drag.dispose();
  zoneA.dispose();
  zoneB.dispose();
});

test("keyboard:false opts out of the move mode entirely", () => {
  const env = setup(`<div class="card">card</div>`);
  const card = env.host.firstElementChild as Element;
  const drag = draggable(card, { payload: 1, keyboard: false });
  assert.equal(card.hasAttribute("tabindex"), false);
  const space = env.key(card, " ");
  assert.equal(space.defaultPrevented, false); // key belongs to the page
  assert.equal(drag.grabbed, false);
  drag.dispose();
});

test("highlightClass and grabbedClass are configurable", () => {
  const env = setup(`<div class="card">card</div><section class="col"></section>`);
  const card = env.host.firstElementChild as Element;
  const col = env.host.lastElementChild as Element;
  const dt = fakeDataTransfer();
  dropZone(col, { onDrop: () => {}, highlightClass: "drop-hot" });
  draggable(card, { payload: 1, grabbedClass: "held" });

  env.drag(card, "dragstart", dt);
  env.drag(col, "dragover", dt);
  assert.ok(col.classList.contains("drop-hot"));
  assert.equal(col.classList.contains(DROPZONE_HIGHLIGHT_CLASS), false);
  env.key(card, " ");
  assert.ok(card.classList.contains("held"));
  assert.equal(card.classList.contains(GRABBED_CLASS), false);
});

// ---------------------------------------------------------------------------
// cleanup: no leaked listeners
// ---------------------------------------------------------------------------

test("dispose removes every listener: add/remove counts balance to zero", () => {
  const env = setup(
    `<div class="card"><span class="grip">g</span></div><section class="col"></section>`,
  );
  const card = env.host.firstElementChild as Element;
  const col = env.host.lastElementChild as Element;
  const spy = spyListeners(env.window);
  try {
    const drag = draggable(card, { payload: 1, handle: ".grip" });
    const zone = dropZone(col, { onDrop: () => {} });
    assert.ok(spy.added > 0);

    drag.dispose();
    zone.dispose();
    assert.equal(
      spy.added,
      spy.removed,
      `expected balanced listener removal (added ${spy.added}, removed ${spy.removed})`,
    );

    // And the removed listeners are really gone: events do nothing.
    const dt = fakeDataTransfer();
    env.drag(card, "dragstart", dt);
    env.drag(col, "dragover", dt);
    env.drag(col, "drop", dt);
    assert.equal(col.classList.contains(DROPZONE_HIGHLIGHT_CLASS), false);
    assert.equal(card.classList.contains(DRAGGED_CLASS), false);
    env.key(card, " ");
    assert.equal(card.classList.contains(GRABBED_CLASS), false);
  } finally {
    spy.restore();
  }
});

test("disposing a grabbed draggable clears its class and the zone highlight", () => {
  const env = setup(`<div class="card">card</div><section class="col"></section>`);
  const card = env.host.firstElementChild as Element;
  const col = env.host.lastElementChild as Element;
  const zone = dropZone(col, { onDrop: () => {} });
  const drag = draggable(card, { payload: 1 });

  env.key(card, " ");
  env.key(card, "ArrowDown");
  assert.ok(col.classList.contains(DROPZONE_HIGHLIGHT_CLASS));

  drag.dispose();
  assert.equal(card.classList.contains(GRABBED_CLASS), false);
  assert.equal(col.classList.contains(DROPZONE_HIGHLIGHT_CLASS), false);
  assert.equal(zone.isActive(), false);
  zone.dispose();
});

test("a disposed zone leaves the keyboard target walk", () => {
  const env = setup(
    `<div class="card">card</div><section id="a"></section><section id="b"></section>`,
  );
  const card = env.host.firstElementChild as Element;
  const [colA, colB] = [...env.host.children].slice(1) as [Element, Element];
  const zoneA = dropZone(colA, { onDrop: () => {} });
  dropZone(colB, { onDrop: () => {} });
  const drag = draggable(card, { payload: 1 });

  zoneA.dispose(); // must not be targetable anymore
  env.key(card, " ");
  env.key(card, "ArrowDown");
  assert.ok(colB.classList.contains(DROPZONE_HIGHLIGHT_CLASS));
  assert.equal(colA.classList.contains(DROPZONE_HIGHLIGHT_CLASS), false);
  drag.dispose();
});

test("kernel scope disposal cascades: listeners die with the scope", () => {
  const env = setup(`<div class="card">card</div><section class="col"></section>`);
  const card = env.host.firstElementChild as Element;
  const col = env.host.lastElementChild as Element;
  const spy = spyListeners(env.window);
  let drag!: DraggableResult;
  let zone!: DropZoneResult;
  const scope = effectScope();
  try {
    scope.run(() => {
      drag = draggable(card, { payload: 1 });
      zone = dropZone(col, { onDrop: () => {} });
    });
    assert.ok(spy.added > 0);
    assert.equal(drag.disposed, false);
    assert.equal(zone.disposed, false);

    scope.dispose();
    assert.equal(drag.disposed, true);
    assert.equal(zone.disposed, true);
    assert.equal(spy.added, spy.removed);

    const dt = fakeDataTransfer();
    env.drag(card, "dragstart", dt);
    env.drag(col, "drop", dt);
    assert.equal(col.classList.contains(DROPZONE_HIGHLIGHT_CLASS), false);
  } finally {
    spy.restore();
  }
});

test("primitives compose with html templates: wiring inside a scope, disposed with the view", () => {
  const env = setup();
  const spy = spyListeners(env.window);
  const scope = effectScope();
  try {
    scope.run(() => {
      const view = html`<div class="board"><div class="card">t</div></div>`;
      env.host.appendChild(view.fragment);
      const card = env.host.querySelector(".card") as Element;
      draggable(card, { payload: () => "tpl" });
      dropZone(env.host, { onDrop: () => {} });
      // The owner scope owns the template AND the primitive wiring: one
      // dispose tears both down.
    });
    assert.ok(spy.added > 0);
    scope.dispose();
    assert.equal(spy.added, spy.removed);
  } finally {
    scope.dispose();
    spy.restore();
  }
});