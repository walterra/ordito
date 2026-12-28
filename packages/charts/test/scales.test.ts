import { test } from "node:test";
import assert from "node:assert/strict";
import { linearScale, timeScale } from "../src/scales.ts";

test("linearScale maps domain endpoints onto range endpoints", () => {
	const x = linearScale([0, 100], [0, 600]);
	assert.equal(x(0), 0);
	assert.equal(x(50), 300);
	assert.equal(x(100), 600);
	assert.deepEqual([...x.domain], [0, 100]);
	assert.deepEqual([...x.range], [0, 600]);
});

test("linearScale works for inverted ranges (SVG y axes)", () => {
	const y = linearScale([0, 10], [200, 0]);
	assert.equal(y(0), 200);
	assert.equal(y(10), 0);
	assert.equal(y(5), 100);
});

test("linearScale inverts", () => {
	const x = linearScale([0, 100], [34, 594]);
	assert.equal(x.invert(34), 0);
	assert.equal(x.invert(594), 100);
	assert.ok(Math.abs(x.invert(x(37)) - 37) < 1e-9);
});

test("a degenerate domain does not divide by zero", () => {
	const x = linearScale([5, 5], [0, 100]);
	assert.equal(x(5), 0);
	assert.ok(Number.isFinite(x.invert(50)));
});

test("timeScale maps times, accepting Date and epoch ms", () => {
	const t0 = Date.parse("2026-01-01T00:00:00Z");
	const t1 = Date.parse("2026-01-02T00:00:00Z");
	const x = timeScale([new Date(t0), t1], [0, 100]);
	assert.equal(x(t0), 0);
	assert.equal(x((t0 + t1) / 2), 50);
	assert.equal(x(t1), 100);
	assert.equal(x.invert(100), t1);
});