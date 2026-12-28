/**
 * `popover()` — a thin convenience over core's `overlay()`: portal the
 * content and pin it to an anchor element with collision flipping, scroll/
 * resize repositioning, and the same injectable measurement seam.
 *
 * Because a popover is anchored to an existing element and positioned
 * imperatively, this component returns the {@link OverlayResult} handle
 * (not a `TemplateResult`) — call `dispose()` when the popover should go
 * away.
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
 */
import { html, overlay, type OverlayOptions, type OverlayResult, type TemplateResult } from "@orditojs/core";
import { cls, cx } from "./classes.ts";

/** Options for {@link popover}. */
export interface PopoverOptions {
  /** The element the popover is positioned against. */
  anchor: Element;
  /** The popover content. */
  content: TemplateResult;
  /** Placement relative to the anchor. Defaults to `"bottom"`. */
  placement?: OverlayOptions["placement"];
  /** Gap between anchor and popover, in px. Defaults to `4`. */
  gap?: number;
  /** Inset kept inside the viewport, in px. Defaults to `8`. */
  padding?: number;
  /** Extra classes on the popover element (after `oc-popover`). */
  class?: string;
  /** The measurement seam forwarded to core's `overlay()`. */
  measure?: OverlayOptions["measure"];
  /**
   * Dismissal (forwarded to core's `overlay()`, #93): a document-level
   * `mousedown` outside the popover and/or the Escape key call `onDismiss`
   * when opted in. All off by default — the caller owns closing and decides
   * what dismissal means (dispose the handle, flip a signal, ...). See
   * core's `OverlayOptions` for the outside test (`isTargetOutside`) and
   * the Escape-swallow decision (`stopEscape`, default: let it bubble).
   */
  dismissOnOutsideClick?: boolean;
  /** Dismiss on the Escape key (forwarded). */
  dismissOnEscape?: boolean;
  /** Called when either dismiss trigger fires (forwarded). */
  onDismiss?: () => void;
  /** Custom outside test (forwarded); default: outside the popover element. */
  isTargetOutside?: (target: EventTarget | null) => boolean;
  /** Stop Escape propagation on dismiss (forwarded; default: let it bubble). */
  stopEscape?: boolean;
}

/**
 * An anchored, portalled popover. See the module docs for the usage
 * snippet; the return value is core's {@link OverlayResult}.
 */
export function popover(options: PopoverOptions): OverlayResult {
  const { anchor, content, placement, gap = 4, padding = 8, class: extra, measure } = options;
  const className = cls(cx("oc-popover", extra));
  const wrapped: TemplateResult = html`<div class="${className}">${content}</div>`;
  return overlay(anchor, wrapped, {
    gap,
    padding,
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