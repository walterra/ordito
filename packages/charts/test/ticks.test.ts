import { test } from "node:test";
import assert from "node:assert/strict";
import { niceMax, niceTicks, timeTicks, timeLabel } from "../src/ticks.ts";

test("niceMax rounds up to 1/2/5 x 10^k", () => {
	assert.equal(niceMax(0), 1);
	assert.equal(niceMax(-3), 1);
	assert.equal(niceMax(1), 1);
	assert.equal(niceMax(1.4), 2);
	assert.equal(niceMax(2.1), 5);
	assert.equal(niceMax(5.1), 10);
	assert.equal(niceMax(97), 100);
	assert.equal(niceMax(1234), 2000);
	assert.equal(niceMax(0.043), 0.05);
});

test("niceTicks land on nice values inside [min, max]", () => {
	const ticks = niceTicks(0, 97, 5);
	assert.deepEqual(ticks, [0, 20, 40, 60, 80]);
	assert.ok(ticks.every((t, i) => i === 0 || t > ticks[i - 1]!));
});

test("niceTicks handle fractional ranges without float noise", () => {
	const ticks = niceTicks(0, 1, 5);
	assert.deepEqual(ticks, [0, 0.2, 0.4, 0.6, 0.8, 1]);
	for (const t of ticks) assert.ok(Number.isFinite(t) && t <= 1 + 1e-9);
});

test("niceTicks with an empty range yield the endpoint", () => {
	assert.deepEqual(niceTicks(3, 3), [3]);
});

test("timeTicks pick minute steps for a span of hours", () => {
	const min = Date.UTC(2026, 0, 1, 10, 0);
	const max = Date.UTC(2026, 0, 1, 13, 0);
	const ticks = timeTicks(min, max, 5);
	assert.ok(ticks.length >= 3);
	for (const t of ticks) {
		assert.equal(t.value % 60_000, 0, "ticks align to minute boundaries");
		assert.match(t.label, /^\d{2}:\d{2}$/);
	}
	assert.ok(ticks[0]!.value >= min && ticks.at(-1)!.value <= max);
});

test("timeTicks pick day steps for a span of days", () => {
	const min = Date.UTC(2026, 0, 1);
	const max = Date.UTC(2026, 0, 15);
	const ticks = timeTicks(min, max, 5);
	assert.ok(ticks.length >= 3);
	assert.ok(ticks.every((t) => t.value % 86_400_000 === 0));
	assert.match(ticks[0]!.label, /^[A-Z][a-z]{2} \d+$/);
});

test("timeTicks pick month steps for a span of months", () => {
	const min = Date.UTC(2026, 0, 15);
	const max = Date.UTC(2026, 11, 20);
	const ticks = timeTicks(min, max, 6);
	assert.ok(ticks.length >= 4 && ticks.length <= 13);
	assert.equal(new Date(ticks[0]!.value).getUTCDate(), 1, "month ticks align to the 1st");
	assert.match(ticks[0]!.label, /^[A-Z][a-z]{2} \d{4}$/);
});

test("timeLabel shows HH:MM under a day and Mon D above", () => {
	const t = Date.UTC(2026, 0, 2, 14, 30);
	assert.equal(timeLabel(t, 60_000), "14:30");
	assert.equal(timeLabel(t, 86_400_000), "Jan 2");
});