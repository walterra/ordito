/**
 * ordito dom — drag-and-drop primitives for kanban-style move/reorder UIs.
 *
 * {@link draggable} makes an element a drag source (with an optional drag
 * handle sub-selector) and {@link dropZone} makes an element a drop target
 * with a signal-driven highlight class and an optional accept filter. Both
 * follow the dom runtime's lifecycle conventions: every listener is removed
 * on {@link DraggableResult.dispose} / {@link DropZoneResult.dispose},
 * disposal is registered on the current kernel scope (like `portal`), and
 * the highlight is an `effect` writing a class from a signal — the state is
 * reactive, not string-poked.
 *
 * Payload convention — opaque token registry: HTML5 `dataTransfer` carries
 * strings only, so the dragged payload itself never goes on the wire. Each
 * drag registers its payload under an opaque token; the token (a short
 * string) is what `dataTransfer` carries. Same-document listeners resolve
 * the token back to the live payload object — no JSON round-trip, no
 * serializable-only payloads (Dates, class instances, Maps all work).
 * Cross-window drags cannot resolve tokens (registries are per-document),
 * so they are ignored unless the app serializes payloads itself.
 *
 * Keyboard fallback: every draggable is focusable and the same move
 * operation is reachable without a mouse:
 *
 * - `Space` — grab (toggles off again, cancelling without a drop)
 * - `Enter` — commit: drop the payload into the currently targeted zone
 * - `Escape` — cancel the grab
 * - `ArrowDown` / `ArrowRight` / `ArrowUp` / `ArrowLeft` — move the target
 *   between registered drop zones in document order (skipping zones whose
 *   `accept` rejects the payload; the target clamps at the ends and is
 *   highlighted with the zone's highlight class)
 *
 * The grab state is marked with a class (`"o-drag-grabbed"` by default, or
 * `options.grabbedClass`) and `aria-grabbed="true"` while grabbed.
 */
import { effect } from "../kernel/effect.ts";
import { signal } from "../kernel/signal.ts";
import { batch } from "../kernel/scheduler.ts";
import { getCurrentScope } from "../kernel/scope.ts";

// ---------------------------------------------------------------------------
// shared drag state: the opaque token registry
// ---------------------------------------------------------------------------

/** A registered drag: the live payload plus the token handed to `dataTransfer`. */
interface ActiveDrag {
  token: string;
  payload: unknown;
  source: Element;
}

/** The single in-flight drag (HTML5 DnD is single-flight by spec). */
let activeDrag: ActiveDrag | null = null;

/** token → payload. Cleared per dragstart; a drag is never concurrent. */
const payloadRegistry = new Map<string, unknown>();

let tokenSeq = 0;

/** The `dataTransfer` format the opaque token travels in. */
const TOKEN_FORMAT = "text/plain";

/** Fresh opaque token, unique across the document. */
function makeToken(): string {
  return `o-dnd-${++tokenSeq}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Resolve the dragged payload from a drag event: prefer the token on the
 * event's `dataTransfer` (the spec path), falling back to the in-flight
 * drag only when no token is readable (which is the jsdom case, and the
 * dragover case in browsers that gate `getData` before the drop). A token
 * that is present but unknown — stale (superseded drag) or foreign —
 * resolves to nothing and is never mistaken for the active drag.
 * Returns `null` when no drag can be resolved.
 */
function resolvePayload(event: Event): { payload: unknown } | null {
  const dt = (event as Event & { dataTransfer?: { getData(fmt: string): string } | null })
    .dataTransfer;
  if (dt) {
    const token = dt.getData(TOKEN_FORMAT);
    if (token) {
      return payloadRegistry.has(token)
        ? { payload: payloadRegistry.get(token) }
        : null;
    }
  }
  return activeDrag ? { payload: activeDrag.payload } : null;
}

/** End the in-flight drag, dropping every registered token. */
function clearActiveDrag(): void {
  payloadRegistry.clear();
  activeDrag = null;
}

// ---------------------------------------------------------------------------
// shared zone registry (keyboard target navigation)
// ---------------------------------------------------------------------------

/** A registered drop zone, as the keyboard target walk sees it. */
interface ZoneRecord {
  element: Element;
  accept: ((payload: unknown) => boolean) | null;
  onDrop: (payload: unknown, event: DragEvent | KeyboardEvent) => unknown;
  setHighlight: (on: boolean) => void;
}

const zoneRegistry = new Set<ZoneRecord>();

/** Registered zones in document order — the keyboard navigation sequence. */
function zonesInDocumentOrder(): ZoneRecord[] {
  const following = 4; // Node.DOCUMENT_POSITION_FOLLOWING
  return [...zoneRegistry].sort((a, b) =>
    a.element.compareDocumentPosition(b.element) & following ? -1 : 1,
  );
}

/** Default classes the primitives stamp (configurable per call). */
export const DROPZONE_HIGHLIGHT_CLASS = "o-drop-active";
export const DRAGGED_CLASS = "o-dragging";
export const GRABBED_CLASS = "o-drag-grabbed";

// ---------------------------------------------------------------------------
// draggable
// ---------------------------------------------------------------------------

/** Options for {@link draggable}. */
export interface DraggableOptions {
  /**
   * The dragged payload: a value, or a getter invoked at drag start (and
   * again for each keyboard commit) — so the payload can be derived from
   * reactive state at the moment of the move. Never serialized: the object
   * travels through the token registry as-is (same document only).
   */
  payload?: (() => unknown) | unknown;
  /**
   * CSS selector for the drag handle within `element`. When set, only that
   * sub-element gets `draggable="true"` and starts drags; the rest of the
   * card stays selectable/clickable. Falls back to the whole element when
   * the selector matches nothing.
   */
  handle?: string;
  /** Fired on `dragstart`, after the payload is registered. */
  onDragStart?: (event: DragEvent) => unknown;
  /** Fired on `dragend` (drop or cancel), after the drag state is cleared. */
  onDragEnd?: (event: DragEvent) => unknown;
  /**
   * Keyboard move mode (default on): the element becomes focusable
   * (`tabindex="0"`) and the key scheme below applies. See the module docs.
   */
  keyboard?: boolean;
  /** Class marking the grabbed state. Defaults to `"o-drag-grabbed"`. */
  grabbedClass?: string;
}

/** A live draggable binding; dispose it (or its scope) to tear it down. */
export interface DraggableResult {
  /** The element the draggable was created on. */
  readonly element: Element;
  /** Whether the element is currently grabbed (keyboard move mode). */
  readonly grabbed: boolean;
  /**
   * Tear down: remove every listener and attribute, cancel an in-flight
   * keyboard grab, and unregister the drag state. Idempotent.
   */
  dispose(): void;
  /** Whether {@link DraggableResult.dispose} has run. */
  readonly disposed: boolean;
}

/**
 * Make `el` a drag source. Stamps `data-o-draggable` (and `tabindex="0"`
 * when the keyboard mode is on), marks the drag source element
 * `draggable="true"`, and on `dragstart` registers the payload under an
 * opaque token that travels through `dataTransfer`.
 *
 * Mouse drag adds the `"o-dragging"` class for the drag's duration. The
 * keyboard move mode (Space grab, arrows target a zone, Enter commits,
 * Escape cancels) commits by calling the targeted zone's `onDrop` with the
 * payload — the same operation a mouse drop performs.
 *
 * Lifetime: listeners and attributes are removed by `dispose()`, which is
 * also registered on the current kernel scope when one is active — inside
 * a scope (or a template's owner scope) disposal cascades; no listeners
 * leak past teardown.
 */
export function draggable(el: Element, options?: DraggableOptions): DraggableResult {
  const opts = options ?? {};
  const payloadOf =
    typeof opts.payload === "function"
      ? (opts.payload as () => unknown)
      : (): unknown => opts.payload;
  const grabbedClass = opts.grabbedClass ?? GRABBED_CLASS;

  el.setAttribute("data-o-draggable", "");
  const hadTabindex = el.hasAttribute("tabindex");
  const keyboardOn = opts.keyboard !== false;
  if (keyboardOn && !hadTabindex) el.setAttribute("tabindex", "0");

  const source: Element =
    (opts.handle ? el.querySelector(opts.handle) : null) ?? el;
  source.setAttribute("draggable", "true");

  // Keyboard move-mode state.
  let grabbed = false;
  let targetZone: ZoneRecord | null = null;

  /** Leave the grabbed state, clearing any targeted-zone highlight. */
  const endGrab = (): void => {
    if (!grabbed) return;
    grabbed = false;
    el.classList.remove(grabbedClass);
    el.removeAttribute("aria-grabbed");
    targetZone?.setHighlight(false);
    targetZone = null;
  };

  /** Move the keyboard target to the next/previous accepting zone. */
  const moveTarget = (dir: 1 | -1): void => {
    const payload = payloadOf();
    const zones = zonesInDocumentOrder().filter(
      (z) => !z.accept || z.accept(payload),
    );
    if (zones.length === 0) return;
    const current = targetZone ? zones.indexOf(targetZone) : -1;
    let next: number;
    if (current === -1) next = dir === 1 ? 0 : zones.length - 1;
    else {
      next = current + dir;
      if (next < 0 || next >= zones.length) return; // clamp at the ends
    }
    const zone = zones[next] as ZoneRecord;
    if (targetZone && targetZone !== zone) targetZone.setHighlight(false);
    targetZone = zone;
    zone.setHighlight(true);
  };

  /** Commit the grab: drop into the targeted zone (if any), then ungrab. */
  const commitGrab = (event: KeyboardEvent): void => {
    const zone = targetZone;
    endGrab();
    zone?.onDrop(payloadOf(), event);
  };

  const listeners: Array<[EventTarget, string, EventListener]> = [];
  const add = (target: EventTarget, type: string, fn: EventListener): void => {
    target.addEventListener(type, fn);
    listeners.push([target, type, fn]);
  };

  add(source, "dragstart", (event: Event): void => {
    const e = event as DragEvent;
    // Single-flight: a new drag supersedes any stale registration.
    clearActiveDrag();
    const payload = payloadOf();
    const token = makeToken();
    payloadRegistry.set(token, payload);
    activeDrag = { token, payload, source };
    if (e.dataTransfer) {
      try {
        e.dataTransfer.setData(TOKEN_FORMAT, token);
        e.dataTransfer.effectAllowed = "move";
      } catch {
        // Some hosts gate setData outside real user gestures; the registry
        // fallback still resolves the payload in-document.
      }
    }
    source.classList.remove(DRAGGED_CLASS);
    el.classList.add(DRAGGED_CLASS);
    opts.onDragStart?.(e);
  });

  add(source, "dragend", (event: Event): void => {
    el.classList.remove(DRAGGED_CLASS);
    clearActiveDrag();
    opts.onDragEnd?.(event as DragEvent);
  });

  if (keyboardOn) {
    add(el, "keydown", (event: Event): void => {
      const e = event as KeyboardEvent;
      // The move mode is driven only by keys pressed while the draggable
      // element itself has focus. A keydown that merely bubbles up from a
      // nested child — typically a focusable control inside the card
      // (button, a[href], input, select, textarea, [tabindex], a popover
      // trigger) — belongs to that control's activation and must never
      // start or steer a grab (#106).
      if (e.target !== el) return;
      if (!grabbed) {
        if (e.key === " " || e.key === "Enter") {
          e.preventDefault();
          grabbed = true;
          el.classList.add(grabbedClass);
          el.setAttribute("aria-grabbed", "true");
        }
        return; // every other key belongs to the page
      }
      switch (e.key) {
        case " ":
          e.preventDefault();
          endGrab(); // release without dropping
          break;
        case "Enter":
          e.preventDefault();
          commitGrab(e);
          break;
        case "Escape":
          e.preventDefault();
          endGrab();
          break;
        case "ArrowDown":
        case "ArrowRight":
          e.preventDefault();
          moveTarget(1);
          break;
        case "ArrowUp":
        case "ArrowLeft":
          e.preventDefault();
          moveTarget(-1);
          break;
      }
    });
  }

  let isDisposed = false;
  const teardown = (): void => {
    if (isDisposed) return;
    isDisposed = true;
    endGrab();
    for (const [target, type, fn] of listeners) {
      target.removeEventListener(type, fn);
    }
    el.classList.remove(DRAGGED_CLASS);
    source.removeAttribute("draggable");
    el.removeAttribute("data-o-draggable");
    if (!hadTabindex) el.removeAttribute("tabindex");
    if (activeDrag?.source === source) clearActiveDrag();
  };

  getCurrentScope()?.onDispose(teardown);

  return {
    element: el,
    get grabbed(): boolean {
      return grabbed;
    },
    dispose: teardown,
    get disposed(): boolean {
      return isDisposed;
    },
  };
}

// ---------------------------------------------------------------------------
// dropZone
// ---------------------------------------------------------------------------

/** Options for {@link dropZone}. */
export interface DropZoneOptions {
  /**
   * Called on drop (mouse or keyboard commit) with the resolved payload.
   * The event is the native `drag`/`drop` event, or the `keydown` that
   * committed the keyboard move.
   */
  onDrop: (payload: unknown, event: DragEvent | KeyboardEvent) => unknown;
  /**
   * Class toggled while a compatible drag hovers the zone (pointer) or
   * targets it (keyboard). Defaults to `"o-drop-active"`. The class is
   * applied by a kernel effect from a signal, so it is reactive state, not
   * string-poking — effects reading it stay consistent.
   */
  highlightClass?: string;
  /**
   * Accept filter: when set, only drags whose payload passes are
   * highlighted during hover and honored on drop. The predicate sees the
   * resolved payload object (no serialization limits).
   */
  accept?: (payload: unknown) => boolean;
}

/** A live drop-zone binding; dispose it (or its scope) to tear it down. */
export interface DropZoneResult {
  /** The element the drop zone was created on. */
  readonly element: Element;
  /** Whether a compatible drag is hovering (or a keyboard grab targets) the zone. */
  isActive(): boolean;
  /**
   * Tear down: remove every listener and the effect, clear the highlight,
   * and unregister from the keyboard target walk. Idempotent.
   */
  dispose(): void;
  /** Whether {@link DropZoneResult.dispose} has run. */
  readonly disposed: boolean;
}

/**
 * Make `el` a drop target: `dragover`/`dragenter` of a compatible drag
 * calls `preventDefault` (allowing the drop) and toggles the highlight
 * class; `dragleave`/`drop` clear it; `drop` delivers the resolved payload
 * to `options.onDrop`. Zones the `accept` filter rejects stay inert — not
 * highlighted, not droppable.
 *
 * The highlight is signal-driven: a kernel effect writes the class from an
 * internal signal, and the same signal is set by the keyboard move mode
 * when a grabbed draggable targets this zone (see {@link draggable}), so
 * pointer and keyboard highlighting share one code path and one lifecycle.
 *
 * Lifetime: `dispose()` removes all listeners and the effect, and is also
 * registered on the current kernel scope when one is active.
 */
export function dropZone(el: Element, options: DropZoneOptions): DropZoneResult {
  const highlightClass = options.highlightClass ?? DROPZONE_HIGHLIGHT_CLASS;
  const accept = options.accept ?? null;

  el.setAttribute("data-o-dropzone", "");

  // Signal-driven highlight: one effect owns the class write.
  const highlight = signal(false);
  const tracker = effect((): void => {
    el.classList.toggle(highlightClass, highlight());
  });

  const setActive = (on: boolean): void => {
    if (highlight() !== on) {
      // batch() flushes the highlight effect synchronously: the class flip
      // lands within the drag event, never a tick later (a late dragleave
      // highlight would flicker).
      batch((): void => {
        highlight.set(on);
      });
    }
  };

  /** Does a drag with this payload belong here? */
  const acceptsPayload = (payload: unknown): boolean =>
    !accept || accept(payload);

  const listeners: Array<[EventTarget, string, EventListener]> = [];
  const add = (target: EventTarget, type: string, fn: EventListener): void => {
    target.addEventListener(type, fn);
    listeners.push([target, type, fn]);
  };

  add(el, "dragenter", (event: Event): void => {
    const resolved = resolvePayload(event);
    if (!resolved || !acceptsPayload(resolved.payload)) return;
    event.preventDefault();
    const dt = (event as Event & { dataTransfer?: { dropEffect: string } | null })
      .dataTransfer;
    if (dt) {
      try {
        dt.dropEffect = "move";
      } catch {
        // Hosts may gate dropEffect outside real gestures.
      }
    }
    setActive(true);
  });

  add(el, "dragover", (event: Event): void => {
    // preventDefault on dragover is what makes the element a legal drop
    // target for the browser's drag pipeline.
    const resolved = resolvePayload(event);
    if (!resolved || !acceptsPayload(resolved.payload)) return;
    event.preventDefault();
    setActive(true);
  });

  add(el, "dragleave", (event: Event): void => {
    // dragleave also fires when crossing into a child node; only clear when
    // the pointer actually left the zone.
    const related = (event as Event & { relatedTarget?: EventTarget | null })
      .relatedTarget;
    if (related && el.contains(related as Node)) return;
    setActive(false);
  });

  add(el, "drop", (event: Event): void => {
    event.preventDefault();
    setActive(false);
    const resolved = resolvePayload(event);
    if (!resolved || !acceptsPayload(resolved.payload)) return;
    options.onDrop(resolved.payload, event as DragEvent);
  });

  const record: ZoneRecord = {
    element: el,
    accept,
    onDrop: options.onDrop,
    setHighlight: setActive,
  };
  zoneRegistry.add(record);

  let isDisposed = false;
  const teardown = (): void => {
    if (isDisposed) return;
    isDisposed = true;
    setActive(false);
    zoneRegistry.delete(record);
    for (const [target, type, fn] of listeners) {
      target.removeEventListener(type, fn);
    }
    tracker.dispose();
    el.removeAttribute("data-o-dropzone");
  };

  getCurrentScope()?.onDispose(teardown);

  return {
    element: el,
    isActive: (): boolean => highlight(),
    dispose: teardown,
    get disposed(): boolean {
      return isDisposed;
    },
  };
}