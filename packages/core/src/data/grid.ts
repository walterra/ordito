/**
 * ordito data — the headless UI-grid adapter over {@link query}.
 *
 * A grid is NOT a renderer: this module is DOM-free by construction, so it
 * composes with any template layer (or none). It assembles the ordinary UI
 * conveniences a table view needs — sort state, per-column filters, row
 * selection, pagination, column visibility — out of the pieces ordito
 * already has: {@link table} (columnar, borrowed), `query()` (lazy plans),
 * and kernel signals/computeds. There is no opaque internal state: every
 * piece is a plain {@link Signal} the caller owns and can wire to input
 * elements, and the grid's output `rows` is a plain {@link Computed}.
 *
 * Pipeline (all state read reactively, once per recompute):
 *
 * ```text
 * source table (+ hidden row-id column)
 *   -> .where(...)      per-column filter signals (filterable columns)
 *   -> .orderBy(...)    sortState signal (null = source order)
 *   -> .select(...)     visible columns + the row-id column
 *   -> .window(start, end)   page x pageSize, clamped to the last page
 * ```
 *
 * Selection semantics — ROW IDS ARE SOURCE ROW INDICES. The hidden
 * `idColumn` (default `"$rowId"`, configurable) holds each row's index in
 * the SOURCE table. Ordito tables are immutable (v0.2), so those indices
 * never shift: selection is stable across sorting AND filtering, and the
 * `selected` set is never pruned when a filter hides rows (ids of hidden
 * rows stay selected; they reappear when the filter is relaxed).
 * {@link Grid.selectAll} selects exactly the currently FILTERED set
 * (multi-selection mode only).
 *
 * Pagination: `page` (0-based) and `pageSize` feed a window over the
 * plan, so `rows` only ever materializes one page. For the virtualization
 * seam (#34), {@link Grid.windowed} is a structural `WindowedSource`
 * (`count()` + `slice(start, end)`) that `virtualKeyed()` accepts
 * directly: without a sort, the underlying plan short-circuits and only
 * the visible slice is materialized; with a sort, the sorted set is
 * materialized once and sliced (inherent to sorting).
 */
import { computed, signal, untrack, type Computed, type Signal } from "../kernel/signal.ts";
import { query, type Query } from "./query.ts";
import { table, type Table } from "./table.ts";

/** A materialized row: field name -> value. */
export type GridRow = Record<string, unknown>;

/** Sort direction of a {@link SortState}. */
export type SortDirection = "asc" | "desc";

/** The current sort: one column with a direction, or `null` for source order. */
export interface SortState {
  /** Column id (a source column name). */
  readonly column: string;
  /** Sort direction. */
  readonly direction: SortDirection;
}

/**
 * A column filter: receives the cell value and keeps the row when it
 * returns `true`. The filter lives in a signal, so any predicate is a
 * plain signal write (`filters.done!.set((value) => value === true)`);
 * `null` means "no filter" on that column.
 */
export type GridFilter = (value: unknown) => boolean;

/**
 * One column of the grid. `id` must name a column of the source table.
 * `accessor` is a presentation helper for the template layer (defaults
 * conceptually to `row => row[id]`); sorting and filtering always read
 * the raw column value. `sortable` and `filterable` default to `true`.
 */
export interface GridColumnDef {
  /** Column id — must be a column name of the source table. */
  readonly id: string;
  /** Optional cell reader for the template layer. */
  readonly accessor?: (row: GridRow) => unknown;
  /** Whether this column may be sorted. Default `true`. */
  readonly sortable?: boolean;
  /** Whether this column gets a filter signal. Default `true`. */
  readonly filterable?: boolean;
}

/** Options for {@link createGrid}. */
export interface GridOptions {
  /** `"multi"` (default) keeps every toggled row selected; `"single"`
   *  keeps at most one selection at a time. */
  readonly selection?: "single" | "multi";
  /** Name of the hidden row-id column appended to the source (default
   * `"$rowId"`). Must not collide with a source column name. */
  readonly idColumn?: string;
}

/**
 * A lazy, windowed item source: `count()` + `slice(start, end)` — exactly
 * the structural shape `virtualKeyed()`'s `WindowedSource` accepts (see
 * `src/dom/virtual.ts`), reproduced here so this module stays DOM-free.
 */
export interface GridWindowed {
  /** Total rows across all pages (the FILTERED count). */
  count(): number;
  /** The rows in `[start, end)` of the filtered (and sorted, when one is
   *  active) set. Without a sort this is lazy: only the window is
   *  materialized. */
  slice(start: number, end: number): readonly GridRow[];
}

/** The headless grid returned by {@link createGrid}. */
export interface Grid {
  /** The resolved column defs (normalized flags, original accessors). */
  readonly columns: readonly GridColumnDef[];
  /** The current page's rows: plain objects, each carrying the
   *  row-id column. Pull-based; recomputes on any state change. */
  readonly rows: Computed<readonly GridRow[]>;
  /** Sort state; `null` = source order. Also writable directly, but
   *  {@link Grid.toggleSort} is the validated cycle (asc -> desc -> none). */
  readonly sortState: Signal<SortState | null>;
  /** Per-column filter signals (filterable columns only); `null` = off. */
  readonly filters: Readonly<Record<string, Signal<GridFilter | null>>>;
  /** Per-column visibility signals; `true` = shown. Hidden columns are
   *  dropped from `rows` (the row-id column always stays). */
  readonly columnVisibility: Readonly<Record<string, Signal<boolean>>>;
  /** 0-based page index; out-of-range pages clamp to the last page. */
  readonly page: Signal<number>;
  /** Rows per page (normalized to a positive integer on read). */
  readonly pageSize: Signal<number>;
  /** Number of pages (>= 1, even for an empty filtered set). */
  readonly pageCount: Computed<number>;
  /** Row count of the FILTERED set (before pagination). */
  readonly filteredCount: Computed<number>;
  /** Selected row ids (source row indices), as a readonly set signal. */
  readonly selected: Signal<ReadonlySet<number>>;
  /** Lazy windowed source for `virtualKeyed()` (see {@link GridWindowed}). */
  readonly windowed: GridWindowed;
  /** Cycle the sort of a sortable column: none -> asc -> desc -> none.
   *  Throws on an unknown or non-sortable column id. */
  toggleSort(columnId: string): void;
  /** Toggle one row id in the selection. In `"single"` mode the
   *  selection is replaced (or cleared when re-toggling the selected row). */
  toggleRow(rowId: number): void;
  /** Select exactly the FILTERED set. Throws in `"single"` mode. */
  selectAll(): void;
  /** Empty the selection. */
  clearSelection(): void;
  /** Whether a row id is selected (untracked peek — safe in templates). */
  isSelected(rowId: number): boolean;
}

/** Default name of the hidden row-id column. */
export const DEFAULT_ROW_ID_COLUMN = "$rowId";

/** Default rows per page. */
const DEFAULT_PAGE_SIZE = 50;

/** A column def with its default flags resolved. Internal. */
interface ResolvedDef {
  readonly id: string;
  readonly accessor: ((row: GridRow) => unknown) | undefined;
  readonly sortable: boolean;
  readonly filterable: boolean;
}

/** Convert a materialized Table window to plain row objects. */
function tableToRows(t: Table): GridRow[] {
  const columns = t.columnNames.map((name) => t.column(name));
  const out: GridRow[] = [];
  for (let i = 0; i < t.rowCount; i += 1) {
    const row: GridRow = {};
    for (const column of columns) row[column.name] = column.values[i];
    out.push(row);
  }
  return out;
}

/**
 * Create a headless grid over `source`: sort/filter/selection/pagination/
 * visibility state as ordinary signals, `rows` as an ordinary computed,
 * composed from {@link table}, `query()` and kernel signals. See the
 * module docs for the pipeline and the selection semantics.
 *
 * Throws on a non-Table source, empty or malformed column defs, a def id
 * that is not a source column, a duplicate def id, a non-function
 * accessor, an unknown `selection` mode, or an `idColumn` that collides
 * with a source column name.
 */
export function createGrid(
  source: Table,
  columnDefs: readonly GridColumnDef[],
  options?: GridOptions,
): Grid {
  if (source === null || typeof source !== "object") {
    throw new TypeError("ordito: createGrid() requires a Table");
  }
  if (!Array.isArray(columnDefs) || columnDefs.length === 0) {
    throw new TypeError("ordito: createGrid() requires at least one column def");
  }
  const mode = options?.selection ?? "multi";
  if (mode !== "single" && mode !== "multi") {
    throw new Error(
      `ordito: selection mode must be "single" or "multi" (got ${String(mode)})`,
    );
  }
  const idColumn = options?.idColumn ?? DEFAULT_ROW_ID_COLUMN;
  if (source.columnNames.includes(idColumn)) {
    throw new Error(
      `ordito: idColumn "${idColumn}" collides with a source column name`,
    );
  }

  // Resolve and validate the defs once; the grid shape is fixed at build.
  const defs: ResolvedDef[] = [];
  const byId = new Map<string, ResolvedDef>();
  for (const def of columnDefs) {
    if (def === null || typeof def !== "object" || typeof def.id !== "string" || def.id.length === 0) {
      throw new TypeError("ordito: column defs must be objects with a non-empty string id");
    }
    if (byId.has(def.id)) {
      throw new Error(`ordito: duplicate column def "${def.id}"`);
    }
    if (!source.columnNames.includes(def.id)) {
      throw new Error(
        `ordito: column def "${def.id}" is not a column of the source table ` +
          `(table has: ${source.columnNames.join(", ") || "none"})`,
      );
    }
    if (def.accessor !== undefined && typeof def.accessor !== "function") {
      throw new TypeError(`ordito: accessor of column "${def.id}" must be a function`);
    }
    const resolved: ResolvedDef = {
      id: def.id,
      accessor: def.accessor,
      sortable: def.sortable ?? true,
      filterable: def.filterable ?? true,
    };
    defs.push(resolved);
    byId.set(def.id, resolved);
  }
  const columns: GridColumnDef[] = defs.map((def) => ({
    id: def.id,
    sortable: def.sortable,
    filterable: def.filterable,
    ...(def.accessor !== undefined ? { accessor: def.accessor } : {}),
  }));

  // The source, plus a hidden row-id column: each row's index in the
  // SOURCE table. Table columns are borrowed (only the id array is new),
  // and source indices are stable — the tables are immutable in v0.2.
  const borrowed: Record<string, readonly unknown[]> = {};
  for (const name of source.columnNames) {
    borrowed[name] = source.column(name).values;
  }
  const rowIds = new Array<number>(source.rowCount);
  for (let i = 0; i < source.rowCount; i += 1) rowIds[i] = i;
  borrowed[idColumn] = rowIds;
  const derived = table(borrowed);
  const basePlan = query<GridRow>(derived);

  // All UI state as ordinary signals — no opaque internals.
  const sortState = signal<SortState | null>(null);
  const filters: Record<string, Signal<GridFilter | null>> = {};
  const columnVisibility: Record<string, Signal<boolean>> = {};
  for (const def of defs) {
    if (def.filterable) filters[def.id] = signal<GridFilter | null>(null);
    columnVisibility[def.id] = signal<boolean>(true);
  }
  const page = signal<number>(0);
  const pageSize = signal<number>(DEFAULT_PAGE_SIZE);
  const selected = signal<ReadonlySet<number>>(new Set());

  /** Effective page size: positive integer (bad writes are normalized). */
  const size = (): number => Math.max(1, Math.floor(pageSize()));

  // Plan builders. Every state read inside them is a tracked signal read,
  // so each computed below depends on exactly the state it uses.

  /** The filtered plan (filter signals only — no sort, no projection). */
  function filteredPlan(): Query<GridRow> {
    let plan = basePlan;
    for (const def of defs) {
      if (!def.filterable) continue;
      const filter = filters[def.id]!();
      if (filter === null) continue;
      const column = def.id;
      plan = plan.where((row) => filter(row[column]));
    }
    return plan;
  }

  /** The display plan: filtered, sorted, projected to visible columns
   *  plus the row-id column (which always stays, so selection stays usable). */
  function displayPlan(): Query<GridRow> {
    let plan = filteredPlan();
    const sort = sortState();
    if (sort !== null) {
      plan = plan.orderBy(sort.column, sort.direction);
    }
    const visible: string[] = [];
    for (const def of defs) {
      if (columnVisibility[def.id]!()) visible.push(def.id);
    }
    return plan.select(...visible, idColumn);
  }

  // Derivations. Note what each depends on: filteredTable/filteredCount
  // do NOT read sortState, so a sort flip re-runs only `rows` (and
  // anything reading `rows`).
  const filteredTable = computed(() => filteredPlan().run());
  const filteredCount = computed(() => filteredTable().rowCount);
  const pageCount = computed(() => Math.max(1, Math.ceil(filteredCount() / size())));

  const rows = computed<readonly GridRow[]>(() => {
    const count = filteredCount();
    const pageSizeValue = size();
    const pages = Math.max(1, Math.ceil(count / pageSizeValue));
    // Clamp into the valid page range: bad or stale page writes can never
    // produce an invalid window; an out-of-range page shows the last page.
    const current = Math.min(Math.max(0, Math.floor(page())), pages - 1);
    const start = current * pageSizeValue;
    const end = Math.min(start + pageSizeValue, count);
    if (start >= end) return [];
    return tableToRows(displayPlan().window(start, end));
  });

  const windowed: GridWindowed = {
    count(): number {
      return filteredCount();
    },
    slice(start: number, end: number): readonly GridRow[] {
      if (end <= start) return [];
      return tableToRows(displayPlan().window(start, end));
    },
  };

  // Actions.
  function toggleSort(columnId: string): void {
    const def = byId.get(columnId);
    if (def === undefined) {
      throw new Error(
        `ordito: toggleSort("${columnId}") — unknown column ` +
          `(grid has: ${defs.map((d) => d.id).join(", ") || "none"})`,
      );
    }
    if (!def.sortable) {
      throw new Error(`ordito: toggleSort("${columnId}") — column "${columnId}" is not sortable`);
    }
    sortState.update((prev) => {
      if (prev === null || prev.column !== columnId) {
        return { column: columnId, direction: "asc" };
      }
      return prev.direction === "asc"
        ? { column: columnId, direction: "desc" }
        : null;
    });
  }

  function toggleRow(rowId: number): void {
    selected.update((prev) => {
      const next = new Set(prev);
      if (mode === "single") {
        if (next.has(rowId)) {
          next.delete(rowId);
        } else {
          next.clear();
          next.add(rowId);
        }
      } else if (next.has(rowId)) {
        next.delete(rowId);
      } else {
        next.add(rowId);
      }
      return next;
    });
  }

  function selectAll(): void {
    if (mode === "single") {
      throw new Error(
        "ordito: selectAll() is only available in multi-selection mode",
      );
    }
    const ids = new Set<number>();
    // Untracked: an action, never a dependency (safe to call from effects).
    untrack(() => {
      const materialized = filteredTable();
      if (materialized.rowCount > 0) {
        const values = materialized.column(idColumn).values;
        for (let i = 0; i < values.length; i += 1) {
          ids.add(values[i] as number);
        }
      }
    });
    selected.set(ids);
  }

  function clearSelection(): void {
    selected.set(new Set());
  }

  function isSelected(rowId: number): boolean {
    return selected.peek().has(rowId);
  }

  return {
    columns,
    rows,
    sortState,
    filters,
    columnVisibility,
    page,
    pageSize,
    pageCount,
    filteredCount,
    selected,
    windowed,
    toggleSort,
    toggleRow,
    selectAll,
    clearSelection,
    isSelected,
  };
}