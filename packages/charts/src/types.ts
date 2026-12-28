/**
 * The columnar data model charts consume: `columns` describe the table,
 * `rows` are arrays of cells aligned to column order. This is the shape a
 * conversation-UI plugin (and anything else with columnar data) already
 * produces, so charts can be fed without an adapter layer.
 */

/** A cell value: scalar, null (a gap, never a zero), or a multi-value cell. */
export type Cell = number | string | boolean | null | (number | string | boolean)[];

/**
 * A per-column display format. Loose by design — matching the format objects
 * producers already emit: `kind` picks the formatter, the rest tune it.
 */
export interface LooseFormat {
	/** "percent" multiplies by 100 and appends %; "number" is a plain number; anything else prints as-is. */
	kind?: string;
	/** Percent only: `false` prints the raw number before the % sign. Default true. */
	fractional?: boolean;
	/** Maximum fraction digits for percent (default 1) and number (default 2). */
	maximumFractionDigits?: number;
	/** Number only: "compact" uses compact notation (1.2K). */
	notation?: string;
}

/** One column of a chart table. */
export interface Column {
	id: string;
	label: string;
	type?: string;
	/** Producer role hints, e.g. "dimension" / "metric"; used for default column picking. */
	role?: string;
	format?: LooseFormat;
}

/** Columnar chart input: column descriptors plus rows aligned to them. */
export interface ChartData {
	columns: Column[];
	rows: Cell[][];
}