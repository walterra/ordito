/**
 * `dropdown()` — an accessible menu on core's `overlay()`: the portalled,
 * anchor-positioned menu with collision flipping the overlay work (#12)
 * already provides.
 *
 * Behavior:
 * - The menu opens/closes reactively off the caller's `open` signal.
 * - When no `anchor` element is given, the component renders its own
 *   trigger button (with `label`, `aria-haspopup="menu"` and a reactive
 *   `aria-expanded`) and anchors the menu to it; clicking the trigger
 *   toggles `open` (or calls `onToggle` when supplied).
 * - Keyboard: ArrowDown/ArrowUp move the highlighted item (skipping
 *   disabled ones), Enter selects it, Escape calls `onClose`. Opening
 *   focuses the menu; the highlight wraps at both ends.
 * - Items are `role="menuitem"`s in a `role="menu"`; disabled items are
 *   inert and marked `aria-disabled`.
 * - Overlay geometry goes through the overlay's injectable `measure` seam,
 *   so tests drive positioning from recorded rects.
 *
 * ```ts
 * import { signal } from "@orditojs/core";
 * import { dropdown } from "@orditojs/ui-components";
 *
 * const open = signal(false);
 * dropdown({
 *   open,
 *   onClose: () => open.set(false),
 *   label: "Actions",
 *   items: [
 *     { label: "Rename", onselect: () => rename() },
 *     { label: "Delete", onselect: () => remove(), disabled: busy() },
 *   ],
 * });
 * ```
 */
import {
  computed,
  effect,
  html,
  overlay,
  signal,
  type OverlayOptions,
  type OverlayResult,
  type Signal,
  type TemplateResult,
} from "@orditojs/core";
import { cls, cx } from "./classes.ts";
import { componentScope, composite } from "./composite.ts";

/** One menu entry. */
export interface DropdownItem {
  /** Visible label. */
  label: string;
  /** Called when the item is selected (click or Enter). */
  onselect?: () => void;
  /** Render inert and unselectable. */
  disabled?: boolean;
}

/** Options for {@link dropdown}. */
export interface DropdownOptions {
  /** Caller-owned open state; the overlay follows it reactively. */
  open: Signal<boolean>;
  /** Called on Escape (and by the app when the menu should close). */
  onClose: () => void;
  /** The menu entries, in order. */
  items: readonly DropdownItem[];
  /** Label on the built-in trigger (used when no `anchor` is given). */
  label?: string;
  /** Position the menu against this element instead of a built-in trigger. */
  anchor?: Element;
  /** Element the overlay wrapper is portalled into. Defaults to the anchor's document body. */
  target?: Element;
  /** CSS custom properties to set on the overlay wrapper and menu. */
  cssVariables?: Readonly<Record<string, string>>;
  /** Placement relative to the anchor. Defaults to `"bottom-start"`. */
  placement?: OverlayOptions["placement"];
  /** Gap between anchor and menu, in px. Defaults to `4`. */
  gap?: number;
  /** The overlay measurement seam (tests inject recorded rects here). */
  measure?: OverlayOptions["measure"];
  /** Called instead of toggling `open` when the built-in trigger is clicked. */
  onToggle?: () => void;
  /** Extra classes on the menu (after `oc-dropdown__menu`). */
  class?: string;
}

/**
 * An overlay-anchored dropdown menu. See the module docs for the usage
 * snippet.
 */
export function dropdown(options: DropdownOptions): TemplateResult {
  const {
    open,
    onClose,
    items,
    label = "Menu",
    anchor,
    target,
    cssVariables,
    placement = "bottom-start",
    gap = 4,
    measure,
    onToggle,
    class: extra,
  } = options;
  const scope = componentScope();

  // Built-in trigger: rendered when the caller did not bring their own
  // anchor element.
  const trigger =
    anchor === undefined
      ? html`<button
          type="button"
          class="oc-dropdown__trigger"
          aria-haspopup="menu"
          aria-expanded="${computed(() => (open() ? "true" : "false"))}"
          onclick=${() => {
            if (onToggle !== undefined) onToggle();
            else open.update((value) => !value);
          }}
        >${label}</button>`
      : undefined;

  const root = html`<div class="${cls(cx("oc-dropdown", extra))}">${trigger ?? ""}</div>`;

  // Capture the anchor NOW, while the fragment still holds the nodes —
  // mounting moves them out, but node identity survives the move.
  const anchorEl = anchor ?? root.fragment.querySelector(".oc-dropdown__trigger");

  let menuOverlay: OverlayResult | null = null;

  scope.run(() => {
    effect((onCleanup) => {
      if (!open()) return;
      const doc = globalThis.document;

      // Keyboard highlight state (per open session); -1 = nothing
      // highlighted until the first arrow key.
      const highlight = signal(-1);

      const move = (delta: number): void => {
        const count = items.length;
        if (count === 0) return;
        let next = highlight();
        for (let step = 0; step < count; step += 1) {
          next = (next + delta + count) % count;
          if (!items[next]?.disabled) break;
        }
        const candidate = items[next];
        if (candidate !== undefined && !candidate.disabled) highlight.set(next);
      };

      const choose = (): void => {
        const item = items[highlight()];
        if (item !== undefined && !item.disabled) {
          item.onselect?.();
        }
      };

      const onKeydown = (event: Event): void => {
        const key = (event as KeyboardEvent).key;
        if (key === "ArrowDown") {
          event.preventDefault();
          move(1);
        } else if (key === "ArrowUp") {
          event.preventDefault();
          move(-1);
        } else if (key === "Enter") {
          event.preventDefault();
          choose();
          onClose();
        } else if (key === "Escape") {
          event.preventDefault();
          onClose();
        }
      };

      const rows: TemplateResult[] = items.map((item, index) => {
        const itemClass = computed(() =>
          cls(
            cx(
              "oc-dropdown__item",
              highlight() === index ? "oc-dropdown__item--active" : "",
              item.disabled ? "oc-dropdown__item--disabled" : "",
            ),
          ),
        );
        const activeDescendant = computed(() => (highlight() === index ? "true" : undefined));
        return html`<li
          role="menuitem"
          class="${itemClass}"
          data-item-index="${index}"
          aria-disabled="${item.disabled ? "true" : undefined}"
          data-highlighted="${activeDescendant}"
          onclick=${() => {
            if (item.disabled) return;
            item.onselect?.();
            onClose();
          }}
        >${item.label}</li>`;
      });

      const menu = html`<ul
        role="menu"
        class="${cls(cx("oc-dropdown__menu", extra))}"
        tabindex="-1"
        onkeydown=${onKeydown}
      >${rows}</ul>`;

      const anchorTarget = anchorEl;
      if (anchorTarget === null) return;
      menuOverlay = overlay(anchorTarget, menu, {
        placement,
        gap,
        ...(target !== undefined ? { target } : {}),
        ...(cssVariables !== undefined ? { cssVariables } : {}),
        // The fixed wrapper is the stacking context: the layer lives here,
        // not on the menu content (#149).
        zIndex: "var(--oc-z-dropdown)",
        ...(measure !== undefined ? { measure } : {}),
      });
      // The portal moved the menu's nodes into the overlay wrapper.
      const menuEl = menuOverlay.element.querySelector<HTMLElement>("[role='menu']");
      menuEl?.focus();

      onCleanup(() => {
        menuOverlay?.dispose();
        menuOverlay = null;
      });
    });
  });

  return composite(root, scope);
}