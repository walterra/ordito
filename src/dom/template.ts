/**
 * filament dom — the `html` tagged-template runtime.
 *
 * The static skeleton of each template literal is parsed once and cached in a
 * WeakMap keyed by the strings array identity; every invocation clones it and
 * resolves each interpolation into a fine-grained binding. All effects and
 * listeners a template creates live in a per-invocation kernel scope;
 * {@link TemplateResult.dispose} stops them.
 *
 * Limitations (v0.1):
 * - List bindings re-render the whole list on change — there is no keyed
 *   diffing, so item identity is not preserved across updates.
 * - Attribute slots must interpolate the whole attribute value; partial
 *   interpolations (`class="a${x}b"`) throw.
 * - Interpolating tags or attribute names (`<${Tag}>`, `<div ${attrs}>`) is
 *   not supported and throws.
 */
import { effect } from "../kernel/effect.ts";
import { effectScope, type Scope } from "../kernel/scope.ts";

/** Node kinds the runtime branches on (DOM constants, spelled locally). */
const ELEMENT = 1;
const TEXT = 3;

/** Private-use sentinel wrapping each interpolation index in the markup. */
const SENTINEL = "\uE000";
const SENTINEL_RE = /\uE000(\d+)\uE000/g;
const SENTINEL_FULL_RE = /^\uE000(\d+)\uE000$/;

/** A rendered template: the DOM tree plus teardown for everything it owns. */
export interface TemplateResult {
  /** The rendered tree. Moving its children (e.g. via mount) adopts them. */
  readonly fragment: DocumentFragment;
  /** Tear down every effect and listener this template created. Idempotent. */
  dispose(): void;
}

/** A Signal or Computed: a zero-arg function carrying an untracked `peek`. */
interface Reactive {
  (): unknown;
  peek(): unknown;
}

/** Parsed skeleton, cached per template literal (keyed by strings identity). */
const skeletons = new WeakMap<TemplateStringsArray, Node>();

function isReactive(value: unknown): value is Reactive {
  return (
    typeof value === "function" &&
    typeof (value as { peek?: unknown }).peek === "function"
  );
}

function isTemplateResult(value: unknown): value is TemplateResult {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { dispose?: unknown }).dispose === "function" &&
    (value as { fragment?: unknown }).fragment !== undefined
  );
}

/** Clone the cached skeleton for `strings` into a fresh fragment. */
function cloneSkeleton(strings: TemplateStringsArray): DocumentFragment {
  let skeleton = skeletons.get(strings);
  if (skeleton === undefined) {
    let markup = strings[0] ?? "";
    for (let i = 1; i < strings.length; i += 1) {
      markup += `${SENTINEL}${i - 1}${SENTINEL}${strings[i]}`;
    }
    const parsed = new DOMParser().parseFromString(markup, "text/html");
    skeleton = document.createDocumentFragment();
    for (const child of [...parsed.body.childNodes]) {
      skeleton.appendChild(child);
    }
    skeletons.set(strings, skeleton);
  }
  const fragment = document.createDocumentFragment();
  fragment.appendChild(skeleton.cloneNode(true));
  return fragment;
}

/** One attribute interpolation site on a cloned skeleton. */
interface AttrSlot {
  readonly element: Element;
  readonly name: string;
  readonly index: number;
}

/** One text interpolation site on a cloned skeleton. */
interface TextSlot {
  /** Empty text node standing in for the interpolation. */
  readonly marker: Text;
  readonly index: number;
}

/**
 * Walk a cloned skeleton, replacing every sentinel with a slot: the
 * attribute value is captured and removed, and text sentinels split their
 * text node so the marker lands exactly where the interpolation was.
 */
function collectSlots(root: Node): { attrs: AttrSlot[]; texts: TextSlot[] } {
  const attrs: AttrSlot[] = [];
  const texts: TextSlot[] = [];

  const splitTextNode = (node: Text): void => {
    const text = node.textContent ?? "";
    const parent = node.parentNode;
    if (parent === null || !text.includes(SENTINEL)) return;
    type Part = { readonly data: string } | { readonly index: number };
    const parts: Part[] = [];
    let last = 0;
    let match: RegExpExecArray | null;
    SENTINEL_RE.lastIndex = 0;
    while ((match = SENTINEL_RE.exec(text)) !== null) {
      if (match.index > last) parts.push({ data: text.slice(last, match.index) });
      parts.push({ index: Number(match[1]) });
      last = match.index + match[0].length;
    }
    if (last < text.length) parts.push({ data: text.slice(last) });
    for (const part of parts) {
      const replacement = document.createTextNode("data" in part ? part.data : "");
      parent.insertBefore(replacement, node);
      if (!("data" in part)) texts.push({ marker: replacement, index: part.index });
    }
    parent.removeChild(node);
  };

  const walk = (node: Node): void => {
    if (node.nodeType === ELEMENT) {
      const element = node as Element;
      if (element.tagName.includes(SENTINEL)) {
        throw new Error(
          "filament: interpolating a tag/element is not supported in v0.1",
        );
      }
      for (const name of element.getAttributeNames()) {
        if (name.includes(SENTINEL)) {
          throw new Error(
            "filament: interpolating an attribute name is not supported in v0.1",
          );
        }
        const value = element.getAttribute(name);
        if (value === null) continue;
        const match = SENTINEL_FULL_RE.exec(value);
        if (match !== null) {
          attrs.push({ element, name, index: Number(match[1]) });
          element.removeAttribute(name);
        } else if (value.includes(SENTINEL)) {
          throw new Error(
            `filament: only whole-attribute interpolations are supported (got a partial one in "${name}")`,
          );
        }
      }
      for (const child of [...element.childNodes]) walk(child);
    } else if (node.nodeType === TEXT) {
      splitTextNode(node as Text);
    } else {
      for (const child of [...node.childNodes]) walk(child);
    }
  };

  walk(root);
  return { attrs, texts };
}

/** `<input value=sig>` / `<textarea value=sig>`: property binding + write-back. */
function bindTwoWay(element: Element, source: Reactive, scope: Scope): void {
  const writer = (source as { set?: unknown }).set;
  if (typeof writer !== "function") {
    throw new Error(
      "filament: two-way bindings on input/textarea require a writable signal, not a computed",
    );
  }
  const set = writer as (value: string) => void;
  const control = element as HTMLInputElement;
  let writing = false;
  effect(() => {
    writing = true;
    try {
      control.value = String(source());
    } finally {
      writing = false;
    }
  });
  const onInput = (): void => {
    if (!writing) set(control.value);
  };
  element.addEventListener("input", onInput);
  scope.onDispose(() => {
    element.removeEventListener("input", onInput);
  });
}

/**
 * Render a list of items (primitives or TemplateResults) at `marker`,
 * re-rendering the whole list whenever `source` changes.
 *
 * Nested TemplateResults are owned by the list: they are disposed when the
 * list re-renders and when the owning scope is disposed.
 *
 * v0.1 limitation: there is no keyed diffing — every change replaces all
 * rendered nodes, so item identity (and any state held in them) is lost.
 */
function bindList(
  marker: Text,
  items: readonly unknown[],
  source: Reactive | null,
  owned: TemplateResult[],
): void {
  let rendered: Node[] = [];
  const render = (list: readonly unknown[]): void => {
    const parent = marker.parentNode;
    for (const node of rendered) parent?.removeChild(node);
    for (const nested of owned.splice(0)) nested.dispose();
    rendered = [];
    if (parent === null) return;
    const fresh: Node[] = [];
    for (const item of list) {
      if (isTemplateResult(item)) {
        owned.push(item);
        for (const child of [...item.fragment.childNodes]) fresh.push(child);
      } else {
        fresh.push(document.createTextNode(String(item)));
      }
    }
    for (const node of fresh) {
      parent.insertBefore(node, marker);
      rendered.push(node);
    }
  };
  render(items);
  if (source !== null) {
    effect(() => {
      const value = source();
      if (Array.isArray(value)) render(value);
    });
  }
}

function applyAttr(slot: AttrSlot, values: readonly unknown[], scope: Scope): void {
  const { element, name } = slot;
  const value = values[slot.index];
  if (isReactive(value)) {
    if (name === "value" && (element.tagName === "INPUT" || element.tagName === "TEXTAREA")) {
      bindTwoWay(element, value, scope);
    } else {
      effect(() => {
        const next = value();
        if (next) element.setAttribute(name, String(next));
        else element.removeAttribute(name);
      });
    }
    return;
  }
  if (typeof value === "function") {
    if (name.length <= 2 || !name.startsWith("on")) {
      throw new Error(
        `filament: plain functions are only supported as event listeners on on* attributes (got "${name}")`,
      );
    }
    const fn = value as () => void;
    const event = name.slice(2);
    const listener = (): void => {
      fn();
    };
    element.addEventListener(event, listener);
    scope.onDispose(() => {
      element.removeEventListener(event, listener);
    });
    return;
  }
  if (isTemplateResult(value) || Array.isArray(value)) {
    throw new Error(
      "filament: templates and lists are only supported in text position, not as attribute values",
    );
  }
  if (value === undefined || value === null) {
    element.removeAttribute(name);
  } else {
    element.setAttribute(name, String(value));
  }
}

function applyText(slot: TextSlot, values: readonly unknown[], owned: TemplateResult[]): void {
  const { marker } = slot;
  const value = values[slot.index];
  if (isReactive(value)) {
    // A reactive slot is either a list (signal/computed of an array) or a
    // text binding; the current value decides which, once.
    if (Array.isArray(value.peek())) {
      bindList(marker, value.peek() as readonly unknown[], value, owned);
    } else {
      effect(() => {
        marker.textContent = String(value());
      });
    }
    return;
  }
  if (typeof value === "function") {
    throw new Error(
      "filament: plain functions are only valid as event listeners on on* attributes, not as text content",
    );
  }
  if (isTemplateResult(value)) {
    owned.push(value);
    const parent = marker.parentNode;
    if (parent !== null) {
      parent.insertBefore(value.fragment, marker);
      parent.removeChild(marker);
    }
    return;
  }
  if (Array.isArray(value)) {
    bindList(marker, value, null, owned);
    return;
  }
  marker.textContent = String(value);
}

/**
 * Render `strings` with `values` interpolated into it and return the result.
 *
 * Binding rules per interpolated value:
 * 1. Signal/Computed — reactive: text slots update `textContent` via an
 *    effect; attribute slots set/remove the attribute (falsy/undefined
 *    removes it); `<input value=sig>` and `<textarea value=sig>` are
 *    two-way (DOM property + "input" write-back through `signal.set`).
 * 2. Plain function — event listener on an `on*` attribute (`onclick` →
 *    `click`); removed on dispose. In text position this throws.
 * 3. TemplateResult — its nodes are inserted here; disposal cascades:
 *    disposing the parent template disposes every nested one.
 * 4. Array — list rendering; re-renders the whole list when a signal of an
 *    array changes (no keyed diffing — see module docs). Plain arrays render
 *    once. List items that are TemplateResults are disposed with the list.
 * 5. Anything else — `String(value)` in text position; attribute value in
 *    attribute position (`undefined`/`null` remove the attribute).
 */
export function html(
  strings: TemplateStringsArray,
  ...values: unknown[]
): TemplateResult {
  const scope = effectScope();
  try {
    return scope.run(() => {
      const fragment = cloneSkeleton(strings);
      const { attrs, texts } = collectSlots(fragment);
      /** Nested TemplateResults owned by this one; disposed with it. */
      const owned: TemplateResult[] = [];
      scope.onDispose(() => {
        for (const nested of owned.splice(0)) nested.dispose();
      });
      for (const slot of attrs) applyAttr(slot, values, scope);
      for (const slot of texts) applyText(slot, values, owned);
      return { fragment, dispose: () => scope.dispose() };
    });
  } catch (error) {
    scope.dispose();
    throw error;
  }
}