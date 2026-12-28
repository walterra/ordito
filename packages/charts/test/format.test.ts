import { test } from "node:test";
import assert from "node:assert/strict";
import { formatNumber, formatPercent, formatDate, formatValue } from "../src/format.ts";

test("formatNumber groups and rounds", () => {
	assert.equal(formatNumber(1234.567), "1,234.57");
	assert.equal(formatNumber(1234.567, { maximumFractionDigits: 0 }), "1,235");
	assert.equal(formatNumber(42, { notation: "compact" }), "42");
	assert.equal(formatNumber(12_400, { notation: "compact" }), "12.4K");
});

test("formatPercent treats values as fractions by default", () => {
	// toLocaleString trims trailing zeros: 0.42 -> "42%", 0.4256 -> "42.6%".
	assert.equal(formatPercent(0.42), "42%");
	assert.equal(formatPercent(0.4256), "42.6%");
	assert.equal(formatPercent(0.4256, { maximumFractionDigits: 0 }), "43%");
	assert.equal(formatPercent(42, { fractional: false }), "42%");
});

test("formatValue dispatches on kind and prints gaps as (null)", () => {
	assert.equal(formatValue(null), "(null)");
	assert.equal(formatValue(0.25, { kind: "percent" }), "25%");
	assert.equal(formatValue(12345, { kind: "number", notation: "compact" }), "12.35K");
	assert.equal(formatValue(12345, { kind: "number", notation: "compact", maximumFractionDigits: 1 }), "12.3K");
	assert.equal(formatValue("abc"), "abc");
	assert.equal(formatValue(true), "true");
	assert.equal(formatValue([1, 2], { kind: "number" }), "1, 2");
});

test("formatDate renders dates with optional time", () => {
	assert.equal(formatDate(Date.UTC(2026, 0, 2)), "Jan 2, 2026");
	assert.match(formatDate(Date.UTC(2026, 0, 2, 14, 30), { time: true }), /^Jan 2, 2026/);
	assert.equal(formatDate(new Date(Date.UTC(2026, 0, 2))), "Jan 2, 2026");
});