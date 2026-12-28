/**
 * overlay dismissal (#93): outside-mousedown and Escape fire onDismiss,
 * the inside never does, dispose removes both listeners (no leak past the
 * overlay's lifetime), the trigger-reopen ordering holds, and the
 * Escape-swallow decision (bubble by default; `stopEscape` opts in) is pinned.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { html } from "../src/dom/template.ts";
import { effectScope } from "../src/kernel/scope.ts";
import { overlay } from "../src/dom/portal.ts";

const { JSDOM } = createRequire(import.meta.url)("jsdom") as {
  JSDOM: new (markup?: string) => { window: TestWindow };
};

/** The jsdom window surface these tests use. */
type TestWindow = Window & {
  DOMParser: typeof DOMParser;
  Event: typeof Event;
  MouseEvent: typeof MouseEvent;
  KeyboardEvent: typeof KeyboardEvent;
};

interface Env {
  window: TestWindow;
  document: Document;
  host: Element;
  /** A bubbling MouseEvent of the right type (e.g. `mousedown`). */
  mouse(type: string, target: Element): MouseEvent;
  /** A bubbling, cancelable Escape keydown. */
  escape(target: Element): KeyboardEvent;
  /** Other keys, bubbling. */
  key(target: Element, name: string): KeyboardEvent;
}

function setup(): Env {
  const dom = new JSDOM("<!doctype html><html><body></body></html>");
  const { window } = dom;
  globalThis.document = window.document;
  globalThis.DOMParser = window.DOMParser;
  const host = window.document.createElement("div");
  window.document.body.appendChild(host);
  return {
    window,
    document: window.document,
    host,
    mouse: (type, target) =>
      new window.MouseEvent(type, { bubbles: true, cancelable: true }),
    escape: (target) =>
      new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    key: (target, name) =>
      new window.KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }),
  };
}

test("dismissOnOutsideClick: a press outside fires onDismiss; a press inside does not", (t) => {
  const env = setup();
  let dismisses = 0;
  const anchor = env.document.createElement("div");
  env.host.appendChild(anchor);
  const handle = overlay(anchor, html`<span>body</span>`, {
    dismissOnOutsideClick: true,
    onDismiss: () => { dismisses += 1; },
  });
  t.after(() => handle.dispose());

  const overlayEl = handle.element;
  // Press inside the overlay (its portalled content): no dismiss.
  const inside = overlayEl.querySelector("span")!;
  inside.dispatchEvent(env.mouse("mousedown", inside));
  assert.equal(dismisses, 0, "press inside the overlay must not dismiss");

  // Press outside (on the host): dismiss.
  env.host.dispatchEvent(env.mouse("mousedown", env.host));
  assert.equal(dismisses, 1, "press outside dismisses");
});

test("dismissOnOutsideClick: default is off (back-compat)", (t) => {
  const env = setup();
  let dismisses = 0;
  const anchor = env.document.createElement("div");
  env.host.appendChild(anchor);
  const handle = overlay(anchor, html`<span>body</span>`, {
    onDismiss: () => { dismisses += 1; },
  });
  t.after(() => handle.dispose());
  env.host.dispatchEvent(env.mouse("mousedown", env.host));
  assert.equal(dismisses, 0, "no dismissal without the opt-in");
});

test("isTargetOutside: custom outside test overrides the containment default", (t) => {
  const env = setup();
  let dismisses = 0;
  const anchor = env.document.createElement("div");
  env.host.appendChild(anchor);
  const special = env.document.createElement("button");
  env.host.appendChild(special);
  const handle = overlay(anchor, html`<span>body</span>`, {
    dismissOnOutsideClick: true,
    onDismiss: () => { dismisses += 1; },
    // The trigger (`special`) never counts as outside — its own click can
    // reopen without a dismiss/reopen flicker.
    isTargetOutside: (target) => target !== special,
  });
  t.after(() => handle.dispose());
  special.dispatchEvent(env.mouse("mousedown", special));
  assert.equal(dismisses, 0, "a target the custom test excludes does not dismiss");
  env.host.dispatchEvent(env.mouse("mousedown", env.host));
  assert.equal(dismisses, 1);
});

test("dismissOnEscape: Escape fires onDismiss, other keys do not; default is off", (t) => {
  const env = setup();
  let dismisses = 0;
  const anchor = env.document.createElement("div");
  env.host.appendChild(anchor);

  const off = overlay(anchor, html`<span>a</span>`, {
    onDismiss: () => { dismisses += 1; },
  });
  env.host.dispatchEvent(env.escape(env.host));
  assert.equal(dismisses, 0, "no dismissal without the opt-in");
  off.dispose();

  const on = overlay(anchor, html`<span>b</span>`, {
    dismissOnEscape: true,
    onDismiss: () => { dismisses += 1; },
  });
  t.after(() => on.dispose());
  // Escape from anywhere that bubbles to the document — including inside
  // the overlay itself (the content is portalled into document.body).
  const inside = on.element.querySelector("span")!;
  inside.dispatchEvent(env.escape(inside));
  assert.equal(dismisses, 1, "Escape inside the overlay dismisses");
  env.host.dispatchEvent(env.key(env.host, "a"));
  assert.equal(dismisses, 1, "other keys do not dismiss");
  env.host.dispatchEvent(env.escape(env.host));
  assert.equal(dismisses, 2, "Escape outside also dismisses");
});

test("Escape swallow: bubbles by default (window observers see it); stopEscape opts in", (t) => {
  const env = setup();
  const win = env.window;
  const anchor = env.document.createElement("div");
  env.host.appendChild(anchor);

  // Default: the document-level dismiss listener does not stop the event —
  // the document is the last stop of the in-document path, and the window
  // still sees the event afterwards.
  let sawAtWindow = 0;
  const bubbling = overlay(anchor, html`<span>a</span>`, { dismissOnEscape: true, onDismiss: () => {} });
  win.addEventListener("keydown", () => { sawAtWindow += 1; });
  env.host.dispatchEvent(env.escape(env.host));
  assert.equal(sawAtWindow, 1, "Escape keeps propagating to the window by default");
  bubbling.dispose();

  // stopEscape: propagation stops at the document — window-level listeners
  // never see the event.
  let sawStopped = 0;
  const swallowing = overlay(anchor, html`<span>b</span>`, {
    dismissOnEscape: true,
    stopEscape: true,
    onDismiss: () => {},
  });
  t.after(() => swallowing.dispose());
  win.addEventListener("keydown", () => { sawStopped += 1; });
  const event = env.escape(env.host);
  env.host.dispatchEvent(event);
  assert.equal(sawStopped, 0, "stopEscape hides Escape from window-level observers");
  assert.equal(event.defaultPrevented, false, "the event is stopped, not prevented");
});

test("dispose removes the dismissal listeners (no leak past the overlay)", (t) => {
  const env = setup();
  const doc = env.window.document;

  // Spy the document's listener bookkeeping.
  const added: string[] = [];
  const removed: string[] = [];
  const originalAdd = doc.addEventListener.bind(doc);
  const originalRemove = doc.removeEventListener.bind(doc);
  doc.addEventListener = ((type: string, ...rest: unknown[]) => {
    added.push(type);
    return (originalAdd as (t: string, ...r: unknown[]) => void)(type, ...rest);
  }) as typeof doc.addEventListener;
  doc.removeEventListener = ((type: string, ...rest: unknown[]) => {
    removed.push(type);
    return (originalRemove as (t: string, ...r: unknown[]) => void)(type, ...rest);
  }) as typeof doc.removeEventListener;

  let dismisses = 0;
  const anchor = doc.createElement("div");
  env.host.appendChild(anchor);
  const handle = overlay(anchor, html`<span>body</span>`, {
    dismissOnOutsideClick: true,
    dismissOnEscape: true,
    onDismiss: () => { dismisses += 1; },
  });
  assert.ok(added.includes("mousedown"), "mousedown listener added on open");
  assert.ok(added.includes("keydown"), "keydown listener added on open");

  handle.dispose();
  assert.ok(removed.includes("mousedown"), "dispose removes the mousedown listener");
  assert.ok(removed.includes("keydown"), "dispose removes the keydown listener");

  // And behaviorally: after dispose, the gestures do nothing.
  const before = dismisses;
  env.host.dispatchEvent(env.mouse("mousedown", env.host));
  env.host.dispatchEvent(env.escape(env.host));
  assert.equal(dismisses, before, "no dismissal after dispose");

  // Restore the spies.
  doc.addEventListener = originalAdd;
  doc.removeEventListener = originalRemove;
});

test("trigger-reopen ordering: mousedown-dismiss runs before the trigger's click", (t) => {
  const env = setup();
  const order: string[] = [];
  const anchor = env.document.createElement("div");
  env.host.appendChild(anchor);
  const trigger = env.document.createElement("button");
  trigger.type = "button";
  trigger.addEventListener("click", () => { order.push("click"); });
  env.host.appendChild(trigger);

  let current: ReturnType<typeof overlay> | null = null;
  const open = (): void => {
    if (current !== null) return;
    current = overlay(anchor, html`<span>body</span>`, {
      dismissOnOutsideClick: true,
      onDismiss: () => {
        order.push("dismiss");
        current?.dispose();
        current = null;
      },
    });
  };
  trigger.addEventListener("click", open);
  open();
  t.after(() => current?.dispose());

  // One complete trigger gesture, in the order the DOM produces it:
  // mousedown → mouseup → click.
  trigger.dispatchEvent(env.mouse("mousedown", trigger));
  trigger.dispatchEvent(env.mouse("mouseup", trigger));
  trigger.dispatchEvent(new env.window.MouseEvent("click", { bubbles: true }));
  // Dismiss fires during the mousedown dispatch, the reopen during the
  // click dispatch — so the trigger click can always reopen after a dismiss.
  assert.deepEqual(order, ["dismiss", "click"]);
  assert.ok(current !== null, "the overlay was reopened by the trigger click");
});

test("scope disposal also tears the dismissal listeners down", (t) => {
  const env = setup();
  const anchor = env.document.createElement("div");
  env.host.appendChild(anchor);
  let dismisses = 0;
  const scope = effectScope();
  scope.run(() => {
    overlay(anchor, html`<span>body</span>`, {
      dismissOnOutsideClick: true,
      dismissOnEscape: true,
      onDismiss: () => { dismisses += 1; },
    });
  });
  env.host.dispatchEvent(env.mouse("mousedown", env.host));
  assert.equal(dismisses, 1);
  scope.dispose();
  env.host.dispatchEvent(env.mouse("mousedown", env.host));
  env.host.dispatchEvent(env.escape(env.host));
  assert.equal(dismisses, 1, "scope disposal removed the listeners");
});