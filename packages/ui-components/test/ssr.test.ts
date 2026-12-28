/**
 * SSR safety: the module graph touches no DOM at import time, and every
 * static component render serializes through core's renderToString.
 *
 * The component imports run BEFORE any jsdom window is installed — if a
 * module accessed `document` at load time, this file would crash on the
 * import line itself.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createForm,
  html,
  object,
  renderToString,
  signal,
  string,
  type TemplateResult,
} from "@orditojs/core";
import { badge } from "../src/badge.ts";
import { button } from "../src/button.ts";
import { dropdown } from "../src/dropdown.ts";
import { field } from "../src/field.ts";
import { modal } from "../src/modal.ts";
import { navbar } from "../src/navbar.ts";
import { tabs } from "../src/tabs.ts";
import { uiStyles } from "../src/styles.ts";

test("uiStyles carries the stylesheet (same source as styles.css)", () => {
  assert.ok(uiStyles.startsWith("/*"));
  assert.ok(uiStyles.includes("--oc-color-primary"));
  assert.ok(uiStyles.includes(".oc-modal__overlay"));
  assert.ok(uiStyles.includes(".oc-dropdown__item--active"));
});

test("renderToString: every static component render serializes", async () => {
  // Install the DOM the html runtime needs for TEMPLATE INSTANTIATION —
  // after the imports above, proving module-level DOM safety.
  const { setup } = await import("./helpers.ts");
  setup();

  const form = createForm(object({ email: string() }), {
    url: "/api/x",
    fetchImpl: async () => new Response("{}", { status: 200 }),
  });

  const cases: Array<[string, TemplateResult]> = [
    ["button", button({ variant: "primary", children: "Save" })],
    ["badge", badge({ tone: "info", children: "beta" })],
    [
      "navbar",
      navbar({ brand: "Acme", items: [{ label: "Home", href: "/" }] }),
    ],
    [
      "tabs",
      tabs({
        active: signal("a"),
        tabs: [
          { id: "a", label: "A", content: "panel a" },
          { id: "b", label: "B", content: "panel b" },
        ],
      }),
    ],
    ["field", field({ form, name: "email", label: "Email" })],
    [
      "modal (closed)",
      modal({ open: signal(false), onClose: () => {}, title: "T" }),
    ],
    [
      "dropdown (closed)",
      dropdown({ open: signal(false), onClose: () => {}, items: [{ label: "x" }] }),
    ],
  ];

  for (const [name, result] of cases) {
    const markup = renderToString(result);
    assert.ok(markup.length > 0, `${name} serialized`);
    result.dispose();
  }

  // Spot-check the actual markup of a couple of components.
  const btn = renderToString(button({ variant: "danger", children: "Delete" }));
  assert.ok(btn.includes("oc-btn--danger"));
  assert.ok(btn.includes("Delete"));
  assert.ok(!btn.includes("disabled"), "enabled buttons carry no disabled attribute");

  const tabbed = renderToString(
    tabs({
      active: signal("x"),
      tabs: [{ id: "x", label: "Ex", content: "content x" }],
    }),
  );
  assert.ok(tabbed.includes("role=\"tablist\""));
  assert.ok(tabbed.includes("aria-selected=\"true\""));
  assert.ok(tabbed.includes("role=\"tabpanel\""));

  const renderedField = renderToString(
    field({ form, name: "email", label: "Email", type: "email" }),
  );
  assert.ok(renderedField.includes("Email"));
  assert.ok(renderedField.includes("type=\"email\""));
  assert.ok(!renderedField.includes("undefined"));

  // Control-attribute passthrough serializes too, and unset attrs stay out.
  const controlledField = renderToString(
    field({
      form,
      name: "email",
      label: "Email",
      control: { name: "email", maxlength: 64, autocomplete: "email", autofocus: true },
    }),
  );
  assert.ok(controlledField.includes("name=\"email\""));
  assert.ok(controlledField.includes("maxlength=\"64\""));
  assert.ok(controlledField.includes("autocomplete=\"email\""));
  assert.ok(controlledField.includes("autofocus"));
  assert.ok(!controlledField.includes("disabled"));
  assert.ok(!controlledField.includes("undefined"));

  const closedModal = renderToString(
    modal({ open: signal(false), onClose: () => {}, title: "T" }),
  );
  assert.ok(!closedModal.includes("role=\"dialog\""), "closed modal renders no dialog");

  const closedDropdown = renderToString(
    dropdown({ open: signal(false), onClose: () => {}, items: [{ label: "x" }] }),
  );
  assert.ok(closedDropdown.includes("oc-dropdown__trigger"));
  assert.ok(closedDropdown.includes("aria-expanded=\"false\""));
  assert.ok(!closedDropdown.includes("role=\"menu\""), "closed dropdown renders no menu");

  form.dispose();
});

test("renderToString: button content templates nest", () => {
  const markup = renderToString(
    button({ children: html`<strong>${"Save"}</strong>` }),
  );
  assert.ok(markup.includes("<strong>Save</strong>"));
});