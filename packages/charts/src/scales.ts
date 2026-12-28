/**
 * Scales: domain -> range mapping. Pure functions over numbers; a scale is a
 * callable with `invert` and its endpoints, so it reads naturally at the call
 * site (`px = x(v)`) and can invert for interaction layers later.
 */

/** A scale: maps a domain value to a range value (typically px), and back. */
export interface Scale {
	(value: number): number;
	invert(rangeValue: number): number;
	readonly domain: readonly [number, number];
	readonly range: readonly [number, number];
}

function buildScale(domain: readonly [number, number], range: readonly [number, number]): Scale {
	const [d0, d1] = domain;
	const [r0, r1] = range;
	const span = d1 - d0 || 1;
	const toRange = (v: number): number => r0 + ((v - d0) / span) * (r1 - r0);
	const scale = ((value: number): number => toRange(value)) as Scale;
	Object.defineProperties(scale, {
		invert: { value: (px: number): number => d0 + ((px - r0) / ((r1 - r0) || 1)) * span },
		domain: { value: domain },
		range: { value: range },
	});
	return scale;
}

/** A linear scale over numbers. */
export function linearScale(domain: readonly [number, number], range: readonly [number, number]): Scale {
	return buildScale(domain, range);
}

/** A time scale: domain endpoints as `Date` or epoch milliseconds, mapped like a linear scale over time. */
export function timeScale(domain: readonly [Date | number, Date | number], range: readonly [number, number]): Scale {
	const toMs = (v: Date | number): number => (v instanceof Date ? v.getTime() : v);
	return buildScale([toMs(domain[0]), toMs(domain[1])], range);
}