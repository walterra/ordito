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
 * channel all follow without any wiring on the app side. Genuine DOM
 * `input`/`change` events mark the field touched; programmatic value writes
 * and form-side updates do not.
 *
 * ```ts
 * import { createForm, object, string } from "@orditojs/core";
 * import { field } from "@orditojs/ui-components";
 *
 * const form = createForm(object({ email: string() }), { url: "/api/signup" });
 *
 * html`<form onsubmit=${...}>
 *   ${field({ form, name: "email", label: "Email", type: "email" })}
 *   ${field({ form, name: "remember", label: "Remember me", type: "checkbox" })}
 *   <button type="submit">Sign up</button>
 * </form>`;
 * ```
 *
 * `type: "checkbox"` is the boolean member of the set (schema side:
 * `boolean()`): the label wraps the control, the two-way wire is `checked`
 * ⇄ the field's boolean value (an untouched field renders unchecked and
 * writes real booleans once touched), and the dirty/ranked-error/aria
 * guarantees are identical — see {@link FieldType}.
 *
 * ## Forwarding control attributes and reaching the control
 *
 * `control` forwards the per-control attributes consumers commonly need
 * (`autofocus`, `name`, `maxlength`, `min`, `max`, `autocomplete`,
 * `readonly`, `disabled`) onto the rendered input/textarea; anything the
 * component owns (`value`/two-way binding, `class`, `id`, the aria pair)
 * stays unforwardable — the type rejects it and the runtime never reads
 * unknown keys. Every forwarded attribute lands as an HTML ATTRIBUTE, never
 * an IDL property: presence semantics match the html runtime's attribute
 * slots (and the server-side serializer), `[disabled]`/`[readonly]` CSS
 * selectors keep matching, and serializing the tree (`outerHTML`, SSR) shows
 * exactly what the DOM reports.
 *
 * ```ts
 * field({
 *   form, name: "title", label: "Title",
 *   control: { name: "title", maxlength: 120, autofocus: true },
 *   ref: (el) => el?.focus(), // microtask after render; null on dispose
 * });
 * ```
 */
import {
  computed,
  effect,
  effectScope,
  html,
  type FormApi,
  type TemplateResult,
} from "@orditojs/core";
import { cls, cx } from "./classes.ts";

/**
 * Input controls `field()` can render. `"checkbox"` binds a BOOLEAN form
 * field (`boolean()` in the schema): the label wraps the control and the
 * binding is `checked` ⇄ the field's value, not the text `value` wire —
 * see {@link field} for the guarantees it carries.
 */
export type FieldType = "text" | "email" | "password" | "number" | "tel" | "url" | "textarea" | "checkbox";

/**
 * Per-control attributes `field()` forwards onto the rendered control via
 * the `control` option. Declared as an explicit interface rather than
 * `Partial<Pick<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
 * …>>` because the union's key set is the intersection: `min`/`max` exist
 * on neither `<textarea>` nor `<select>`, `maxlength` on neither `<select>`
 * — a union `Pick` would not typecheck, and `field()` renders only
 * `<input>`/`<textarea>` anyway.
 *
 * Attribute semantics: each key becomes an HTML attribute when set (booleans
 * via presence, so `false`/omitted means absent). The component-owned
 * attributes — `value`, `class`, `id`, `aria-invalid`, `aria-describedby` —
 * are never forwarded and cannot be overridden.
 */
export interface FieldControlAttributes {
  /** Marks the control for autofocus on page load. */
  autofocus?: boolean;
  /** The control's form-submission name. */
  name?: string;
  /** Maximum input length (input/textarea). */
  maxlength?: number;
  /** Autocomplete token (e.g. `"email"`, `"name"`, `"off"`). */
  autocomplete?: string;
  /** Disables the control (e.g. locking a fieldset during submit). */
  disabled?: boolean;
  /** Read-only control the user cannot edit but the form still submits. */
  readonly?: boolean;
  /** Numeric/minimum bound (typed inputs). */
  min?: string | number;
  /** Numeric/maximum bound (typed inputs). */
  max?: string | number;
}

/** Options for {@link field}. */
export interface FieldOptions<T, K extends keyof T> {
  /** The form owning the field (from `createForm`). */
  form: FormApi<T>;
  /** The field's key in `form.fields`. Must name a scalar field. */
  name: K;
  /** The visible label. */
  label: string;
  /** Control type. `"textarea"` renders a `<textarea>`; `"checkbox"` binds a boolean field. Defaults to `"text"`. */
  type?: FieldType;
  /** Placeholder forwarded to the control (typed inputs only — never a checkbox). */
  placeholder?: string;
  /** Extra classes appended after the semantic ones. */
  class?: string;
  /**
   * Attributes forwarded onto the rendered control (see
   * {@link FieldControlAttributes}). Component-owned attributes (`value`,
   * `class`, `id`, the aria pair) are never overridden.
   */
  control?: FieldControlAttributes;
  /**
   * Ref callback for the rendered control element — the escape hatch for
   * anything the attributes can't express (focus, scroll, measuring).
   *
   * Lifecycle: called once with the control element on a microtask after
   * this field is constructed — by the time it runs, a synchronously
   * mounted template (`render`/`mount`) has the element in the document,
   * so `el.focus()` works directly. If the template is disposed before the
   * callback fires (constructed and thrown away), it never runs; otherwise
   * it is called once with `null` on dispose.
   */
  ref?: (el: HTMLInputElement | HTMLTextAreaElement | null) => void;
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
  touch?: () => void;
}): {
  (): string;
  peek(): string;
  set(value: string): void;
  touch(): void;
} {
  const read = (): string => String(leaf.value() ?? "");
  const fn = (): string => read();
  return Object.assign(fn, {
    peek: (): string => String(leaf.value.peek() ?? ""),
    set: (value: string): void => {
      leaf.value.set(value);
    },
    // Core's two-way binding calls this only from DOM input/change events.
    // Keeping it on the wrapper preserves event-only touched semantics.
    touch: (): void => leaf.touch?.(),
  });
}

/** Boolean attrs go by presence (the runtime strips falsy values). */
function presenceAttr(v: boolean | undefined): string | undefined {
  return v ? "true" : undefined;
}

/** The internal leaf shape the checkbox builder wires to. */
interface CheckboxLeaf {
  value: { (): unknown; peek(): unknown; set(value: unknown): void };
  error: { (): string | undefined };
  dirty: { (): boolean };
  touch?: () => void;
}

/**
 * The `type: "checkbox"` control: the boolean counterpart of the typed
 * input (issue #124).
 *
 * Same guarantees as every `field()` control — the label WRAPS the control,
 * `oc-field--dirty` tracks the field's dirty state (a check is an edit, an
 * uncheck is an edit back), the ranked error channel and the
 * `aria-invalid`/`aria-describedby` pair are wired to the checkbox itself.
 * The wire differs where a checkbox is a different animal:
 *
 * - the binding is `checked` ⇄ the field's value (a boolean), not the
 *   stringified `value` attribute of a text input;
 * - DOM → form rides a `change` listener (checkbox semantics) that touches
 *   the field and writes `el.checked` straight back;
 * - form → DOM is one effect mirroring the value into the `checked`
 *   property (form-side flows — reset, `setValues`, server corrections —
 *   move the control, exactly like typing does for a text field).
 *
 * An untouched boolean field holds `undefined` and renders unchecked; once
 * the user interacts, the value is always a real boolean (`false` included).
 * A REQUIRED `boolean()` schema only complains about that `undefined` on
 * the full parse (`validateAll`) — the same presence rule every scalar
 * field follows; a cleared field carries no error.
 */
function checkboxField(
  leaf: CheckboxLeaf,
  options: {
    label: string;
    class?: string | undefined;
    control: FieldControlAttributes;
    ref?: ((el: HTMLInputElement | HTMLTextAreaElement | null) => void) | undefined;
  },
): TemplateResult {
  const { label, class: extra, control, ref } = options;
  // The effect and the ref callback both outlive the template build, so the
  // whole field owns a scope: disposing the returned template stops the
  // mirroring effect too (the typed inputs' bindings live inside the html
  // runtime's own scopes; a checkbox needs one of its own).
  const scope = effectScope();
  try {
    return scope.run(() => {
      const id = `oc-field-${(fieldSeq += 1)}`;
      const errorId = `${id}-error`;
      // Only these keys are ever read off `control` — the component-owned
      // attribute set stays unforgeable at runtime, like the typed path.
      const wrapperClass = computed(() =>
        cls(cx("oc-field", "oc-field--checkbox", leaf.dirty() ? "oc-field--dirty" : "", extra)),
      );
      const errorText = computed(() => leaf.error() ?? "");
      const invalid = computed(() => (leaf.error() === undefined ? undefined : "true"));
      const dirtyHidden = computed(() => (leaf.dirty() ? undefined : "true"));

      // The initial state is STATIC markup (SSR/`outerHTML`-safe): the
      // attribute reflects the value at build time, and the effect below
      // keeps the live property in sync from then on.
      let box: HTMLInputElement | null = null;
      const controlTemplate = html`<input
        class="oc-field__input"
        id="${id}"
        type="checkbox"
        aria-invalid="${invalid}"
        aria-describedby="${errorId}"
        name="${control.name ?? undefined}"
        autocomplete="${control.autocomplete ?? undefined}"
        autofocus="${presenceAttr(control.autofocus)}"
        disabled="${presenceAttr(control.disabled)}"
        readonly="${presenceAttr(control.readonly)}"
        checked="${leaf.value.peek() === true ? "true" : undefined}"
        onchange="${(): void => {
          if (box !== null) {
            leaf.touch?.();
            leaf.value.set(box.checked);
          }
        }}"
      />`;
      // The control template's fragment holds exactly the control, and
      // interpolating it into the wrapper MOVES (never clones) the node —
      // this reference is the mounted element.
      box = controlTemplate.fragment.firstElementChild as HTMLInputElement;

      // Form → DOM: mirror the field's value into `checked`. One effect,
      // owned by this field's scope; `undefined` (untouched) renders
      // unchecked, `false` and `true` are the two checked states.
      effect(() => {
        if (box !== null) box.checked = leaf.value() === true;
      });

      const result = html`<div class="${wrapperClass}">
        <label class="oc-field__label">
          ${controlTemplate}
          ${label}
        </label>
        <span class="oc-field__dirty" aria-hidden="true" hidden="${dirtyHidden}">edited</span>
        <span class="oc-field__error" id="${errorId}" role="alert">${errorText}</span>
      </div>`;

      const deliver = ref !== undefined && box !== null;
      let disposed = false;
      let delivered = false;
      if (deliver) {
        // Same ref lifecycle as the typed path: microtask after construction,
        // `null` on dispose, cancelled if disposed before the callback fires.
        queueMicrotask(() => {
          if (disposed) return;
          delivered = true;
          ref?.(box);
        });
      }
      return {
        fragment: result.fragment,
        dispose: (): void => {
          if (disposed) return;
          disposed = true;
          if (delivered) ref?.(null);
          scope.dispose();
          result.dispose();
        },
      };
    });
  } catch (error) {
    scope.dispose();
    throw error;
  }
}

/**
 * A reactive form field. See the module docs for the usage snippet.
 */
export function field<T extends Record<string, unknown>, K extends keyof T>(
  options: FieldOptions<T, K>,
): TemplateResult {
  const { form, name, label, type = "text", placeholder, class: extra, ref } = options;
  // Only these keys are ever read off `control` — unknown keys a JS caller
  // slips in (id/class/value/aria-…) are ignored, so the component-owned
  // attribute set is unforgeable at runtime, not just at the type level.
  const control = options.control ?? {};
  // Boolean attrs go by presence (the runtime strips falsy values);
  // `maxlength={0}` is meaningful, so numeric attrs test for nullish only.
  const present = (v: boolean | undefined): string | undefined => (v ? "true" : undefined);
  const numeric = (v: string | number | undefined): string | undefined =>
    v === undefined ? undefined : String(v);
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
    value: { (): unknown; peek(): unknown; set(value: unknown): void };
    error: { (): string | undefined };
    dirty: { (): boolean };
    touched: { (): boolean };
    touch?: () => void;
  };

  // The checkbox carries the same guarantees as the typed inputs, but its
  // wire is `checked` (a boolean property + `change`), which the runtime's
  // `value` two-way binding cannot express — it gets its own builder.
  if (type === "checkbox") {
    return checkboxField(leaf, {
      label,
      class: extra,
      control,
      ref: ref as ((el: HTMLInputElement | HTMLTextAreaElement | null) => void) | undefined,
    });
  }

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

  const controlTemplate =
    type === "textarea"
      ? html`<textarea
          class="oc-field__input"
          id="${id}"
          aria-invalid="${invalid}"
          aria-describedby="${errorId}"
          name="${control.name ?? undefined}"
          maxlength="${numeric(control.maxlength)}"
          autocomplete="${control.autocomplete ?? undefined}"
          autofocus="${present(control.autofocus)}"
          disabled="${present(control.disabled)}"
          readonly="${present(control.readonly)}"
          value="${binding}"
        >${binding.peek()}</textarea>`
      : html`<input
          class="oc-field__input"
          id="${id}"
          type="${type}"
          placeholder="${placeholder ?? undefined}"
          aria-invalid="${invalid}"
          aria-describedby="${errorId}"
          name="${control.name ?? undefined}"
          maxlength="${numeric(control.maxlength)}"
          autocomplete="${control.autocomplete ?? undefined}"
          autofocus="${present(control.autofocus)}"
          disabled="${present(control.disabled)}"
          readonly="${present(control.readonly)}"
          min="${numeric(control.min)}"
          max="${numeric(control.max)}"
          value="${binding}"
        />`;

  // The single-element control template's fragment holds exactly the control;
  // interpolation into the wrapper below MOVES (never clones) the node, so
  // this reference stays the mounted element — the basis of the ref callback.
  const controlEl = controlTemplate.fragment.firstElementChild as
    | HTMLInputElement
    | HTMLTextAreaElement
    | null;

  const result = html`<div class="${wrapperClass}">
    <label class="oc-field__label" for="${id}">${label}</label>
    ${controlTemplate}
    <span class="oc-field__dirty" aria-hidden="true" hidden="${dirtyHidden}">edited</span>
    <span class="oc-field__error" id="${errorId}" role="alert">${errorText}</span>
  </div>`;

  if (ref === undefined || controlEl === null) {
    return result;
  }

  // Ref lifecycle: microtask after construction (a synchronous render/mount
  // has attached the element by then), `null` on dispose. Disposing before
  // the callback fires cancels it — the caller never saw the element, so it
  // must not see a phantom null either.
  let disposed = false;
  let delivered = false;
  queueMicrotask(() => {
    if (disposed) return;
    delivered = true;
    ref(controlEl);
  });

  return {
    fragment: result.fragment,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      if (delivered) ref(null);
      result.dispose();
    },
  };
}