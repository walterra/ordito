/**
 * ordito compiler — template factories compiled from markup strings.
 *
 * {@link compile} parses the markup ONCE (pure string work in
 * {@link parseMarkup} — no DOM during parsing) and returns a factory. Every
 * factory call instantiates fresh DOM nodes and wires one binding per
 * interpolation, with semantics identical to the `html` runtime in
 * `src/dom/template.ts`:
 *
 * 1. Signal/Computed (has `.peek`) — reactive binding: text slots set
 *    `textContent` via an effect; attribute slots set/remove the attribute
 *    (falsy/undefined removes it) — except `style`, which is written through
 *    CSSOM (`element.style.cssText`) and cleared to empty declarations, so
 *    bindings survive strict-CSP hosts (same rule as `src/dom/template.ts`);
 *    `<input value=sig>` and
 *    `<textarea value=sig>` are two-way (DOM property + "input" write-back
 *    through `signal.set`).
 * 2. Plain function — event listener on an `on*` attribute (`onclick` ->
 *    `click`); removed on dispose. Throws elsewhere.
 * 3. TemplateResult — nested insertion; disposal cascades (disposing the
 *    parent template disposes every nested one).
 * 4. Array — whole-list rendering; re-renders when a signal of an array
 *    changes (no keyed diffing — same limitation as `html`). Plain arrays
 *    render once. TemplateResult items are disposed with the list.
 * 5. Anything else — `String(value)` in text position; attribute value in
 *    attribute position (`undefined`/`null` remove the attribute; for
 *    `style` they clear `cssText` instead).
 * 6. `ref` attribute — a ref directive, not an attribute: the value must be
 *    a callback, called with the element when the factory output is
 *    instantiated and with `null` (or with its returned cleanup function)
 *    when the template is disposed. Same contract as the `html` runtime.
 *
 * Effects and listeners live in a per-invocation effect scope; the returned
 * {@link TemplateResult.dispose} is idempotent and cascades.
 *
 * The binding logic below is deliberately duplicated from
 * `src/dom/template.ts` (~80 lines); the two paths MUST stay semantically
 * identical. The runtime keeps its helpers private, so they cannot be shared
 * without refactoring the runtime itself.
 *
 * `document` is expected from the environment (browser, or jsdom in tests)
 * at factory-call time — the same assumption `src/dom/template.ts` makes.
 */
import { effect } from "../kernel/effect.ts";
import { effectScope, type Scope } from "../kernel/scope.ts";
import {
  prepareAdoption,
  takeAdoptRoot,
  type TemplateRef,
  type TemplateResult,
} from "../dom/template.ts";
import { parseMarkup, type Program } from "./parse.ts";

/** The runtime's interpolation sentinel, for whole-attribute values. */
const SENTINEL = "\uE000";
const SENTINEL_FULL_RE = /^\uE000(\d+)\uE000$/;

/** A Signal or Computed: a zero-arg function carrying an untracked `peek`. */
interface Reactive {
  (): unknown;
  peek(): unknown;
}

/** An attribute slot on an instantiated node. */
interface AttrSlot {
  readonly element: Element;
  readonly name: string;
  readonly index: number;
}

/** A text slot: the empty text node standing in for the interpolation. */
interface TextSlot {
  readonly marker: Text;
  readonly index: number;
}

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

/**
 * `<input value=sig>` / `<textarea value=sig>`: property binding + write-back.
 * Keep in sync with the same-named function in src/dom/template.ts.
 */
function bindTwoWay(element: Element, source: Reactive, scope: Scope): void {
  const writer = (source as { set?: unknown }).set;
  if (typeof writer !== "function") {
    throw new Error(
      "ordito: two-way bindings on input/textarea require a writable signal, not a computed",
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
 * re-rendering the whole list whenever `source` changes. Keep in sync with
 * the same-named function in src/dom/template.ts.
 */
function bindList(
  marker: Text,
  items: readonly unknown[],
  source: Reactive | null,
  owned: TemplateResult[],
): void {
  /** item identity -> the DOM nodes currently representing it */
  const cache = new Map<unknown, Node[]>();
  /** item order of the last render */
  let order: unknown[] = [];

  const render = (list: readonly unknown[]): void => {
    const parent = marker.parentNode;
    if (parent === null) return;
    // Detach everything from the previous render.
    for (const item of order) {
      for (const node of cache.get(item) ?? []) parent.removeChild(node);
    }
    // Re-insert in list order, reusing adopted nodes by identity.
    const present = new Set<unknown>();
    order = [];
    for (const item of list) {
      present.add(item);
      let nodes = cache.get(item);
      if (nodes === undefined) {
        nodes = isTemplateResult(item)
          ? [...item.fragment.childNodes]
          : [document.createTextNode(String(item))];
        cache.set(item, nodes);
        if (isTemplateResult(item)) owned.push(item);
      }
      for (const node of nodes) parent.insertBefore(node, marker);
      order.push(item);
    }
    // Evict and dispose templates whose items left the list.
    for (const [item, nodes] of [...cache]) {
      if (present.has(item)) continue;
      cache.delete(item);
      if (isTemplateResult(item)) item.dispose();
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

/**
 * Wire one `ref` binding. Keep in sync with the same-named function in
 * src/dom/template.ts.
 */
function bindRef(
  element: Element,
  callback: (element: Element | null) => (() => void) | void,
  scope: Scope,
): void {
  const cleanup = callback(element);
  scope.onDispose(() => {
    if (typeof cleanup === "function") cleanup();
    else callback(null);
  });
}

/** Wire one attribute slot. Keep in sync with src/dom/template.ts. */
function applyAttr(slot: AttrSlot, values: readonly unknown[], scope: Scope): void {
  const { element, name } = slot;
  const value = values[slot.index];
  if (name === "ref") {
    if (typeof value !== "function" || isReactive(value)) {
      throw new Error(
        "ordito: the ref attribute requires a plain callback function (signals, lists and templates are not refs)",
      );
    }
    bindRef(element, value as TemplateRef, scope);
    return;
  }
  if (isReactive(value)) {
    if (name === "value" && (element.tagName === "INPUT" || element.tagName === "TEXTAREA")) {
      bindTwoWay(element, value, scope);
    } else {
      // `style` writes go through CSSOM (`cssText`), never setAttribute:
      // strict-CSP hosts silently refuse `setAttribute("style", …)`.
      // Falsy clears the declarations. Keep in sync with src/dom/template.ts.
      const isStyle = name === "style";
      effect(() => {
        const next = value();
        if (isStyle) {
          (element as HTMLElement).style.cssText = next ? String(next) : "";
        } else if (next) {
          element.setAttribute(name, String(next));
        } else {
          element.removeAttribute(name);
        }
      });
    }
    return;
  }
  if (typeof value === "function") {
    if (name.length <= 2 || !name.startsWith("on")) {
      throw new Error(
        `ordito: plain functions are only supported as event listeners on on* attributes (got "${name}")`,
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
      "ordito: templates and lists are only supported in text position, not as attribute values",
    );
  }
  if (name === "style") {
    // Same CSP rule as the reactive path above: style goes through CSSOM.
    // null/undefined clears the declarations rather than removing the
    // attribute. Keep in sync with src/dom/template.ts.
    (element as HTMLElement).style.cssText =
      value === undefined || value === null ? "" : String(value);
  } else if (value === undefined || value === null) {
    element.removeAttribute(name);
  } else {
    element.setAttribute(name, String(value));
  }
}

/** Wire one text slot. Keep in sync with src/dom/template.ts. */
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
      "ordito: plain functions are only valid as event listeners on on* attributes, not as text content",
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
 * Instantiate `program` into `parent`, recording attribute and text slots as
 * they are built. Literal attributes become real attributes immediately;
 * sentinel values are captured as slots and left unset (matching the
 * `html` runtime, which strips slot attributes before applying values).
 */
function instantiate(
  program: Program,
  parent: Node,
  attrs: AttrSlot[],
  texts: TextSlot[],
): void {
  for (const node of program) {
    if (node.kind === "text") {
      parent.appendChild(document.createTextNode(node.text));
    } else if (node.kind === "slot") {
      const marker = document.createTextNode("");
      parent.appendChild(marker);
      texts.push({ marker, index: node.index });
    } else {
      const element = document.createElement(node.tag);
      parent.appendChild(element);
      for (const [name, value] of node.attrs) {
        const match = SENTINEL_FULL_RE.exec(value);
        if (match !== null) {
          attrs.push({ element, name, index: Number(match[1]) });
        } else if (name === "style") {
          // Literal styles go through CSSOM so strict-CSP hosts
          // (`style-src` without `'unsafe-inline'`) don't silently drop
          // them — the same rule as applyAttr and hoistStyleAttrs in
          // src/dom/template.ts.
          (element as HTMLElement).style.cssText = value;
        } else {
          element.setAttribute(name, value);
        }
      }
      instantiate(node.children, element, attrs, texts);
    }
  }
}

/**
 * Build a throwaway skeleton fragment for `program` shaped exactly like an
 * `html` skeleton: literal text nodes, empty markers for slots, and
 * sentinel attribute values left in place for slot collection. Used by the
 * adopt (hydration) path only.
 */
function buildSkeleton(program: Program, parent: Node): void {
  for (const node of program) {
    if (node.kind === "text") {
      parent.appendChild(document.createTextNode(node.text));
    } else if (node.kind === "slot") {
      // The sentinel keeps slot markers recognizable to slot collection,
      // exactly like the `html` runtime's skeletons.
      parent.appendChild(document.createTextNode(`${SENTINEL}${node.index}${SENTINEL}`));
    } else {
      const element = document.createElement(node.tag);
      parent.appendChild(element);
      for (const [name, value] of node.attrs) {
        if (name === "style" && SENTINEL_FULL_RE.exec(value) === null) {
          // Hoist literal styles into CSSOM (never the attribute), same
          // rule as hoistStyleAttrs in src/dom/template.ts; the alignment
          // matcher then doesn't require a style attribute on the DOM side.
          // Sentinel (slot) style attributes stay raw for slot collection.
          element.style.cssText = value;
        } else {
          element.setAttribute(name, value);
        }
      }
      buildSkeleton(node.children, element);
    }
  }
}

/**
 * Compile `markup` once and return a factory. Each call with `values`
 * instantiates fresh DOM nodes, wires the bindings listed above, and returns
 * a {@link TemplateResult} whose `dispose()` is idempotent and cascades to
 * nested templates. Throws at compile time on malformed markup, and at call
 * time on invalid bindings (e.g. a plain function outside an `on*`
 * attribute).
 *
 * When called inside `renderForAdoption` (src/ssr/hydrate.ts) — the first
 * such call only — the factory instead ADOPTS onto the existing DOM: nodes
 * are matched against the server-rendered markup and bindings are wired onto
 * them, exactly like the `html` runtime in adopt mode.
 */
export function compile(markup: string): (values: unknown[]) => TemplateResult {
  const program = parseMarkup(markup); // parse once; no DOM here

  return (values: unknown[]): TemplateResult => {
    // One-shot adoption root armed by renderForAdoption (src/ssr/hydrate.ts).
    const adoptRoot = takeAdoptRoot();
    const scope = effectScope();
    try {
      return scope.run(() => {
        const fragment = document.createDocumentFragment();
        const attrs: AttrSlot[] = [];
        const texts: TextSlot[] = [];
        if (adoptRoot !== null) {
          // Adopt mode: shape the program into a throwaway skeleton, then
          // align it onto the existing DOM (identity-preserving).
          buildSkeleton(program, fragment);
          const adopted = prepareAdoption(fragment, values, adoptRoot);
          attrs.push(...adopted.attrs);
          texts.push(...adopted.texts);
        } else {
          instantiate(program, fragment, attrs, texts);
        }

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
  };
}