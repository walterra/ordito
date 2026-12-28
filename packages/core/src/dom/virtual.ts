/**
 * ordito dom — virtualized (windowed) keyed list rendering.
 *
 * {@link virtualKeyed} renders only the visible range of a potentially huge
 * source plus an overscan band, with the same identity discipline as
 * {@link keyed} (src/dom/keyed.ts): items are diffed by key, surviving items
 * keep their exact DOM nodes (a window shift never recreates items that stay
 * visible — focus and input state survive inside the band), and items
 * scrolled out of the window have their templates DISPOSED. Scrolling back
 * re-renders them. An item that survives a SOURCE mutation but lands on a
 * different index (a filter that renumbers the set) is the exception: its
 * nodes were built against the old index, so it is re-rendered rather than
 * kept stale.
 *
 * Scroll and resize are ordinary reactive inputs: the {@link Viewport} is an
 * injectable measurement object whose `scrollTop` and `height` are signals,
 * so a virtualized list is testable (and driven) without a real DOM
 * viewport — the same injectability idea as `surface`'s ctxFactory. In a
 * real app, wire the signals to the scroll container's `scroll` and resize
 * events (`scrollTop.set(el.scrollTop)`).
 *
 * Sources:
 * - a plain array, or a Signal/Computed of an array (re-windowed on change),
 * - a {@link WindowedSource}: a lazy `count()` + `slice(start, end)` handle,
 *   which {@link windowedQuery} adapts from a columnar `query()` plan so a
 *   window over 5k+ rows only ever materializes the visible rows.
 *
 * Sizes: the offset of every item is the running sum of per-item sizes. A
 * size is `viewport.measured(index)` when it returns a finite non-negative
 * number, else `options.estimateSize(item)` for array sources (the item is
 * known), else {@link DEFAULT_ITEM_SIZE}. Windowed sources have no items
 * outside the current window, so they rely on `measured`/the default.
 */
import { effect } from "../kernel/effect.ts";
import { effectScope } from "../kernel/scope.ts";
import type { Computed, Signal } from "../kernel/signal.ts";
import type { Query } from "../data/query.ts";
import type { TemplateResult } from "./template.ts";

/**
 * The uniform fallback item height (px) used when neither `measured` nor
 * `estimateSize` provides one.
 */
export const DEFAULT_ITEM_SIZE = 32;

/** The default overscan band, in items, on each side of the visible range. */
const DEFAULT_OVERSCAN = 3;

/**
 * An injectable measurement surface for {@link virtualKeyed}. Scroll offset
 * and viewport height are signals, so scrolling and resizing are ordinary
 * reactive inputs: one effect drives the whole window. Wire them to a real
 * scroll container (`el.addEventListener("scroll", () => scrollTop.set(el.scrollTop))`)
 * or, in tests, to plain signals.
 */
export interface Viewport {
  /** The current scroll offset in px (>= 0), as a signal. */
  readonly scrollTop: Signal<number>;
  /** The visible viewport height in px (>= 0), as a signal. */
  readonly height: Signal<number>;
  /**
   * Optional measured height in px of the item at a given source index
   * (e.g. reported by a ResizeObserver). Returning `undefined` (or a
   * non-finite/negative number) falls through to `estimateSize`/the default.
   */
  measured?(index: number): number | undefined;
}

/** Options for {@link virtualKeyed}. */
export interface VirtualOptions<T> {
  /** Stable identity per item, exactly as `keyed()`: duplicates within one
   *  rendered window throw. */
  key: (item: T) => string | number;
  /** Estimated height in px of an item, used for items without a measured
   *  size (array sources only — windowed sources cannot see items outside
   *  the current window). */
  estimateSize?: (item: T) => number;
  /** Items rendered beyond the visible range on each side. Default 3. */
  overscan?: number;
  /** The measurement surface driving the window. */
  viewport: Viewport;
}

/**
 * A lazy, windowed item source: {@link virtualKeyed} only ever asks for the
 * visible slice, so implementations (see {@link windowedQuery}) never
 * materialize the rest. `count()` is called on every window recompute and
 * should be cheap.
 */
export interface WindowedSource<T> {
  /** Total item count across all windows. */
  count(): number;
  /** The items in `[start, end)`, in source order. */
  slice(start: number, end: number): readonly T[];
}

/** Any source {@link virtualKeyed} accepts. */
export type VirtualSource<T> =
  | readonly T[]
  | Signal<readonly T[]>
  | Computed<readonly T[]>
  | WindowedSource<T>;

/** A live windowed item: its adopted nodes plus the template that made them. */
interface Entry {
  /** Adopted top-level nodes, moved (never recreated) across reconciles. */
  nodes: Node[];
  template: TemplateResult;
  /** Position within the current window (== source index - window start). */
  ordinal: number;
  /**
   * The item's absolute source index when its nodes were (re)rendered.
   * A template may legitimately render the index itself (absolute row
   * positioning, per-row labels), so an entry whose source index changed
   * under a source mutation cannot keep its old nodes.
   */
  index: number;
}

/** A Signal/Computed: a zero-arg function carrying an untracked `peek`. */
interface ReactiveSource<T> {
  (): T;
  peek(): T;
}

function isReactiveSource(
  source: VirtualSource<unknown>,
): source is Signal<readonly unknown[]> | Computed<readonly unknown[]> {
  return (
    typeof source === "function" &&
    typeof (source as { peek?: unknown }).peek === "function"
  );
}

function isWindowedSource(source: VirtualSource<unknown>): source is WindowedSource<unknown> {
  return (
    typeof source === "object" &&
    source !== null &&
    typeof (source as { count?: unknown }).count === "function" &&
    typeof (source as { slice?: unknown }).slice === "function"
  );
}


/**
 * Adapt a lazy `query()` plan into a {@link WindowedSource}: the row count
 * is resolved once (the plan runs a single time to size the scrollbar),
 * and every scroll only calls `plan.window(start, end)` — the engine's
 * lazy seam — so only the visible rows are ever materialized into row
 * objects. Row-wise plans (`where`/`select`/`limit`) short-circuit in the
 * engine; sort/aggregate plans materialize their upstream rows by nature.
 */
export function windowedQuery<T extends Record<string, unknown>>(
  plan: Query<T>,
): WindowedSource<Partial<T>> {
  const total = plan.window(0).rowCount;
  return {
    count: () => total,
    slice(start: number, end: number): readonly Partial<T>[] {
      const window = plan.window(start, end);
      const names = window.columnNames;
      const columns = names.map((name) => window.column(name).values);
      const rows: Array<Partial<T>> = [];
      for (let i = 0; i < window.rowCount; i += 1) {
        const row: Partial<T> = {};
        for (let c = 0; c < names.length; c += 1) {
          (row as Record<string, unknown>)[names[c]!] = columns[c]![i];
        }
        rows.push(row);
      }
      return rows;
    },
  };
}

/**
 * Virtualized keyed list. `source` is a plain array, a Signal/Computed of
 * an array, or a lazy {@link WindowedSource} (see {@link windowedQuery}).
 * Only the visible range of `options.viewport`, expanded by
 * `options.overscan` items on each side, is rendered; items scrolled out
 * have their templates disposed, items scrolled back in are re-rendered.
 * Surviving items keep their DOM node identity when the window shifts
 * (nothing that stays visible is recreated), so focus, input values and
 * live bindings survive inside the band — the reuse discipline of `keyed()`.
 * Duplicate keys within one rendered window throw
 * `Error("ordito: duplicate key ...")`. Returns a TemplateResult usable
 * anywhere `html` accepts one; disposing it stops the window effect and
 * disposes every surviving item template.
 */
export function virtualKeyed<T>(
  source: VirtualSource<T>,
  options: VirtualOptions<T>,
  render: (item: T) => TemplateResult,
): TemplateResult {
  const scope = effectScope();
  let fragment: DocumentFragment;
  try {
    fragment = scope.run(() => {
      // Anchor: empty text node marking where items are inserted. It lives
      // in the fragment and travels with it wherever the result is mounted.
      const anchor = document.createTextNode("");
      const frag = document.createDocumentFragment();
      frag.appendChild(anchor);

      /** Live items by key, from the last window. */
      const entries = new Map<string | number, Entry>();
      // Disposing the result disposes templates that are still alive.
      scope.onDispose(() => {
        for (const { template } of entries.values()) template.dispose();
        entries.clear();
      });

      const { viewport } = options;
      const overscan = Math.max(0, Math.trunc(options.overscan ?? DEFAULT_OVERSCAN));

      /** Per-item size at a source index: measured > estimate > default. */
      const makeSizeAt =
        (items: readonly T[]) =>
        (index: number): number => {
          const measured = viewport.measured?.(index);
          if (typeof measured === "number" && Number.isFinite(measured) && measured >= 0) {
            return measured;
          }
          if (options.estimateSize !== undefined && index < items.length) {
            const estimate = options.estimateSize(items[index]!);
            if (Number.isFinite(estimate) && estimate >= 0) return estimate;
          }
          return DEFAULT_ITEM_SIZE;
        };

      /** The visible source range `[start, end)`, expanded by overscan. */
      const computeRange = (
        total: number,
        items: readonly T[],
        top: number,
        height: number,
      ): { start: number; end: number } => {
        if (total <= 0) return { start: 0, end: 0 };
        const sizeAt = makeSizeAt(items);
        const scrollTop = Math.max(0, top);
        const bottom = scrollTop + Math.max(0, height);
        let offset = 0;
        let start = -1;
        let end = total;
        for (let i = 0; i < total; i += 1) {
          const size = sizeAt(i);
          if (start === -1 && offset + size > scrollTop) start = i;
          offset += size;
          if (start !== -1 && offset >= bottom) {
            end = i + 1;
            break;
          }
        }
        // Scrolled past all content: clamp to the last item.
        if (start === -1) {
          start = total - 1;
          end = total;
        }
        return {
          start: Math.max(0, start - overscan),
          end: Math.min(total, end + overscan),
        };
      };

      /**
       * Reconcile the window: create/reuse entries by key, re-render entries
       * whose source index moved, evict and dispose departed items, and
       * place nodes. Because a window is a contiguous slice, a scroll shift
       * keeps survivors in relative order: surviving nodes are then never
       * touched (identity and focus survive for free) and only the band's
       * edges insert. When the source reordered the survivors (fall back to
       * keyed-style full moves). An item that survives a SOURCE mutation but
       * lands on a different index (a filter that drops rows above it,
       * renumbering the set) is re-rendered: its nodes were built against
       * the old index and must not be kept as-is.
       */
      const reconcile = (
        windowItems: readonly T[],
        windowStart: number,
      ): void => {
        // Validate keys first: duplicates within one window are a bug.
        const seen = new Set<string | number>();
        for (const item of windowItems) {
          const k = options.key(item);
          if (seen.has(k)) {
            throw new Error(`ordito: duplicate key ${String(k)} in virtualized list`);
          }
          seen.add(k);
        }

        const oldKeys = new Set(entries.keys());

        // Resolve each item: reuse its entry, re-render it if its source
        // index moved, or create and adopt nodes.
        const next = new Map<string | number, Entry>();
        // Keys re-rendered in this pass: their old nodes are gone, so they
        // are placed like brand-new items below.
        const moved = new Set<string | number>();
        let ordinal = 0;
        for (const item of windowItems) {
          const k = options.key(item);
          const sourceIndex = windowStart + ordinal;
          let entry = entries.get(k);
          if (entry === undefined) {
            const template = render(item);
            entry = {
              nodes: [...template.fragment.childNodes],
              template,
              ordinal: 0,
              index: sourceIndex,
            };
            entries.set(k, entry);
          } else if (entry.index !== sourceIndex) {
            // The item survived the source mutation but now lives at a
            // different index. Its nodes were built against the old index
            // (absolute position, index-derived content), so they are stale:
            // detach them, dispose the template, and render fresh.
            for (const node of entry.nodes) node.parentNode?.removeChild(node);
            entry.template.dispose();
            const template = render(item);
            entry.nodes = [...template.fragment.childNodes];
            entry.template = template;
            entry.index = sourceIndex;
            moved.add(k);
          }
          entry.ordinal = ordinal;
          next.set(k, entry);
          ordinal += 1;
        }

        // Evict items that left the window: detach their nodes, dispose them.
        for (const [k, entry] of entries) {
          if (next.has(k)) continue;
          entries.delete(k);
          for (const node of entry.nodes) node.parentNode?.removeChild(node);
          entry.template.dispose();
        }

        const parent = anchor.parentNode;
        if (parent === null) return;

        // Are the survivors already in relative order? After eviction every
        // non-anchor child belongs to a next entry; a window is a contiguous
        // slice, so a scroll shift keeps survivors ordered and the fast path
        // below leaves every surviving node untouched.
        const owner = new Map<Node, string | number>();
        for (const [k, entry] of next) owner.set(entry.nodes[0]!, k);
        let lastOrdinal = -1;
        let survivorsInOrder = true;
        let firstSurvivorNode: Node | null = null;
        let firstSurvivorOrdinal = Number.POSITIVE_INFINITY;
        let lastSurvivorOrdinal = -1;
        for (const child of [...parent.childNodes]) {
          const k = owner.get(child);
          if (k === undefined) continue;
          const entry = next.get(k)!;
          if (entry.ordinal < lastOrdinal) {
            survivorsInOrder = false;
            break;
          }
          lastOrdinal = entry.ordinal;
          if (firstSurvivorNode === null) {
            firstSurvivorNode = child;
            firstSurvivorOrdinal = entry.ordinal;
          }
          lastSurvivorOrdinal = entry.ordinal;
        }

        // Fast path: survivors untouched and in order; insert each new item
        // at its edge of the band (leading items before the first survivor,
        // trailing ones before the anchor). An item belonging strictly
        // INSIDE the surviving band (only possible after a source reorder)
        // falls back to the full-move path.
        if (survivorsInOrder) {
          let insideBand = false;
          for (const [k, entry] of next) {
            // A survivor already in place — unless it was re-rendered this
            // pass, whose fresh nodes are NOT in the parent yet.
            if (oldKeys.has(k) && !moved.has(k)) continue;
            if (
              entry.ordinal > firstSurvivorOrdinal &&
              entry.ordinal < lastSurvivorOrdinal
            ) {
              insideBand = true;
              break;
            }
          }
          if (!insideBand) {
            for (const [, entry] of next) {
              // A survivor's nodes are already parented (and in order);
              // only fresh entries need placement.
              if (entry.nodes[0]!.parentNode === parent) continue;
              const ref =
                entry.ordinal < firstSurvivorOrdinal
                  ? (firstSurvivorNode ?? anchor)
                  : anchor;
              for (const node of entry.nodes) parent.insertBefore(node, ref);
            }
            return;
          }
        }

        // Full-move path (keyed discipline): re-insert everything in window
        // order before the anchor. Nodes already in place keep identity.
        for (const { nodes } of next.values()) {
          for (const node of nodes) parent.insertBefore(node, anchor);
        }
      };

      if (isWindowedSource(source)) {
        effect(() => {
          const top = viewport.scrollTop();
          const height = viewport.height();
          try {
            const total = Math.max(0, source.count());
            const { start, end } = computeRange(total, [], top, height);
            reconcile(start < end ? source.slice(start, end) : [], start);
          } catch (error) {
            // A failed reconcile (e.g. duplicate keys) must not leave a
            // half-disposed list watching signals that will never recover.
            scope.dispose();
            throw error;
          }
        });
      } else {
        effect(() => {
          const top = viewport.scrollTop();
          const height = viewport.height();
          let items: readonly T[];
          if (isReactiveSource(source)) {
            const value = source();
            items = Array.isArray(value) ? value : [];
          } else if (Array.isArray(source)) {
            items = source;
          } else {
            items = [];
          }
          try {
            const { start, end } = computeRange(items.length, items, top, height);
            reconcile(start < end ? items.slice(start, end) : [], start);
          } catch (error) {
            scope.dispose();
            throw error;
          }
        });
      }
      return frag;
    });
  } catch (error) {
    scope.dispose();
    throw error;
  }
  return { fragment, dispose: () => scope.dispose() };
}