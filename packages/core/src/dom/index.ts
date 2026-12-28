/**
 * @orditojs/core/dom — the dom runtime entry point (#89).
 *
 * Templates, mounting, keyed lists, surfaces, virtualization, portals
 * and overlays, lazy boundaries, and error boundaries — everything under
 * `src/dom/`, reachable without pulling the resource/form/data layers.
 *
 * The export list mirrors the dom sections of the top-level barrel
 * (`src/index.ts`) exactly — the deep-exports guard test pins it.
 */

export { html, type TemplateResult } from "./template.ts";
export { component, mount } from "./mount.ts";
export { keyed, type KeyOptions } from "./keyed.ts";
export { surface, type Surface, type SurfaceOptions } from "./surface.ts";
export {
  virtualKeyed,
  windowedQuery,
  DEFAULT_ITEM_SIZE,
  type Viewport,
  type VirtualOptions,
  type WindowedSource,
  type VirtualSource,
} from "./virtual.ts";
export {
  portal,
  overlay,
  computeOverlayPosition,
  type PortalOptions,
  type PortalResult,
  type OverlayOptions,
  type OverlayResult,
  type OverlayPlacement,
  type OverlayMeasurement,
  type Rect,
  type OverlaySide,
  type OverlayAlign,
  type OverlayPosition,
} from "./portal.ts";
export {
  lazy,
  type LazyStatus,
  type LazyState,
  type LazyComponent,
  type LazyOptions,
  type LazyBoundary,
  type LazyLoader,
  type LazyModule,
} from "./lazy.ts";
export {
  errorBoundary,
  type ErrorBoundaryOptions,
  type ErrorBoundaryResult,
} from "./error-boundary.ts";