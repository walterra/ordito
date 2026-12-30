/**
 * ordito dom — the `html` tagged-template runtime.
 *
 * The static skeleton of each template literal is parsed once and cached in a
 * WeakMap keyed by the strings array identity; every invocation clones it and
 * resolves each interpolation into a fine-grained binding. The clone is the
 * per-invocation state: everything mutable a template writes into (slots,
 * markers, effects, listeners) is created from the clone, never from the
 * cached skeleton, so a cached skeleton is safe to instantiate unlimited
 * times. Hits and misses are observable via parseCacheStats (src/devtools).
 * All effects and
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
 *
 * CSP note — `style` bindings go through CSSOM, never `setAttribute`:
 * strict-CSP hosts (`style-src` without `'unsafe-inline'`) silently refuse
 * `setAttribute("style", …)` and parsed `style="…"` attributes, so every
 * style write (static, reactive, and literal skeleton attributes — hoisted
 * into `cssText` when the cached skeleton is built) uses
 * `element.style.cssText`. Consequence: on CSP-strict pages
 * `getAttribute("style")` does not reflect `setAttribute` writes — none
 * happen — read styles through the CSSOM (`element.style`) instead.
 *
 * Adopt mode (internal, used by hydrate in src/ssr/hydrate.ts):
 * `renderForAdoption` arms a one-shot root so the next template invocation
 * binds onto existing server-rendered DOM instead of building fresh nodes.
 * A keyed-list slot (`keyed()` result, src/dom/keyed.ts) is matched against
 * the server's item nodes by their `data-okey` marker and adopted key by
 * key; `renderForAdoptionOn` arms a per-item adoption target so an
 * item's bindings are wired onto the adopted node itself.
 */
import { getAsyncContext, runWithContext } from "../kernel/async-context.ts";
import { effect } from "../kernel/effect.ts";
import { effectScope, type Scope } from "../kernel/scope.ts";
import { touchFromDomEvent } from "../kernel/dom-touch.ts";
import {
  recordParseCacheHit,
  recordParseCacheMiss,
} from "../devtools/parse-cache.ts";

/** Node kinds the runtime branches on (DOM constants, spelled locally). */
const ELEMENT = 1;
const TEXT = 3;

/**
 * The stable-identity marker `keyed()` stamps onto each item's single-element
 * root (`data-okey="<key>"`, src/dom/keyed.ts). `renderToString` serializes
 * it into the SSR markup; the hydration adopt matcher reads it back to pair
 * server item nodes with client keys. Single source of truth for the
 * attribute name — keyed.ts imports it from here.
 */
export const KEY_ATTR = "data-okey";

/** Is this DOM node a keyed-list item root stamped by `keyed()`? */
export function isKeyedItemNode(node: Node): boolean {
  return node.nodeType === ELEMENT && (node as Element).hasAttribute(KEY_ATTR);
}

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
  /**
   * Hydration hook, set only by keyed-list results (`keyed()`, src/dom/keyed.ts).
   * During `hydrate()`, a text slot carrying this result receives the
   * server-rendered item nodes (the nodes carrying `data-okey`, in DOM order,
   * already detached from the DOM); the hook seeds its entries from them so
   * matching keys adopt the server nodes — same Node objects, bindings wired
   * onto them — instead of re-rendering. Called at most once per result.
   */
  readonly adoptKeyed?: (nodes: readonly Node[]) => void;
}

/**
 * A `ref` binding callback: `html`\`<div ref=${fn}>`\`` calls `fn` with the
 * element when the template is instantiated, and calls it with `null` when
 * the owning template is disposed (directly, by cascade from a parent
 * template, or by a keyed/virtualized list evicting an item). Return a
 * cleanup function from the callback to have that function run at disposal
 * instead of the `null` call.
 *
 * Timing: ordito has no separate commit phase — instantiating a template
 * and mounting it are the same moment for the runtime — so the callback
 * fires when the element is created and fully wired, never against a
 * detached-and-never-mounted node's user code before it can be used.
 * In a keyed list the callback fires once per appearance and cleans up on
 * eviction.
 */
export type TemplateRef<T extends Element = Element> = (
  element: T | null,
) => (() => void) | void;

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

/**
 * Table-only root elements. The HTML parser drops `<tr>`/`<td>`/`<th>` (and
 * friends) when they appear outside a table context, so a template literal
 * whose root is one of these (`html`\`<tr>…`\``) must be parsed inside the
 * context the parser requires and then unwrapped back to the intended nodes.
 */
const TABLE_ROOT_RE = /^\s*<(tr|td|th|tbody|thead|tfoot|caption|colgroup|col)[\s/>]/i;

/** Parse `markup` into the nodes a template root should yield. */
function parseSkeletonNodes(markup: string): Node[] {
  const match = markup.match(TABLE_ROOT_RE);
  if (match === null) {
    const parsed = new DOMParser().parseFromString(markup, "text/html");
    return [...parsed.body.childNodes];
  }
  const tag = match[1]!.toLowerCase();
  // tr/td/th need a tbody around them; the other table-only roots parse
  // directly under <table>.
  const wrapped =
    tag === "tr" || tag === "td" || tag === "th"
      ? `<table><tbody>${markup}</tbody></table>`
      : `<table>${markup}</table>`;
  const parsed = new DOMParser().parseFromString(wrapped, "text/html");
  const table = parsed.body.firstElementChild;
  if (table === null) return [];
  if (tag === "tr") return [...(table.querySelector("tbody")?.childNodes ?? [])];
  if (tag === "td" || tag === "th") {
    const row = table.querySelector("tbody > tr");
    return row === null ? [] : [...row.childNodes];
  }
  return [...table.childNodes];
}

/** Clone the cached skeleton for `strings` into a fresh fragment. */
function cloneSkeleton(strings: TemplateStringsArray): DocumentFragment {
  let skeleton = skeletons.get(strings);
  if (skeleton === undefined) {
    recordParseCacheMiss();
    let markup = strings[0] ?? "";
    for (let i = 1; i < strings.length; i += 1) {
      markup += `${SENTINEL}${i - 1}${SENTINEL}${strings[i]}`;
    }
    skeleton = document.createDocumentFragment();
    for (const child of parseSkeletonNodes(markup)) {
      skeleton.appendChild(child);
    }
    hoistStyleAttrs(skeleton);
    skeletons.set(strings, skeleton);
  } else {
    recordParseCacheHit();
  }
  const fragment = document.createDocumentFragment();
  fragment.appendChild(skeleton.cloneNode(true));
  return fragment;
}

/**
 * Hoist literal `style` attributes into CSSOM: move the parsed value into
 * `element.style.cssText` and drop the attribute. Strict-CSP hosts
 * (`style-src` without `'unsafe-inline'`) silently refuse `style`
 * attributes, so a skeleton carrying them would render unstyled before any
 * slot wiring runs. Runs once per template literal, at cached-skeleton
 * build time — never per mount. Sentinel-valued `style` attributes are
 * interpolation slots, not literals; they stay for slot collection and
 * {@link applyAttr} writes their values via `cssText`. Note the order:
 * `removeAttribute("style")` resets the declaration, so it must run BEFORE
 * the `cssText` write.
 */
function hoistStyleAttrs(root: Node): void {
  const walk = (node: Node): void => {
    if (node.nodeType === ELEMENT) {
      const element = node as Element;
      const style = element.getAttribute("style");
      if (style !== null && !style.includes(SENTINEL)) {
        element.removeAttribute("style");
        (element as HTMLElement).style.cssText = style;
      }
      for (const child of [...element.childNodes]) walk(child);
    } else if (node.nodeType !== TEXT) {
      for (const child of [...node.childNodes]) walk(child);
    }
  };
  walk(root);
}

/** One attribute interpolation site on a cloned skeleton. */
export interface AttrSlot {
  readonly element: Element;
  readonly name: string;
  readonly index: number;
}

/** One text interpolation site on a cloned skeleton. */
export interface TextSlot {
  /** Empty text node standing in for the interpolation. */
  readonly marker: Text;
  readonly index: number;
}

/** Slots found on a skeleton, ready to be bound against `values`. */
export interface SlotSets {
  readonly attrs: AttrSlot[];
  readonly texts: TextSlot[];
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
          "ordito: interpolating a tag/element is not supported in v0.1",
        );
      }
      for (const name of element.getAttributeNames()) {
        if (name.includes(SENTINEL)) {
          throw new Error(
            "ordito: interpolating an attribute name is not supported in v0.1",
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
            `ordito: only whole-attribute interpolations are supported (got a partial one in "${name}")`,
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

/**
 * `<input value=sig>` / `<textarea value=sig>`: property binding + event
 * write-back/touch. Only DOM events call the optional touch hook.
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
  let inputValue: string | undefined;
  let inputPending = false;
  const onInput = (): void => {
    if (!writing) {
      inputValue = control.value;
      inputPending = true;
      touchFromDomEvent(source);
      set(inputValue);
    }
  };
  const onChange = (): void => {
    if (writing) return;
    touchFromDomEvent(source);
    // A browser commonly follows input with change. The input handler has
    // already written that value; only a change-only/different value needs
    // another write. Wrapper bindings can expose touch() independently.
    if ((!inputPending || inputValue !== control.value) && String(source.peek()) !== control.value) {
      set(control.value);
    }
    inputPending = false;
  };
  element.addEventListener("input", onInput);
  element.addEventListener("change", onChange);
  scope.onDispose(() => {
    element.removeEventListener("input", onInput);
    element.removeEventListener("change", onChange);
  });
}

/**
 * Wire one `ref` binding: the callback receives the element immediately —
 * ordito has no commit phase, so instantiation is the moment the element
 * exists and is wired. At scope disposal the callback runs again with
 * `null`, or with its returned cleanup function if it returned one.
 * Exactly once per template instantiation, in either direction.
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

/**
 * A list binding created by {@link createListBinding}: re-renderable
 * (identity reuse by item) and tearable (nodes removed, owned templates
 * disposed) so a switching slot can leave the list kind and re-enter it
 * later (fixes #131).
 */
interface ListBinding {
  /** Re-render `list` at the marker, reusing adopted nodes by item identity. */
  render(list: readonly unknown[]): void;
  /** Detach every item node and dispose every cached item template. */
  teardown(): void;
}

/**
 * Build a re-enterable list binding at `marker`. `owned` collects the item
 * TemplateResults so they dispose with the owning template; eviction
 * disposes them earlier, and disposal is idempotent, so a teardown after
 * items were already owned is safe.
 *
 * Nodes are adopted once per item identity and reused across renders (a
 * template's nodes are moved out of its fragment, so re-reading the fragment
 * would find nothing). Templates for items that leave the list are disposed.
 *
 * v0.1 limitation: there is no keyed diffing and duplicate item identities
 * share one set of nodes — every change rebuilds node placement.
 */
function createListBinding(
  marker: Text,
  owned: TemplateResult[],
): ListBinding {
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

  const teardown = (): void => {
    const parent = marker.parentNode;
    if (parent !== null) {
      for (const item of order) {
        for (const node of cache.get(item) ?? []) parent.removeChild(node);
      }
    }
    // Dispose every cached item template: items still in the list leave it,
    // and disposal is idempotent with the owner's cascade.
    for (const item of cache.keys()) {
      if (isTemplateResult(item)) item.dispose();
    }
    cache.clear();
    order = [];
  };

  return { render, teardown };
}

/**
 * Render a plain (non-reactive) array of items (primitives or
 * TemplateResults) at `marker`, once — no source, no re-rendering.
 */
function bindList(
  marker: Text,
  items: readonly unknown[],
  owned: TemplateResult[],
): void {
  createListBinding(marker, owned).render(items);
}

/**
 * Wire one text slot whose value is reactive and whose kind may switch
 * between a single value (text or a bare TemplateResult) and a list
 * (TemplateResult[] or primitives) across updates (fixes #131): the slot
 * RE-BINDS whenever the kind changes, in BOTH directions. A stable-kind
 * slot pays nothing extra: notifications run the same work they always did
 * (render the list / write the text), plus a couple of kind comparisons.
 *
 * The marker text node stays in the DOM as the re-bind anchor in every
 * mode (an empty text node renders nothing); unlike the static
 * TemplateResult path, which consumes its marker, this one must keep it so
 * a single->list switch still has an insertion point.
 */
function bindSwitchingText(
  marker: Text,
  source: Reactive,
  owned: TemplateResult[],
): void {
  /** Which kind of content currently occupies the slot (initially: none). */
  let mode: "unbound" | "text" | "template" | "list" = "unbound";
  /** The list binding, once the slot has been in list mode at least once. */
  let list: ListBinding | null = null;
  /** The nodes the current single TemplateResult occupies. */
  let singleNodes: Node[] = [];
  /** The current single TemplateResult (for the re-notify fast path). */
  let singleTemplate: TemplateResult | null = null;

  const enterText = (value: unknown): void => {
    mode = "text";
    marker.textContent = String(value);
  };
  const enterTemplate = (value: unknown): void => {
    const template = value as TemplateResult;
    mode = "template";
    owned.push(template);
    singleTemplate = template;
    singleNodes = [...template.fragment.childNodes];
    const parent = marker.parentNode;
    if (parent !== null) {
      for (const node of singleNodes) parent.insertBefore(node, marker);
    }
  };
  const enterList = (value: readonly unknown[]): void => {
    mode = "list";
    if (list === null) list = createListBinding(marker, owned);
    list.render(value);
  };

  const leaveTemplate = (): void => {
    const parent = marker.parentNode;
    if (parent !== null) {
      for (const node of singleNodes) parent.removeChild(node);
    }
    singleNodes = [];
    singleTemplate?.dispose();
    singleTemplate = null;
  };

  effect(() => {
    const value = source();
    if (Array.isArray(value)) {
      if (mode === "list") {
        list?.render(value);
        return;
      }
      if (mode === "text") marker.textContent = "";
      else if (mode === "template") leaveTemplate();
      enterList(value);
      return;
    }
    if (isTemplateResult(value)) {
      // Same template re-notified (e.g. an inner signal changed): the
      // nodes are already placed; nothing to re-insert.
      if (mode === "template" && singleTemplate === value) return;
      if (mode === "list") list?.teardown();
      else if (mode === "text") marker.textContent = "";
      else if (mode === "template") leaveTemplate();
      enterTemplate(value);
      return;
    }
    if (mode === "text") {
      marker.textContent = String(value);
      return;
    }
    if (mode === "list") list?.teardown();
    else if (mode === "template") leaveTemplate();
    enterText(value);
  });
}

/**
 * Internal: collect slots from a fresh skeleton `fragment` and align it onto
 * the existing DOM inside `root`, returning the slot sets re-pointed at the
 * adopted nodes (see {@link adoptExisting}). Shared by the html runtime and
 * the compile factories so adopt mode behaves identically for both.
 */
export function prepareAdoption(
  fragment: DocumentFragment,
  values: readonly unknown[],
  root: Element,
): SlotSets {
  return adoptExisting(fragment, root, collectSlots(fragment), values);
}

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
      // Falsy clears the declarations. Keep in sync with src/compiler/compile.ts.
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
    // Dispatch wrapped in the async context captured when the binding was
    // created, so handler-triggered work correlates with it (OTEL recipe in
    // src/kernel/async-context.ts). With no context active the listener
    // stays a plain passthrough.
    const captured = getAsyncContext() ?? undefined;
    const listener = captured === undefined ? fn : () => runWithContext(captured, fn);
    element.addEventListener(event, listener);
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
    // attribute. Keep in sync with src/compiler/compile.ts.
    (element as HTMLElement).style.cssText =
      value === undefined || value === null ? "" : String(value);
  } else if (value === undefined || value === null) {
    element.removeAttribute(name);
  } else {
    element.setAttribute(name, String(value));
  }
}

/**
 * Is the value interpolated at `index` a list binding — a signal/computed
 * whose current value is an array, or a plain array?
 */
function isListValue(values: readonly unknown[], index: number | undefined): boolean {
  if (index === undefined) return false;
  const value = values[index];
  if (isReactive(value)) return Array.isArray(value.peek());
  return Array.isArray(value);
}

// --- adopt mode (used by hydrate, src/ssr/hydrate.ts) ---

/** The root the next template invocation will adopt into, or null. */
let pendingAdoptRoot: Element | null = null;

/**
 * The element the next template invocation will adopt ONTO, or null.
 * Unlike the root (a container matched by its children), the target is the
 * node the skeleton's own first-level element matches against — used to
 * wire an adopted keyed-list item's bindings onto the item's existing node.
 */
let pendingAdoptTarget: Element | null = null;

/**
 * Internal: run `fn` with `root` armed as the adoption root. The FIRST
 * template invocation (html or a compile factory) made inside `fn` adopts
 * onto the existing DOM inside `root` instead of creating fresh nodes;
 * every later invocation — nested template values, list items built by a
 * computed — renders normally. Throws propagate to the caller untouched.
 */
export function renderForAdoption<T>(root: Element, run: () => T): T {
  pendingAdoptRoot = root;
  try {
    return run();
  } finally {
    pendingAdoptRoot = null;
  }
}

/**
 * Internal: run `fn` with `target` armed as a per-element adoption target
 * (src/dom/keyed.ts): the FIRST html invocation inside `fn` adopts onto
 * `target` itself — the skeleton's first-level element is matched against
 * the existing node and the result's fragment ends up holding THAT node,
 * so bindings are wired onto the existing element. Later invocations render
 * normally. Throws propagate to the caller untouched.
 */
export function renderForAdoptionOn<T>(target: Element, run: () => T): T {
  pendingAdoptTarget = target;
  try {
    return run();
  } finally {
    pendingAdoptTarget = null;
  }
}

/** Internal: take (and clear) the pending adoption root — one-shot. */
export function takeAdoptRoot(): Element | null {
  const root = pendingAdoptRoot;
  pendingAdoptRoot = null;
  return root;
}

/** Internal: take (and clear) the pending adoption target — one-shot. */
export function takeAdoptTarget(): Element | null {
  const target = pendingAdoptTarget;
  pendingAdoptTarget = null;
  return target;
}

/**
 * Internal: suspend any armed adoption root/target for the duration of `run`
 * (keyed.ts wraps its item renders in this so a plain render never consumes
 * the hydration state). Whatever was armed when pauseAdoption ran is re-armed
 * when it returns; throws propagate untouched.
 */
export function pauseAdoption<T>(run: () => T): T {
  const root = pendingAdoptRoot;
  const target = pendingAdoptTarget;
  pendingAdoptRoot = null;
  pendingAdoptTarget = null;
  try {
    return run();
  } finally {
    pendingAdoptRoot = root;
    pendingAdoptTarget = target;
  }
}

/** Describe a node for a mismatch message. */
function describeNode(node: Node): string {
  if (node.nodeType === ELEMENT) return `<${(node as Element).tagName.toLowerCase()}>`;
  if (node.nodeType === TEXT) {
    const text = (node.textContent ?? "").slice(0, 12);
    return `text ${JSON.stringify(text)}`;
  }
  return `a ${node.nodeName.toLowerCase()} node`;
}

/**
 * Internal: align the cloned skeleton `fragment` onto the existing DOM
 * inside `root`, preserving node identity: template elements are replaced
 * by the corresponding existing elements (the same Node objects), and
 * text slots are re-pointed at existing text nodes or fresh markers
 * (see the rules in src/ssr/hydrate.ts). The existing top-level nodes end
 * up parented by `fragment`; hydrate() moves them back into `root`.
 * Returns the slot sets re-pointed at the adopted nodes. Throws
 * "ordito: hydration mismatch at ..." when the DOM does not match the
 * template — there is never a silent re-render fallback.
 */
function adoptExisting(
  fragment: DocumentFragment,
  root: Element,
  slots: SlotSets,
  values: readonly unknown[],
  target?: Element,
): SlotSets {
  const markerIndexes = new Map<Text, number>();
  for (const slot of slots.texts) markerIndexes.set(slot.marker, slot.index);

  const adoptedAttrs: AttrSlot[] = [];
  const adoptedTexts: TextSlot[] = [];
  /** Top-level skeleton node -> its adopted replacement (applied last). */
  const topReplacements: Array<[Node, Node]> = [];

  const matchChildren = (skelParent: Node, existParent: Element, path: string): void => {
    const skelKids = [...skelParent.childNodes];
    // Target mode (keyed-list items): at the fragment level the skeleton's
    // top-level element matches against [target] itself, not existParent's
    // children — the item's adopted node IS the target.
    const ontoTarget = target !== undefined && skelParent === fragment;
    const existKids: Node[] = ontoTarget ? [target] : [...existParent.childNodes];
    const fail: (reason: string) => never = (reason) => {
      throw new Error(`ordito: hydration mismatch at "${path}": ${reason}`);
    };

    let si = 0;
    let ei = 0;
    while (si < skelKids.length) {
      const s = skelKids[si] as Element;
      if (s.nodeType === ELEMENT) {
        const x = existKids[ei++];
        if (x === undefined) {
          fail(`expected ${describeNode(s)} but the DOM ran out of nodes`);
        }
        if (x.nodeType !== ELEMENT) {
          fail(`expected ${describeNode(s)} but found ${describeNode(x)}`);
        }
        const el = x as Element;
        if (el.tagName !== s.tagName) {
          fail(`expected <${s.tagName.toLowerCase()}> but found <${el.tagName.toLowerCase()}>`);
        }
        // (In target mode existKids is [target]; the checks below run against
        // the existing node itself, wiring bindings onto it.)
        for (const name of s.getAttributeNames()) {
          const want = s.getAttribute(name);
          const got = el.getAttribute(name);
          if (got === null) {
            fail(`expected attribute "${name}=${JSON.stringify(want)}" on <${s.tagName.toLowerCase()}> but the DOM has none`);
          }
          if (got !== want) {
            fail(`attribute "${name}" on <${s.tagName.toLowerCase()}> is ${JSON.stringify(got)} in the DOM, the template expects ${JSON.stringify(want)}`);
          }
        }
        adoptedAttrs.push(
          ...slots.attrs
            .filter((slot) => slot.element === s)
            .map((slot) => ({ element: el, name: slot.name, index: slot.index })),
        );
        if (skelParent === fragment) {
          // Defer the move until the whole match succeeds: a mid-tree
          // mismatch must leave the original DOM (and root) intact.
          topReplacements.push([s, el]);
        }
        matchChildren(s, el, `${path} > <${el.tagName.toLowerCase()}>`);
        si += 1;
        continue;
      }

      // A text run: consecutive text nodes (markers are empty ones).
      let runEnd = si;
      while (runEnd < skelKids.length && (skelKids[runEnd] as Node).nodeType === TEXT) runEnd += 1;
      const run = skelKids.slice(si, runEnd);
      const single = run.length === 1 ? (run[0] as Text) : null;
      const isMarker = single !== null && markerIndexes.has(single);
      const listSlot = isMarker && isListValue(values, markerIndexes.get(single));

      if (isMarker && !listSlot) {
        // Text-slot alignment rule: when the interpolation is the parent's
        // only text content, bind straight onto the existing text node;
        // otherwise insert an empty marker and rebuild the run.
        const index = markerIndexes.get(single);
        const value = index === undefined ? undefined : values[index];
        if (isTemplateResult(value)) {
          if (value.adoptKeyed !== undefined) {
            // Keyed-list slot: adopt the server's item nodes by key. The
            // run of marked (data-okey) nodes starting here belongs to the
            // list; hand it (detached) to the list's adoption hook, which
            // seeds its entries so matching keys reuse the server nodes.
            // Unmarked leftovers stay in the DOM and fail the normal
            // structural match if they don't belong there.
            let end = ei;
            while (end < existKids.length) {
              const candidate = existKids[end];
              if (candidate === undefined || !isKeyedItemNode(candidate)) break;
              end += 1;
            }
            const marked = existKids.slice(ei, end) as Node[];
            for (const node of marked) existParent.removeChild(node);
            value.adoptKeyed(marked);
            ei = end;
            const marker = document.createTextNode("");
            existParent.insertBefore(marker, existKids[ei] ?? null);
            adoptedTexts.push({ marker, index: index ?? 0 });
            si = runEnd;
            continue;
          }
          // A nested template rendered its nodes here on the server; the
          // client-built fragment replaces them (its own bindings apply).
          const count = value.fragment.childNodes.length;
          if (ei + count > existKids.length) {
            fail(`expected ${count} node(s) for the nested template but the DOM ran out of nodes`);
          }
          const ref = existKids[ei + count] ?? null;
          for (let n = 0; n < count; n += 1) {
            const old = existKids[ei + n] as Node;
            existParent.removeChild(old);
          }
          ei += count;
          const marker = document.createTextNode("");
          existParent.insertBefore(marker, ref);
          adoptedTexts.push({ marker, index: index ?? 0 });
          si = runEnd;
          continue;
        }
        const x = existKids[ei];
        if (x !== undefined && x.nodeType === TEXT) {
          ei += 1;
          adoptedTexts.push({ marker: x as Text, index: markerIndexes.get(single) ?? 0 });
          si = runEnd;
          continue;
        }
        if (x !== undefined) {
          fail(`expected text content for an interpolation but found ${describeNode(x)}`);
        }
        // The server rendered nothing here (e.g. an empty value): insert a
        // fresh marker in its place.
        const marker = document.createTextNode("");
        existParent.insertBefore(marker, existKids[ei] ?? null);
        adoptedTexts.push({ marker, index: markerIndexes.get(single) ?? 0 });
        si = runEnd;
        continue;
      }

      // Mixed (or list) run: the run is rebuilt — literal pieces become
      // fresh text nodes, markers stay empty and are filled by the effects.
      // A list slot consumes every remaining existing node (v0.1 lists have
      // no keyed diffing, so list contents re-render from scratch). A run
      // of pure literal text (no markers) stays as the DOM has it.
      const removed: Node[] = [];
      const hasMarker = run.some((node) => markerIndexes.has(node as Text));
      if (listSlot) {
        while (ei < existKids.length) removed.push(existKids[ei++] as Node);
        if (runEnd < skelKids.length) {
          fail("a list interpolation cannot have siblings after it");
        }
      } else if (!hasMarker) {
        // Literal-only run: consume the existing text without touching it.
        while (ei < existKids.length && (existKids[ei] as Node).nodeType === TEXT) {
          ei += 1;
        }
      } else {
        while (ei < existKids.length && (existKids[ei] as Node).nodeType === TEXT) {
          removed.push(existKids[ei++] as Node);
        }
      }
      if (removed.length > 0 || listSlot) {
        for (const node of removed) existParent.removeChild(node);
        const ref = existKids[ei] ?? null;
        for (const node of run) {
          existParent.insertBefore(node, ref);
          // Markers keep their identity inside the rebuilt run.
          if (markerIndexes.has(node as Text)) {
            adoptedTexts.push({
              marker: node as Text,
              index: markerIndexes.get(node as Text) ?? 0,
            });
          }
        }
      }
      si = runEnd;
    }

    if (ei < existKids.length) {
      const leftover = existKids[ei] as Node;
      fail(
        `unexpected extra nodes in the DOM (${describeNode(leftover)} and ${existKids.length - ei - 1} more)`,
      );
    }

    // The match succeeded: move the adopted top-level nodes into the
    // fragment (the fresh skeleton nodes they replace are discarded).
    // Only the top-level call applies the deferred replacements.
    if (skelParent === fragment) {
      if (target !== undefined) {
        // Target mode: the adopted node already lives in the document; swap
        // it into the throwaway fragment (the skeleton node is discarded).
        for (const [s, el] of topReplacements.splice(0)) {
          fragment.removeChild(s);
          fragment.appendChild(el);
        }
      } else {
        for (const [s, el] of topReplacements.splice(0)) {
          fragment.replaceChild(el, s);
        }
      }
    }
  };

  matchChildren(fragment, root, `<${root.tagName.toLowerCase()}>`);
  return { attrs: adoptedAttrs, texts: adoptedTexts };
}

/** Wire one text slot. */
function applyText(slot: TextSlot, values: readonly unknown[], owned: TemplateResult[]): void {
  const { marker } = slot;
  const value = values[slot.index];
  if (isReactive(value)) {
    // A reactive slot may be a text/template binding or a list, and the
    // kind can change when the signal/computed updates (#131): bind the
    // switching slot, which re-binds on a kind change instead of caching
    // its classification from the first evaluation.
    bindSwitchingText(marker, value, owned);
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
    bindList(marker, value, owned);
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
 *    removes it) — except `style`, which is written through CSSOM
 *    (`element.style.cssText`) and cleared to empty declarations, so
 *    bindings survive strict-CSP hosts (see the module docs' CSP note);
 *    `<input value=sig>` and `<textarea value=sig>` are
 *    two-way (DOM property + "input"/"change" event write-back through
 *    `signal.set`; form value signals also touch on those events).
 * 2. Plain function — event listener on an `on*` attribute (`onclick` →
 *    `click`); removed on dispose. In text position this throws.
 * 3. TemplateResult — its nodes are inserted here; disposal cascades:
 *    disposing the parent template disposes every nested one.
 * 4. Array — list rendering; re-renders the whole list when a signal of an
 *    array changes (no keyed diffing — see module docs). Plain arrays render
 *    once. List items that are TemplateResults are disposed with the list.
 * 5. Anything else — `String(value)` in text position; attribute value in
 *    attribute position (`undefined`/`null` remove the attribute; for
 *    `style` they clear `cssText` instead).
 * 6. `ref` attribute — a ref directive, not an attribute: the value must be
 *    a callback ({@link TemplateRef}), called with the element when the
 *    template is instantiated and with `null` (or with its returned cleanup
 *    function) when this template is disposed. The attribute itself is
 *    stripped from the DOM.
 */
export function html(
  strings: TemplateStringsArray,
  ...values: unknown[]
): TemplateResult {
  // One-shot adoption state armed by renderForAdoption / renderForAdoptionOn
  // (src/ssr/hydrate.ts, src/dom/keyed.ts): a root adopts onto existing DOM
  // inside it; a target adopts ONTO the existing node itself. Only THIS
  // invocation adopts; every nested template value and list item renders
  // normally.
  const adoptRoot = takeAdoptRoot();
  const adoptTarget = takeAdoptTarget();
  const scope = effectScope();
  try {
    return scope.run(() => {
      const fragment = cloneSkeleton(strings);
      let slots = collectSlots(fragment);
      if (adoptRoot !== null) {
        slots = adoptExisting(fragment, adoptRoot, slots, values);
      } else if (adoptTarget !== null) {
        slots = adoptExisting(fragment, adoptTarget, slots, values, adoptTarget);
      }
      const { attrs, texts } = slots;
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