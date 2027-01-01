import type {
  Graph,
  GraphCoordinateSpace,
  GraphNode,
  GraphPoint,
} from "./types.ts";
import type { GraphViewBox } from "./geometry.ts";

interface PointerLike {
  readonly pointerId?: number;
  readonly button?: number;
  readonly isPrimary?: boolean;
  readonly clientX?: number;
  readonly clientY?: number;
}

interface WheelLike {
  readonly deltaY?: number;
}

interface Gesture {
  readonly pointerId: number;
  lastClientX: number;
  lastClientY: number;
}

export interface GraphSvgInteractionOptions<N = unknown> {
  /** Enable background pointer dragging and anchored wheel zoom. */
  readonly panZoom: boolean;
  /** Enable Shift+arrows, +/- and 0 viewport shortcuts. */
  readonly keyboard: boolean;
  /** Keyboard pan distance in SVG screen units. */
  readonly panStep: number;
  /** Multiplicative keyboard/wheel zoom step. */
  readonly zoomStep: number;
  /** Numeric root viewBox used for client-to-screen conversion. */
  readonly viewBox: GraphViewBox;
  /** View-local hit-testing, restricted to the current rendered window. */
  readonly hitTest: (point: GraphPoint, space?: GraphCoordinateSpace) => GraphNode<N> | null;
}

function finite(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) ? value : fallback;
}

function pointerId(event: PointerLike): number {
  return finite(event.pointerId, 0);
}

function clientPoint(event: PointerLike): GraphPoint {
  return { x: finite(event.clientX, 0), y: finite(event.clientY, 0) };
}

/**
 * Map a client pointer position into the root SVG's viewBox coordinate space.
 * jsdom has no layout, so a zero-sized rect deliberately falls back to
 * viewBox units; browser hosts use their actual CSS rectangle.
 */
export function graphClientToSvg(
  root: SVGSVGElement,
  viewBox: GraphViewBox,
  point: GraphPoint,
): GraphPoint {
  // Use the browser's CTM when available so preserveAspectRatio, CSS transforms,
  // and viewBox offsets are handled by the platform rather than approximated.
  const svg = root as unknown as {
    createSVGPoint?: () => {
      x: number;
      y: number;
      matrixTransform: (matrix: DOMMatrix) => { x: number; y: number };
    };
    getScreenCTM?: () => DOMMatrix | null;
  };
  const ctm = svg.getScreenCTM?.();
  if (ctm !== null && ctm !== undefined && typeof svg.createSVGPoint === "function") {
    try {
      const client = svg.createSVGPoint();
      client.x = point.x;
      client.y = point.y;
      const local = client.matrixTransform(ctm.inverse());
      if (Number.isFinite(local.x) && Number.isFinite(local.y)) return local;
    } catch {
      // Fall through to the rect-based jsdom/headless-host path.
    }
  }
  const rect = root.getBoundingClientRect();
  const localX = rect.width > 0
    ? (point.x - rect.left) * viewBox.width / rect.width
    : point.x - rect.left;
  const localY = rect.height > 0
    ? (point.y - rect.top) * viewBox.height / rect.height
    : point.y - rect.top;
  return { x: viewBox.x + localX, y: viewBox.y + localY };
}

function eventNodeId(root: SVGSVGElement, event: Event): string | null {
  const target = event.target as (Element & { closest?: (selector: string) => Element | null }) | null;
  if (target === null || typeof target.closest !== "function") return null;
  const node = target.closest("[data-node-id]");
  if (node === null || !root.contains(node)) return null;
  return node.getAttribute("data-node-id");
}

/**
 * Attach the graph viewport's pointer and keyboard layer to one SVG root.
 * The returned cleanup is idempotent and removes every listener and any
 * outstanding pointer capture. Node activation remains owned by svg.ts.
 */
export function attachGraphSvgInteraction<N, E>(
  root: SVGSVGElement,
  graph: Graph<N, E>,
  options: GraphSvgInteractionOptions<N>,
): () => void {
  let disposed = false;
  let gesture: Gesture | null = null;
  let capturedPointer: number | null = null;
  const documentTarget = root.ownerDocument;
  const handledPointerEvents = new WeakSet<Event>();
  let documentGestureListeners: readonly (readonly [string, EventListener])[] = [];

  const guardPointerEvent = (listener: (event: Event) => void): EventListener => (event) => {
    if (handledPointerEvents.has(event)) return;
    handledPointerEvents.add(event);
    listener(event);
  };

  const removeDocumentGestureListeners = (): void => {
    for (const [type, listener] of documentGestureListeners) {
      documentTarget.removeEventListener(type, listener);
    }
    documentGestureListeners = [];
  };

  const capture = (id: number): void => {
    const target = root as SVGSVGElement & { setPointerCapture?: (id: number) => void };
    if (typeof target.setPointerCapture !== "function") return;
    try {
      target.setPointerCapture(id);
      capturedPointer = id;
    } catch {
      // Synthetic events and hosts without an active pointer cannot capture.
      capturedPointer = null;
    }
  };

  const release = (id: number): void => {
    if (capturedPointer !== id) return;
    capturedPointer = null;
    const target = root as SVGSVGElement & { releasePointerCapture?: (id: number) => void };
    if (typeof target.releasePointerCapture !== "function") return;
    try {
      target.releasePointerCapture(id);
    } catch {
      // Capture may already have been released by the host.
    }
  };

  const finish = (event: PointerLike): void => {
    const id = pointerId(event);
    if (gesture === null || gesture.pointerId !== id) return;
    gesture = null;
    removeDocumentGestureListeners();
    release(id);
  };

  const updateHover = (event: PointerLike): void => {
    if (gesture !== null) return;
    const point = graphClientToSvg(root, options.viewBox, clientPoint(event));
    graph.hover(options.hitTest(point, "screen")?.id ?? null);
  };

  const onPointerDown = (event: Event): void => {
    if (disposed || !options.panZoom || gesture !== null) return;
    const pointer = event as PointerLike;
    if (pointer.button !== undefined && pointer.button !== 0) return;
    if (pointer.isPrimary === false) return;
    const id = pointerId(pointer);
    const point = clientPoint(pointer);
    if (eventNodeId(root, event) !== null) {
      // Node clicks and keyboard focus keep their WP2 behavior; only the
      // background starts a viewport drag.
      updateHover(pointer);
      return;
    }
    gesture = { pointerId: id, lastClientX: point.x, lastClientY: point.y };
    graph.hover(null);
    capture(id);
    if (gesture !== null) addDocumentGestureListeners();
    event.preventDefault();
  };

  const onPointerMove = (event: Event): void => {
    if (disposed) return;
    const pointer = event as PointerLike;
    if (gesture === null) {
      updateHover(pointer);
      return;
    }
    if (gesture.pointerId !== pointerId(pointer)) return;
    const point = clientPoint(pointer);
    const previous = graphClientToSvg(root, options.viewBox, {
      x: gesture.lastClientX,
      y: gesture.lastClientY,
    });
    const current = graphClientToSvg(root, options.viewBox, point);
    const dx = current.x - previous.x;
    const dy = current.y - previous.y;
    gesture.lastClientX = point.x;
    gesture.lastClientY = point.y;
    if (dx === 0 && dy === 0) return;
    graph.pan(dx, dy);
    event.preventDefault();
  };

  const onPointerUp = (event: Event): void => {
    if (disposed) return;
    finish(event as PointerLike);
  };

  const onPointerCancel = (event: Event): void => {
    if (disposed) return;
    finish(event as PointerLike);
    graph.hover(null);
  };

  const onPointerOver = (event: Event): void => {
    if (disposed || gesture !== null) return;
    updateHover(event as PointerLike);
  };

  const onPointerLeave = (): void => {
    if (disposed || gesture !== null) return;
    graph.hover(null);
  };

  const onLostPointerCapture = (event: Event): void => {
    const id = pointerId(event as PointerLike);
    if (gesture?.pointerId === id) {
      gesture = null;
      removeDocumentGestureListeners();
    }
    if (capturedPointer === id) capturedPointer = null;
  };

  const onWheel = (event: Event): void => {
    if (disposed || !options.panZoom) return;
    const wheel = event as WheelLike;
    const delta = finite(wheel.deltaY, 0);
    if (delta === 0) return;
    // Use a multiplicative step independent of device pixel ratio and
    // trackpad speed; the pointer anchor supplies the zoom center.
    const factor = delta < 0 ? options.zoomStep : 1 / options.zoomStep;
    const anchor = graphClientToSvg(root, options.viewBox, clientPoint(wheel as PointerLike));
    graph.zoom(factor, anchor);
    event.preventDefault();
  };

  const onKeyDown = (event: Event): void => {
    if (disposed || !options.keyboard || event.defaultPrevented) return;
    const key = event as KeyboardEvent;
    if (key.ctrlKey || key.metaKey || key.altKey) return;
    const center = {
      x: options.viewBox.x + options.viewBox.width / 2,
      y: options.viewBox.y + options.viewBox.height / 2,
    };
    if (key.key === "0") {
      event.preventDefault();
      graph.resetViewport();
      return;
    }
    if (key.key === "+" || key.key === "=" || key.code === "NumpadAdd") {
      event.preventDefault();
      graph.zoom(options.zoomStep, center);
      return;
    }
    if (key.key === "-" || key.key === "_" || key.code === "NumpadSubtract") {
      event.preventDefault();
      graph.zoom(1 / options.zoomStep, center);
      return;
    }
    if (!key.shiftKey) return;
    const deltas: Record<string, GraphPoint> = {
      ArrowLeft: { x: -options.panStep, y: 0 },
      ArrowRight: { x: options.panStep, y: 0 },
      ArrowUp: { x: 0, y: -options.panStep },
      ArrowDown: { x: 0, y: options.panStep },
    };
    const delta = deltas[key.key];
    if (delta === undefined) return;
    event.preventDefault();
    graph.pan(delta.x, delta.y);
  };

  const guardedPointerMove = guardPointerEvent(onPointerMove);
  const guardedPointerUp = guardPointerEvent(onPointerUp);
  const guardedPointerCancel = guardPointerEvent(onPointerCancel);
  const addDocumentGestureListeners = (): void => {
    if (documentGestureListeners.length > 0) return;
    documentGestureListeners = [
      ["pointermove", guardedPointerMove],
      ["pointerup", guardedPointerUp],
      ["pointercancel", guardedPointerCancel],
    ];
    for (const [type, listener] of documentGestureListeners) {
      documentTarget.addEventListener(type, listener);
    }
  };

  const listeners: readonly (readonly [string, EventListener, AddEventListenerOptions?])[] = [
    ["pointerdown", onPointerDown],
    ["pointermove", guardedPointerMove],
    ["pointerup", guardedPointerUp],
    ["pointercancel", guardedPointerCancel],
    ["pointerleave", onPointerLeave],
    ["pointerover", onPointerOver],
    ["lostpointercapture", onLostPointerCapture],
    ["wheel", onWheel, { passive: false }],
    ["keydown", onKeyDown],
  ];
  for (const [type, listener, opts] of listeners) root.addEventListener(type, listener, opts);

  return () => {
    if (disposed) return;
    disposed = true;
    removeDocumentGestureListeners();
    if (gesture !== null) release(gesture.pointerId);
    gesture = null;
    for (const [type, listener, opts] of listeners) root.removeEventListener(type, listener, opts);
  };
}
