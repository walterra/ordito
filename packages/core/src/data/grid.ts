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
 *
 * Grouping (#100): `groupBy: { column, aggregate? }` turns
 * {@link Grid.windowed} items into a discriminated union —
 * {@link GridGroupItem} headers and {@link GridRowItem} rows
 * ({@link GridWindowedItem}). Group ORDER follows the (filtered, sorted)
 * set: a group first appears at its first member's position, and its
 * members are that group's sorted rows. A group's key is
 * `String(groupColumnValue)` (the same derivation decides membership,
 * so keys are unique per group by construction) — stable across sort
 * changes. `aggregate(rows)` computes the header label from the group's
 * rows; without it the label is the group's raw column value. Group
 * headers participate in `count()`/`slice()`, so virtualization windows
 * them exactly like rows. Collapse: `toggleGroup(key)` collapses a group
 * to its header alone (`collapsedGroups` tracks the collapsed keys).
 * Without `groupBy`, `windowed` items are exactly the plain {@link GridRow}s
 * of the ungrouped grid — grouping is purely additive.
 */
import { computed, signal, untrack, type Computed, type Signal } from "../kernel/signal.ts";
import { query, type Query } from "./query.ts";
import { rawTable, type Table } from "./table.ts";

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

/**
 * Grouping configuration: group rows by a column, optionally deriving a
 * header label per group. `column` must name a column def of the grid
 * (the group column always stays in the grouped windowed projection,
 * even if hidden). Group membership and keys are decided by
 * `String(row[column])` — values that stringify identically share a
 * group. Without `aggregate`, a group's label is its raw column value
 * (of its first member); with it, `aggregate(groupRows)` computes the
 * label from the group's (sorted) rows.
 */
export interface GridGroupBy {
  /** Column id to group by — must be a column def of the grid. */
  readonly column: string;
  /** Computes the header label from a group's sorted member rows. */
  readonly aggregate?: (rows: readonly GridRow[]) => unknown;
}

/** Options for {@link createGrid}. */
export interface GridOptions {
  /** `"multi"` (default) keeps every toggled row selected; `"single"`
   *  keeps at most one selection at a time. */
  readonly selection?: "single" | "multi";
  /** Name of the hidden row-id column appended to the source (default
   * `"$rowId"`). Must not collide with a source column name. */
  readonly idColumn?: string;
  /** Group rows by a column (#100). When present, {@link Grid.windowed}
   *  emits {@link GridWindowedItem}s (group headers + rows); when absent
   *  its items are exactly the plain {@link GridRow}s. */
  readonly groupBy?: GridGroupBy;
}

/**
 * A lazy, windowed item source: `count()` + `slice(start, end)` — exactly
 * the structural shape `virtualKeyed()`'s `WindowedSource` accepts (see
 * `src/dom/virtual.ts`), reproduced here so this module stays DOM-free.
 * `TItem` defaults to {@link GridRow} (an ungrouped grid); a grouped grid's
 * windowed source carries {@link GridWindowedItem}s.
 */
export interface GridWindowed<TItem = GridRow> {
  /** For an ungrouped grid: the FILTERED row count. For a grouped grid:
   *  rows + group headers (minus the rows of collapsed groups). */
  count(): number;
  /** The items in `[start, end)` of the filtered (and sorted, when one is
   *  active) set. Without a sort this is lazy: only the window is
   *  materialized. */
  slice(start: number, end: number): readonly TItem[];
}

/**
 * A grouped windowed item: the header of one group. `key` is the group's
 * stable identity (`String` of the group column value); `label` is
 * `aggregate(rows)` or the group's raw column value; `rowIds` are the
 * source row ids of the group's (sorted) members.
 */
export interface GridGroupItem {
  readonly kind: "group";
  readonly key: string;
  readonly label: unknown;
  readonly rowIds: readonly number[];
}

/**
 * A grouped windowed item: one row of a group. `row` is the ordinary
 * projected row (visible columns + the row-id column), exactly as the
 * ungrouped windowed source emits.
 */
export interface GridRowItem {
  readonly kind: "row";
  readonly row: GridRow;
}

/** A windowed item of a grouped grid: a {@link GridGroupItem} or a {@link GridRowItem}. */
export type GridWindowedItem = GridGroupItem | GridRowItem;

/**
 * The headless grid returned by {@link createGrid}. `TItem` is the
 * windowed item type: {@link GridRow} (default) for an ungrouped grid,
 * {@link GridWindowedItem} when created with `options.groupBy`.
 */
export interface Grid<TItem = GridRow> {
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
  readonly windowed: GridWindowed<TItem>;
  /** Collapsed group keys (#100): a collapsed group emits only its
   *  header in {@link Grid.windowed}. Empty (and unused) on an ungrouped
   *  grid. */
  readonly collapsedGroups: Signal<ReadonlySet<string>>;
  /** Cycle the sort of a sortable column: none -> asc -> desc -> none.
   *  Throws on an unknown or non-sortable column id. */
  toggleSort(columnId: string): void;
  /** Collapse or expand a group in {@link Grid.windowed} (#100). Throws
   *  when the grid was created without `groupBy`. */
  toggleGroup(groupKey: string): void;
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
 * With `options.groupBy`, {@link Grid.windowed} emits grouped
 * {@link GridWindowedItem}s (headers + rows); `rows` (pagination) is
 * unaffected by grouping. Without it, every output is exactly the
 * ungrouped shape.
 *
 * Throws on a non-Table source, empty or malformed column defs, a def id
 * that is not a source column, a duplicate def id, a non-function
 * accessor, an unknown `selection` mode, an `idColumn` that collides
 * with a source column name, or a `groupBy` whose column is not a column
 * def or whose aggregate is not a function.
 */
export function createGrid(
  source: Table,
  columnDefs: readonly GridColumnDef[],
  options: GridOptions & { readonly groupBy: GridGroupBy },
): Grid<GridWindowedItem>;
export function createGrid(
  source: Table,
  columnDefs: readonly GridColumnDef[],
  options?: GridOptions,
): Grid<GridRow>;
export function createGrid(
  source: Table,
  columnDefs: readonly GridColumnDef[],
  options?: GridOptions,
): Grid<GridRow> | Grid<GridWindowedItem> {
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

  // Validate the grouping config once. The group column must be a column
  // def: it is read from the grouped projection (which is built from the
  // defs), and it always stays in that projection even if hidden.
  interface ResolvedGroupBy {
    readonly column: string;
    readonly aggregate: ((rows: readonly GridRow[]) => unknown) | undefined;
  }
  let grouping: ResolvedGroupBy | null = null;
  const groupBy = options?.groupBy;
  if (groupBy !== undefined) {
    if (groupBy === null || typeof groupBy !== "object" || typeof groupBy.column !== "string" || groupBy.column.length === 0) {
      throw new TypeError(
        "ordito: groupBy must be an object with a non-empty string column",
      );
    }
    if (!byId.has(groupBy.column)) {
      throw new Error(
        `ordito: groupBy.column "${groupBy.column}" is not a column def ` +
          `(grid has: ${defs.map((d) => d.id).join(", ") || "none"})`,
      );
    }
    if (groupBy.aggregate !== undefined && typeof groupBy.aggregate !== "function") {
      throw new TypeError("ordito: groupBy.aggregate must be a function");
    }
    grouping = { column: groupBy.column, aggregate: groupBy.aggregate };
  }

  // The source, plus a hidden row-id column: each row's index in the
  // SOURCE table. Table columns are borrowed (only the id array is new),
  // and source indices are stable — the tables are immutable in v0.2.
  // IPC numeric columns are typed views, not arrays accepted by table().
  const borrowed: { name: string; values: ArrayLike<unknown> }[] = [];
  for (const name of source.columnNames) {
    const values = source.column(name).values;
    if (values.length !== source.rowCount) {
      throw new Error(
        `ordito: ragged table — column "${name}" has ${values.length} rows, expected ${source.rowCount}`,
      );
    }
    borrowed.push({ name, values });
  }
  const rowIds = new Array<number>(source.rowCount);
  for (let i = 0; i < source.rowCount; i += 1) rowIds[i] = i;
  borrowed.push({ name: idColumn, values: rowIds });
  const derived = rawTable(borrowed, source.rowCount);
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
  const collapsedGroups = signal<ReadonlySet<string>>(new Set());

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
   *  plus the row-id column (which always stays, so selection stays usable).
   *  The group column (when grouping) always stays too, so group keys can
   *  be derived even from a hidden group column. */
  function displayPlan(): Query<GridRow> {
    let plan = filteredPlan();
    const sort = sortState();
    if (sort !== null) {
      plan = plan.orderBy(sort.column, sort.direction);
    }
    const visible: string[] = [];
    for (const def of defs) {
      const keep =
        columnVisibility[def.id]!() ||
        (grouping !== null && def.id === grouping.column);
      if (keep) visible.push(def.id);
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

  /** The grouped windowed source: a header + member-rows sequence cached
   *  in a computed, so count() and slice() within one render share one
   *  materialization. Grouping needs the whole (filtered, sorted) set by
   *  nature — group boundaries span it, like a sort. */
  function buildGroupedWindowed(
    config: ResolvedGroupBy,
  ): GridWindowed<GridWindowedItem> {
    const { aggregate, column } = config;
    const grouped = computed<readonly GridWindowedItem[]>(() => {
      const all = tableToRows(displayPlan().window(0));
      interface Bucket {
        readonly key: string;
        readonly firstValue: unknown;
        members: GridRow[];
        rowIds: number[];
      }
      const buckets = new Map<string, Bucket>();
      for (const row of all) {
        const value = row[column];
        // One derivation for membership AND the header key: values that
        // stringify identically share a group, so keys are unique per
        // group by construction — and stable across sort changes.
        const key = String(value);
        const existing = buckets.get(key);
        if (existing === undefined) {
          buckets.set(key, {
            key,
            firstValue: value,
            members: [row],
            rowIds: [row[idColumn] as number],
          });
        } else {
          existing.members.push(row);
          existing.rowIds.push(row[idColumn] as number);
        }
      }
      // A tracked read: collapsing/expanding re-runs the sequence.
      const collapsed = collapsedGroups();
      const out: GridWindowedItem[] = [];
      for (const bucket of buckets.values()) {
        out.push({
          kind: "group",
          key: bucket.key,
          label: aggregate !== undefined ? aggregate(bucket.members) : bucket.firstValue,
          rowIds: bucket.rowIds,
        });
        if (collapsed.has(bucket.key)) continue;
        for (const row of bucket.members) {
          out.push({ kind: "row", row });
        }
      }
      return out;
    });
    return {
      count(): number {
        return grouped().length;
      },
      slice(start: number, end: number): readonly GridWindowedItem[] {
        if (end <= start) return [];
        const all = grouped();
        const from = Math.max(0, start);
        const to = Math.min(all.length, end);
        return to <= from ? [] : all.slice(from, to);
      },
    };
  }

  /** The ungrouped windowed source: exactly the rows, as before #100. */
  const plainWindowed: GridWindowed<GridRow> = {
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

  function toggleGroup(groupKey: string): void {
    if (grouping === null) {
      throw new Error(
        "ordito: toggleGroup() is only available on a grid created with groupBy",
      );
    }
    collapsedGroups.update((prev) => {
      const next = new Set(prev);
      if (next.has(groupKey)) {
        next.delete(groupKey);
      } else {
        next.add(groupKey);
      }
      return next;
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

  // Every grid member but the windowed source (shared by both shapes).
  const shared = {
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
    collapsedGroups,
    toggleSort,
    toggleGroup,
    toggleRow,
    selectAll,
    clearSelection,
    isSelected,
  };

  // The windowed source is the one member whose type depends on grouping:
  // a grouped grid emits GridWindowedItem unions, an ungrouped one exactly
  // the plain GridRows (the back-compat contract). The public overloads
  // type each case; returning per-branch keeps both assignments exact.
  if (grouping !== null) {
    return { ...shared, windowed: buildGroupedWindowed(grouping) };
  }
  return { ...shared, windowed: plainWindowed };
}