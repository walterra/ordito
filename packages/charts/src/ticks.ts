/**
 * Nice-number ticks for linear and time axes.
 *
 * Linear ticks land on 1/2/5 x 10^k boundaries; time ticks land on calendar
 * boundaries (second/minute/hour/day/month/year steps) so labels read like a
 * clock or calendar rather than an arbitrary interval.
 */

/** A tick: a value plus the label to print for it. */
export interface Tick {
	value: number;
	label: string;
}

const NICE = [1, 2, 5, 10];

/**
 * The smallest 1/2/5 x 10^k number >= m — the classic "round the axis max up"
 * move so tick labels are round. m <= 0 yields 1 (a zero baseline still needs
 * a visible axis).
 */
export function niceMax(m: number): number {
	if (!(m > 0)) return 1;
	const p = 10 ** Math.floor(Math.log10(m));
	const n = m / p;
	return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p;
}

/**
 * Linear ticks from min to max stepping by a nice interval, inclusive of both
 * ends when they land on one. `count` is the target number of ticks (the step
 * choice keeps the actual count near it).
 */
export function niceTicks(min: number, max: number, count = 5): number[] {
	if (!(max > min)) return [min];
	const rough = (max - min) / Math.max(1, count - 1);
	const p = 10 ** Math.floor(Math.log10(rough));
	const n = rough / p;
	// Extended 1/2/5 ladder: 1 below 1.5, 2 below 3, 5 below 7, else 10.
	const step = (n < 1.5 ? 1 : n < 3 ? 2 : n < 7 ? 5 : 10) * p;
	const ticks: number[] = [];
	const first = Math.ceil(min / step);
	for (let k = first; k * step <= max + step * 1e-9; k += 1) {
		// Multiply, don't accumulate, and normalize float noise (0.30000000000000004 -> 0.3).
		ticks.push(Number((k * step).toPrecision(12)));
	}
	return ticks;
}

/**
 * Sub-day and coarse time steps in milliseconds. Chosen so an axis of a few
 * hours lands on minutes, a day on hours, a week on days.
 */
const MS_STEPS = [
	1_000, 5_000, 15_000, 30_000, // seconds
	60_000, 5 * 60_000, 15 * 60_000, 30 * 60_000, // minutes
	3_600_000, 3 * 3_600_000, 6 * 3_600_000, 12 * 3_600_000, // hours
	86_400_000, 2 * 86_400_000, 7 * 86_400_000, 14 * 86_400_000, // days
];

/** Calendar month steps (a month is not a fixed ms count). */
const MONTH_STEPS = [1, 2, 3, 6, 12];
/** Calendar year steps. */
const YEAR_STEPS = [1, 2, 5, 10, 20, 25, 50, 100];

const MONTHS_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * Time ticks over [minMs, maxMs] (epoch milliseconds). Steps are calendar
 * boundaries: minute/hour/day steps align to the clock in UTC, month/year steps
 * align to the calendar. Spans past ~a month step by months, past ~2 years by
 * years. `count` targets the number of ticks.
 */
export function timeTicks(minMs: number, maxMs: number, count = 5): Tick[] {
	if (!(maxMs > minMs)) return [{ value: minMs, label: timeLabel(minMs, MS_STEPS[0]!) }];
	const span = maxMs - minMs;
	const target = Math.max(1, count - 1);

	// Sub-month: the smallest ms step whose span/count fits.
	for (const step of MS_STEPS) {
		if (span / step <= target) {
			const ticks: Tick[] = [];
			for (let t = Math.ceil(minMs / step) * step; t <= maxMs; t += step) {
				ticks.push({ value: t, label: timeLabel(t, step) });
			}
			return ticks;
		}
	}
	// Months.
	const days = span / 86_400_000;
	if (days <= 366 * 2) {
		const months = days / 30.44;
		for (const m of MONTH_STEPS) {
			if (months / m <= target * 1.05) {
				const start = new Date(minMs);
				start.setUTCDate(1);
				start.setUTCHours(0, 0, 0, 0);
				if (start.getTime() < minMs) start.setUTCMonth(start.getUTCMonth() + 1);
				const ticks: Tick[] = [];
				const cur = new Date(start);
				while (cur.getTime() <= maxMs) {
					ticks.push({ value: cur.getTime(), label: monthLabel(cur) });
					cur.setUTCMonth(cur.getUTCMonth() + m);
				}
				return ticks;
			}
		}
	}
	// Years.
	for (const y of YEAR_STEPS) {
		const years = days / 365.25;
		if (years / y <= target * 1.05) {
			const ticks: Tick[] = [];
			const year = Math.ceil(new Date(minMs).getUTCFullYear() / y) * y;
			for (let yr = year; ; yr += y) {
				const t = Date.UTC(yr, 0, 1);
				if (t > maxMs) break;
				ticks.push({ value: t, label: String(yr) });
			}
			if (ticks.length > 0) return ticks;
		}
	}
	// Very long spans: fall back to yearly boundaries.
	const ticks: Tick[] = [];
	for (let yr = new Date(minMs).getUTCFullYear() + 1; ; yr += 1) {
		const t = Date.UTC(yr, 0, 1);
		if (t > maxMs) break;
		ticks.push({ value: t, label: String(yr) });
	}
	return ticks;
}

/** A tick label sized to the step: HH:MM under a day, "Mon D" for month steps, year otherwise. */
export function timeLabel(ms: number, stepMs: number): string {
	const d = new Date(ms);
	const hh = String(d.getUTCHours()).padStart(2, "0");
	const mm = String(d.getUTCMinutes()).padStart(2, "0");
	if (stepMs < 86_400_000) return `${hh}:${mm}`;
	return `${MONTHS_SHORT[d.getUTCMonth()]!} ${d.getUTCDate()}`;
}

function monthLabel(d: Date): string {
	return `${MONTHS_SHORT[d.getUTCMonth()]!} ${d.getUTCFullYear()}`;
}