/**
 * `field()` — the eddo payoff: a label + control + ranked-error wrapper
 * wired straight to a {@link FormApi} field from `createForm`.
 *
 * The wrapper renders the label, the control (two-way bound to the
 * field's value signal), the field's ranked error channel
 * (`fields.<name>.error` — client beats async beats server, resolved
 * channels clear), an `aria-invalid`/`aria-describedby` pair, and a dirty
 * indicator that toggles with the field's dirty computed. Everything is
 * reactive: type into the control and the form state, dirty flag and error
 * channel all follow without any wiring on the app side.
 *
 * ```ts
 * import { createForm, object, string } from "@orditojs/core";
 * import { field } from "@orditojs/ui-components";
 *
 * const form = createForm(object({ email: string() }), { url: "/api/signup" });
 *
 * html`<form onsubmit=${...}>
 *   ${field({ form, name: "email", label: "Email", type: "email" })}
 *   <button type="submit">Sign up</button>
 * </form>`;
 * ```
 */
import { computed, html, type FormApi, type TemplateResult } from "@orditojs/core";
import { cls, cx } from "./classes.ts";

/** Input controls `field()` can render. */
export type FieldType = "text" | "email" | "password" | "number" | "tel" | "url" | "textarea";

/** Options for {@link field}. */
export interface FieldOptions<T, K extends keyof T> {
  /** The form owning the field (from `createForm`). */
  form: FormApi<T>;
  /** The field's key in `form.fields`. Must name a scalar field. */
  name: K;
  /** The visible label. */
  label: string;
  /** Control type. `"textarea"` renders a `<textarea>`. Defaults to `"text"`. */
  type?: FieldType;
  /** Placeholder forwarded to the control. */
  placeholder?: string;
  /** Extra classes appended after the semantic ones. */
  class?: string;
}

/** Monotonic id source — SSR-safe (no document access at module level). */
let fieldSeq = 0;

/**
 * The two-way binding target for a field's control: a reactive view of the
 * field's value signal that normalizes `undefined` to `""` (the html
 * runtime's input binding stringifies the signal, and an untouched field
 * holds `undefined`). Writes go straight back to the field's value signal,
 * so typing drives the form state and form state (validate/reset/server
 * flows) drives the control — no mirror effects, no feedback loops.
 */
function controlBinding(leaf: {
  value: { (): unknown; peek(): unknown; set(value: string): void };
}): {
  (): string;
  peek(): string;
  set(value: string): void;
} {
  const read = (): string => String(leaf.value() ?? "");
  const fn = (): string => read();
  return Object.assign(fn, {
    peek: (): string => String(leaf.value.peek() ?? ""),
    set: (value: string): void => {
      leaf.value.set(value);
    },
  });
}

/**
 * A reactive form field. See the module docs for the usage snippet.
 */
export function field<T extends Record<string, unknown>, K extends keyof T>(
  options: FieldOptions<T, K>,
): TemplateResult {
  const { form, name, label, type = "text", placeholder, class: extra } = options;
  const api = form.fields[name] as unknown;
  if (
    typeof api !== "object" ||
    api === null ||
    !("value" in api) ||
    !("error" in api) ||
    !("dirty" in api)
  ) {
    throw new Error(
      `@orditojs/ui-components: field() wires scalar fields; "${String(name)}" is an array/object field — render its leaves with field() instead`,
    );
  }
  const leaf = api as {
    value: { (): unknown; peek(): unknown; set(value: string): void };
    error: { (): string | undefined };
    dirty: { (): boolean };
    touched: { (): boolean };
  };

  const id = `oc-field-${(fieldSeq += 1)}`;
  const errorId = `${id}-error`;
  const binding = controlBinding(leaf);

  const wrapperClass = computed(() =>
    cls(cx("oc-field", leaf.dirty() ? "oc-field--dirty" : "", extra)),
  );
  const errorText = computed(() => leaf.error() ?? "");
  const invalid = computed(() => (leaf.error() === undefined ? undefined : "true"));
  // NB: the html runtime strips falsy attribute values — the hidden state
  // must interpolate a truthy string ("true"), never "".
  const dirtyHidden = computed(() => (leaf.dirty() ? undefined : "true"));

  const control =
    type === "textarea"
      ? html`<textarea
          class="oc-field__input"
          id="${id}"
          aria-invalid="${invalid}"
          aria-describedby="${errorId}"
          value="${binding}"
        >${binding.peek()}</textarea>`
      : html`<input
          class="oc-field__input"
          id="${id}"
          type="${type}"
          placeholder="${placeholder ?? undefined}"
          aria-invalid="${invalid}"
          aria-describedby="${errorId}"
          value="${binding}"
        />`;

  return html`<div class="${wrapperClass}">
    <label class="oc-field__label" for="${id}">${label}</label>
    ${control}
    <span class="oc-field__dirty" aria-hidden="true" hidden="${dirtyHidden}">edited</span>
    <span class="oc-field__error" id="${errorId}" role="alert">${errorText}</span>
  </div>`;
}