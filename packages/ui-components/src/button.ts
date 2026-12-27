/**
 * `button()` — the kit's button component.
 *
 * Renders a `<button>` with the semantic `oc-btn` classes: a bare secondary
 * button, `oc-btn--primary` / `oc-btn--ghost` / `oc-btn--danger` variants,
 * and a `disabled` state that sets the real `disabled` attribute (plus
 * `aria-disabled` and `oc-btn--disabled` for styling). Keyboard-complete by
 * construction: it is a native button, so Enter/Space fire it.
 *
 * ```ts
 * import { button } from "@orditojs/ui-components";
 *
 * button({
 *   variant: "primary",
 *   onclick: () => save(),
 *   children: "Save",
 * });
 * // => <button class="oc-btn oc-btn--primary" type="button">Save</button>
 * ```
 */
import { html, type TemplateResult } from "@orditojs/core";
import { cls, cx } from "./classes.ts";

/** The visual variants the kit ships; app classes can extend via `class`. */
export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";

/** Options for {@link button}. */
export interface ButtonOptions {
  /** Visual variant. Defaults to the bare secondary look. */
  variant?: ButtonVariant;
  /** Disable the button: sets `disabled`, `aria-disabled` and the disabled class. */
  disabled?: boolean;
  /** Click handler (a real `onclick` listener on the native button). */
  onclick?: (event: MouseEvent) => void;
  /** Native button type. Defaults to `"button"` (never submits a form by accident). */
  type?: "button" | "submit" | "reset";
  /** Extra classes appended after the semantic ones. */
  class?: string;
  /** Button content: text, a {@link TemplateResult}, or an array of either. */
  children?: unknown;
}

/**
 * The kit's button. See the module docs for the usage snippet.
 */
export function button(options: ButtonOptions = {}): TemplateResult {
  const { variant, disabled = false, onclick, type = "button", class: extra, children } = options;
  const className = cls(
    cx(
      "oc-btn",
      variant === "primary" ? "oc-btn--primary" : "",
      variant === "secondary" ? "oc-btn--secondary" : "",
      variant === "ghost" ? "oc-btn--ghost" : "",
      variant === "danger" ? "oc-btn--danger" : "",
      disabled ? "oc-btn--disabled" : "",
      extra,
    ),
  );
  return html`<button
    class="${className}"
    type="${type}"
    disabled=${disabled ? "" : undefined}
    aria-disabled=${disabled ? "true" : undefined}
    onclick=${
      // Browsers suppress clicks on disabled buttons; keep that contract
      // even when events are dispatched directly (tests, synthetic events).
      onclick === undefined || disabled === true ? undefined : (event: MouseEvent) => onclick(event)
    }
  >${children ?? ""}</button>`;
}