/**
 * `navbar()` — a minimal application navbar.
 *
 * A `<nav>` with a brand link and a flat list of links. Keyboard-complete:
 * every entry is a native anchor.
 *
 * ```ts
 * import { navbar } from "@orditojs/ui-components";
 *
 * navbar({
 *   brand: "Acme",
 *   items: [
 *     { label: "Dashboard", href: "/" },
 *     { label: "Settings", href: "/settings" },
 *   ],
 * });
 * // => <nav class="oc-navbar">…<a class="oc-navbar__brand">Acme</a>…</nav>
 * ```
 */
import { html, type TemplateResult } from "@orditojs/core";
import { cls, cx } from "./classes.ts";

/** One navbar entry. */
export interface NavbarItem {
  /** Link text. */
  label: string;
  /** Link target. */
  href?: string;
  /** Extra classes on the link. */
  class?: string;
}

/** Options for {@link navbar}. */
export interface NavbarOptions {
  /** Brand shown at the left (rendered as a link to `"#"`). */
  brand?: string;
  /** The links, in order. */
  items?: readonly NavbarItem[];
  /** Extra classes appended after the semantic ones. */
  class?: string;
}

/**
 * A minimal navbar. See the module docs for the usage snippet.
 */
export function navbar(options: NavbarOptions = {}): TemplateResult {
  const { brand, items = [], class: extra } = options;
  const className = cls(cx("oc-navbar", extra));
  const links: TemplateResult[] = items.map((item) =>
    html`<li><a
      class="${cls(cx("oc-navbar__link", item.class))}"
      href="${item.href ?? "#"}"
    >${item.label}</a></li>`,
  );
  return html`<nav class="${className}">${
    brand === undefined ? "" : html`<a class="oc-navbar__brand" href="#">${brand}</a>`
  }<ul class="oc-navbar__list">${links}</ul></nav>`;
}