/**
 * The interactive layer: pointer-brush gestures, selection hit-testing,
 * and a themed tooltip — render-only stays the foundation; every interaction
 * here is an add-on a chart can opt into.
 *
 * Split by testability:
 * - PURE logic (no DOM): {@link clampSpan}, {@link selectRange},
 *   {@link spanIds}, {@link hitBand}, {@link hitBox}, {@link boxFromPositions},
 *   {@link placeTooltip} — range computation, move/resize transforms,
 *   tooltip placement. All tested directly in Node.
 * - POINTER WIRING: {@link attachBrush} and {@link attachHover} listen on an
 *   element and delegate every position decision to caller-supplied
 *   `posFromEvent` / `itemAt` callbacks — so a test (or a non-browser host)
 *   injects its own geometry instead of relying on layout. jsdom has no
 *   layout and no pointer geometry; the pure half is where the semantics
 *   live.
 *
 * Gesture semantics mirror the demo dashboard the package was designed
 * against: press-drag creates a selection (normalized in either direction),
 * live-committed at most once per animation frame; press INSIDE the current
 * band moves it; press near an edge (~6 client px) resizes that edge; a press
 * without drag movement is a click; double-click clears.
 */
import { html, mount } from "@orditojs/core";
import { applyChartVars, autoTheme, CHART_FONT_FAMILY, type ChartTheme } from "./theme.ts";

// ---------------------------------------------------------------------------
// Pure selection math (no DOM)
// ---------------------------------------------------------------------------

/**
 * Translate a [lo, hi] window by d, clamped so it stays inside [0, max] and
 * never inverts (lo <= hi). The move transform for an existing selection.
 */
export function clampSpan(lo: number, hi: number, d: number, max: number): [number, number] {
	const nlo = Math.max(0, Math.min(max - (hi - lo), lo + d));
	return [nlo, nlo + (hi - lo)];
}

/** Normalize a drag in either direction into an inclusive [lo, hi] range. */
export function selectRange(a: number, b: number): [number, number] {
	return [Math.min(a, b), Math.max(a, b)];
}

/** The contiguous ids from lo to hi inclusive (a brushed category span). */
export function spanIds(lo: number, hi: number): number[] {
	const out: number[] = [];
	for (let i = lo; i <= hi; i += 1) out.push(i);
	return out;
}

/** A grabbed existing selection: what a pointer press found under it. */
export interface BandHit {
	/** What the press grabbed: move the band, or resize one edge. */
	mode: "move" | "resize-lo" | "resize-hi";
	/** The selection captured at press time. */
	base: readonly [number, number];
}

/**
 * 1-D band hit test: which part of a [lo, hi] selection (laid out on a grid
 * of `unit` per step from `origin`) a press at `pos` grabbed. `tol` is in the
 * same units as `pos` (convert the client-px grab tolerance before calling).
 * Edges win over the interior; anything outside is create-new (null).
 */
export function hitBand(
	pos: number,
	sel: readonly [number, number],
	unit: number,
	origin: number,
	tol: number,
): BandHit | null {
	const left = origin + sel[0] * unit;
	const right = origin + (sel[1] + 1) * unit;
	if (Math.abs(pos - left) <= tol) return { mode: "resize-lo", base: sel };
	if (Math.abs(pos - right) <= tol) return { mode: "resize-hi", base: sel };
	if (pos >= left && pos <= right) return { mode: "move", base: sel };
	return null;
}

/** Transform a 1-D grab-drag into the new selection (clamped, never inverted). */
export function dragBand(hit: BandHit, startPos: number, pos: number, count: number): [number, number] {
	const d = pos - startPos;
	const [lo, hi] = hit.base;
	switch (hit.mode) {
		case "move":
			return clampSpan(lo, hi, d, count - 1);
		case "resize-lo":
			return [Math.max(0, Math.min(hi, lo + d)), hi];
		default:
			return [lo, Math.max(lo, Math.min(count - 1, hi + d))];
	}
}

/** A 2-D point (viewBox or data units). */
export interface Point2 {
	x: number;
	y: number;
}

/** A grabbed 2-D box: which edge (or interior) a press found. */
export interface BoxHit {
	mode: "move" | "resize-lo-x" | "resize-hi-x" | "resize-lo-y" | "resize-hi-y";
	/** The box captured at press time: [x0, y0, x1, y1] with x0 <= x1, y0 <= y1. */
	base: readonly [number, number, number, number];
}

/**
 * 2-D box hit test: press within `tol` of an edge (on that edge's span) grabs
 * that edge; a press inside the box grabs the whole thing for moving.
 */
export function hitBox(
	pos: Point2,
	box: readonly [number, number, number, number],
	tol: number,
): BoxHit | null {
	const [x0, y0, x1, y1] = box;
	const inX = pos.x >= x0 && pos.x <= x1;
	const inY = pos.y >= y0 && pos.y <= y1;
	if (Math.abs(pos.x - x0) <= tol && inY) return { mode: "resize-lo-x", base: box };
	if (Math.abs(pos.x - x1) <= tol && inY) return { mode: "resize-hi-x", base: box };
	if (Math.abs(pos.y - y0) <= tol && inX) return { mode: "resize-lo-y", base: box };
	if (Math.abs(pos.y - y1) <= tol && inX) return { mode: "resize-hi-y", base: box };
	if (inX && inY) return { mode: "move", base: box };
	return null;
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

/**
 * Transform a 2-D grab-drag into the new box (clamped to `bounds`
 * [x0, y0, x1, y1], never inverted). Corner grabs take the x edge first,
 * matching the demo's precedence.
 */
export function dragBox(
	hit: BoxHit,
	start: Point2,
	now: Point2,
	bounds: readonly [number, number, number, number],
): [number, number, number, number] {
	const dx = now.x - start.x;
	const dy = now.y - start.y;
	const [x0, y0, x1, y1] = hit.base;
	const [bx0, by0, bx1, by1] = bounds;
	switch (hit.mode) {
		case "move": {
			const nx0 = clamp(x0 + dx, bx0, bx1 - (x1 - x0));
			const ny0 = clamp(y0 + dy, by0, by1 - (y1 - y0));
			return [nx0, ny0, nx0 + (x1 - x0), ny0 + (y1 - y0)];
		}
		case "resize-lo-x":
			return [clamp(x0 + dx, bx0, x1), y0, x1, y1];
		case "resize-hi-x":
			return [x0, y0, clamp(x1 + dx, x0, bx1), y1];
		case "resize-lo-y":
			return [x0, clamp(y0 + dy, by0, y1), x1, y1];
		default:
			return [x0, y0, x1, clamp(y1 + dy, y0, by1)];
	}
}

/** The box for a dragged pair of positions (either direction). */
export function boxFromPositions(a: Point2, b: Point2): [number, number, number, number] {
	return [Math.min(a.x, b.x), Math.min(a.y, b.y), Math.max(a.x, b.x), Math.max(a.y, b.y)];
}

// ---------------------------------------------------------------------------
// Pointer wiring
// ---------------------------------------------------------------------------

/** Movement below this (client px) counts as a click, not a drag. */
export const DRAG_SLOP_PX = 4;
/** Distance from a band edge (client px) that grabs it for resizing. */
export const EDGE_GRAB_PX = 6;

/** The slice of a pointer event the gesture reads (structurally typed). */
export interface PointerLike {
	readonly pointerId?: number;
	readonly button?: number;
	readonly clientX: number;
	readonly clientY: number;
}

/** requestAnimationFrame with a setTimeout fallback (jsdom / non-visual hosts). */
function scheduleFrame(fn: () => void): { cancel: () => void } {
	if (typeof requestAnimationFrame === "function") {
		const id = requestAnimationFrame(fn);
		return { cancel: () => cancelAnimationFrame(id) };
	}
	const id = setTimeout(fn, 16);
	return { cancel: () => clearTimeout(id) };
}

export interface BrushGestureOptions<P, T> {
	/** Position under the pointer, clamped by the caller; null when unmeasured. */
	posFromEvent(e: PointerLike): P | null;
	/** Selection value for a (start, now) position pair (create-new path). */
	select(start: P, now: P): T;
	/** Draw the selection immediately (the band overlay tracks every move). */
	preview(value: T): void;
	/** Commit: live during the drag (frame-throttled), synchronous on release. */
	onBrush(value: T): void;
	/** A pointer gesture with no drag movement. */
	onClick?(pos: P): void;
	/** Double-click clears the dimension. */
	onClear?(): void;
	/** Grab an existing selection at press time (move/resize), or null. */
	hitTest?(e: PointerLike, pos: P): object | null;
	/** Transform a grabbed drag onto its base selection. */
	dragHit?(hit: object, start: P, now: P): T;
}

/**
 * Attach the brush gesture to an element. Returns a disposer that removes
 * every listener (ride a chart's scope or a ref cleanup with it).
 *
 * Pointer events + setPointerCapture make touch and pen work and keep the
 * gesture alive when the pointer leaves the element; positions come from the
 * caller's `posFromEvent`, so a drag that ends outside simply pins to the
 * caller's clamped edge and the captured release finalizes it.
 */
export function attachBrush<P, T>(el: Element, opts: BrushGestureOptions<P, T>): () => void {
	let gesture: { id: number; x: number; y: number; start: P; moved: boolean; hit: object | null } | null = null;
	let frame: { cancel: () => void } | null = null;
	let queued: T | null = null;
	let hasQueued = false;

	const flush = (): void => {
		frame = null;
		if (!hasQueued) return;
		hasQueued = false;
		opts.onBrush(queued as T);
	};
	const cancelFrame = (): void => {
		frame?.cancel();
		frame = null;
		hasQueued = false;
	};

	const onDown = (e: Event): void => {
		const pe = e as unknown as PointerLike;
		if (pe.button !== undefined && pe.button !== 0) return;
		const pos = opts.posFromEvent(pe);
		if (pos === null) return;
		const hit = opts.hitTest?.(pe, pos) ?? null;
		gesture = { id: pe.pointerId ?? 0, x: pe.clientX, y: pe.clientY, start: pos, moved: false, hit };
		e.preventDefault();
		// Capture so moves/releases keep coming even once the pointer slides
		// off the element. Hosts without the API (or with no active pointer):
		// best effort.
		try {
			(el as Element & { setPointerCapture?: (id: number) => void }).setPointerCapture?.(pe.pointerId ?? 0);
		} catch {
			/* unsupported */
		}
	};

	const onMove = (e: Event): void => {
		const pe = e as unknown as PointerLike;
		if (gesture === null || (pe.pointerId ?? 0) !== gesture.id) return;
		const dx = pe.clientX - gesture.x;
		const dy = pe.clientY - gesture.y;
		if (!gesture.moved && dx * dx + dy * dy < DRAG_SLOP_PX * DRAG_SLOP_PX) return;
		gesture.moved = true;
		const pos = opts.posFromEvent(pe);
		if (pos === null) return; // outside: keep the last clamped pos
		const value =
			gesture.hit !== null && opts.dragHit !== undefined
				? opts.dragHit(gesture.hit, gesture.start, pos)
				: opts.select(gesture.start, pos);
		opts.preview(value); // the band tracks every raw move …
		queued = value; // … the commit itself lands at most once per frame
		hasQueued = true;
		if (frame === null) frame = scheduleFrame(flush);
	};

	const finish = (e: Event): void => {
		const pe = e as unknown as PointerLike;
		if (gesture === null || (pe.pointerId ?? 0) !== gesture.id) return;
		const { start, moved, hit } = gesture;
		gesture = null;
		cancelFrame(); // never let a queued frame clobber the final value
		try {
			(el as Element & { releasePointerCapture?: (id: number) => void }).releasePointerCapture?.(pe.pointerId ?? 0);
		} catch {
			/* unsupported */
		}
		if (moved) {
			const pos = opts.posFromEvent(pe) ?? start;
			const value =
				hit !== null && opts.dragHit !== undefined ? opts.dragHit(hit, start, pos) : opts.select(start, pos);
			opts.preview(value);
			opts.onBrush(value); // synchronous final commit
		} else {
			opts.onClick?.(start);
		}
	};

	const onDblClick = (): void => opts.onClear?.();

	el.addEventListener("pointerdown", onDown);
	el.addEventListener("pointermove", onMove);
	el.addEventListener("pointerup", finish);
	el.addEventListener("pointercancel", finish);
	el.addEventListener("dblclick", onDblClick);
	return () => {
		cancelFrame();
		gesture = null;
		el.removeEventListener("pointerdown", onDown);
		el.removeEventListener("pointermove", onMove);
		el.removeEventListener("pointerup", finish);
		el.removeEventListener("pointercancel", finish);
		el.removeEventListener("dblclick", onDblClick);
	};
}

// ---------------------------------------------------------------------------
// Tooltip + hover
// ---------------------------------------------------------------------------

/**
 * Pure tooltip placement: the readout sits at an offset from the pointer,
 * flipped when it would leave the viewport, clamped inside it. `vw`/`vh` are
 * viewport size, `w`/`h` the tooltip's own size (0 when unmeasured — the
 * offset still applies).
 */
export function placeTooltip(
	px: number,
	py: number,
	vw: number,
	vh: number,
	w: number,
	h: number,
	offset = 12,
): { left: number; top: number } {
	let left = px + offset;
	let top = py + offset;
	if (left + w > vw) left = px - offset - w;
	if (top + h > vh) top = py - offset - h;
	return { left: Math.max(0, left), top: Math.max(0, top) };
}

export interface Tooltip {
	readonly element: HTMLElement;
	/** Show the readout near a client-px pointer position. */
	show(x: number, y: number, text: string): void;
	hide(): void;
	dispose(): void;
}

/**
 * A themed, positioned, CSP-safe tooltip: an ordito template mounted into the
 * host (default: document.body), all styling through CSSOM (core's template
 * path), positioning via CSSOM writes.
 */
export function createTooltip(theme: ChartTheme = autoTheme(), host?: Element): Tooltip {
	const style = `position:fixed;left:0;top:0;visibility:hidden;pointer-events:none;z-index:2147483647;padding:4px 8px;border-radius:6px;font-family:${CHART_FONT_FAMILY};font-size:11px;line-height:1.35;white-space:nowrap;font-variant-numeric:tabular-nums;background:${theme.surface()};border:1px solid ${theme.border()};color:${theme.ink(0.9)}`;
	const res = html`<div style=${style} role="status" aria-live="polite"></div>`;
	const el = res.fragment.firstElementChild as HTMLElement;
	mount(res, host ?? document.body);
	applyChartVars(el, theme);
	return {
		element: el,
		show(x, y, text) {
			el.textContent = text;
			const rect = el.getBoundingClientRect();
			const vw = globalThis.innerWidth ?? 0;
			const vh = globalThis.innerHeight ?? 0;
			const { left, top } = placeTooltip(x, y, vw || rect.width, vh || rect.height, rect.width, rect.height);
			el.style.left = `${left}px`;
			el.style.top = `${top}px`;
			el.style.visibility = "visible";
		},
		hide() {
			el.style.visibility = "hidden";
		},
		dispose() {
			el.remove();
			res.dispose();
		},
	};
}

export interface HoverOptions<T> {
	/** The item under the pointer, or null when there is none. */
	itemAt(e: PointerLike): T | null;
	/** The readout text for an item. */
	format(item: T): string;
	/** Tooltip to drive (default: one created for this attach). */
	tooltip?: Tooltip;
	/** Highlight the hovered item (element-level, caller-owned). */
	highlight?(item: T): void;
	/** Undo the highlight when the pointer moves off it. */
	unhighlight?(item: T): void;
	/** Mirror the hovered item to a sink (a demo-style readout line). */
	readout?(item: T | null): void;
}

/**
 * Attach hover tracking: pointermove resolves the item, drives the tooltip,
 * and fires the highlight/readout hooks; pointerleave clears everything.
 * Returns a disposer.
 */
export function attachHover<T>(el: Element, opts: HoverOptions<T>): () => void {
	const own = opts.tooltip === undefined;
	const tooltip = opts.tooltip ?? createTooltip();
	let current: T | null = null;
	const onMove = (e: Event): void => {
		const item = opts.itemAt(e as unknown as PointerLike);
		if (item !== current) {
			if (current !== null) opts.unhighlight?.(current);
			current = item;
			if (item !== null) opts.highlight?.(item);
			opts.readout?.(item);
		}
		if (item === null) {
			tooltip.hide();
			return;
		}
		const pe = e as unknown as PointerLike;
		tooltip.show(pe.clientX, pe.clientY, opts.format(item));
	};
	const onLeave = (): void => {
		if (current !== null) {
			opts.unhighlight?.(current);
			current = null;
		}
		opts.readout?.(null);
		tooltip.hide();
	};
	el.addEventListener("pointermove", onMove);
	el.addEventListener("pointerleave", onLeave);
	return () => {
		el.removeEventListener("pointermove", onMove);
		el.removeEventListener("pointerleave", onLeave);
		if (own) tooltip.dispose();
	};
}

/** A reactive-or-plain source of the current selection a chart draws. */
export type SelectionSource<T> = (() => T | null) | T | null;

/** Read a selection source: a function is called (signal reads inside an
 *  effect stay reactive); a plain value passes through. */
export function readSelection<T>(source: SelectionSource<T> | undefined): T | null {
	if (source === undefined || source === null) return null;
	return typeof source === "function" ? (source as () => T | null)() : source;
}