/**
 * dropdown: keyboard nav selects, overlay positions (via the injected
 * measurement seam), aria wiring, disposal on close.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { TemplateResult } from "@orditojs/core";
import { signal } from "@orditojs/core";
import { render, userEvent, settle } from "@orditojs/core/testing";
import { dropdown } from "../src/dropdown.ts";
import { setup } from "./helpers.ts";

interface Harness {
  open: ReturnType<typeof signal<boolean>>;
  selected: string[];
  closes: number;
  dispose: () => void;
}

function makeHarness(): Harness {
  const state: Harness = {
    open: signal(false),
    selected: [],
    closes: 0,
    dispose: () => {},
  };
  const items = [
    { label: "Rename", onselect: () => state.selected.push("Rename") },
    { label: "Duplicate", onselect: () => state.selected.push("Duplicate") },
    { label: "Delete", onselect: () => state.selected.push("Delete"), disabled: true },
  ];
  return state;
}

test("dropdown: trigger toggles open; menu portals with menu/menuitem roles; disposal on close", async () => {
  const { document, host } = setup();
  const h = makeHarness();
  const { dispose } = render(
    (): TemplateResult =>
      dropdown({
        open: h.open,
        onClose: () => {
          h.closes += 1;
          h.open.set(false);
        },
        label: "Actions",
        items: [
          { label: "Rename", onselect: () => h.selected.push("Rename") },
          { label: "Duplicate", onselect: () => h.selected.push("Duplicate") },
          { label: "Delete", onselect: () => h.selected.push("Delete"), disabled: true },
        ],
      }),
    { container: host },
  );
  h.dispose = dispose;
  const trigger = document.querySelector<HTMLButtonElement>(".oc-dropdown__trigger")!;
  assert.equal(trigger.getAttribute("aria-haspopup"), "menu");
  assert.equal(trigger.getAttribute("aria-expanded"), "false");

  userEvent.click(trigger);
  await settle();
  assert.equal(h.open(), true);
  assert.equal(trigger.getAttribute("aria-expanded"), "true");

  const menu = document.body.querySelector<HTMLElement>("[role='menu']");
  assert.ok(menu, "menu portalled into body");
  const rows = [...menu.querySelectorAll("[role='menuitem']")];
  assert.equal(rows.length, 3);
  assert.equal(rows[2]?.getAttribute("aria-disabled"), "true");
  assert.ok(menu.classList.contains("oc-dropdown__menu"));
  // The fixed wrapper (the stacking context) carries the dropdown layer.
  const wrapper = document.body.querySelector<HTMLElement>("[data-o-overlay]")!;
  assert.equal(wrapper.style.zIndex, "var(--oc-z-dropdown)");

  // Clicking the disabled row is inert; clicking Rename selects + closes.
  userEvent.click(rows[2]!);
  await settle();
  assert.deepEqual(h.selected, []);
  userEvent.click(rows[0]!);
  await settle();
  assert.deepEqual(h.selected, ["Rename"]);
  assert.equal(h.closes, 1);
  assert.equal(h.open(), false);
  assert.equal(document.body.querySelector("[role='menu']"), null, "menu disposed on close");

  h.dispose();
});

test("dropdown: ArrowDown/ArrowUp move the highlight (skipping disabled), Enter selects", async () => {
  const { document, host, fire, key } = setup();
  const open = signal(false);
  const selected: string[] = [];
  const { dispose } = render(
    (): TemplateResult =>
      dropdown({
        open,
        onClose: () => open.set(false),
        items: [
          { label: "One", onselect: () => selected.push("One") },
          { label: "Two", onselect: () => selected.push("Two") },
          { label: "Three", onselect: () => selected.push("Three"), disabled: true },
        ],
      }),
    { container: host },
  );
  const trigger = host.querySelector<HTMLButtonElement>(".oc-dropdown__trigger")!;
  userEvent.click(trigger);
  await settle();

  const menu = document.body.querySelector<HTMLElement>("[role='menu']")!;
  const highlighted = (): number =>
    [...menu.querySelectorAll("[role='menuitem']")].findIndex((el) =>
      el.hasAttribute("data-highlighted"),
    );

  // No highlight yet.
  assert.equal(highlighted(), -1);

  // ArrowDown → first item.
  fire(menu, key("ArrowDown"));
  await settle();
  assert.equal(highlighted(), 0);

  // ArrowDown past the disabled third wraps to first... second is next.
  fire(menu, key("ArrowDown"));
  await settle();
  assert.equal(highlighted(), 1);
  fire(menu, key("ArrowDown"));
  await settle();
  assert.equal(highlighted(), 0, "disabled item skipped on wrap");

  // ArrowUp wraps backwards to the last enabled item.
  fire(menu, key("ArrowUp"));
  await settle();
  assert.equal(highlighted(), 1, "disabled item skipped going up");

  // Enter selects the highlighted item.
  fire(menu, key("Enter"));
  await settle();
  assert.deepEqual(selected, ["Two"]);
  assert.equal(open(), false);

  dispose();
});

test("dropdown: Escape closes via onClose", async () => {
  const { document, host, fire, key } = setup();
  const open = signal(false);
  let closes = 0;
  const { dispose } = render(
    (): TemplateResult =>
      dropdown({
        open,
        onClose: () => {
          closes += 1;
          open.set(false);
        },
        items: [{ label: "Only" }],
      }),
    { container: host },
  );
  userEvent.click(host.querySelector(".oc-dropdown__trigger")!);
  await settle();
  const menu = document.body.querySelector<HTMLElement>("[role='menu']")!;
  fire(menu, key("Escape"));
  await settle();
  assert.equal(closes, 1);
  assert.equal(open(), false);
  assert.equal(document.body.querySelector("[role='menu']"), null);
  dispose();
});

test("dropdown: overlay positions against the anchor through the measurement seam", async () => {
  const { document, host } = setup();
  const open = signal(false);
  const anchor = document.createElement("button");
  anchor.textContent = "anchor";
  host.appendChild(anchor);

  const { dispose } = render(
    (): TemplateResult =>
      dropdown({
        open,
        onClose: () => open.set(false),
        anchor,
        placement: "bottom-start",
        gap: 6,
        items: [{ label: "A" }, { label: "B" }],
        // Injected measurement seam: recorded rects, no layout needed.
        measure: () => ({
          anchor: { top: 100, left: 200, width: 80, height: 30 },
          overlay: { top: 0, left: 0, width: 160, height: 70 },
          viewport: { top: 0, left: 0, width: 1024, height: 768 },
        }),
      }),
    { container: host },
  );

  open.set(true);
  await settle();

  const overlay = document.body.querySelector<HTMLElement>("[data-o-overlay]")!;
  assert.ok(overlay, "overlay wrapper present");
  // bottom-start: y = anchor.top + anchor.height + gap = 100 + 30 + 6 = 136;
  // x = anchor.left = 200.
  assert.equal(overlay.style.top, "136px");
  assert.equal(overlay.style.left, "200px");

  dispose();
});

test("dropdown: custom target and CSS variables reach the overlay without mutating target", async (t) => {
  const { document, host } = setup();
  const target = document.createElement("section");
  target.style.setProperty("--target-only", "keep");
  document.body.appendChild(target);
  const anchor = document.createElement("button");
  host.appendChild(anchor);

  const open = signal(false);
  const { dispose } = render(
    (): TemplateResult =>
      dropdown({
        open,
        onClose: () => open.set(false),
        anchor,
        items: [{ label: "One" }],
        target,
        cssVariables: {
          "--theme-color": "rebeccapurple",
          "--theme-space": "8px",
        },
      }),
    { container: host },
  );
  t.after(() => dispose());

  open.set(true);
  await settle();

  const overlay = target.querySelector<HTMLElement>("[data-o-overlay]");
  assert.ok(overlay, "overlay portalled into the custom target");
  assert.equal(overlay.parentNode, target);
  const menu = overlay.querySelector<HTMLElement>("[role='menu']")!;
  for (const element of [overlay, menu]) {
    assert.equal(element.style.getPropertyValue("--theme-color"), "rebeccapurple");
    assert.equal(element.style.getPropertyValue("--theme-space"), "8px");
  }
  assert.equal(target.style.getPropertyValue("--theme-color"), "");
  assert.equal(target.style.getPropertyValue("--theme-space"), "");
  assert.equal(target.style.getPropertyValue("--target-only"), "keep");
  assert.equal(document.body.style.getPropertyValue("--theme-color"), "");
});
