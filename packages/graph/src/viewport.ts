import { signal, type Signal } from "@orditojs/core";
import type { GraphPoint, GraphViewport } from "./types.ts";

function finite(value: number, name: string): number {
  if (!Number.isFinite(value)) {
    throw new RangeError(`ordito graph: viewport ${name} must be finite`);
  }
  return value;
}

function assertViewport(viewport: GraphViewport): void {
  finite(viewport.x, "x");
  finite(viewport.y, "y");
  if (!Number.isFinite(viewport.scale) || viewport.scale <= 0) {
    throw new RangeError("ordito graph: viewport scale must be finite and greater than zero");
  }
}

/** Create the single viewport signal owned by a graph. */
export function createViewport(initial: Partial<GraphViewport> = {}): Signal<GraphViewport> {
  const viewport = signal<GraphViewport>({
    x: initial.x ?? 0,
    y: initial.y ?? 0,
    scale: initial.scale ?? 1,
  });
  assertViewport(viewport.peek());
  return viewport;
}

/** Pan in screen coordinates. */
export function panViewport(
  viewport: Signal<GraphViewport>,
  dx: number,
  dy: number,
): void {
  finite(dx, "pan x");
  finite(dy, "pan y");
  const current = viewport.peek();
  assertViewport(current);
  viewport.set({
    x: current.x + dx,
    y: current.y + dy,
    scale: current.scale,
  });
}

/**
 * Multiply the viewport scale. When an anchor is supplied, the world point
 * under that screen anchor stays fixed; the default anchor is the origin.
 */
export function zoomViewport(
  viewport: Signal<GraphViewport>,
  factor: number,
  anchor: GraphPoint = { x: 0, y: 0 },
): void {
  finite(factor, "zoom factor");
  if (factor <= 0) {
    throw new RangeError("ordito graph: zoom factor must be greater than zero");
  }
  finite(anchor.x, "zoom anchor x");
  finite(anchor.y, "zoom anchor y");
  const current = viewport.peek();
  assertViewport(current);
  const scale = current.scale * factor;
  if (!Number.isFinite(scale) || scale <= 0) {
    throw new RangeError("ordito graph: zoom result must be finite and greater than zero");
  }
  const worldX = (anchor.x - current.x) / current.scale;
  const worldY = (anchor.y - current.y) / current.scale;
  viewport.set({
    x: anchor.x - worldX * scale,
    y: anchor.y - worldY * scale,
    scale,
  });
}

/** Reset to the identity transform. */
export function resetViewport(viewport: Signal<GraphViewport>): void {
  viewport.set({ x: 0, y: 0, scale: 1 });
}
