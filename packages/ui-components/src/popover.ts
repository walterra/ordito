/**
 * `popover()` — a thin convenience over core's `overlay()`: portal the
 * content and pin it to an anchor element with collision flipping, scroll/
 * resize repositioning, and the same injectable measurement seam.
 *
 * Two modes (#99):
 *
 * **Anchor mode** — an `anchor` element is given; the function returns the
 * {@link OverlayResult} handle (not a `TemplateResult`) for the imperative
 * case: call `dispose()` when the popover should go away.
 *
 * ```ts
 * import { popover } from "@orditojs/ui-components";
 * import { html } from "@orditojs/core";
 *
 * const trigger = document.querySelector("#help")!;
 * const pop = popover({
 *   anchor: trigger,
 *   content: html`<div>Need help? Call 555-0100.</div>`,
 *   placement: "top-start",
 *   gap: 8,
 * });
 * // later: pop.dispose();
 * ```
 *
 * **Trigger mode** — no `anchor`; the popover renders its own trigger button
 * (caller-owned `open` signal, like `dropdown()`) and anchors the overlay to
 * it. The return value is a `TemplateResult`, so it composes inside any
 * template — including one whose trigger list is keyed or virtualized: the
 * anchor is captured per call, so every row gets its own trigger/overlay
 * pair.
 *
 * ```ts
 * import { signal, html } from "@orditojs/core";
 * import { popover } from "@orditojs/ui-components";
 *
 * const open = signal(false);
 * html`<div>
 *   ${popover({
 *     open,
 *     onClose: () => open.set(false),
 *     label: "Help",
 *     content: () => html`<div>Need help? Call 555-0100.</div>`,
 *   })}
 * </div>`;
 * ```
 *
 * Content in trigger mode is a factory (or a single-use `TemplateResult`):
 * a portal moves a template's nodes, so a plain template feeds one open and
 * errors on a second one — the factory is what makes reopen safe, and it
 * also rebuilds the content per session (fresh reactive bindings each time).
 *
 * Dismissal (#93, forwarded to core's `overlay()`): anchor mode leaves the
 * `dismissOnOutsideClick` / `dismissOnEscape` / `onDismiss` /
 * `isTargetOutside` / `stopEscape` options off by default (back-compat) —
 * the caller reacts to `onDismiss`. Trigger mode is a new API with no
 * back-compat stake, and its whole use case is composable anchored popovers:
 * there both dismissal gestures default ON and each fires `onClose` (the
 * caller's signal is closed the same way `dropdown()` closes on Escape). The
 * built-in trigger is excluded from the outside test by default, so clicking
 * it toggles instead of dismiss-then-reopen; a custom `isTargetOutside` can
 * opt back in.
 */
import {
  computed,
  effect,
  html,
  overlay,
  type OverlayOptions,
  type OverlayResult,
  type Signal,
  type TemplateResult,
} from "@orditojs/core";
import { cls, cx } from "./classes.ts";
import { componentScope, composite } from "./composite.ts";

/**
 * Dismissal options shared by both modes, forwarded verbatim to core's
 * `overlay()` (#93). See core's `OverlayOptions` for the semantics — in
 * short: `dismissOnOutsideClick` (document-level `mousedown` outside the
 * overlay) and `dismissOnEscape` call `onDismiss`; the default outside test
 * is "outside the overlay element" (`isTargetOutside` overrides it) and
 * Escape is never swallowed by default (`stopEscape` opts in).
 */
export interface PopoverDismissOptions {
  /** Dismiss on a pointer press outside the popover. */
  dismissOnOutsideClick?: boolean;
  /** Dismiss on the Escape key. */
  dismissOnEscape?: boolean;
  /** Called when either dismiss trigger fires. */
  onDismiss?: () => void;
  /** Custom outside test; default: outside the popover element. */
  isTargetOutside?: (target: EventTarget | null) => boolean;
  /** Stop Escape propagation on dismiss (default: let it bubble). */
  stopEscape?: boolean;
}

/** Geometry options shared by both modes. */
interface PopoverGeometryOptions {
  /** Placement relative to the anchor. Defaults to `"bottom"`. */
  placement?: OverlayOptions["placement"];
  /** Gap between anchor and popover, in px. Defaults to `4`. */
  gap?: number;
  /** Inset kept inside the viewport, in px. Defaults to `8`. */
  padding?: number;
  /** The measurement seam forwarded to core's `overlay()`. */
  measure?: OverlayOptions["measure"];
  /**
   * CSS `z-index` for the overlay wrapper (core's `overlay()` `zIndex`
   * option). Defaults to `"var(--oc-z-popover)"` — the kit's popover layer,
   * between `--oc-z-overlay` (modal) and `--oc-z-dropdown` — so a popover
   * composes above ordinary page content including sticky headers and
   * transformed cards (#149). Override to re-layer; the fixed wrapper is a
   * stacking context, so the layer has to live on the wrapper, not on the
   * `.oc-popover` content.
   */
  zIndex?: OverlayOptions["zIndex"];
}

/**
 * Anchor mode: the popover is positioned against an existing element.
 * Returns the imperative {@link OverlayResult} handle.
 */
export interface PopoverAnchorOptions extends PopoverGeometryOptions, PopoverDismissOptions {
  /** The element the popover is positioned against. */
  anchor: Element;
  /** Element the overlay wrapper is portalled into. Defaults to the anchor's document body. */
  target?: Element;
  /** CSS custom properties to set on the overlay wrapper and popover. */
  cssVariables?: Readonly<Record<string, string>>;
  /** The popover content. */
  content: TemplateResult;
  /** Extra classes on the popover element (after `oc-popover`). */
  class?: string;
}

/**
 * Trigger mode: no `anchor` — the component renders its own trigger button
 * and anchors the overlay to it, so it composes inside any template (keyed
 * and virtualized lists included: the trigger/overlay pair is captured per
 * call). Returns a `TemplateResult`; the overlay follows the caller's
 * `open` signal reactively.
 */
export interface PopoverTriggerOptions extends PopoverGeometryOptions, PopoverDismissOptions {
  /** Position the popover against this element instead of a built-in trigger. */
  anchor?: undefined;
  /** Element the overlay wrapper is portalled into. Defaults to the trigger's document body. */
  target?: Element;
  /** CSS custom properties to set on the overlay wrapper and popover. */
  cssVariables?: Readonly<Record<string, string>>;
  /** Caller-owned open state; the overlay follows it reactively (like `dropdown()`). */
  open: Signal<boolean>;
  /**
   * Called when the popover should close — including on dismissal (both
   * gestures default ON in trigger mode). Close the `open` signal here,
   * the way `dropdown()` does.
   */
  onClose: () => void;
  /**
   * The popover content: either a `TemplateResult` — single-open only, see
   * below — or a factory called per open session.
   *
   * A portal MOVES a template's nodes, so a plain `TemplateResult` feeds one
   * open; feeding it to a second open throws (the trigger's popovers reopen,
   * so pass a factory: `content: () => html\`...\``).
   */
  content: TemplateResult | (() => TemplateResult);
  /** Label on the built-in trigger. Defaults to `"More"`. */
  label?: string;
  /** Extra classes on the popover element (after `oc-popover`). */
  class?: string;
  /** Extra classes on the built-in trigger (after `oc-popover__trigger`). */
  triggerClass?: string;
  /**
   * Dismissal override: in trigger mode both gestures default ON (see the
   * module docs). Set either to `false` to opt out.
   */
  dismissOnOutsideClick?: boolean;
  /** Dismiss on the Escape key (defaults to `true` in trigger mode). */
  dismissOnEscape?: boolean;
}

/** Options for {@link popover}: anchor mode (imperative handle) or trigger mode (template). */
export type PopoverOptions = PopoverAnchorOptions | PopoverTriggerOptions;

/** Anchor mode: position `content` against `anchor` and hand back the handle. */
function popoverAnchored(options: PopoverAnchorOptions): OverlayResult {
  const {
    anchor,
    content,
    placement,
    gap = 4,
    padding = 8,
    class: extra,
    measure,
    zIndex = "var(--oc-z-popover)",
    target,
    cssVariables,
  } = options;
  const className = cls(cx("oc-popover", extra));
  const wrapped: TemplateResult = html`<div class="${className}">${content}</div>`;
  return overlay(anchor, wrapped, {
    gap,
    padding,
    ...(target !== undefined ? { target } : {}),
    ...(cssVariables !== undefined ? { cssVariables } : {}),
    zIndex,
    ...(placement !== undefined ? { placement } : {}),
    ...(measure !== undefined ? { measure } : {}),
    ...(options.dismissOnOutsideClick !== undefined
      ? { dismissOnOutsideClick: options.dismissOnOutsideClick }
      : {}),
    ...(options.dismissOnEscape !== undefined ? { dismissOnEscape: options.dismissOnEscape } : {}),
    ...(options.onDismiss !== undefined ? { onDismiss: options.onDismiss } : {}),
    ...(options.isTargetOutside !== undefined
      ? { isTargetOutside: options.isTargetOutside }
      : {}),
    ...(options.stopEscape !== undefined ? { stopEscape: options.stopEscape } : {}),
  });
}

/** Trigger mode: render the built-in trigger + the reactive anchored overlay. */
function popoverTriggered(options: PopoverTriggerOptions): TemplateResult {
  const {
    open,
    onClose,
    content,
    label = "More",
    placement,
    gap = 4,
    padding = 8,
    class: extra,
    triggerClass,
    measure,
    zIndex = "var(--oc-z-popover)",
    target,
    cssVariables,
    dismissOnOutsideClick = true,
    dismissOnEscape = true,
    stopEscape,
    onDismiss,
    isTargetOutside,
  } = options;
  const scope = componentScope();

  // The built-in trigger, toggling the caller's signal (dropdown()'s
  // contract). Dismissal fires onClose, which closes the signal.
  const trigger = html`<button
    type="button"
    class="${cls(cx("oc-popover__trigger", triggerClass))}"
    aria-haspopup="dialog"
    aria-expanded="${computed(() => (open() ? "true" : "false"))}"
    onclick=${() => open.update((value) => !value)}
  >${label}</button>`;

  const root = html`<div class="${cls("oc-popover-host")}">${trigger}</div>`;

  // Capture the anchor NOW, while the fragment still holds the nodes —
  // mounting moves them out, but node identity survives the move. Per call,
  // so a keyed/virtualized list of these templates gets a per-row anchor.
  const anchorEl = root.fragment.querySelector(".oc-popover__trigger") as Element;

  // The open overlay (if any) — the custom outside test needs it.
  let current: OverlayResult | null = null;

  // Default outside test: everything except the built-in trigger (so the
  // trigger's own click toggles instead of dismiss-then-reopen) and the
  // overlay's own content.
  const outside =
    isTargetOutside ??
    ((target: EventTarget | null): boolean => {
      if (target === anchorEl) return false;
      return current === null || !current.element.contains(target as Node | null);
    });

  scope.run(() => {
    // The portal MOVES the content's nodes into the overlay, so a plain
    // TemplateResult feeds one open only; a consumed one is an error, never
    // a silently empty reopen.
    let consumed = false;
    const body = (): TemplateResult => {
      if (typeof content === "function") return content();
      if (consumed) {
        throw new Error(
          "popover (trigger mode): the content TemplateResult was already portalled " +
            "into a previous open — portal moves its nodes, so a plain template " +
            "feeds one open only. Pass a factory (content: () => html`...`) for a " +
            "popover that reopens.",
        );
      }
      consumed = true;
      return content;
    };
    effect((onCleanup) => {
      if (!open()) return;
      const wrapped: TemplateResult = html`<div class="${cls(cx("oc-popover", extra))}">${body()}</div>`;
      const handle = overlay(anchorEl, wrapped, {
        gap,
        padding,
        ...(target !== undefined ? { target } : {}),
        ...(cssVariables !== undefined ? { cssVariables } : {}),
        zIndex,
        ...(placement !== undefined ? { placement } : {}),
        ...(measure !== undefined ? { measure } : {}),
        dismissOnOutsideClick,
        dismissOnEscape,
        ...(stopEscape !== undefined ? { stopEscape } : {}),
        isTargetOutside: outside,
        onDismiss: () => {
          onDismiss?.();
          onClose();
        },
      });
      current = handle;
      onCleanup(() => {
        handle.dispose();
        if (current === handle) current = null;
      });
    });
  });

  return composite(root, scope);
}

/**
 * An anchored, portalled popover. With `anchor`, the imperative case: the
 * return value is core's {@link OverlayResult} handle. Without it, trigger
 * mode (#99): a `TemplateResult` with a built-in trigger the caller's
 * `open` signal toggles. See the module docs for both usage snippets.
 */
export function popover(options: PopoverAnchorOptions): OverlayResult;
export function popover(options: PopoverTriggerOptions): TemplateResult;
export function popover(options: PopoverOptions): OverlayResult | TemplateResult {
  return options.anchor === undefined
    ? popoverTriggered(options)
    : popoverAnchored(options);
}