/**
 * modal: opens via signal, portals into body, focus trapped (Tab cycles
 * inside), Escape closes + restores focus, portal disposal on close, aria
 * attributes present, scroll lock on/off.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { html, signal, type TemplateResult } from "@orditojs/core";
import { render, userEvent, settle } from "@orditojs/core/testing";
import { modal } from "../src/modal.ts";
import { setup } from "./helpers.ts";

test("modal: closed initially, opens via signal, aria attributes present", async () => {
  const { document, host, window } = setup();
  void window;
  const open = signal(false);
  const view = (): TemplateResult =>
    modal({ open, onClose: () => open.set(false), title: "Hello", children: "Body text" });
  const { dispose } = render(view, { container: host });

  assert.equal(document.body.querySelector(".oc-modal__overlay"), null);

  open.set(true);
  await settle();

  const overlay = document.body.querySelector<HTMLElement>(".oc-modal__overlay");
  assert.ok(overlay, "overlay portalled into body");
  const dialog = overlay.querySelector("[role='dialog']");
  assert.ok(dialog, "dialog rendered");
  assert.equal(dialog.getAttribute("aria-modal"), "true");
  assert.equal(dialog.getAttribute("aria-label"), "Hello");
  assert.ok(overlay.querySelector(".oc-modal__title")?.textContent?.includes("Hello"));
  assert.ok(overlay.querySelector(".oc-modal__body")?.textContent?.includes("Body text"));

  dispose();
});

test("modal: focus moves inside on open; Tab wraps last→first, Shift+Tab wraps first→last", async () => {
  const { document, host, fire, key } = setup();
  const open = signal(false);
  const view = (): TemplateResult =>
    modal({
      open,
      onClose: () => open.set(false),
      title: "T",
      children: html`<button type="button" id="b1">One</button><button type="button" id="b2">Two</button>`,
    });
  const { dispose } = render(view, { container: host });

  open.set(true);
  await settle();

  const overlay = document.body.querySelector<HTMLElement>(".oc-modal__overlay")!;
  const close = overlay.querySelector<HTMLElement>(".oc-modal__close")!;
  const b1 = overlay.querySelector<HTMLElement>("#b1")!;
  const b2 = overlay.querySelector<HTMLElement>("#b2")!;

  // Initial focus: the first focusable (the close button).
  assert.equal(document.activeElement, close);

  // Tab on the LAST focusable wraps to the first, with preventDefault.
  b2.focus();
  const tabAtEnd = key("Tab");
  fire(b2, tabAtEnd);
  assert.equal(tabAtEnd.defaultPrevented, true);
  assert.equal(document.activeElement, close);

  // Shift+Tab on the FIRST focusable wraps to the last.
  const shiftTab = key("Tab", { shiftKey: true });
  fire(close, shiftTab);
  assert.equal(shiftTab.defaultPrevented, true);
  assert.equal(document.activeElement, b2);

  dispose();
});

test("modal: Escape closes, portal is disposed, focus is restored", async () => {
  const { document, host, fire, key } = setup();
  const trigger = document.createElement("button");
  host.appendChild(trigger);
  trigger.focus();

  const open = signal(false);
  let closed = 0;
  const view = (): TemplateResult =>
    modal({
      open,
      onClose: () => {
        closed += 1;
        open.set(false);
      },
      title: "Bye",
    });
  const { dispose } = render(view, { container: host });

  open.set(true);
  await settle();
  assert.ok(document.body.querySelector(".oc-modal__overlay"));
  assert.equal(document.body.style.overflow, "hidden", "scroll locked while open");

  const overlay = document.body.querySelector<HTMLElement>(".oc-modal__overlay")!;
  fire(document.activeElement ?? overlay, key("Escape"));
  await settle();

  assert.equal(closed, 1);
  assert.equal(document.body.querySelector(".oc-modal__overlay"), null, "portal disposed on close");
  assert.equal(document.body.style.overflow, "", "scroll lock released");
  assert.equal(document.activeElement, trigger, "focus restored to the opener");

  dispose();
});

test("modal: backdrop click closes; reopen works; render disposal tears down", async () => {
  const { document, host } = setup();
  const open = signal(false);
  const view = (): TemplateResult =>
    modal({ open, onClose: () => open.set(false), title: "Click" });
  const { dispose } = render(view, { container: host });

  open.set(true);
  await settle();
  let overlay = document.body.querySelector<HTMLElement>(".oc-modal__overlay")!;
  userEvent.click(overlay);
  await settle();
  assert.equal(open(), false, "backdrop click called onClose");

  // Reopen — the same component instance opens again cleanly.
  open.set(true);
  await settle();
  overlay = document.body.querySelector<HTMLElement>(".oc-modal__overlay")!;
  assert.ok(overlay);

  // Disposing the render tears the portal down.
  dispose();
  assert.equal(document.body.querySelector(".oc-modal__overlay"), null);
});

test("modal: lockScroll=false leaves body overflow alone", async () => {
  const { document, host } = setup();
  document.body.style.overflow = "auto";
  const open = signal(true);
  const view = (): TemplateResult =>
    modal({ open, onClose: () => {}, title: "x", lockScroll: false });
  const { dispose } = render(view, { container: host });
  await settle();
  assert.equal(document.body.style.overflow, "auto");
  dispose();
  assert.equal(document.body.style.overflow, "auto");
});

test("modal: custom target and CSS variables theme the overlay without mutating target", async (t) => {
  const { document, host } = setup();
  const target = document.createElement("section");
  target.style.setProperty("--target-only", "keep");
  document.body.appendChild(target);

  const open = signal(true);
  const { dispose } = render(
    (): TemplateResult =>
      modal({
        open,
        onClose: () => {},
        title: "Themed",
        target,
        cssVariables: {
          "--theme-color": "rebeccapurple",
          "--theme-space": "8px",
        },
      }),
    { container: host },
  );
  t.after(() => dispose());
  await settle();

  const overlay = target.querySelector<HTMLElement>(".oc-modal__overlay");
  assert.ok(overlay, "overlay portalled into the custom target");
  assert.equal(overlay.parentNode, target);
  const dialog = overlay.querySelector<HTMLElement>("[role='dialog']")!;
  for (const element of [overlay, dialog]) {
    assert.equal(element.style.getPropertyValue("--theme-color"), "rebeccapurple");
    assert.equal(element.style.getPropertyValue("--theme-space"), "8px");
  }
  assert.equal(target.style.getPropertyValue("--theme-color"), "");
  assert.equal(target.style.getPropertyValue("--theme-space"), "");
  assert.equal(target.style.getPropertyValue("--target-only"), "keep");
  assert.equal(document.body.style.getPropertyValue("--theme-color"), "");
});
