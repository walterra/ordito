/**
 * Crossfilter: connect charts through shared filter state.
 *
 * A crossfilter holds one filter slot per chart dimension. A row passes a
 * dimension when that dimension's filter is null or the row's key for the
 * dimension is selected; filters combine with AND (classic crossfilter
 * intersection semantics).
 *
 * The classic presentation rule lives here too: each chart filters on its
 * OWN dimension, and every OTHER chart reflects the fully filtered set. To
 * draw a chart's own bars honestly (a dimension is never filtered by its own
 * filter), ask for `filteredIndices(excludeDim)` — one single pass over the
 * table. Consumers hold one computed per chart, so a filter change is
 * exactly N single passes (N = number of dimensions).
 *
 * The state is an ordito signal of an immutable record, so charts wired to
 * `filters()` re-render reactively — reads inside effects track the signal —
 * and the record is immutable (set-once).
 */
import { signal } from "@orditojs/core";
import type { Cell, ChartData } from "./types.ts";

/** A dimension's filter value. */
export type FilterValue =
	/** Inclusive numeric range over the dimension key. */
	| { readonly kind: "range"; readonly lo: number; readonly hi: number }
	/** Membership of a set of key values (category toggles, brushed spans). */
	| { readonly kind: "members"; readonly values: readonly unknown[] }
	/** An axis-aligned 2-D box [minA, maxA, minB, maxB] over [a, b] keys. */
	| { readonly kind: "box"; readonly box: readonly [number, number, number, number] };

/** An inclusive numeric range filter. */
export function rangeFilter(lo: number, hi: number): FilterValue {
	return { kind: "range", lo, hi };
}

/** A membership filter over the given key values. */
export function membersFilter(values: readonly unknown[]): FilterValue {
	return { kind: "members", values };
}

/** A 2-D box filter over [a, b] keys: [minA, maxA, minB, maxB]. */
export function boxFilter(box: readonly [number, number, number, number]): FilterValue {
	return { kind: "box", box };
}

/**
 * A chart dimension: the slot its brush writes and the rows it filters on.
 */
export interface DimensionSpec {
	/** The dimension's id — its filter slot. */
	id: string;
	/** The column this dimension filters on (by id). Defaults to the column
	 *  with this dimension's id, else the first column. */
	column?: string;
	/**
	 * Map a row's cell to the dimension key: a bin index, a category id, a
	 * number, or an [a, b] pair for box filters (the row index is passed too,
	 * so pair keys can read sibling columns). Default: the raw cell value.
	 * Rows whose key is null/undefined never pass a filter on this dimension.
	 */
	key?: (value: Cell, rowIndex: number) => unknown;
	/** Custom predicate overriding the default matcher for this dimension. */
	matches?: (key: unknown, filter: FilterValue) => boolean;
}

/** The filter state: one slot per dimension id. */
export type FilterState = Readonly<Record<string, FilterValue | null>>;

export interface Crossfilter {
	/** The dimension ids, in declaration order. */
	readonly ids: readonly string[];
	/** Reactive read of the filter state (an effect here re-runs on changes). */
	filters(): FilterState;
	/** Set (or clear, with null) one dimension's filter. */
	set(id: string, value: FilterValue | null): void;
	/** Toggle one value in a dimension's membership set; empties to null. */
	toggle(id: string, value: unknown): void;
	/** Clear one dimension, or all of them. */
	clear(id?: string): void;
	/**
	 * Row indices passing every filter, in source order. `exclude` skips one
	 * dimension's filter — a chart's own dimension, so its bars draw
	 * unfiltered-by-itself.
	 */
	filteredIndices(exclude?: string): number[];
	/** The rows passing every filter (see {@link filteredIndices}). */
	filteredRows(exclude?: string): Cell[][];
}

/** Default matcher per filter kind. */
function defaultMatches(key: unknown, filter: FilterValue): boolean {
	switch (filter.kind) {
		case "range":
			return typeof key === "number" && key >= filter.lo && key <= filter.hi;
		case "members":
			return filter.values.some((v) => v === key);
		case "box": {
			if (!Array.isArray(key) || key.length !== 2) return false;
			const [a, b] = key as [number, number];
			if (typeof a !== "number" || typeof b !== "number") return false;
			const [minA, maxA, minB, maxB] = filter.box;
			return a >= minA && a <= maxA && b >= minB && b <= maxB;
		}
	}
}

/** "A, B, C" / "A, B, C +2 more" — compact labels for membership selections. */
function summarize(items: readonly string[]): string {
	return items.length <= 3
		? items.join(", ")
		: `${items.slice(0, 3).join(", ")} +${items.length - 3} more`;
}

/**
 * Human-readable label for a filter value (an active-filters chip). Ranges
 * and boxes print their raw extents; memberships summarize. Null prints
 * nothing.
 */
export function describeSelection(value: FilterValue | null): string | null {
	if (value === null) return null;
	switch (value.kind) {
		case "range":
		case "box":
			return value.kind === "range"
				? `${value.lo}–${value.hi}`
				: `${value.box[0]}–${value.box[1]}, ${value.box[2]}–${value.box[3]}`;
		default:
			return summarize(value.values.map(String));
	}
}

export function createCrossfilter(data: ChartData, dimensions: readonly DimensionSpec[]): Crossfilter {
	const ids = dimensions.map((d) => d.id);
	const colIndex = new Map(data.columns.map((c, i) => [c.id, i] as const));
	// Keys are computed once per row per dimension: the key function is the
	// caller's, and re-running it per filter change would be wasted work.
	const keys = dimensions.map((d) => {
		return data.rows.map((r, i) => {
			// Column: explicit id, else the column sharing the dimension's id,
			// else the first.
			const ci =
				d.column !== undefined
					? (colIndex.get(d.column) ?? 0)
					: (colIndex.get(d.id) ?? 0);
			const raw = r[ci];
			return d.key === undefined ? (raw ?? null) : d.key(raw ?? null, i);
		});
	});

	const state = signal<FilterState>(Object.freeze({}) as FilterState);
	// Tracked read: consumers inside effects/computeds re-run when a filter
	// lands (charts ride the same signal). Plain reads outside reactive
	// contexts are unaffected.
	const readState = (): FilterState => {
		const s = state();
		return s;
	};
	const write = (id: string, value: FilterValue | null): void => {
		state.set({ ...readState(), [id]: value });
	};

	const filteredIndices = (exclude?: string): number[] => {
		const s = readState();
		const active: { dim: number; matches: (key: unknown) => boolean }[] = [];
		for (let di = 0; di < dimensions.length; di += 1) {
			const d = dimensions[di]!;
			if (d.id === exclude) continue;
			const f = s[d.id];
			if (f === null || f === undefined) continue;
			const matches = d.matches ?? ((key: unknown): boolean => defaultMatches(key, f));
			active.push({ dim: di, matches: (key) => key !== null && key !== undefined && matches(key, f) });
		}
		const out: number[] = [];
		for (let i = 0; i < data.rows.length; i += 1) {
			if (active.every(({ dim, matches }) => matches(keys[dim]![i]))) out.push(i);
		}
		return out;
	};

	return {
		ids,
		filters: (): FilterState => state() as FilterState,
		set: write,
		toggle(id, value) {
			const current = readState()[id];
			const values = current !== null && current !== undefined && current.kind === "members" ? current.values : [];
			const idx = values.findIndex((v) => v === value);
			const next = idx >= 0 ? values.filter((_, i) => i !== idx) : [...values, value];
			write(id, next.length === 0 ? null : membersFilter(next));
		},
		clear(id) {
			if (id !== undefined) {
				write(id, null);
				return;
			}
			const cleared: Record<string, null> = {};
			for (const dim of ids) cleared[dim] = null;
			state.set(cleared);
		},
		filteredIndices,
		filteredRows(exclude) {
			return filteredIndices(exclude).map((i) => [...data.rows[i]!] as Cell[]);
		},
	};
}