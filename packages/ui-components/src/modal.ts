/**
 * `modal()` — an accessible dialog on core's `portal()`: the hard part is
 * already done; this component wires the conventions around it.
 *
 * Behavior:
 * - Opens/closes reactively off the caller's `open` signal; while open the
 *   dialog is portalled into `document.body` (escaping overflow/stacking
 *   contexts) and disposed — nodes removed, effects stopped — on close.
 * - `role="dialog"`, `aria-modal="true"`, and a labelled title.
 * - **Focus trap**: opening focuses the first focusable inside the dialog
 *   (or the dialog itself); Tab/Shift+Tab cycle — at the last element Tab
 *   wraps to the first, at the first Shift+Tab wraps to the last (with
 *   `preventDefault`, so the browser never escapes the dialog).
 * - Closing restores focus to whatever was focused before opening.
 * - Escape calls `onClose`; clicking the overlay backdrop calls `onClose`
 *   too. The caller owns the signal: `onClose` should set `open` to false.
 * - `lockScroll` (default true) sets `overflow: hidden` on `document.body`
 *   while open and restores it on close.
 *
 * ```ts
 * import { signal } from "@orditojs/core";
 * import { modal } from "@orditojs/ui-components";
 *
 * const open = signal(false);
 * modal({
 *   open,
 *   onClose: () => open.set(false),
 *   title: "Delete project?",
 *   children: "This cannot be undone.",
 * });
 * ```
 */
import { effect, effectScope, html, portal, type Signal, type TemplateResult } from "@orditojs/core";
import { cls, cx } from "./classes.ts";
import { componentScope, composite } from "./composite.ts";

/** Options for {@link modal}. */
export interface ModalOptions {
  /** Caller-owned open state; the portal follows it reactively. */
  open: Signal<boolean>;
  /** Called on Escape, the close button, and backdrop clicks. */
  onClose: () => void;
  /** Dialog title (also the accessible name via `aria-label`). */
  title?: string;
  /** Dialog body content. */
  children?: unknown;
  /** Lock body scroll while open. Defaults to `true`. */
  lockScroll?: boolean;
  /** Element the overlay wrapper is portalled into. Defaults to `document.body`. */
  target?: Element;
  /** CSS custom properties to set on the overlay wrapper and dialog. */
  cssVariables?: Readonly<Record<string, string>>;
  /** Extra classes on the dialog element (after `oc-modal__dialog`). */
  class?: string;
}

/** Focusable elements the trap cycles through. */
const FOCUSABLE = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

/** The focusable descendants of `root`, in DOM order. */
function focusablesIn(root: Element): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)];
}

/** Set CSS custom properties without touching the portal target. */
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
 * An accessible modal dialog. See the module docs for the usage snippet.
 */
export function modal(options: ModalOptions): TemplateResult {
  const {
    open,
    onClose,
    title,
    children,
    lockScroll = true,
    target,
    cssVariables,
    class: extra,
  } = options;
  const scope = componentScope();

  // Placeholder host in the component's own tree: the dialog itself lives
  // in the portal, so the in-tree footprint is an inert marker.
  const host = html`<div class="${cls(cx("oc-modal-host", extra))}" hidden></div>`;

  scope.run(() => {
    effect((onCleanup) => {
      if (!open()) return;
      const doc = globalThis.document;
      const portalTarget = target ?? doc.body;
      const previous = doc.activeElement;
      const previousOverflow = lockScroll ? doc.body.style.overflow : "";
      if (lockScroll) doc.body.style.overflow = "hidden";

      const dialog = html`<div
        role="dialog"
        aria-modal="true"
        class="${cls(cx("oc-modal__dialog", extra))}"
        aria-label="${title ?? undefined}"
        tabindex="-1"
      >${
        title === undefined
          ? html`<div class="oc-modal__header">
              <button type="button" class="oc-modal__close" aria-label="Close" onclick=${() => onClose()}>×</button>
            </div>`
          : html`<div class="oc-modal__header">
              <h2 class="oc-modal__title">${title}</h2>
              <button type="button" class="oc-modal__close" aria-label="Close" onclick=${() => onClose()}>×</button>
            </div>`
      }<div class="oc-modal__body">${children ?? ""}</div></div>`;

      const overlayEl = doc.createElement("div");
      overlayEl.className = "oc-modal__overlay";
      applyCssVariables(overlayEl, cssVariables);
      const handle = portal(dialog, {
        target: overlayEl,
        ...(cssVariables !== undefined ? { cssVariables } : {}),
      });
      portalTarget.appendChild(overlayEl);

      // The portal MOVED the dialog's nodes into overlayEl, so the dialog is
      // found through the overlay wrapper, not the (now-empty) fragment.
      const dialogEl = overlayEl.querySelector<HTMLElement>("[role='dialog']");
      const root = dialogEl ?? overlayEl;

      // Initial focus: first focusable inside, else the dialog itself.
      ((focusablesIn(root)[0] ?? dialogEl ?? overlayEl) as HTMLElement).focus();

      const onKeydown = (event: Event): void => {
        const key = (event as KeyboardEvent).key;
        if (key === "Escape") {
          onClose();
          return;
        }
        if (key !== "Tab") return;
        const items = focusablesIn(root);
        if (items.length === 0) {
          event.preventDefault();
          return;
        }
        const activeEl = doc.activeElement;
        const index = items.indexOf(activeEl as HTMLElement);
        const shift = (event as KeyboardEvent).shiftKey;
        if (shift && (index <= 0)) {
          // At (or before) the first element: wrap to the last.
          event.preventDefault();
          items[items.length - 1]?.focus();
        } else if (!shift && (index === items.length - 1 || index === -1)) {
          // At the last element: wrap to the first.
          event.preventDefault();
          items[0]?.focus();
        }
        // Otherwise: let the browser's native Tab order run — it cannot
        // leave the dialog because the dialog is the top layer.
      };
      overlayEl.addEventListener("keydown", onKeydown);

      const onClick = (event: Event): void => {
        if (event.target === overlayEl) onClose();
      };
      overlayEl.addEventListener("click", onClick);

      onCleanup(() => {
        overlayEl.removeEventListener("keydown", onKeydown);
        overlayEl.removeEventListener("click", onClick);
        overlayEl.remove();
        handle.dispose();
        if (lockScroll) doc.body.style.overflow = previousOverflow;
        // nodeType 1 = element (the global `Element` constructor is a
        // browser-only global and does not exist in Node).
        if (previous !== null && previous.nodeType === 1) {
          (previous as HTMLElement).focus();
        }
      });
    });
  });

  return composite(host, scope);
}