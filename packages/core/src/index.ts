/**
 * ordito — one reactive graph from server cache to pixel.
 *
 * Kernel: versioned signals, pull-based computed, batched effects, scopes.
 * Resource: keyed async state with SWR semantics; mutations as transactions.
 * Form: schema-native forms with a ranked error channel.
 * Dom: a tagged-template runtime with fine-grained bindings and no vDOM.
 */

// kernel
export {
  signal,
  computed,
  untrack,
  withCollector,
  type Signal,
  type Computed,
  type Versioned,
  type Collector,
} from "./kernel/signal.ts";
export { effect, type Effect } from "./kernel/effect.ts";
export { batch, schedule } from "./kernel/scheduler.ts";
export { effectScope, getCurrentScope, type Scope } from "./kernel/scope.ts";

// resource
export {
  resource,
  invalidateResource,
  type Resource,
  type ResourceState,
  type ResourceStatus,
  type ResourceOptions,
  type ResourceKeyPrefix,
} from "./resource/resource.ts";
export {
  updateResource,
  listResourceKeys,
  resourceKey,
  peekResource,
  invalidateResources,
} from "./resource/resource.ts";
export {
  mutation,
  type Mutation,
  type MutationOptions,
  type OptimisticContext,
} from "./resource/mutation.ts";
export { clearResourceCache, evictResource, evictOldestResources } from "./resource/cache.ts";

// form
export {
  object,
  string,
  number,
  boolean,
  type Schema,
  type StringSchema,
  type NumberSchema,
  type BooleanSchema,
  type ObjectSchema,
  type ArraySchema,
  array,
  isArraySchema,
  type Issue,
  type Result,
} from "./form/schema.ts";
export {
  createForm,
  type FormApi,
  type FieldApi,
  type CreateFormOptions,
  type FieldAsyncValidator,
  type SubmitResult,
  type FieldApiFor,
  type ArrayFieldApi,
  type ObjectFieldApi,
  type ArrayItemApi,
  type ObjectItemApi,
  type ScalarItemApi,
  type BoundaryParse,
  type BoundaryParseResult,
} from "./form/form.ts";

// dom
export { html, type TemplateResult, type TemplateRef } from "./dom/template.ts";export { component, mount } from "./dom/mount.ts";
export { keyed, type KeyOptions } from "./dom/keyed.ts";
export { surface, type Surface, type SurfaceOptions } from "./dom/surface.ts";
export {
  draggable,
  dropZone,
  DROPZONE_HIGHLIGHT_CLASS,
  DRAGGED_CLASS,
  GRABBED_CLASS,
  type DraggableOptions,
  type DraggableResult,
  type DropZoneOptions,
  type DropZoneResult,
} from "./dom/drag.ts";

// compiler
export {
  parseMarkup,
  type Program,
  type ElementNode,
  type TextNode,
  type SlotNode,
} from "./compiler/parse.ts";
export { compile } from "./compiler/compile.ts";

// data
export {
  table,
  rawTable,
  type Table,
  type ColumnView,
} from "./data/table.ts";
export { query, type Query } from "./data/query.ts";

// ipc
export {
  encodeTable,
  decodeTable,
  roundTripTable,
  type EncodeOptions,
} from "./ipc/binary.ts";

// ssr
export { renderToString } from "./ssr/render.ts";
export { dehydrate, rehydrate } from "./ssr/payload.ts";
export { hydrate } from "./ssr/hydrate.ts";

// devtools
export { startTracing, type Trace } from "./devtools/trace.ts";

// stream
export {
  stream,
  type Stream,
  type StreamOptions,
  type StreamStatus,
} from "./stream/stream.ts";
export {
  eventStream,
  createSSEParser,
  type SSEvent,
  type EventStreamHandlers,
  type EventStreamHandle,
  type EventStreamOptions,
  type SSEParser,
} from "./stream/sse.ts";

// virtualization
export {
  virtualKeyed,
  windowedQuery,
  DEFAULT_ITEM_SIZE,
  type Viewport,
  type VirtualOptions,
  type WindowedSource,
  type VirtualSource,
} from "./dom/virtual.ts";

// portals + overlays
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
} from "./dom/portal.ts";

// lazy boundaries
export {
  lazy,
  type LazyStatus,
  type LazyState,
  type LazyComponent,
  type LazyOptions,
  type LazyBoundary,
  type LazyLoader,
  type LazyModule,
} from "./dom/lazy.ts";

// error boundaries
export {
  errorBoundary,
  type ErrorBoundaryOptions,
  type ErrorBoundaryResult,
} from "./dom/error-boundary.ts";

// async context
export { runWithContext, getAsyncContext } from "./kernel/async-context.ts";

// grid
export {
  DEFAULT_ROW_ID_COLUMN,
  createGrid,
  type Grid,
  type GridColumnDef,
  type GridFilter,
  type GridGroupBy,
  type GridGroupItem,
  type GridOptions,
  type GridRow,
  type GridRowItem,
  type GridWindowed,
  type GridWindowedItem,
  type SortState,
  type SortDirection,
} from "./data/grid.ts";

// React interop bridges
export {
  defineIsland,
  mountIslands,
  isIslandMounted,
  unmountIsland,
  ISLAND_ATTR,
  type IslandDefinition,
  type MountIslandsOptions,
  type IslandMountResult,
} from "./interop/islands.ts";
export {
  adapt,
  type ExternalComponent,
  type ExternalRenderer,
  type AdapterOptions,
  type AdaptedComponent,
} from "./interop/adapter.ts";
export {
  parseCacheStats,
  resetParseCacheStats,
  type ParseCacheStats,
} from "./devtools/parse-cache.ts";
export {
  assertSelectiveWake,
  assertDomWriteBudget,
  type WakeCase,
} from "./devtools/conformance.ts";