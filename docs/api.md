# API map

This page is a map of the current source exports, not a generated replacement for the TypeScript declarations. The authoritative lists are the [core barrel](../packages/core/src/index.ts), the [package export map](../packages/core/package.json), and the source file linked for each entry point. Type exports are declared alongside the runtime exports in those files.

## Core import entry points

| Import specifier | Source |
| --- | --- |
| `@orditojs/core` | [Full barrel](../packages/core/src/index.ts) |
| `@orditojs/core/kernel` | [Kernel barrel](../packages/core/src/kernel/index.ts) |
| `@orditojs/core/dom` | [DOM barrel](../packages/core/src/dom/index.ts) |
| `@orditojs/core/data` | [Data barrel](../packages/core/src/data/index.ts) |
| `@orditojs/core/resource` | [Resource barrel](../packages/core/src/resource/index.ts) |
| `@orditojs/core/form` | [Form barrel](../packages/core/src/form/index.ts) |
| `@orditojs/core/portal` | [Portal module](../packages/core/src/dom/portal.ts) |
| `@orditojs/core/lazy` | [Lazy module](../packages/core/src/dom/lazy.ts) |
| `@orditojs/core/testing` | [Testing barrel](../packages/core/src/testing/index.ts) |

The deep entry points are declared in [`packages/core/package.json`](../packages/core/package.json). Use the full barrel when you want the complete export surface, or a deep entry when you want a narrower module graph.

## Core runtime exports

The following groups mirror the top-level barrel. The linked source is the place to check exact types and option shapes.

### Kernel

`signal`, `computed`, `untrack`, `withCollector`, `effect`, `batch`, `schedule`, `effectScope`, `getCurrentScope`, `runWithContext`, and `getAsyncContext`.

Source: [kernel/signal.ts](../packages/core/src/kernel/signal.ts), [kernel/effect.ts](../packages/core/src/kernel/effect.ts), [kernel/scheduler.ts](../packages/core/src/kernel/scheduler.ts), [kernel/scope.ts](../packages/core/src/kernel/scope.ts), and [kernel/async-context.ts](../packages/core/src/kernel/async-context.ts).

### Resources and mutations

`resource`, `updateResource`, `listResourceKeys`, `resourceKey`, `peekResource`, `invalidateResource`, `invalidateResources`, `mutation`, `clearResourceCache`, `evictResource`, and `evictOldestResources`.

Source: [resource/resource.ts](../packages/core/src/resource/resource.ts), [resource/mutation.ts](../packages/core/src/resource/mutation.ts), and [resource/cache.ts](../packages/core/src/resource/cache.ts).

### Forms

`object`, `string`, `number`, `boolean`, `array`, `isArraySchema`, and `createForm`.

Source: [form/schema.ts](../packages/core/src/form/schema.ts) and [form/form.ts](../packages/core/src/form/form.ts).

### DOM and templates

`html`, `component`, `mount`, `keyed`, `surface`, `draggable`, `dropZone`, `DROPZONE_HIGHLIGHT_CLASS`, `DRAGGED_CLASS`, `GRABBED_CLASS`, `virtualKeyed`, `windowedQuery`, `DEFAULT_ITEM_SIZE`, `portal`, `overlay`, `computeOverlayPosition`, `lazy`, and `errorBoundary`.

Source: [dom/template.ts](../packages/core/src/dom/template.ts), [dom/mount.ts](../packages/core/src/dom/mount.ts), [dom/keyed.ts](../packages/core/src/dom/keyed.ts), [dom/surface.ts](../packages/core/src/dom/surface.ts), [dom/drag.ts](../packages/core/src/dom/drag.ts), [dom/virtual.ts](../packages/core/src/dom/virtual.ts), [dom/portal.ts](../packages/core/src/dom/portal.ts), [dom/lazy.ts](../packages/core/src/dom/lazy.ts), and [dom/error-boundary.ts](../packages/core/src/dom/error-boundary.ts).

### Compiler and data

`parseMarkup`, `compile`, `table`, `rawTable`, `query`, `createGrid`, and `DEFAULT_ROW_ID_COLUMN`.

Source: [compiler/parse.ts](../packages/core/src/compiler/parse.ts), [compiler/compile.ts](../packages/core/src/compiler/compile.ts), [data/table.ts](../packages/core/src/data/table.ts), [data/query.ts](../packages/core/src/data/query.ts), and [data/grid.ts](../packages/core/src/data/grid.ts).

### IPC, SSR, and streaming

`encodeTable`, `decodeTable`, `roundTripTable`, `renderToString`, `dehydrate`, `rehydrate`, `hydrate`, `stream`, `eventStream`, and `createSSEParser`.

Source: [ipc/binary.ts](../packages/core/src/ipc/binary.ts), [ssr/render.ts](../packages/core/src/ssr/render.ts), [ssr/payload.ts](../packages/core/src/ssr/payload.ts), [ssr/hydrate.ts](../packages/core/src/ssr/hydrate.ts), [stream/stream.ts](../packages/core/src/stream/stream.ts), and [stream/sse.ts](../packages/core/src/stream/sse.ts).

### Interop and devtools

`adapt`, `defineIsland`, `mountIslands`, `isIslandMounted`, `unmountIsland`, `ISLAND_ATTR`, `startTracing`, `parseCacheStats`, `resetParseCacheStats`, `assertSelectiveWake`, and `assertDomWriteBudget`.

Source: [interop/adapter.ts](../packages/core/src/interop/adapter.ts), [interop/islands.ts](../packages/core/src/interop/islands.ts), [devtools/trace.ts](../packages/core/src/devtools/trace.ts), [devtools/parse-cache.ts](../packages/core/src/devtools/parse-cache.ts), and [devtools/conformance.ts](../packages/core/src/devtools/conformance.ts).

## Common signatures

These signatures are copied from the current source declarations; the linked files contain the complete option and result types.

```ts
signal<T>(initial: T): Signal<T>;
computed<T>(fn: () => T): Computed<T>;
effect(fn: (onCleanup: (cb: () => void) => void) => void): Effect;

resource<T>(
  fetcher: (signal: AbortSignal) => Promise<T> | T,
  opts?: ResourceOptions<T>,
): Resource<T>;

mutation<I, O = void>(
  fn: (input: I) => Promise<O> | O,
  opts?: MutationOptions<I>,
): Mutation<I, O>;

createForm<T extends Record<string, unknown>>(
  schema: ObjectSchema<T>,
  opts: CreateFormOptions<T> & {
    asyncValidators?: {
      [K in keyof T]?: FieldAsyncValidator<NonNullable<T[K]>>;
    };
  },
): FormApi<T>;

html(strings: TemplateStringsArray, ...values: unknown[]): TemplateResult;
mount(result: TemplateResult, parent: Element): () => void;

keyed<T>(
  source: Signal<T[]> | Computed<T[]> | readonly T[],
  options: KeyOptions<T>,
  render: (item: T) => TemplateResult,
): TemplateResult;

table(columns: Record<string, readonly unknown[]>, rowCount?: number): Table;
query<T extends Record<string, unknown>>(source: Table): Query<T>;

renderToString(result: TemplateResult): string;
dehydrate(): string;
rehydrate(payload: string): void;
hydrate(root: Element, component: () => TemplateResult): () => void;
```

## Testing entry point

`@orditojs/core/testing` exports `render`, `defineHandles`, `userEvent`, `settle`, `waitFor`, `startTracing`, `assertSelectiveWake`, and `assertDomWriteBudget`, together with their TypeScript types. The consumer supplies the DOM; the testing helpers do not install jsdom themselves. See the [testing barrel](../packages/core/src/testing/index.ts) for setup and the [testing companion README](../packages/testing/README.md) for the Testing Library query layer.

## Companion APIs

Companion package APIs are documented in their npm-facing READMEs, linked from [Packages](packages.md). The package manifests contain the corresponding export maps.

For `@orditojs/animation`, see the [timeline README](../packages/animation/README.md) for the `timeline()` options, reactive `time`/`playing`/`cycle` values, playback controls, and scheduler injection contract.
