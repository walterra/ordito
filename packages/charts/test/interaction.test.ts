/**
 * Interaction logic tests. jsdom has no layout and no pointer geometry, so
 * the SEMANTICS are tested through the pure functions (range computation,
 * move/resize transforms, tooltip placement) and through attachBrush with an
 * injected posFromEvent — the same seam a real chart uses to map client px
 * onto its own coordinate system.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
	clampSpan,
	selectRange,
	spanIds,
	hitBand,
	dragBand,
	hitBox,
	dragBox,
	boxFromPositions,
	placeTooltip,
	attachBrush,
	attachHover,
	createTooltip,
	readSelection,
	DRAG_SLOP_PX,
} from "../src/interaction.ts";
import { signal } from "@orditojs/core";
import { autoTheme } from "../src/theme.ts";
import { setupDom } from "./env.ts";

test("clampSpan translates a window without inverting or leaving [0, max]", () => {
	assert.deepEqual(clampSpan(2, 5, 3, 10), [5, 8]);
	assert.deepEqual(clampSpan(2, 5, -10, 10), [0, 3], "clamped at the low edge");
	assert.deepEqual(clampSpan(7, 10, 10, 10), [7, 10], "no room: pinned against the hi edge");
	assert.deepEqual(clampSpan(0, 3, 0, 10), [0, 3], "zero delta is a no-op");
});

test("selectRange normalizes drags in either direction", () => {
	assert.deepEqual(selectRange(7, 2), [2, 7]);
	assert.deepEqual(selectRange(2, 7), [2, 7]);
	assert.deepEqual(selectRange(4, 4), [4, 4]);
});

test("spanIds is the contiguous id list of a brushed span", () => {
	assert.deepEqual(spanIds(2, 4), [2, 3, 4]);
	assert.deepEqual(spanIds(3, 3), [3]);
});

test("hitBand: edges grab for resize, interior grabs for move, outside is create-new", () => {
	const sel = [2, 4] as const;
	// unit 10 from origin 0: band spans x=20..50.
	assert.equal(hitBand(20, sel, 10, 0, 3)?.mode, "resize-lo");
	assert.equal(hitBand(50, sel, 10, 0, 3)?.mode, "resize-hi");
	assert.equal(hitBand(35, sel, 10, 0, 3)?.mode, "move");
	assert.equal(hitBand(21, sel, 10, 0, 3)?.mode, "resize-lo", "within tolerance of the left edge");
	assert.equal(hitBand(5, sel, 10, 0, 3), null, "outside the band: create-new");
});

test("dragBand transforms a grabbed selection, clamped and never inverted", () => {
	// Positions are bin indices (what a chart's posFromEvent yields): the
	// drag delta is in bins, not pixels.
	const move = dragBand({ mode: "move", base: [2, 4] }, 3, 4, 10); // +1 bin
	assert.deepEqual(move, [3, 5]);
	const resizeLo = dragBand({ mode: "resize-lo", base: [2, 4] }, 2, 1, 10); // -1 bin
	assert.deepEqual(resizeLo, [1, 4]);
	const resizeLoClamp = dragBand({ mode: "resize-lo", base: [0, 4] }, 0, -2, 10);
	assert.deepEqual(resizeLoClamp, [0, 4], "never crosses the hi edge");
	const resizeHi = dragBand({ mode: "resize-hi", base: [2, 4] }, 4, 5, 10);
	assert.deepEqual(resizeHi, [2, 5]);
	const resizeHiClamp = dragBand({ mode: "resize-hi", base: [2, 9] }, 9, 12, 10);
	assert.deepEqual(resizeHiClamp, [2, 9], "clamped to the last bin");
});

test("hitBox / dragBox: 2-D edge and interior grabs", () => {
	const box = [10, 20, 30, 40] as const;
	assert.equal(hitBox({ x: 10, y: 30 }, box, 2)?.mode, "resize-lo-x");
	assert.equal(hitBox({ x: 30, y: 30 }, box, 2)?.mode, "resize-hi-x");
	assert.equal(hitBox({ x: 20, y: 20 }, box, 2)?.mode, "resize-lo-y");
	assert.equal(hitBox({ x: 20, y: 40 }, box, 2)?.mode, "resize-hi-y");
	assert.equal(hitBox({ x: 20, y: 30 }, box, 2)?.mode, "move");
	assert.equal(hitBox({ x: 5, y: 30 }, box, 2), null);

	const moved = dragBox({ mode: "move", base: box }, { x: 20, y: 30 }, { x: 25, y: 33 }, [0, 0, 100, 100]);
	assert.deepEqual(moved, [15, 23, 35, 43]);
	const resized = dragBox({ mode: "resize-lo-x", base: box }, { x: 10, y: 30 }, { x: 5, y: 30 }, [0, 0, 100, 100]);
	assert.deepEqual(resized, [5, 20, 30, 40]);
	const clamped = dragBox({ mode: "move", base: box }, { x: 20, y: 30 }, { x: 90, y: 30 }, [0, 0, 100, 100]);
	assert.deepEqual(clamped, [80, 20, 100, 40], "moved flush against the bound");
});

test("boxFromPositions normalizes a dragged rectangle", () => {
	assert.deepEqual(boxFromPositions({ x: 5, y: 8 }, { x: 1, y: 2 }), [1, 2, 5, 8]);
});

test("placeTooltip flips near the viewport edges and clamps inside", () => {
	assert.deepEqual(placeTooltip(10, 10, 800, 600, 100, 30), { left: 22, top: 22 });
	assert.deepEqual(placeTooltip(750, 10, 800, 600, 100, 30), { left: 638, top: 22 }, "flipped left near the right edge");
	assert.deepEqual(placeTooltip(10, 590, 800, 600, 100, 30), { left: 22, top: 548 }, "flipped up near the bottom edge");
	assert.deepEqual(placeTooltip(0, 0, 800, 600, 1000, 1000), { left: 0, top: 0 }, "clamped inside");
});

test("attachBrush: drag creates a selection, live-commits, finalizes on release", () => {
	const env = setupDom();
	const el = env.window.document.createElementNS("http://www.w3.org/2000/svg", "svg");
	const commits: number[][] = [];
	const previewed: number[][] = [];
	const dispose = attachBrush<number, [number, number]>(el, {
		// Injected geometry: client px straight to positions (the seam a real
		// chart fills with its own viewBox mapping).
		posFromEvent: (e) => e.clientX,
		select: selectRange,
		preview: (v) => previewed.push(v),
		onBrush: (v) => commits.push(v),
	});
	// jsdom has no PointerEvent: gestures are MouseEvents with pointer names.
	const fire = (type: string, x: number): void => {
		el.dispatchEvent(new env.window.MouseEvent(type, { bubbles: true, clientX: x, clientY: 0 }));
	};
	fire("pointerdown", 20);
	fire("pointermove", 21); // below the slop: still a press, no selection
	assert.deepEqual(previewed, []);
	fire("pointermove", 40); // above the slop: a drag
	assert.deepEqual(previewed[0], [20, 40]);
	fire("pointerup", 40);
	assert.deepEqual(commits.at(-1), [20, 40], "the final commit is synchronous on release");
	dispose();
});

test("attachBrush: click (no drag), double-click clear, and grabbed-drag transform", () => {
	const env = setupDom();
	const el = env.window.document.createElement("div");
	const clicks: number[] = [];
	let cleared = 0;
	const brushed: number[][] = [];
	const dispose = attachBrush<number, number[]>(el, {
		posFromEvent: (e) => e.clientX,
		select: (a, b) => selectRange(a, b),
		preview: () => {},
		onBrush: (v) => brushed.push(v),
		onClick: (p) => clicks.push(p),
		onClear: () => {
			cleared += 1;
		},
		hitTest: (e, pos) =>
			pos >= 30 && pos <= 60 ? { base: [30, 60] as const, mode: "move" as const } : null,
		dragHit: (hit, start, now) =>
			clampSpan((hit as { base: readonly [number, number] }).base[0], (hit as { base: readonly [number, number] }).base[1], now - start, 100),
	});
	const fire = (type: string, x: number): void => {
		el.dispatchEvent(new env.window.MouseEvent(type, { bubbles: true, clientX: x, clientY: 0 }));
	};
	fire("pointerdown", 45);
	fire("pointerup", 45); // no movement: a click, not a drag
	assert.deepEqual(clicks, [45]);
	assert.deepEqual(brushed, [], "a click never brushes");
	fire("dblclick", 45);
	assert.equal(cleared, 1);
	fire("pointerdown", 40);
	fire("pointermove", 40 + DRAG_SLOP_PX + 1);
	fire("pointerup", 40 + DRAG_SLOP_PX + 1);
	assert.deepEqual(brushed.at(-1), [35, 65], "the grab-drag moved the captured band");
	dispose();
});

test("attachHover drives a tooltip and highlight hooks", () => {
	const env = setupDom();
	const el = env.window.document.createElement("div");
	const tooltip = createTooltip(autoTheme());
	const shown: string[] = [];
	const hidden: boolean[] = [];
	const origShow = tooltip.show.bind(tooltip);
	const origHide = tooltip.hide.bind(tooltip);
	tooltip.show = (x, y, text) => {
		shown.push(text);
		origShow(x, y, text);
	};
	tooltip.hide = () => {
		hidden.push(true);
		origHide();
	};
	let hovered: string | null = null;
	const dispose = attachHover<string>(el, {
		itemAt: (e) => (e.clientX > 10 ? "bin-7" : null),
		format: (item) => `value ${item}`,
		tooltip,
		highlight: (item) => {
			hovered = item;
		},
		unhighlight: () => {
			hovered = null;
		},
	});
	const fire = (type: string, x: number): void => {
		el.dispatchEvent(new env.window.MouseEvent(type, { bubbles: true, clientX: x, clientY: 0 }));
	};
	fire("pointermove", 20);
	assert.deepEqual(shown, ["value bin-7"]);
	assert.equal(hovered, "bin-7");
	assert.equal(tooltip.element.style.visibility, "visible");
	fire("pointermove", 20); // same item: no re-highlight, but the tooltip tracks the pointer
	assert.deepEqual(shown, ["value bin-7", "value bin-7"]);
	fire("pointerleave", 20);
	assert.equal(hovered, null);
	assert.ok(hidden.length >= 1);
	assert.equal(tooltip.element.style.visibility, "hidden");
	dispose();
	tooltip.dispose();
});

test("readSelection reads signals and plain values alike", () => {
	const s = signal([1, 2] as const);
	assert.deepEqual(readSelection(s), [1, 2]);
	s.set([3] as never);
	assert.deepEqual(readSelection(s), [3]);
	assert.deepEqual(readSelection([1] as const), [1]);
	assert.equal(readSelection(null), null);
	assert.equal(readSelection(undefined), null);
});