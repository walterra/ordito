/**
 * ordito dom — the portal primitive and the overlay positioning helper.
 *
 * {@link portal} moves a template's already-rendered nodes into another part
 * of the document (default `document.body`) so content can escape overflow
 * and stacking contexts, while keeping every binding live: the nodes keep
 * their identity, effects keep writing into them, and disposal is wired into
 * the current kernel scope (plus callable explicitly).
 *
 * {@link overlay} is the first-party replacement for `@floating-ui` in the
 * tooltip/popover/menu use cases: it portals the content and positions it
 * against an anchor element — all twelve side/align placements, collision
 * flipping at viewport edges, and repositioning on scroll/resize. All
 * geometry math goes through an injectable `measure` seam (or the exported
 * pure {@link computeOverlayPosition}), so tests run against injected rects
 * even though `getBoundingClientRect` returns zeros in jsdom.
 *
 * Dismissal (#93): `overlay()` can optionally watch for the two gestures
 * every anchored popover needs — a pointer press outside the overlay
 * (`dismissOnOutsideClick`) and the Escape key (`dismissOnEscape`). Both are
 * off by default (back-compat); each fires {@link OverlayOptions.onDismiss}
 * and both listeners are removed when the overlay is disposed. Escape is
 * never swallowed by default — the event keeps bubbling so nested consumers
 * (tag entry, menus) observe it first; opt in with `stopEscape`.
 */
import { effect } from "../kernel/effect.ts";
import { untrack } from "../kernel/signal.ts";
import { getCurrentScope } from "../kernel/scope.ts";
import type { TemplateResult } from "./template.ts";

// ---------------------------------------------------------------------------
// portal
// ---------------------------------------------------------------------------

/** Options for {@link portal}. */
export interface PortalOptions {
  /**
   * The element the nodes are moved into. Defaults to `document.body` —
   * the escape hatch out of overflow/stacking contexts.
   */
  target?: Element;
  /**
   * CSS custom properties to set on each top-level element moved into the
   * target. The target itself is left untouched.
   */
  cssVariables?: Readonly<Record<string, string>>;
}

/**
 * A live portal: the moved nodes plus teardown. Disposal removes the nodes
 * from the target and disposes the content template (stopping its effects
 * and listeners). Disposal is automatic when the portal is created inside a
 * kernel scope (the scope's disposal cascades) and always callable
 * explicitly; it is idempotent.
 */
export interface PortalResult {
  /**
   * The top-level nodes that were moved into the target, in document
   * order — the handle callers can adopt, observe, or remove individually.
   */
  readonly nodes: readonly Node[];
  /** The element the nodes were moved into. */
  readonly target: Element;
  /** Tear the portal down: remove the nodes and dispose the content. Idempotent. */
  dispose(): void;
  /** Whether {@link PortalResult.dispose} has run. */
  readonly disposed: boolean;
}

/** Set CSS custom properties on one element without touching its parent. */
function applyCssVariables(
  element: Element,
  cssVariables: Readonly<Record<string, string>> | undefined,
): void {
  if (cssVariables === undefined) return;
  const style = (element as HTMLElement).style;
  if (style === undefined) return;
  for (const [name, value] of Object.entries(cssVariables)) {
    style.setProperty(name, value);
  }
}

/**
 * Render `content` into another part of the document: the template's
 * rendered nodes are MOVED (same Node objects, bindings intact) into
 * `options.target` (default `document.body`) and keep updating reactively.
 *
 * Lifetime: disposal is registered on the current kernel scope when one is
 * active, so disposing the owning scope tears the portal down (nodes are
 * removed, the content template's effects and listeners stop). `dispose()`
 * does the same on demand; repeated disposal is a no-op.
 *
 * Focus behavior: because the nodes are moved rather than recreated, DOM
 * state — including focus on a two-way input — is identical to in-tree
 * content.
 */
export function portal(content: TemplateResult, options?: PortalOptions): PortalResult {
  const target = options?.target ?? document.body;
  const cssVariables = options?.cssVariables;
  const nodes = [...content.fragment.childNodes];
  for (const node of nodes) {
    if (node.nodeType === 1) applyCssVariables(node as Element, cssVariables);
    target.appendChild(node);
  }

  let isDisposed = false;
  const teardown = (): void => {
    if (isDisposed) return;
    isDisposed = true;
    for (const node of nodes) node.parentNode?.removeChild(node);
    content.dispose();
  };

  getCurrentScope()?.onDispose(teardown);

  return {
    nodes,
    target,
    dispose: teardown,
    get disposed(): boolean {
      return isDisposed;
    },
  };
}

// ---------------------------------------------------------------------------
// overlay positioning
// ---------------------------------------------------------------------------

/** A rectangle in viewport (or boundary) coordinates — the `getBoundingClientRect` shape. */
export interface Rect {
  top: number;
  left: number;
  width: number;
  height: number;
}

/** The four sides an overlay can sit on, relative to its anchor. */
export type OverlaySide = "top" | "bottom" | "left" | "right";

/** Where the overlay aligns with the anchor along the cross axis. */
export type OverlayAlign = "start" | "center" | "end";

/**
 * An anchor-relative placement: `"<side>"` (aligns center) or
 * `"<side>-<align>"` — all twelve combinations, e.g. `"bottom-start"`,
 * `"top-end"`, `"right-start"`.
 */
export type OverlayPlacement =
  | OverlaySide
  | `${OverlaySide}-${OverlayAlign}`;

/** The three rectangles the placement math runs against. */
export interface OverlayMeasurement {
  /** The anchor's rect, in boundary coordinates. */
  readonly anchor: Rect;
  /** The overlay's own rect (its size), in boundary coordinates. */
  readonly overlay: Rect;
  /**
   * The collision boundary — the viewport by default. An overlay is
   * "inside" when its rect fits within this rect (inset by `padding`).
   */
  readonly viewport: Rect;
}

/** Options for {@link overlay}. */
export interface OverlayOptions {
  /** Placement relative to the anchor. Defaults to `"bottom"`. */
  placement?: OverlayPlacement;
  /** Gap between anchor and overlay along the main axis, in px. Default `0`. */
  gap?: number;
  /** Inset kept inside the collision boundary, in px. Default `0`. */
  padding?: number;
  /** Element the overlay content is portalled into. Default `document.body`. */
  target?: Element;
  /**
   * CSS custom properties to set on the overlay wrapper and each top-level
   * content element. The portal target itself is left untouched.
   */
  cssVariables?: Readonly<Record<string, string>>;
  /**
   * CSS `position` applied to the overlay element. Defaults to `"fixed"`;
   * use `"absolute"` when the overlay is positioned against a containing
   * block rather than the viewport.
   */
  position?: "fixed" | "absolute";
  /**
   * CSS `z-index` applied to the overlay element (a raw number or a CSS
   * value like `"var(--oc-z-dropdown)"`). Defaults to `1000`, putting the
   * overlay above ordinary page content. This has to be an option because
   * the wrapper is `position: fixed`, a stacking context even at
   * `z-index: auto`: a layer set on the content can never out-paint a
   * sibling stacking context (a sticky header with `z-index` would paint
   * over the overlay), so the layer lives on the wrapper (#149). Pass a
   * different value — or a theme custom property — to re-layer.
   */
  zIndex?: string | number;
  /**
   * The measurement seam: called before every placement (initial, on
   * scroll/resize, and on every reactive dependency it reads through).
   * The default reads `getBoundingClientRect()` on the anchor and overlay
   * plus the window's viewport size; inject your own to drive the math
   * from recorded rects (tests, virtual geometry, server measurements).
   */
  measure?: () => OverlayMeasurement;
  /**
   * Dismiss on a pointer press outside the overlay (default `false`). While
   * enabled, a document-level `mousedown` whose target fails
   * {@link isTargetOutside} calls {@link onDismiss}. The overlay does not
   * close itself — the caller owns the open state and reacts to the
   * callback (dispose this overlay, flip a signal, ...).
   *
   * Trigger-reopen ordering: the listener runs on `mousedown` (bubble phase,
   * document level), and a `click` always fires after the `mousedown` that
   * precedes it — so a trigger button's own click handler runs after any
   * dismiss and can reopen the overlay in the same gesture.
   */
  dismissOnOutsideClick?: boolean;
  /**
   * Dismiss on the Escape key (default `false`). While enabled, any
   * `keydown` Escape that bubbles to the document calls {@link onDismiss}.
   */
  dismissOnEscape?: boolean;
  /** Called when either dismiss trigger fires. */
  onDismiss?: () => void;
  /**
   * The outside test used by `dismissOnOutsideClick`. Defaults to
   * `!element.contains(target)` — everything outside the overlay wrapper.
   * Return `false` for targets that should not dismiss (e.g. the trigger
   * itself, so its own click toggles instead of dismiss-then-reopen).
   */
  isTargetOutside?: (target: EventTarget | null) => boolean;
  /**
   * Stop Escape propagation when `dismissOnEscape` fires (default `false`).
   * The listener sits on the document — the last stop of the in-document
   * propagation path — so everything nested inside the overlay (tag entry,
   * menus) observes Escape first regardless of this option. Swallowing here
   * would only hide the event from window-level listeners, a surprising
   * side effect; opt in when the overlay should own the key outright.
   */
  stopEscape?: boolean;
}

/** The result of one placement computation. */
export interface OverlayPosition {
  /** The overlay's top coordinate in boundary space. */
  readonly y: number;
  /** The overlay's left coordinate in boundary space. */
  readonly x: number;
  /** The side actually used — the requested side, or its opposite after a flip. */
  readonly side: OverlaySide;
  /** The alignment actually applied. */
  readonly align: OverlayAlign;
  /** Whether the desired side was flipped to its opposite for collision. */
  readonly flipped: boolean;
}

/** The opposite side of a placement's main axis. */
const OPPOSITE: Record<OverlaySide, OverlaySide> = {
  top: "bottom",
  bottom: "top",
  left: "right",
  right: "left",
};

/** Does an overlay placed on `side` have room between the anchor edge and the boundary edge? */
function hasRoom(
  side: OverlaySide,
  anchor: Rect,
  overlay: Rect,
  viewport: Rect,
  gap: number,
  padding: number,
): boolean {
  if (side === "bottom" || side === "top") {
    const space =
      side === "bottom"
        ? viewport.top + viewport.height - padding - (anchor.top + anchor.height)
        : anchor.top - (viewport.top + padding);
    return space >= overlay.height + gap;
  }
  const space =
    side === "right"
      ? viewport.left + viewport.width - padding - (anchor.left + anchor.width)
      : anchor.left - (viewport.left + padding);
  return space >= overlay.width + gap;
}

/** Clamp `value` into `[min, max]`; the interval is left alone when it is empty. */
function clamp(value: number, min: number, max: number): number {
  if (min > max) return value;
  return Math.min(Math.max(value, min), max);
}

/**
 * Pure placement math: given the desired placement and the three
 * rectangles, compute the overlay's top-left corner in boundary space.
 *
 * Algorithm:
 * 1. **Desired placement** — the overlay sits on the requested side, offset
 *    by `gap` from the anchor edge, aligned `start`/`center`/`end` along
 *    the cross axis.
 * 2. **Collision flip** — if there is not room for the overlay between the
 *    anchor edge on that side and the boundary edge (inset by `padding`),
 *    the side flips to the opposite one when it has room; when neither
 *    side fits, the desired side is kept (the overlay may overflow).
 * 3. **Edge clamp** — the final position is shifted along both axes so the
 *    overlay stays inside the boundary when it can (an overlay larger than
 *    the boundary on an axis is left unclamped there).
 *
 * Exported so the math can be exercised (and reused) without a DOM.
 */
export function computeOverlayPosition(
  placement: OverlayPlacement,
  anchor: Rect,
  overlay: Rect,
  viewport: Rect,
  gap: number,
  padding: number,
): OverlayPosition {
  const parts = placement.split("-");
  const side = (parts[0] ?? "bottom") as OverlaySide;
  const align = (parts[1] ?? "center") as OverlayAlign;

  const flipped = !hasRoom(side, anchor, overlay, viewport, gap, padding) &&
    hasRoom(OPPOSITE[side], anchor, overlay, viewport, gap, padding);
  const actual = flipped ? OPPOSITE[side] : side;

  const vertical = actual === "top" || actual === "bottom";
  let x: number;
  let y: number;
  if (vertical) {
    y =
      actual === "bottom"
        ? anchor.top + anchor.height + gap
        : anchor.top - overlay.height - gap;
    if (align === "start") x = anchor.left;
    else if (align === "end") x = anchor.left + anchor.width - overlay.width;
    else x = anchor.left + (anchor.width - overlay.width) / 2;
  } else {
    x =
      actual === "right"
        ? anchor.left + anchor.width + gap
        : anchor.left - overlay.width - gap;
    if (align === "start") y = anchor.top;
    else if (align === "end") y = anchor.top + anchor.height - overlay.height;
    else y = anchor.top + (anchor.height - overlay.height) / 2;
  }

  const minX = viewport.left + padding;
  const minY = viewport.top + padding;
  const maxX = viewport.left + viewport.width - padding - overlay.width;
  const maxY = viewport.top + viewport.height - padding - overlay.height;
  return {
    x: clamp(x, minX, maxX),
    y: clamp(y, minY, maxY),
    side: actual,
    align,
    flipped,
  };
}

/** The overlay node handle plus positioning lifecycle. */
export interface OverlayResult {
  /**
   * The positioned overlay element — the portalled content is wrapped in
   * it and all styles (`position`, `left`, `top`) are applied to it. It
   * carries the `data-o-overlay` attribute so stylesheets and tests can
   * find it.
   */
  readonly element: Element;
  /** The top-level content nodes moved into the overlay element. */
  readonly nodes: readonly Node[];
  /** The last computed placement, or `null` before the first computation. */
  position(): OverlayPosition | null;
  /**
   * Tear the overlay down: detach the scroll/resize listeners, dispose the
   * portal (content effects stop, nodes removed) and remove the overlay
   * element. Idempotent.
   */
  dispose(): void;
  /** Whether {@link OverlayResult.dispose} has run. */
  readonly disposed: boolean;
}

/** Copy the fields the math needs off any `DOMRect`-like object. */
function rectOf(rect: DOMRect): Rect {
  return { top: rect.top, left: rect.left, width: rect.width, height: rect.height };
}

/**
 * Position `content` against `anchor`: the content is portalled into
 * `options.target` (default `document.body`) and the wrapper is placed
 * anchor-relative — `options.placement` (default `"bottom"`), with collision
 * flipping at viewport edges and repositioning on every scroll and resize.
 *
 * Geometry: every placement goes through {@link computeOverlayPosition},
 * fed by `options.measure` — the injectable measurement seam. The default
 * reads `getBoundingClientRect()` on the anchor and the overlay plus the
 * window's viewport size. Because the computation runs inside an `effect`,
 * a `measure` that reads signals repositions reactively on changes;
 * scroll/resize listeners reposition imperatively otherwise. Both listeners
 * and all effects are removed when the overlay is disposed (explicitly, or
 * with the current kernel scope).
 *
 * Dismissal: when `options.dismissOnOutsideClick` / `options.dismissOnEscape`
 * are set, document-level `mousedown`/`keydown` listeners watch for the
 * gesture and call `options.onDismiss` (see {@link OverlayOptions} for the
 * outside test and the Escape-swallow decision). The listeners are removed
 * by `dispose()` exactly like the scroll/resize ones — no leak past the
 * overlay's lifetime.
 */
export function overlay(
  anchor: Element,
  content: TemplateResult,
  options?: OverlayOptions,
): OverlayResult {
  const doc = anchor.ownerDocument ?? document;
  const target = options?.target ?? doc.body;
  const placement = options?.placement ?? "bottom";
  const gap = options?.gap ?? 0;
  const padding = options?.padding ?? 0;
  const mode = options?.position ?? "fixed";
  const cssVariables = options?.cssVariables;
  const measure =
    options?.measure ??
    ((): OverlayMeasurement => {
      const view = doc.defaultView;
      return {
        anchor: rectOf(anchor.getBoundingClientRect()),
        overlay: rectOf(element.getBoundingClientRect()),
        viewport: {
          top: 0,
          left: 0,
          width: view?.innerWidth ?? 0,
          height: view?.innerHeight ?? 0,
        },
      };
    });

  // Dismissal (#93): document-level listeners, registered only for the
  // gestures the caller opted into and removed with everything else on
  // teardown. They notify (onDismiss); the caller owns the open state.
  const isOutside =
    options?.isTargetOutside ??
    ((target: EventTarget | null): boolean => !element.contains(target as Node | null));
  const onDocMouseDown = (event: Event): void => {
    if (isOutside(event.target)) options?.onDismiss?.();
  };
  const onDocKeyDown = (event: Event): void => {
    if ((event as KeyboardEvent).key !== "Escape") return;
    if (options?.stopEscape) event.stopPropagation();
    options?.onDismiss?.();
  };
  if (options?.dismissOnOutsideClick) doc.addEventListener("mousedown", onDocMouseDown);
  if (options?.dismissOnEscape) doc.addEventListener("keydown", onDocKeyDown);

  // The overlay element wraps the portalled content so every top-level
  // node is positioned as one unit.
  const element = doc.createElement("div");
  element.setAttribute("data-o-overlay", "");
  element.style.position = mode;
  // Layer (#149): the fixed wrapper is a stacking context even at
  // `z-index: auto`, so a layer on the content can never out-paint sibling
  // stacking contexts — the wrapper gets a default layer of its own.
  element.style.zIndex = String(options?.zIndex ?? 1000);
  applyCssVariables(element, cssVariables);
  const handle = portal(content, {
    target: element,
    ...(cssVariables !== undefined ? { cssVariables } : {}),
  });
  target.appendChild(element);

  let last: OverlayPosition | null = null;
  const reposition = (): void => {
    const m = measure();
    last = computeOverlayPosition(placement, m.anchor, m.overlay, m.viewport, gap, padding);
    element.style.left = `${last.x}px`;
    element.style.top = `${last.y}px`;
  };

  // Reactive path: the computation runs in an effect, so a `measure` that
  // reads signals repositions on changes (batched by the scheduler).
  const tracker = effect(reposition);

  // Imperative path: any scroll (capture, so scrolls of any ancestor
  // count) and window resize repositions. Reads stay untracked — only the
  // effect above owns the reactive graph.
  const win = doc.defaultView;
  const onActivity = (): void => {
    untrack(reposition);
  };
  win?.addEventListener("scroll", onActivity, true);
  win?.addEventListener("resize", onActivity);

  let isDisposed = false;
  const teardown = (): void => {
    if (isDisposed) return;
    isDisposed = true;
    win?.removeEventListener("scroll", onActivity, true);
    win?.removeEventListener("resize", onActivity);
    if (options?.dismissOnOutsideClick) doc.removeEventListener("mousedown", onDocMouseDown);
    if (options?.dismissOnEscape) doc.removeEventListener("keydown", onDocKeyDown);
    tracker.dispose();
    handle.dispose();
    element.parentNode?.removeChild(element);
  };

  getCurrentScope()?.onDispose(teardown);

  return {
    element,
    nodes: handle.nodes,
    position: (): OverlayPosition | null => last,
    dispose: teardown,
    get disposed(): boolean {
      return isDisposed;
    },
  };
}