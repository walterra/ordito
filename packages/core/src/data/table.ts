/**
 * ordito data — the data plane: columnar tables as versioned handles.
 *
 * Tables are the "Arrow-shaped" primitive the DOM tracks by handle +
 * version: data lives OUTSIDE the DOM. Two v0.2 caveats, both by design:
 *
 * - Tables are immutable. `version` is creation-stamped (always 0) and
 *   `subscribe()` never fires today; the wiring exists so the future
 *   Arrow-backed adapter can notify on committed mutations without any
 *   change on the consumer side.
 * - Columns are borrowed, never copied. {@link table} stores the caller's
 *   arrays as-is (`column(name).values === inputArray`), and
 *   {@link Table.slice} returns a zero-copy offset/length window: the view
 *   reports windowed `length` and indices, and array methods called on the
 *   view transparently see only the window. Mutation of the original array
 *   is visible through the table (type-level `readonly` only) — callers must
 *   not mutate borrowed data.
 */

/**
 * A borrowed column: its `values` array is the storage itself (or a
 * windowed view of it), never a copy. Satisfies the kernel's Versioned
 * shape structurally — kernel-free on purpose.
 */
export interface ColumnView {
  /** Column name, as registered on the table. */
  readonly name: string;
  /** Borrowed values. For {@link Table.slice} this is an offset/length
   *  view over the original array, not a fresh array. */
  readonly values: readonly unknown[];
  /** Number of rows this column spans (windowed for slices). */
  readonly length: number;
  /** Creation-stamped version; mutation notifications land with the
   *  Arrow adapter (tables are immutable in v0.2). */
  readonly version: number;
  /** Subscribe to column-level changes. Returns an unsubscribe function.
   *  Never fires in v0.2 (immutable tables); wired for the adapter. */
  subscribe(listener: () => void): () => void;
}

/** A columnar table: named borrowed columns over a fixed row count. */
export interface Table {
  /** Creation-stamped version; see {@link ColumnView.version}. */
  readonly version: number;
  /** Number of rows every column spans. */
  readonly rowCount: number;
  /** Column names in registration order. */
  readonly columnNames: readonly string[];
  /** Borrowed column view. Throws on an unknown name. */
  column(name: string): ColumnView;
  /** Zero-copy row window sharing the underlying arrays
   *  (offset/length view). Throws on non-integer or out-of-range bounds. */
  slice(start: number, end?: number): Table;
  /** Subscribe to table-level changes. Returns an unsubscribe function.
   *  Never fires in v0.2 (immutable tables); wired for the adapter. */
  subscribe(listener: () => void): () => void;
}

/** Canonical array index strings ("0", "12" — not "01" or "-1"). */
const INDEX_RE = /^(0|[1-9]\d*)$/;

/**
 * An offset/length view over `base` with zero-copy semantics: `length`
 * and index reads see the window; everything else (prototype methods
 * like map/filter/slice, called through the view) reads through the view
 * too, so it behaves as the window. Returns `base` itself when the window
 * covers everything, keeping identity where possible.
 */
function windowView(
  base: readonly unknown[],
  offset: number,
  length: number,
): readonly unknown[] {
  if (offset === 0 && length === base.length) return base;
  return new Proxy(base as unknown[], {
    get(target, prop, receiver) {
      if (prop === "length") return length;
      if (typeof prop === "string" && INDEX_RE.test(prop)) {
        const index = Number(prop);
        return index < length ? target[index + offset] : undefined;
      }
      return Reflect.get(target, prop, receiver);
    },
    has(target, prop) {
      if (typeof prop === "string" && INDEX_RE.test(prop)) {
        return Number(prop) < length;
      }
      return Reflect.has(target, prop);
    },
  });
}

/** One borrowed column with its current window; the handle is built lazily. */
interface ColumnStore {
  readonly name: string;
  readonly base: readonly unknown[];
  readonly offset: number;
  readonly length: number;
  readonly listeners: Set<() => void>;
  view: ColumnView | null;
}

function rangeError(message: string): RangeError {
  return new RangeError(`ordito: ${message}`);
}

/** Build a Table over pre-resolved column stores. Internal. */
function makeTable(stores: ColumnStore[], rowCount: number): Table {
  const byName = new Map<string, ColumnStore>(stores.map((s) => [s.name, s]));
  const names = stores.map((s) => s.name);
  const listeners = new Set<() => void>();

  const self: Table = {
    version: 0,
    rowCount,
    columnNames: names,
    column(name: string): ColumnView {
      const store = byName.get(name);
      if (store === undefined) {
        throw new Error(
          `ordito: unknown column "${name}" (table has: ${names.join(", ") || "none"})`,
        );
      }
      store.view ??= {
        name: store.name,
        values: windowView(store.base, store.offset, store.length),
        length: store.length,
        version: 0,
        subscribe(listener: () => void): () => void {
          // Immutable in v0.2: never fires; kept for the Arrow adapter.
          store.listeners.add(listener);
          return () => {
            store.listeners.delete(listener);
          };
        },
      };
      return store.view;
    },
    slice(start: number, end?: number): Table {
      const stop = end === undefined ? rowCount : end;
      if (!Number.isInteger(start) || start < 0) {
        throw rangeError(`slice start must be a non-negative integer (got ${start})`);
      }
      if (!Number.isInteger(stop) || stop < 0 || stop > rowCount) {
        throw rangeError(`slice end must be an integer in 0..${rowCount} (got ${stop})`);
      }
      if (start > stop) {
        throw rangeError(`slice start (${start}) must not exceed end (${stop})`);
      }
      if (start === 0 && stop === rowCount) return self;
      return makeTable(
        stores.map((store) => ({
          name: store.name,
          base: store.base,
          offset: store.offset + start,
          length: stop - start,
          listeners: new Set<() => void>(),
          view: null,
        })),
        stop - start,
      );
    },
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  return self;
}

/**
 * Create a columnar table from column arrays.
 *
 * Columns are borrowed, never copied. `rowCount` defaults to the first
 * column's length; every column must then match it exactly — ragged
 * columns throw. A table with no columns requires an explicit `rowCount`.
 */
export function table(
  columns: Record<string, readonly unknown[]>,
  rowCount?: number,
): Table {
  if (columns === null || typeof columns !== "object") {
    throw new TypeError("ordito: table() requires a columns record");
  }
  const names = Object.keys(columns);
  if (rowCount !== undefined && (!Number.isInteger(rowCount) || rowCount < 0)) {
    throw rangeError(`rowCount must be a non-negative integer (got ${rowCount})`);
  }
  if (names.length === 0 && rowCount === undefined) {
    throw new Error("ordito: table() with no columns requires an explicit rowCount");
  }
  const expected = rowCount ?? columns[names[0]!]!.length;
  const stores: ColumnStore[] = names.map((name) => {
    const base = columns[name]!;
    if (!Array.isArray(base)) {
      throw new TypeError(`ordito: column "${name}" must be an array`);
    }
    if (base.length !== expected) {
      throw new Error(
        `ordito: ragged table — column "${name}" has ${base.length} rows, expected ${expected}`,
      );
    }
    return {
      name,
      base,
      offset: 0,
      length: base.length,
      listeners: new Set<() => void>(),
      view: null,
    };
  });
  return makeTable(stores, expected);
}

/**
 * Build a Table over caller-resolved column storage WITHOUT
 * {@link table}'s structural guards: `values` may be any array-like —
 * including typed-array views, which `table()` rejects because they are
 * not `Array`s — and every column must already agree with `rowCount`.
 *
 * Public API for ADAPTER AUTHORS: this is the seam data-source adapters
 * (e.g. `@orditojs/arrow`'s `arrowTable()`) use to hand zero-copy
 * typed-array views straight through to the table. Internal callers must
 * guarantee the storage matches `rowCount`. Typed-array columns surface as
 * the underlying view (index/length reads work; Array methods are absent
 * on typed arrays by design).
 */
export function rawTable(
  columns: readonly { readonly name: string; readonly values: ArrayLike<unknown> }[],
  rowCount: number,
): Table {
  const stores: ColumnStore[] = columns.map((c) => ({
    name: c.name,
    // Zero-copy typed-array views flow through unchanged: array-like but
    // not Array. The narrowing to ColumnStore's `readonly unknown[]` is
    // contained here; callers must not mutate borrowed storage.
    base: c.values as readonly unknown[],
    offset: 0,
    length: rowCount,
    listeners: new Set<() => void>(),
    view: null,
  }));
  return makeTable(stores, rowCount);
}