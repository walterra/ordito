# Changelog

## 0.10.0

### Minor Changes

- [#95](https://github.com/walterra/ordito/pull/95) [`fdc15e5`](https://github.com/walterra/ordito/commit/fdc15e5b32506f494cb6e8f3cd6b22122f13e7ec) - feat(dom): drag-and-drop primitives — `draggable()` and `dropZone()` for kanban-style move/reorder UIs. Drag sources carry a payload (value or getter) and an optional drag-handle selector; drop targets get a signal-driven highlight class, an `accept` filter, and payload delivery on drop. Payloads travel as opaque token-registry entries (no serialization — objects, Dates, class instances all work same-document). Every draggable is keyboard-operable: Space grabs, arrows walk the drop zones in document order (skipping non-accepting zones), Enter commits the move, Escape cancels — the same move operation as a mouse drop, without a mouse. Lifecycle follows the dom-runtime conventions: `dispose()` removes every listener and is registered on the current kernel scope, so nothing leaks past teardown.

## 0.9.0

### Minor Changes

- [#90](https://github.com/walterra/ordito/pull/90) [`507c6ec`](https://github.com/walterra/ordito/commit/507c6ec79e56fdc5c60f7feda66d3f75b756fa83) - Add deep entry points to the exports map (#89): `@orditojs/core/kernel`, `/dom`, `/data`, `/resource`, `/form`, `/portal`, `/lazy` — typed, resolving to the same built modules the `.` barrel serves. Bundler output is unchanged (`sideEffects: false` already tree-shook the barrel), but non-bundler consumers can now import the kernel floor (or any layer) directly from Node with no build step. The `.` barrel and `./testing` are unchanged.

- [#86](https://github.com/walterra/ordito/pull/86) [`ba79012`](https://github.com/walterra/ordito/commit/ba79012268efb68e270dfdb4a64a1adf31c299c3) - feat: mutation-aware revalidation — while a mutation run's optimistic writes are live, revalidation of the written keys is held: swr-window reads and invalidations mark the entry stale without refetching, and a fetch already inflight when the optimistic write lands is aborted instead of settling over it. The entry revalidates when the run settles (success: the normal invalidation flow; failure: the rollback's revalidation restores the truth). Opt out per mutation with `holdRevalidation: false` to keep the old immediate behavior.

### Patch Changes

- [#91](https://github.com/walterra/ordito/pull/91) [`41a289b`](https://github.com/walterra/ordito/commit/41a289b6da94df7a64ddafbb8ae668fa79397875) - fix(dom): `style` bindings now go through CSSOM (`element.style.cssText`) instead of `setAttribute`, and literal `style="…"` skeleton attributes are hoisted into `cssText` at skeleton-build time — both `applyAttr` copies (`html` runtime + `compile` factories). Strict-CSP hosts (`style-src` without `'unsafe-inline'`) silently drop `style` attribute writes and parsed `style` attributes, so views rendered unstyled with no error; CSSOM writes are unaffected. Verified against a real headless browser with an enforced CSP header (`test/browser-csp-verify.mjs`). Note: `getAttribute("style")` no longer reflects writes made through the CSSOM path.

- [#79](https://github.com/walterra/ordito/pull/79) [`4b4330c`](https://github.com/walterra/ordito/commit/4b4330c0feba0b7384d85e1486cb9da7e64b21ea) - fix(dom): `html` templates rooted at `<tr>`/`<td>`/`<tbody>` no longer parse to empty — template-only roots are parsed in their required table context. Found while building a table-shaped benchmark app: the rows silently vanished from the DOM.

## 0.8.1

### Patch Changes

- [#75](https://github.com/walterra/ordito/pull/75) [`f1f538b`](https://github.com/walterra/ordito/commit/f1f538b17779b1e879dc540e911220f6fe660939) - fix: export GridRow/GridWindowed (and the rest of the swept public types) from the type barrel (#71) + type-export drift guard

- [#68](https://github.com/walterra/ordito/pull/68) [`0043dfe`](https://github.com/walterra/ordito/commit/0043dfe0c4fbee03b918304bde53018f8d26a201) - fix: export resourceKey from the runtime barrel (#66) + build-time barrel-drift guard

- [#74](https://github.com/walterra/ordito/pull/74) [`726278b`](https://github.com/walterra/ordito/commit/726278b25f0477d9589a775caa036e1ed3e215a3) - fix(resource): clear a settled fetch's bookkeeping before committing its state, so a read woken inside the commit can revalidate instead of sticking the entry stale forever. `stateSignal.set()` runs dependents' eager recomputes synchronously, and a computed that reads a `resource()` re-reads it right inside the commit — previously `inflight`/`controller` were only cleared afterwards (in a `finally`), so the re-read saw the already-settled fetch as still inflight, skipped its background refresh (`swr` window expired), and marked the entry stale with nothing to revalidate it. With `swr: 0` (the default) the window expires on the next millisecond tick, which made `resource()` renders intermittently stick at their non-fresh state — surfacing as the `waitFor` flake in `@orditojs/core/testing` (core's `settle`/`waitFor` and `@orditojs/testing`'s `findBy*` poll a graph that never changed). The commit-order fix is covered by two deterministic regression tests (injectable clock drives the expiry exactly during the commit).

- [#67](https://github.com/walterra/ordito/pull/67) [`3956623`](https://github.com/walterra/ordito/commit/3956623f91b28b7ffdb8e0cf280015967fb8670c) - fix(dom): `virtualKeyed` re-renders items whose source index moved. Entries keyed by a stable identity kept their DOM nodes when the underlying source _mutated_ (e.g. a filtered set renumbering positions), leaving index-derived content (absolute `top` styles) stale — overlapping rows in virtualized lists. Items whose source index is unchanged (the pure-scroll case) keep exact node identity and focus; only stale entries are torn down and re-rendered. Found via real-browser smoke testing of the crossfilter demo.

## 0.8.0

### Minor Changes

- [#57](https://github.com/walterra/ordito/pull/57) [`6211c6b`](https://github.com/walterra/ordito/commit/6211c6be253ab5f3a9e2f5f75baba1a020be3617) - feat(stream): first-class streaming primitives for chat/assistant UIs — `stream()` (append-only reactive text buffer with ResourceState-shaped status channel, batched chunk flushes, abort, transform, scope integration) and `eventStream()` (SSE parser core + fetch-body consumer with injectable fetch seam), plus the documented conversation-state recipe (#56, parts 1–2 + 5)

## 0.7.0

### Minor Changes

- [#45](https://github.com/walterra/ordito/pull/45) [`db3fe1e`](https://github.com/walterra/ordito/commit/db3fe1ef5a6789a191b83a462fd165d8bb8acbd3) - The repo becomes an npm workspaces monorepo and the Arrow reader is extracted into a companion package. **Moved (breaking for the import path):** `arrowTable()` is no longer exported from `@orditojs/core` — install and import it from the new **`@orditojs/arrow`** package instead (`import { arrowTable } from "@orditojs/arrow"`); its behavior is unchanged. Core's `rawTable()` is now public API as the seam for data-source adapter authors. Both packages release in lockstep through the same changesets pipeline.

## 0.6.0

### Minor Changes

- [#32](https://github.com/walterra/ordito/pull/32) [`deb9bc7`](https://github.com/walterra/ordito/commit/deb9bc7b616bee815c3a5d96864292ab8449d417) - Async context propagation for OpenTelemetry trace correlation: a dependency-free carrier (`runWithContext` / `getAsyncContext`) in the kernel — effects capture the context active at creation and every scheduled body run restores it, `html()` event listeners dispatch wrapped in their captured context, and effect-run traces report the active context identity. Includes an OTEL browser pattern recipe (context-zone-free); apps without an active context pay nothing. Closes #18.

- [#30](https://github.com/walterra/ordito/pull/30) [`4193b48`](https://github.com/walterra/ordito/commit/4193b48f9ca09b4ada275563264831ede2a992c0) - Public cache introspection and prefix invalidation: `resourceKey(...segments)` builds canonical resource keys, `listResourceKeys(prefix?)` enumerates cache keys (optionally by prefix array, e.g. `["todos", "byDueDate"]`), `peekResource(key)` is an untracked snapshot read of a cached entry's data, and `invalidateResources(prefix)` invalidates every entry under a key prefix wholesale — each hit revalidates with its own fetcher — and returns how many entries were invalidated. (#14)

- [#33](https://github.com/walterra/ordito/pull/33) [`f21fadd`](https://github.com/walterra/ordito/commit/f21fadd3728801f5c190d2dae4b818717d156045) - Error boundaries with fallback rendering and retry: `errorBoundary(fallback, render, { onError })` contains errors thrown by the subtree's effects at flush time — the failed subtree is replaced by the fallback rendering while everything outside keeps working — disposes the failed scope on entry, re-mounts in a fresh scope on `retry()`, and reports each caught error once through `onError` (the OTEL reporting seam). Errors outside any boundary still surface to the host. Closes #20.

- [#31](https://github.com/walterra/ordito/pull/31) [`75d0313`](https://github.com/walterra/ordito/commit/75d0313b6f5ed8de76aad1b9cdb9e8fea298e70d) - feat(form): array/nested field schemas and boundary-parser interop

  `array(item)` schemas validate every item with index-keyed paths (`tags.0`,
  `notes.2.title`). `createForm` shape members now map to per-type field APIs:
  scalars stay `FieldApi`, arrays become `ArrayFieldApi` (`addItem`/`removeAt`,
  per-item error channels, version-stamped dirty tracking across structural
  edits), and nested objects become `ObjectFieldApi` with a recursive `fields`
  map. Validation errors surface per dotted path with one ranked channel per
  leaf path (client > async > server), and `applyServerErrors` accepts
  path-keyed errors (`{ "tags.0": "too short" }`). New `parse` hook plus
  `form.setValues(raw)` bind ordito form state to any external boundary parser
  (pi-schema, zod, …) without adding a runtime dependency: the hook gates
  `setValues` and runs as a submit pre-check, feeding its per-path errors into
  the client channels. Closes #17.

- [#40](https://github.com/walterra/ordito/pull/40) [`b662993`](https://github.com/walterra/ordito/commit/b66299396e2211a9f8e2e815878afd37d7e1b5cc) - feat(data): headless UI-grid adapter — `createGrid(table, columnDefs, options?)` composes `table()`, `query()` and plain signals into a DOM-free grid: sort state (`sortState` + `toggleSort` asc→desc→none) bound to `.orderBy`, per-column filter signals feeding `.where`, single/multi row selection keyed by stable source-row ids (`toggleRow`, `selectAll` within the filtered set, `clearSelection`; ids survive sorting and filtering), pagination (`page`/`pageSize` → `pageCount`, windows clamped to the last page), and per-column visibility — all returned as ordinary signals and computeds (`rows`, `filteredCount`, `selected`, …) with no opaque internals, plus a `windowed` `count()`/`slice()` seam that `virtualKeyed()` consumes directly.

- [#41](https://github.com/walterra/ordito/pull/41) [`fbd931e`](https://github.com/walterra/ordito/commit/fbd931e8b7a9fe42ae88a82cdc2fda1b098202e4) - JSX codemod for the React migration path: `tools/codemod` grows a JSX → `html` tagged-template transform (`transformJsx`, wired as `--jsx` in the CLI, composing with the hooks pass). Mechanical cases: static/nested elements and fragments, `{expr}` children → `${}` bindings (pure-element children inline, `{cond && <el/>}` becomes a `""`-guarded ternary), `className`/`htmlFor` → `class`/`for`, `on*` → lowercase listeners, two-way `value` on input/textarea, `checked`/`disabled` bindings (shorthand → `${true}`), static style objects → CSS text, and keyed lists — `items.map((i) => <li key={i.id} …>)` becomes `keyed(items, { key: (i) => i.id }, (i) => html`…`)`. Everything not mechanically mappable is reported as a bounded debt list and marked in code with `// ordito-debt:` comments, consistent with the hooks pass: spread attributes, `ref`, `dangerouslySetInnerHTML`, stray `key`, dynamic `style`, `on*Capture`, context consumers, `createPortal` subtrees, component usages, keyed maps with unusable callback shapes, and controlled inputs (value + onChange) — left-untouched subtrees stay byte-for-byte intact. The transform is idempotent and shares a single `@orditojs/core` import with the hooks pass; an eddo-sized fixture (form + keyed list + popover) transforms with exactly one reported debt. (#22)

- [#35](https://github.com/walterra/ordito/pull/35) [`4d926fd`](https://github.com/walterra/ordito/commit/4d926fddd6cb4dcf1f7d32df3dca54fdc8aa81ef) - Keyed-list hydration adoption: `keyed()` stamps each single-element item root with a stable `data-okey="<key>"` marker that `renderToString` serializes, and `hydrate()` adopts the server's item nodes by key instead of re-rendering the list slot — surviving keys reuse the exact server nodes (same Node objects, bindings wired onto them), keys the server didn't render are created normally, and server nodes for stale keys are discarded. A 500-row server-rendered keyed list hydrates with zero node replacements, focused inputs survive (hydrate() captures and restores `document.activeElement`), and live bindings keep updating the adopted rows. Unkeyed array slots keep the documented v0.1 re-render behavior; structural mismatches outside keyed lists still throw the existing clear error. (#19)

- [#38](https://github.com/walterra/ordito/pull/38) [`9df9a9f`](https://github.com/walterra/ordito/commit/9df9a9fef42eb98873927b8431c5190185d5e33f) - Lazy boundaries with dynamic imports and resource-like loading states: `lazy(loader, { fallback })` starts the chunk import at creation (so bundlers code-split the view out of the initial bundle), tracks `pending` / `ready` / `errored` as reactive state (`status`/`error` computeds plus a resource-shaped `peek()`), and renders the fallback while pending. The loaded view mounts — and its resources start fetching — only once the boundary is connected to the document; loader and render errors surface as the `errored` state with the error accessible (`retry()` re-invokes the loader) instead of crashing the graph, and the boundary composes with `errorBoundary` for containment. On the server, `lazy` always renders its fallback. Closes #15.

- [#29](https://github.com/walterra/ordito/pull/29) [`8fc813a`](https://github.com/walterra/ordito/commit/8fc813acc4a0592650dab61175f4ca619ed910e5) - Optimistic mutations with rollback: `updateResource(key, patcher)` writes into the cache registry under an exact key (creating a documented provisional entry for unknown keys), and `mutation(fn, { optimistic(input, ctx) })` applies snapshot-backed cache writes before `fn` runs. On success the normal invalidation flow reconciles with server truth; on failure every write of the run rolls back to its start-of-run snapshot. Concurrent runs compose with documented last-writer semantics. (#13)

- [#37](https://github.com/walterra/ordito/pull/37) [`09e2373`](https://github.com/walterra/ordito/commit/09e2373deedfd16a8e3f6247ce192aad8d736206) - Portal primitive and overlay positioning: `portal(content, options?)` moves a template's rendered nodes into another part of the document (default `document.body`) with all bindings live — nodes keep their identity (including focus on two-way inputs), disposal is wired into the current kernel scope and callable explicitly. `overlay(anchor, content, options?)` is the first-party replacement for `@floating-ui` in tooltip/popover/menu use cases: anchor-relative placement (all 4 sides x 3 aligns, e.g. `"bottom-start"`), viewport-edge-aware collision flipping, edge clamping, and repositioning on scroll/resize (plus reactive repositioning when the injected `measure` seam reads signals — all effects and listeners torn down on dispose). The placement math (`computeOverlayPosition`) is pure and exported, so it is fully testable with injected rects. (#12)

- [#42](https://github.com/walterra/ordito/pull/42) [`d0baa62`](https://github.com/walterra/ordito/commit/d0baa627aabdabd700b4ad67bc6550bde5e49252) - React interop bridges for incremental migration (#23): `defineIsland`/`mountIslands` (src/interop/islands.ts) embed ordito widgets in a foreign (e.g. React) page through `[data-ordito-island]` markers — mount-once-per-element tracking with idempotent re-scans, nested and dynamically rendered markers, configurable selector/attribute, and teardown through kernel scopes — and `adapt()` (src/interop/adapter.ts) wraps an external render function (`mount`/`update`/dispose lifecycle) into an ordito `TemplateResult` usable in `html`, with a documented update-in-place strategy (shallow props diff, remount fallback) or an explicit `remount: true` option, disposed via the owning effectScope. Both bridges are react-free seams: the React-side `useEffect` island pattern, the adapter-driven root render, and the mapping of the codemod's `ordito-debt` markers onto the bridges are documented in the module JSDoc.

- [#39](https://github.com/walterra/ordito/pull/39) [`3a85236`](https://github.com/walterra/ordito/commit/3a85236b3e204a1e1867c2cac3a50f1e85946584) - First-party testing utilities under a new `@orditojs/core/testing` export: `render()` mounts a view into a provided (or created) container and returns `{ container, dispose, unmount, handles, ...collectedHandles }` with typed handles to the signals/resources the view used, attached through an options-collector convention (`HandleCollector` — `collect`/`defineHandles`, spread onto the result, reserved-key guarded); `userEvent` (`click`/`type`/`select`/`clear`) dispatches real DOM events — full per-character keydown→input→keyup typing, synchronous and deterministic — so two-way bindings, listeners and submit flows run unmodified; `settle()` flushes the kernel scheduler to quiescence without sleeps (effect-run-hook activity detection, throws on runaway cascades) and `waitFor()` polls only after settled states with a wall-clock watchdog; the devtools tracing assertions (`startTracing`, `assertSelectiveWake`, `assertDomWriteBudget`) are re-exported so tests can say "this interaction woke exactly these effects". Zero runtime dependencies; jsdom stays a consumer-side devDependency, documented with a full eddo-style form fill + submit + server-error example. Closes #16.

- [#34](https://github.com/walterra/ordito/pull/34) [`6b5bfa0`](https://github.com/walterra/ordito/commit/6b5bfa0cb405a0eec28e7600a76fd37196269ba4) - feat(dom): virtualized/windowed keyed list rendering — `virtualKeyed(source, { key, estimateSize, overscan, viewport }, render)` renders only the visible range plus overscan of a huge source with keyed() identity discipline (surviving items keep their DOM nodes and focus; evicted items' templates are disposed), driven by an injectable signal-based `Viewport`; `windowedQuery(plan)` windows a lazy `query()` plan so only visible rows are materialized.

## 0.5.0

### Minor Changes

- [#24](https://github.com/walterra/ordito/pull/24) [`fd1678d`](https://github.com/walterra/ordito/commit/fd1678d9c7c2dafa359463d76b867fb418c177f5) - feat(arrow): dictionary-encoded fields decode into materialized columns — utf8 and primitive dictionaries, per-batch dictionary messages, ordered/unordered; closes the v0.4 "unsupported" limitation.

- [#26](https://github.com/walterra/ordito/pull/26) [`529d38f`](https://github.com/walterra/ordito/commit/529d38f319a08fb60b1f79c20b05434b2819b17f) - feat(devtools): FCTS conformance harness — assertSelectiveWake() and assertDomWriteBudget() turn design-plan §8's "change X wakes exactly {Y}" and wasted-update budgets into runnable assertions with precise failure messages; built strictly on startTracing().

- [#25](https://github.com/walterra/ordito/pull/25) [`0b1243b`](https://github.com/walterra/ordito/commit/0b1243bb9e320e2707c52588ce7d44d609e39d2a) - perf(dom): html() template-literal parse caching — each call site's markup is parsed once and reused across every invocation (including keyed list-item re-renders); parseCacheStats() makes the hit/miss behavior observable. Zero behavior change.

## 0.4.0

### Minor Changes

- [#7](https://github.com/walterra/ordito/pull/7) [`853aff7`](https://github.com/walterra/ordito/commit/853aff7fcf2c40341690d48b41cb42d754cbb342) - feat(arrow): first-party Arrow IPC stream reader — arrowTable() decodes primitive columns (bool/int/uint/float/utf8, validity bitmaps, multi-batch append) into zero-copy Tables; dev-only apache-arrow fixture generator; dictionaries documented as unsupported until v0.5.

- [#5](https://github.com/walterra/ordito/pull/5) [`6951933`](https://github.com/walterra/ordito/commit/6951933442b5ee4fe8274b7b3a0c31a55ee65b16) - feat(ssr): DOM-adopt hydration — `hydrate(root, component)` wires a template's bindings onto server-rendered markup instead of creating new nodes: structure elements keep their node identity, attribute slots bind onto the corresponding existing attributes, and text slots bind onto existing text nodes (or an inserted empty marker when the slot is not the parent's only text content), so signal updates, two-way inputs, and listeners are live immediately after hydration. Works for both `html()` templates and `compile()` factories, throws a clear "ordito: hydration mismatch at ..." error on structural mismatch (never a silent re-render), and composes with resource-cache state resumability — pair `hydrate()` with `rehydrate()` for flash-free first paint of resource-driven views.

- [#6](https://github.com/walterra/ordito/pull/6) [`02e715e`](https://github.com/walterra/ordito/commit/02e715e9130dbd68a2efe44bb9a04f71e41210b4) - feat(devtools): startTracing() — effect-run and DOM-write counters making "change X wakes exactly {Y}" and wasted-update budgets testable assertions (the FCTS primitive from design plan §8); effect runs are counted through a new internal kernel hook (effects are never wrapped) and DOM writes via a MutationObserver when a document exists, with zero overhead when no trace is active.

## 0.3.1

### Patch Changes

- [#2](https://github.com/walterra/ordito/pull/2) [`0a5d76d`](https://github.com/walterra/ordito/commit/0a5d76dcdd67326bb0da59a255838f075e8fcf79) - Add npm keywords for package-page discoverability, and adopt the changesets release pipeline (version PRs, OIDC trusted publishing with provenance, automated tags and GitHub releases) — matching the walterra/agent-tools release process.

## 0.3.0

- **ssr**: `renderToString` (server-side DOM serialization) and `dehydrate`/`rehydrate` (resource-cache state resumability — a client restores cache entries and renders fresh with no pending flash; JSON payload, validated before applying).
- **ipc**: the "ordito IPC" binary columnar wire format — `encodeTable`/`decodeTable` with zero-copy numeric columns (views into the same ArrayBuffer), 8-byte-aligned payloads, bool validity bitmaps, and a documented Arrow mapping for a future `@orditojs/arrow` adapter.
- **dom**: `surface(source, render, opts)` — canvas bindings driven by graph invalidation (clear + redraw per settled change, batched); testable via `ctxFactory`.
- **codemod** (dev tooling, `tools/codemod`): `transformSource` + CLI — useState→signal, useMemo→computed, useCallback→identity, React.memo/forwardRef→identity, useEffect→effect (debts flagged), useContext→bridged with debt; class components/HOCs/useReducer left with `ordito-debt` markers.
- **tests**: 172 total.

## 0.2.0

- **dom**: `keyed(source, { key }, render)` — keyed list reconciliation: stable-identity items keep their exact DOM nodes across reorder/insert/delete (focus and input state survive); evicted items' templates are disposed; duplicate keys throw.
- **compiler**: `parseMarkup` (pure string parser → program IR, no DOM during parsing) and `compile(markup)` — parse-once template factories with binding semantics identical to `html`.
- **data**: columnar data plane — `table()` (versioned handles, borrowed columns, zero-copy slice views) and `query()` (lazy `where/select/orderBy/limit/aggregate` plans, first-party engine, `window()` short-circuits past the window). The seam where the Arrow IPC adapter lands.
- **tests**: 126 total (keyed reconciliation, parser IR, compile/render equivalence, table borrowing/slicing, query correctness + short-circuit).

## 0.1.0 — first releasable version

- **kernel**: versioned signals (`signal`), pull-based derivations (`computed`) that run only when observed and only when a dependency changed, batched effects (`effect`, `batch`) with one flush per tick, scoped lifetimes (`effectScope`).
- **resource**: keyed async state with SWR semantics (`resource`, `invalidateResource`, `clearResourceCache`) — dedupe by key, stale-while-revalidate windows, background revalidation, abort-on-supersede, data kept across errors.
- **mutation**: transactions that declare what they invalidate (`mutation`), tracked `pending`, rethrow-without-invalidate on failure.
- **form**: a dependency-free schema builder (`object`, `string`, `number`, `boolean`, `refine`) and `createForm` — per-field validation on change, ranked error channel (client > async > server), version-stamp dirty tracking, async validators, submit transactions with server-error application, scope-clean `dispose`.
- **dom**: `html` tagged templates with runtime-compiled fine-grained bindings — no vDOM; two-way inputs, `on*` listeners, nested templates, list rendering; `component`/`mount` with per-invocation scopes and idempotent disposal.
- **tests**: 66 tests (node:test) covering kernel semantics, resource/mutation lifecycle, schema + form flows, DOM bindings (jsdom), and an end-to-end integration story. Typecheck-clean under `strict` + `noUncheckedIndexedAccess` + `exactOptionalPropertyTypes`.
