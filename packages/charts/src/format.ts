/**
 * Value formatters matching the format objects columnar producers already
 * emit (`LooseFormat`): percent, number with optional compact notation, and
 * date/time. Locale is fixed (en-US) so charts never reflow between host
 * locales; a host that needs otherwise can pass a `labelText`-style slot.
 */
import type { Cell, LooseFormat } from "./types.ts";

const LOCALE = "en-US";

/** A plain number, grouped, with optional compact notation (1.2K). */
export function formatNumber(
	v: number,
	format?: { maximumFractionDigits?: number | undefined; notation?: string | undefined },
): string {
	return v.toLocaleString(LOCALE, {
		maximumFractionDigits: format?.maximumFractionDigits ?? 2,
		notation: format?.notation as undefined | Intl.NumberFormatOptions["notation"],
	});
}

/**
 * A percent. `fractional !== false` treats the value as a fraction (0.42 ->
 * "42.0%"); `fractional: false` prints the number before the sign as-is.
 */
export function formatPercent(v: number, format?: LooseFormat): string {
	const frac = format?.fractional !== false;
	const n = frac ? v * 100 : v;
	return `${n.toLocaleString(LOCALE, { maximumFractionDigits: format?.maximumFractionDigits ?? 1 })}%`;
}

/** A date (and optionally time) from epoch ms or Date. */
export function formatDate(v: Date | number, opts: { time?: boolean } = {}): string {
	const d = v instanceof Date ? v : new Date(v);
	return opts.time
		? d.toLocaleString(LOCALE, { dateStyle: "medium", timeStyle: "short" })
		: d.toLocaleDateString(LOCALE, { dateStyle: "medium" });
}

/**
 * Format any cell with a loose format: null prints "(null)" (a gap is not a
 * zero), percent/number dispatch on `kind`, everything else prints as-is.
 */
export function formatValue(v: Cell, format?: LooseFormat): string {
	if (v === null || v === undefined) return "(null)";
	if (Array.isArray(v)) return v.map((x) => formatValue(x, format)).join(", ");
	switch (format?.kind) {
		case "percent":
			return typeof v === "number" ? formatPercent(v, format) : String(v);
		case "number":
			return typeof v === "number"
				? formatNumber(v, { maximumFractionDigits: format.maximumFractionDigits, notation: format.notation })
				: String(v);
		default:
			return String(v);
	}
}