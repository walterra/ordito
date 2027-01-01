/**
 * popover: anchor-mode dismissal passthrough (#93) and the built-in
 * trigger mode (#99) — trigger rendering, per-instance anchors in a keyed
 * list, and dismissal wiring (both gestures default ON, trigger excluded).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  html,
  keyed,
  renderToString,
  signal,
  type TemplateResult,
} from "@orditojs/core";
import { render, userEvent, settle } from "@orditojs/core/testing";
import { popover } from "../src/popover.ts";
import { setup } from "./helpers.ts";

/**
 * A `mousedown` dispatch helper: the shared test window type does not
 * enumerate MouseEvent, so fetch the constructor through a cast.
 */
function mouse(window_: ReturnType<typeof setup>["window"]): typeof MouseEvent {
  return (window_ as unknown as { MouseEvent: typeof MouseEvent }).MouseEvent;
}

test("popover anchor mode: dismissal options forward to the overlay and fire", (t) => {
  const { document, host, window } = setup();
  const anchor = document.createElement("div");
  anchor.textContent = "anchor";
  host.appendChild(anchor);

  let dismisses = 0;
  const pop = popover({
    anchor,
    content: html`<span>body</span>`,
    dismissOnOutsideClick: true,
    dismissOnEscape: true,
    onDismiss: () => {
      dismisses += 1;
      pop.dispose();
    },
  });
  t.after(() => pop.dispose());
  assert.ok(pop.element.hasAttribute("data-o-overlay"), "portalled overlay wrapper");

  // Press outside: dismiss (and the handler disposes, so listeners go away).
  host.dispatchEvent(
    new (mouse(window))("mousedown", { bubbles: true, cancelable: true }),
  );
  assert.equal(dismisses, 1, "outside press dismisses");

  // Presses and Escape after disposal do nothing.
  host.dispatchEvent(
    new (mouse(window))("mousedown", { bubbles: true, cancelable: true }),
  );
  host.dispatchEvent(
    new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
  );
  assert.equal(dismisses, 1, "no dismissal after dispose");
});

test("popover anchor mode: dismissal is off by default (back-compat)", (t) => {
  const { document, host, window } = setup();
  const anchor = document.createElement("div");
  host.appendChild(anchor);
  let dismisses = 0;
  const pop = popover({
    anchor,
    content: html`<span>body</span>`,
    onDismiss: () => {
      dismisses += 1;
    },
  });
  t.after(() => pop.dispose());
  host.dispatchEvent(new (mouse(window))("mousedown", { bubbles: true }));
  host.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  assert.equal(dismisses, 0, "no dismissal without the opt-ins");
});

// ---------------------------------------------------------------------------
// trigger mode (#99)
// ---------------------------------------------------------------------------

test("popover layers the overlay wrapper above page stacking contexts (#149)", async (t) => {
  // Anchor mode: the wrapper (the fixed stacking context) carries the kit's
  // popover layer, so a sticky header cannot paint over an open popover.
  const { document, host } = setup();
  const anchor = document.createElement("div");
  host.appendChild(anchor);
  const pop = popover({ anchor, content: html`<span>body</span>` });
  t.after(() => pop.dispose());
  assert.equal(
    (pop.element as HTMLElement).style.zIndex,
    "var(--oc-z-popover)",
    "anchor-mode wrapper carries the popover layer",
  );

  // Trigger mode: same layer on the portalled wrapper once open...
  const open = signal(false);
  const { dispose } = render(
    (): TemplateResult =>
      popover({
        open,
        onClose: () => open.set(false),
        content: () => html`<span>help body</span>`,
      }),
    { container: host },
  );
  userEvent.click(document.querySelector(".oc-popover__trigger")!);
  await settle();
  const overlayEl = document.body.querySelector<HTMLElement>("[data-o-overlay]")!;
  assert.equal(overlayEl.style.zIndex, "var(--oc-z-popover)");

  // ...and the option overrides it (consumer re-layering without touching
  // internals).
  const custom = signal(false);
  const custom2 = render(
    (): TemplateResult =>
      popover({
        open: custom,
        onClose: () => custom.set(false),
        zIndex: 42,
        content: () => html`<span>x</span>`,
      }),
    { container: host },
  );
  userEvent.click(document.querySelectorAll(".oc-popover__trigger")[1]!);
  await settle();
  const overlays = document.body.querySelectorAll<HTMLElement>("[data-o-overlay]");
  // The custom popover's wrapper is the newest overlay in the body (after
  // the anchor-mode and first trigger-mode wrappers).
  assert.equal(overlays[overlays.length - 1]!.style.zIndex, "42");

  dispose();
  custom2.dispose();
});

test("trigger mode: renders the trigger, open signal toggles the overlay", async () => {
  const { document, host } = setup();
  const open = signal(false);
  const { dispose } = render(
    (): TemplateResult =>
      popover({
        open,
        onClose: () => open.set(false),
        label: "Help",
        content: () => html`<span>help body</span>`,
      }),
    { container: host },
  );

  const trigger = document.querySelector<HTMLButtonElement>(".oc-popover__trigger")!;
  assert.ok(trigger, "built-in trigger rendered");
  assert.equal(trigger.textContent, "Help");
  assert.equal(trigger.getAttribute("type"), "button");
  assert.equal(trigger.getAttribute("aria-haspopup"), "dialog");
  assert.equal(trigger.getAttribute("aria-expanded"), "false");
  assert.equal(document.body.querySelector("[data-o-overlay]"), null, "no overlay while closed");

  userEvent.click(trigger);
  await settle();
  assert.equal(open(), true);
  assert.equal(trigger.getAttribute("aria-expanded"), "true");
  const overlayEl = document.body.querySelector<HTMLElement>("[data-o-overlay]")!;
  assert.ok(overlayEl, "overlay portalled into body");
  assert.ok(overlayEl.querySelector(".oc-popover"), "popover class on the portalled content wrapper");
  assert.match(overlayEl.textContent ?? "", /help body/);

  userEvent.click(trigger);
  await settle();
  assert.equal(open(), false);
  assert.equal(document.body.querySelector("[data-o-overlay]"), null, "overlay gone on close");

  // Reopen with a content factory: the factory rebuilds the content per
  // open session, so the second open renders it again.
  userEvent.click(trigger);
  await settle();
  assert.equal(open(), true);
  assert.match(
    document.body.querySelector("[data-o-overlay]")?.textContent ?? "",
    /help body/,
  );

  dispose();
});

test("trigger mode: default label is 'More'", async () => {
  const { document, host } = setup();
  const open = signal(false);
  const { dispose } = render(
    (): TemplateResult =>
      popover({ open, onClose: () => {}, content: html`<span>x</span>` }),
    { container: host },
  );
  assert.equal(document.querySelector(".oc-popover__trigger")?.textContent, "More");
  dispose();
});

test("trigger mode: per-instance triggers and anchors in a keyed list", async () => {
  const { document, host } = setup();
  interface Row {
    readonly id: string;
  }
  const rows = signal<Row[]>([{ id: "a" }, { id: "b" }, { id: "c" }]);
  const closes: string[] = [];
  const { dispose } = render(
    (): TemplateResult =>
      keyed(
        rows,
        { key: (row) => row.id },
        (row): TemplateResult => {
          // Per row: its own open signal and its own popover instance —
          // the trigger/anchor pair is captured per call, never shared.
          const open = signal(false);
          return html`<div class="row" data-row="${row.id}">
            ${popover({
              open,
              onClose: () => {
                closes.push(row.id);
                open.set(false);
              },
              label: `tags ${row.id}`,
              content: html`<span>pop ${row.id}</span>`,
            })}
          </div>`;
        },
      ),
    { container: host },
  );

  const triggers = [...document.querySelectorAll<HTMLButtonElement>(".oc-popover__trigger")];
  assert.equal(triggers.length, 3, "one trigger per row");
  assert.deepEqual(
    triggers.map((t) => t.textContent),
    ["tags a", "tags b", "tags c"],
  );

  // Open row b only: exactly one overlay, containing row b's content.
  userEvent.click(triggers[1]!);
  await settle();
  let overlays = [...document.body.querySelectorAll<HTMLElement>("[data-o-overlay]")];
  assert.equal(overlays.length, 1);
  assert.match(overlays[0]?.textContent ?? "", /pop b/);

  // Open row a as well, then evict row b from the list: keyed disposes
  // row b's template (and with it its open overlay), row a survives.
  userEvent.click(triggers[0]!);
  await settle();
  overlays = [...document.body.querySelectorAll<HTMLElement>("[data-o-overlay]")];
  assert.equal(overlays.length, 2);

  rows.set([{ id: "a" }, { id: "c" }]);
  await settle();
  overlays = [...document.body.querySelectorAll<HTMLElement>("[data-o-overlay]")];
  assert.equal(overlays.length, 1, "the evicted row's overlay is gone");
  assert.match(overlays[0]?.textContent ?? "", /pop a/);

  // The survivor is independent: row c still has its own trigger.
  const remaining = [...document.querySelectorAll<HTMLButtonElement>(".oc-popover__trigger")];
  assert.deepEqual(
    remaining.map((t) => t.textContent),
    ["tags a", "tags c"],
  );

  dispose();
});

test("trigger mode: dismissal wired and ON by default (outside click, Escape, trigger excluded)", async () => {
  const { document, host, window, key } = setup();
  const open = signal(false);
  let closes = 0;
  const { dispose } = render(
    (): TemplateResult =>
      popover({
        open,
        onClose: () => {
          closes += 1;
          open.set(false);
        },
        label: "Help",
        content: () => html`<span>help body</span>`,
      }),
    { container: host },
  );
  const trigger = document.querySelector<HTMLButtonElement>(".oc-popover__trigger")!;
  const press = (el: Element): void => {
    el.dispatchEvent(new (mouse(window))("mousedown", { bubbles: true, cancelable: true }));
  };

  // Outside mousedown dismisses.
  userEvent.click(trigger);
  await settle();
  assert.equal(open(), true);
  press(host);
  await settle();
  assert.equal(closes, 1, "outside press closes");
  assert.equal(open(), false);
  assert.equal(document.body.querySelector("[data-o-overlay]"), null);

  // Inside press does not.
  userEvent.click(trigger);
  await settle();
  const inside = document.body.querySelector<HTMLElement>("[data-o-overlay] span")!;
  press(inside);
  await settle();
  assert.equal(closes, 1, "press inside the popover does not close");
  assert.equal(open(), true);

  // The built-in trigger is excluded from the outside test: its mousedown
  // does not dismiss, and its click toggles closed.
  press(trigger);
  await settle();
  assert.equal(closes, 1, "trigger press does not dismiss");
  assert.equal(open(), true);
  userEvent.click(trigger);
  await settle();
  assert.equal(open(), false, "trigger click toggles closed");

  // Escape dismisses from anywhere (bubbling to the document).
  userEvent.click(trigger);
  await settle();
  host.dispatchEvent(key("Escape"));
  await settle();
  assert.equal(closes, 2, "Escape closes");
  assert.equal(open(), false);

  dispose();
});

test("trigger mode: dismissal can be opted out", async () => {
  const { document, host, window, key } = setup();
  const open = signal(false);
  let closes = 0;
  const { dispose } = render(
    (): TemplateResult =>
      popover({
        open,
        onClose: () => {
          closes += 1;
          open.set(false);
        },
        content: html`<span>body</span>`,
        dismissOnOutsideClick: false,
        dismissOnEscape: false,
      }),
    { container: host },
  );
  userEvent.click(document.querySelector(".oc-popover__trigger")!);
  await settle();
  host.dispatchEvent(new (mouse(window))("mousedown", { bubbles: true }));
  host.dispatchEvent(key("Escape"));
  await settle();
  assert.equal(closes, 0, "no dismissal when opted out");
  assert.equal(open(), true);
  dispose();
});

test("trigger mode: component disposal removes the overlay and the dismissal listeners", async () => {
  const { document, host, window, key } = setup();
  const open = signal(false);
  let closes = 0;
  const { dispose } = render(
    (): TemplateResult =>
      popover({
        open,
        onClose: () => {
          closes += 1;
          open.set(false);
        },
        content: html`<span>body</span>`,
      }),
    { container: host },
  );
  userEvent.click(document.querySelector(".oc-popover__trigger")!);
  await settle();

  dispose();
  assert.equal(document.body.querySelector("[data-o-overlay]"), null, "overlay torn down");

  // The document-level listeners are gone with it: no dismiss after disposal.
  host.dispatchEvent(new (mouse(window))("mousedown", { bubbles: true }));
  host.dispatchEvent(key("Escape"));
  await settle();
  assert.equal(closes, 0, "no dismissal after component disposal");
});

test("trigger mode: renders its closed state in a static render (SSR-safe)", () => {
  const open = signal(false);
  const markup = renderToString(
    popover({
      open,
      onClose: () => open.set(false),
      label: "Help",
      content: () => html`<span>body</span>`,
    }),
  );
  assert.match(markup, /oc-popover__trigger/, "trigger serializes");
  assert.match(markup, /Help/);
  assert.doesNotMatch(markup, /data-o-overlay/, "no overlay while closed");
});

test("popover anchor mode: custom target and CSS variables reach the overlay without mutating target", (t) => {
  const { document, host } = setup();
  const anchor = document.createElement("div");
  host.appendChild(anchor);
  const target = document.createElement("section");
  target.style.setProperty("--target-only", "keep");
  document.body.appendChild(target);

  const pop = popover({
    anchor,
    content: html`<span>body</span>`,
    target,
    cssVariables: {
      "--theme-color": "rebeccapurple",
      "--theme-space": "8px",
    },
  });
  t.after(() => pop.dispose());

  const wrapper = pop.element as HTMLElement;
  const content = wrapper.querySelector<HTMLElement>(".oc-popover")!;
  assert.equal(wrapper.parentNode, target);
  for (const element of [wrapper, content]) {
    assert.equal(element.style.getPropertyValue("--theme-color"), "rebeccapurple");
    assert.equal(element.style.getPropertyValue("--theme-space"), "8px");
  }
  assert.equal(target.style.getPropertyValue("--theme-color"), "");
  assert.equal(target.style.getPropertyValue("--theme-space"), "");
  assert.equal(target.style.getPropertyValue("--target-only"), "keep");
  assert.equal(document.body.style.getPropertyValue("--theme-color"), "");
});

test("popover trigger mode: custom target and CSS variables reach the overlay without mutating target", async (t) => {
  const { document, host } = setup();
  const target = document.createElement("section");
  target.style.setProperty("--target-only", "keep");
  document.body.appendChild(target);

  const open = signal(false);
  const { dispose } = render(
    (): TemplateResult =>
      popover({
        open,
        onClose: () => open.set(false),
        content: () => html`<span>body</span>`,
        target,
        cssVariables: {
          "--theme-color": "rebeccapurple",
          "--theme-space": "8px",
        },
      }),
    { container: host },
  );
  t.after(() => dispose());

  userEvent.click(host.querySelector(".oc-popover__trigger")!);
  await settle();

  const wrapper = target.querySelector<HTMLElement>("[data-o-overlay]");
  assert.ok(wrapper, "overlay portalled into the custom target");
  assert.equal(wrapper.parentNode, target);
  const content = wrapper.querySelector<HTMLElement>(".oc-popover")!;
  for (const element of [wrapper, content]) {
    assert.equal(element.style.getPropertyValue("--theme-color"), "rebeccapurple");
    assert.equal(element.style.getPropertyValue("--theme-space"), "8px");
  }
  assert.equal(target.style.getPropertyValue("--theme-color"), "");
  assert.equal(target.style.getPropertyValue("--theme-space"), "");
  assert.equal(target.style.getPropertyValue("--target-only"), "keep");
  assert.equal(document.body.style.getPropertyValue("--theme-color"), "");
});
