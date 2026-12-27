/**
 * button: variants apply the semantic classes, the disabled state sets the
 * real attribute, clicks fire, class passthrough lands last. Badge and
 * navbar render their semantic markup too.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { html } from "@orditojs/core";
import { render, userEvent, settle } from "@orditojs/core/testing";
import { badge } from "../src/badge.ts";
import { button } from "../src/button.ts";
import { navbar } from "../src/navbar.ts";
import { setup } from "./helpers.ts";

test("button: each variant applies its semantic class", async () => {
  const { document, host } = setup();
  render(
    () =>
      html`<div>
        ${button({ children: "A" })}
        ${button({ variant: "primary", children: "B" })}
        ${button({ variant: "ghost", children: "C" })}
        ${button({ variant: "danger", children: "D" })}
      </div>`,
    { container: host },
  );
  const buttons = [...host.querySelectorAll<HTMLButtonElement>("button")];
  assert.equal(buttons.length, 4);
  assert.ok(buttons[0]?.classList.contains("oc-btn"));
  assert.equal(buttons[0]?.classList.contains("oc-btn--primary"), false);
  assert.ok(buttons[1]?.classList.contains("oc-btn--primary"));
  assert.ok(buttons[2]?.classList.contains("oc-btn--ghost"));
  assert.ok(buttons[3]?.classList.contains("oc-btn--danger"));
  // Native default type: never submits a form by accident.
  assert.equal(buttons[0]?.getAttribute("type"), "button");
});

test("button: disabled sets the attribute + class; onclick fires; class passthrough", async () => {
  const { document, host } = setup();
  void document;
  let clicks = 0;
  render(
    () =>
      html`<div>
        ${button({ onclick: () => (clicks += 1), children: "Go", class: "app-cta" })}
        ${button({ disabled: true, onclick: () => (clicks += 1), children: "No" })}
      </div>`,
    { container: host },
  );
  const [go, no] = [...host.querySelectorAll<HTMLButtonElement>("button")];
  userEvent.click(go!);
  await settle();
  assert.equal(clicks, 1);
  assert.ok(go!.classList.contains("app-cta"), "passthrough appended");
  assert.equal(go!.hasAttribute("disabled"), false);

  assert.equal(no!.hasAttribute("disabled"), true);
  assert.equal(no!.getAttribute("aria-disabled"), "true");
  assert.ok(no!.classList.contains("oc-btn--disabled"));
  userEvent.click(no!);
  await settle();
  assert.equal(clicks, 1, "disabled button does not fire");
});

test("badge: tone maps to the semantic class; neutral is the default", async () => {
  const { host } = setup();
  render(
    () =>
      html`<div>
        ${badge({ children: "New" })}
        ${badge({ tone: "success", children: "Live" })}
        ${badge({ tone: "danger", children: "Down" })}
      </div>`,
    { container: host },
  );
  const pills = [...host.querySelectorAll<HTMLElement>(".oc-badge")];
  assert.equal(pills.length, 3);
  assert.equal(pills[0]?.className, "oc-badge");
  assert.ok(pills[1]?.classList.contains("oc-badge--success"));
  assert.ok(pills[2]?.classList.contains("oc-badge--danger"));
  assert.equal(pills[1]?.textContent, "Live");
});

test("navbar: brand + links render the semantic structure", async () => {
  const { host } = setup();
  render(
    () =>
      navbar({
        brand: "Acme",
        items: [
          { label: "Home", href: "/" },
          { label: "Docs", href: "/docs", class: "extra" },
        ],
      }),
    { container: host },
  );
  const nav = host.querySelector("nav.oc-navbar")!;
  assert.ok(nav);
  assert.equal(nav.querySelector(".oc-navbar__brand")?.textContent, "Acme");
  const links = [...nav.querySelectorAll<HTMLAnchorElement>(".oc-navbar__link")];
  assert.equal(links.length, 2);
  assert.equal(links[0]?.getAttribute("href"), "/");
  assert.equal(links[0]?.textContent, "Home");
  assert.ok(links[1]?.classList.contains("extra"));
});