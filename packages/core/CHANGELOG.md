# Changelog

## 0.11.5

### Patch Changes

- [#184](https://github.com/walterra/ordito/pull/184) [`26596ff`](https://github.com/walterra/ordito/commit/26596ffc6f68eb1b8143a5c0d4c069b4c67d91a0) - Add host-theme integration for portals, React views, and charts, with documentation for Pi Roam and EUI/Kibana consumers.

## 0.11.4

### Patch Changes

- [#161](https://github.com/walterra/ordito/pull/161) [`d6761ac`](https://github.com/walterra/ordito/commit/d6761ace132b7b5e06f0158f589bf2491a9bb6b3) - fix(core): include the README and license in the next published npm package

  The README was added after 0.11.3 was published, so the existing npm tarball has no README. This patch release includes it, preserves the MIT license in the package, and adds a packaging guard.

## 0.11.3

### Patch Changes

- [#152](https://github.com/walterra/ordito/pull/152) [`8b23cbc`](https://github.com/walterra/ordito/commit/8b23cbc9c14a1d1c8cb307afc1f23d4da97a465d) - feat(forms): add `initialValues` baselines and event-driven touched tracking

  `createForm` now accepts `initialValues?: Partial<T>` for scalar, nested-object, and array fields. Initial values start clean, and `reset()` restores that baseline (or the existing empty baseline when omitted) while clearing touched, dirty, and error channels. Initialization does not run presence validation; normal edit validation and `validateAll()` apply as before. Dirty remains version-stamped, including changed-then-reverted edits.

  Field APIs expose `touch()`. Genuine DOM `input`/`change` events through core two-way bindings and `@orditojs/ui-components` `field()` text/checkbox controls mark only the bound field touched; programmatic writes, server updates, playback, and initialization do not. Input+change pairs avoid duplicate value writes, and reset invalidates stale async validation.

- [#150](https://github.com/walterra/ordito/pull/150) [`3c9e291`](https://github.com/walterra/ordito/commit/3c9e291078590eddf9d0d4137ac5bc626381f948) - fix(overlay): give overlay wrappers a z-index layer so portalled surfaces out-paint page stacking contexts (#149). Core's `overlay()` now sets a default `z-index: 1000` on its fixed wrapper — the actual stacking context, where a layer on the content cannot help — overridable with the new `zIndex` option (number or CSS value). In the kit, `popover()` layers its wrapper with a new `--oc-z-popover: 1005` variable (between `--oc-z-overlay` and `--oc-z-dropdown`, re-themeable) and `dropdown()` forwards `--oc-z-dropdown` to its wrapper, so both compose above sticky headers, sidebars, and transformed cards.

## 0.11.2

### Patch Changes

- [#144](https://github.com/walterra/ordito/pull/144) [`bc512dc`](https://github.com/walterra/ordito/commit/bc512dc795e90680dad6e6db748b2ec873f58cf8) - fix(core): `FieldApiFor`/`ArrayItemApi` no longer distribute over unions — a `boolean()` schema field (`FieldApiFor<boolean>`) used to resolve to `FieldApi<false> | FieldApi<true>`, whose intersected `value.set` took neither boolean, so boolean fields were untypewritable. The conditionals are tuple-wrapped; non-union value types are unaffected. Fixes the type half of #124.

- [#148](https://github.com/walterra/ordito/pull/148) [`0f11701`](https://github.com/walterra/ordito/commit/0f11701303f0485d73f79c019c1c3197d964f7f4) - docs: dual-instance guard now also suggests the import-map dedupe recipe

  The "More than one copy of @orditojs/core" console warning pointed only at the
  pnpm overrides mechanism. No-build/CDN pages have no package manager, so the
  warning (and the README's "Single core instance" section) now also cover the
  import-map recipe: pin every `@orditojs/*` specifier to one core version, with
  a `?deps=` pin on companions so their internal core import resolves to the same
  build. Detection behavior is unchanged — warn-once, no enforcement.

- [#145](https://github.com/walterra/ordito/pull/145) [`e6c52fb`](https://github.com/walterra/ordito/commit/e6c52fbb5d35c24d9c54d3ee06acf2d26c101ec5) - fix(core): text slots re-bind when a reactive value switches between a single template and a list (#131)

  A text-slot binding classified its child kind ONCE, from the first
  evaluation of the interpolated signal/computed: a value that peeked as an
  array became a list binding whose updates ignored any later non-array
  value, and a value that peeked as anything else became a text binding that
  stringified a TemplateResult to "[object Object]". A computed switching
  between a single TemplateResult and a TemplateResult[] (both directions)
  therefore rendered the wrong kind — "[object Object]" or a frozen list —
  after the switch.

  Text slots now re-bind on a kind change, in both directions: single text,
  a bare TemplateResult, and lists re-enter with proper teardown (leaving a
  list disposes its item templates; re-entering a list resumes the
  identity-based node reuse). The stable-kind path keeps its semantics — a
  computed of strings is still a text effect and a signal of an array is
  still a list — and the switching bookkeeping only runs when a reactive
  slot actually notifies, never on the unchanging skeleton build. The
  compiled factories in `compile()` mirror the runtime and got the same fix.

- [#141](https://github.com/walterra/ordito/pull/141) [`fdd5193`](https://github.com/walterra/ordito/commit/fdd5193c3ceef44f14dc04c2d55ac2dfada00669) - feat(core): `Resource.fetching` — a reactive inflight flag for any fetch (#122)

  `ResourceState` carried status/data/error/updatedAt but no fetching flag, so
  a background revalidation over fresh data committed no observable state change
  and consumers could not tell idle from revalidating (react-query's
  `isFetching`). Each cache entry now carries a dedicated kernel signal that
  goes up when ANY fetch starts — initial load, swr-window revalidation, or
  `refresh()` — and comes down when it settles, success or error.

  Exposed as `Resource.fetching: { (): boolean; peek(): boolean }`: a tracked
  read that records a dependency and wakes effects on both transitions, plus an
  untracked peek. It is deliberately a separate read, not a `ResourceState`
  field, so revalidating over fresh data stays observable without committing
  state — data identity is unchanged across revalidations.

  Fixes #122.

## 0.11.1

### Patch Changes

- [#136](https://github.com/walterra/ordito/pull/136) [`949a16f`](https://github.com/walterra/ordito/commit/949a16ff6eb54eaae89f29d0959c82963fe48413) - fix(interop): mountIslands now matches a marker on the scan root itself

  `querySelectorAll` never includes the element it is called on, so when the
  scan root carried the `data-ordito-island` marker — the natural host
  pattern of a framework mounting an island into its own container ref —
  the island was silently skipped. The scan now matches the root before
  descending; `mountIslands(el)` behaves like `mountIslands()` for a
  marker-carrying `el`. Fixes #135.

## 0.11.0

### Minor Changes

- [#107](https://github.com/walterra/ordito/pull/107) [`01d8635`](https://github.com/walterra/ordito/commit/01d8635a5ebd6f1da4d7a3bf94acc48e9742581e) - feat(data): `createGrid` groupBy (#100) — `groupBy: { column, aggregate? }` turns `grid.windowed` items into a discriminated union of group headers (`{ kind: "group", key, label, rowIds }`) and rows (`{ kind: "row", row }`), so grouped tables (e.g. a todo list grouped by context with a per-group aggregate) window through `virtualKeyed` like any other list: headers count in `count()`/`slice()`, keys are stable (`String` of the group column value) across sort changes, group order follows the grid's sort/filter state, and `toggleGroup()` collapses a group to its header. Without `groupBy`, windowed items remain exactly the plain rows — grouping is purely additive.

- [#108](https://github.com/walterra/ordito/pull/108) [`9e5699a`](https://github.com/walterra/ordito/commit/9e5699a544784174409ac238d4c638e1579da35e) - feat(dom): opt-in overlay() dismissal — outside-click and Escape with onDismiss/isTargetOutside/stopEscape; ui-components popover() forwards the options (#93)

- [#125](https://github.com/walterra/ordito/pull/125) [`86b393d`](https://github.com/walterra/ordito/commit/86b393d6202527fb15e696b8b2a5473bcec688bd) - feat(core): per-entry resource cache eviction (#120) — `evictResource(key)` drops a single cache entry (returning whether it was removed), and `evictOldestResources(prefix, keep)` bounds a keyed cache's growth per prefix by evicting all but the `keep` most-recently-settled entries under a key prefix, ordered by `updatedAt` with insertion-order tie-breaks. Eviction never rips out a live optimistic write: entries held by a mutation run are refused (single-key) or skipped entirely without consuming the keep budget (prefix sweep). An evicted entry's inflight fetch is aborted with its late settle discarded, mirroring `clearResourceCache`; never-settled entries (`updatedAt === 0`) are evicted first, outside the keep budget, since they carry no server truth and re-joining a key simply refetches. Both functions are exported from the top-level barrel and the `@orditojs/core/resource` entry alongside `clearResourceCache`.

- [#114](https://github.com/walterra/ordito/pull/114) [`e2c7ea7`](https://github.com/walterra/ordito/commit/e2c7ea74f1aa9cddfa42c3bec5bbc0a261d241bd) - feat(core): resources and `mutation().pending` expose the Versioned subscription surface (#113) — `Resource<T>` now extends `Versioned`: `subscribe()` + a live monotonic `version`, passed through from the entry's kernel state signal. Framework adapters can now subscribe to async data directly (`useSyncExternalStore(res.subscribe, res.peek)` in React, Svelte stores, Vue refs) instead of bridging through a tracked-read effect. `Mutation.pending` widens from `{ (): boolean; peek(): boolean }` to `Versioned & { (): boolean; peek(): boolean }`: the same subscription surface, with the writers (`set`/`update`) deliberately excluded — resources and pending flags are owned by the fetch/mutation pipeline and must not be writable by consumers.

- [#111](https://github.com/walterra/ordito/pull/111) [`6af008f`](https://github.com/walterra/ordito/commit/6af008fcbe27be9099093e3a1967ca61cbc70034) - feat(stream): per-message segmentation on `stream()` — `tail` (live text since the last boundary), `segments` (committed message snapshots), `mark()` (commit the current tail at a message boundary; empty tails commit nothing), and `discard()` (hide an aborted partial from the per-message views while keeping it in the full-turn `text`). Boundaries drain the pending chunk queue first, so no chunk lands on the wrong side of a boundary, and the drain replaces the scheduled flush — chunk batching and wake counts are unchanged.

- [#105](https://github.com/walterra/ordito/pull/105) [`4ca7046`](https://github.com/walterra/ordito/commit/4ca7046fec6dc5cf19169706b82f5963205159ea) - feat(dom): `ref` binding directive for templates — `html\`<div ref=${(el) => ...}>\``calls the callback with the element when the template is instantiated and with`null`when the owning template is disposed (or runs the cleanup function the callback returned, if any). Works on any element in the template (not just the root), fires once per appearance inside`keyed()`lists and cleans up exactly once on eviction, cascades with nested templates, and is supported by`compile()` factories too. The attribute itself is stripped from the DOM. Closes #98.

### Patch Changes

- [#117](https://github.com/walterra/ordito/pull/117) [`38ea9c8`](https://github.com/walterra/ordito/commit/38ea9c8715ad496a07e578e54d0b5ae475926338) - fix(dom): `draggable()` keyboard mode no longer grabs on keys pressed on nested interactive controls (#106) — the keydown handler now ignores events whose `target` is not the draggable element itself, so Enter/Space on a card's buttons, checkboxes, or popover triggers activates only that control and never starts an unintended keyboard grab. Grabbing is unchanged when the card itself is focused (Space grab, arrows target zones, Enter commits, Escape cancels).

- [#118](https://github.com/walterra/ordito/pull/118) [`547fd39`](https://github.com/walterra/ordito/commit/547fd392d8f77f458b4accaca8f6b9ba1a6a6e56) - fix(core): `createForm` array fields now work when declared with `.optional()`, and empty arrays validate (#73). `array(item).optional()` keeps the internal array brand and item schema on its `undefined`-tolerating wrapper, so `buildNode` builds a real `ArrayNode` — the field handle carries `addItem`/`removeAt`/`items` as its `ArrayFieldApi` type always claimed (it used to silently become a scalar field with none of them). Separately, an array field's `readValue()` now always yields an array instead of vanishing when empty: `collect()` reports an empty array field as `[]`, so an empty REQUIRED array validates as an empty array (previously the key disappeared and `validateAll()` failed with "Expected an array" forever), and an empty optional array collects as `[]`, which its schema accepts. Scalar fields keep their omit-when-undefined behavior. Closes #73.

- [#105](https://github.com/walterra/ordito/pull/105) [`4ca7046`](https://github.com/walterra/ordito/commit/4ca7046fec6dc5cf19169706b82f5963205159ea) - fix(core): re-export `DEFAULT_ROW_ID_COLUMN` from the package barrel (it was declared in `data/grid.ts` and used as the `GridOptions.idColumn` default, but missing from `src/index.ts`, so consumers had to hardcode `"$rowId"`). The barrel-drift guard's data-module check now covers VALUE exports as well as types — that check would have caught this class of gap (it previously only pinned top-level names, which cannot notice an export that was never there). Closes #101.

- [#126](https://github.com/walterra/ordito/pull/126) [`35d7941`](https://github.com/walterra/ordito/commit/35d7941fe34b855b26e8b8eb6f11bb0ac2de2440) - fix(core): a read woken by a fetch's own settle commit no longer fires a background refetch (#123). With the default `swr: 0`, the effect pass that the settle commit wakes re-read data that had just settled and — the zero-length window having already expired — answered with a second background fetch whose own settle woke the pass again: doubled traffic, and (because the stale mark commits too) a wake that could cascade into an unbounded refetch loop while an effect stayed subscribed. `resource()` now suppresses that settle-triggered re-read within the same effect pass: reads inside the commit's flush return the just-settled state untouched (no stale mark, no refetch), scoped to `swr: 0`. Any later read still revalidates per the swr window exactly as before; explicit `refresh()` and `invalidateResource()` bypass the tracked read path and are unaffected; a nonzero `swr` window is unchanged. The public default stays `swr: 0` — a pure bug fix, hence a patch.

- [#112](https://github.com/walterra/ordito/pull/112) [`b191daa`](https://github.com/walterra/ordito/commit/b191daa06f6df611c7b04b94668901c7df2987ab) - fix(kernel): instance identity guard (#103) — core stamps a well-known runtime registry (`Symbol.for("@orditojs/core")`) at load and `console.warn`s ONCE when a second copy of core loads in the same runtime, with the dedupe recipe (package-manager override). The dual-instance failure (effects registered on one copy never retriggering signals on the other) used to be silent; now it surfaces at load. Detect-and-warn only — no behavior change, one check per module evaluation, never on the reactive hot path.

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
