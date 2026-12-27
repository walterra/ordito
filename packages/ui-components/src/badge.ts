/**
 * `badge()` — a small status pill.
 *
 * ```ts
 * import { badge } from "@orditojs/ui-components";
 *
 * badge({ tone: "success", children: "Live" });
 * // => <span class="oc-badge oc-badge--success">Live</span>
 * ```
 */
import { html, type TemplateResult } from "@orditojs/core";
import { cls, cx } from "./classes.ts";

/** The badge tones the CSS system ships. */
export type BadgeTone = "neutral" | "primary" | "success" | "warning" | "danger" | "info";

/** Options for {@link badge}. */
export interface BadgeOptions {
  /** Color tone; `"neutral"` is the default outline style. */
  tone?: BadgeTone;
  /** Badge content: text or a {@link TemplateResult}. */
  children?: unknown;
  /** Extra classes appended after the semantic ones. */
  class?: string;
}

/**
 * A status badge. See the module docs for the usage snippet.
 */
export function badge(options: BadgeOptions = {}): TemplateResult {
  const { tone = "neutral", children, class: extra } = options;
  const className = cls(
    cx("oc-badge", tone === "neutral" ? "" : `oc-badge--${tone}`, extra),
  );
  return html`<span class="${className}">${children ?? ""}</span>`;
}