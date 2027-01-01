# ordito

**One reactive graph from server cache to pixel.** A 2027-style web UI framework: fine-grained state, keyed async resources with SWR semantics, schema-native forms, and a zero-vDOM tagged-template runtime. **Zero runtime dependencies** — the kernel, data layer, form layer, and DOM layer are all first-party.

```ts
import { signal, computed, resource, mutation, object, string, html, mount } from "@orditojs/core";

const search = signal("");

// Remote state is a node: keyed, deduped, stale-while-revalidate.
const users = resource(
  async (abort) => (await fetch(`/api/users?q=${search()}`, { signal: abort })).json(),
  { key: "team", swr: 60_000 },
);

// The view is bindings, not a tree you re-render.
const rows = computed(() =>
  (users().data ?? []).map((u) => html`<li>${u.name}</li>`),
);

const view = html`
  <section>
    <input placeholder="Search…" value=${search} />
    <ul>${rows}</ul>
  </section>
`;
mount(view, document.body);
```

## Documentation

The [documentation home](docs/index.md) contains the [getting started guide](docs/getting-started.md), [core concepts](docs/core-concepts.md), [package overview](docs/packages.md), [API map](docs/api.md), and [repository examples](docs/examples.md). Package READMEs remain package-facing entry points; the docs tree provides the fuller guides and links back to the source and examples.

The [contribution policy](CONTRIBUTING.md) explains how to propose changes through issues and when pull requests are authorized.

Host integration: [host theming](docs/host-theming.md), [agent checklist](docs/agent-host-integration.md), [Pi Roam recipe](docs/recipes/pi-roam.md), and [Kibana/EUI recipe](docs/recipes/kibana-eui.md).

## The model

Three layers, one graph:

| Layer | What it is | Entry points |
|---|---|---|
| **Kernel** | Versioned signals, pull-based `computed` (runs only when observed, only when a dependency changed), effects batched into one flush per tick, `effectScope` lifetimes. | `signal`, `computed`, `effect`, `batch`, `effectScope` |
| **Resource** | `resource()` is a keyed signal that fetches: same key = one request, one cache entry. SWR windows, background revalidation, abort-on-supersede, optimistic mutations that declare what they invalidate. | `resource`, `mutation`, `invalidateResource`, `clearResourceCache` |
| **Form** | The schema *is* the state: per-field validation on change, one ranked error channel (client > async > server), dirty tracking via version stamps, submit as a transaction that applies server field errors. | `object`/`string`/`number`/`boolean`, `createForm` |
| **Dom** | `html` tagged templates compiled at runtime into fine-grained bindings — no vDOM, no diffing. Two-way inputs, `on*` listeners, nested templates, list rendering. Every binding lives in a kernel scope; `dispose()` tears it all down. | `html`, `component`, `mount`, `keyed` |
| **Compiler** | Parse markup once into a program IR (pure string work), instantiate with identical binding semantics — no DOM during parsing. | `compile`, `parseMarkup` |
| **Data** | Columnar tables as versioned handles; borrowed columns, zero-copy slices, lazy query plans with a first-party engine. | `table`, `query` |
| **SSR** | String rendering, resource-cache state resumability (`dehydrate`/`rehydrate`), and DOM-adopt hydration that wires bindings onto server markup while preserving node identity. | `renderToString`, `dehydrate`, `rehydrate`, `hydrate` |
| **Arrow / IPC** | A versioned binary wire format (`encodeTable`/`decodeTable`) with zero-copy numeric columns for worker/transport boundaries. The Arrow IPC reader lives in the companion package **`@orditojs/arrow`** (`arrowTable`). | `encodeTable`, `decodeTable`, `roundTripTable` |
| **Devtools** | Effect-run and DOM-write counters making "changing X wakes exactly {Y}" a testable assertion; zero overhead when no trace is active. | `startTracing` |

**`swr` windows and optimistic writes.** `swr` defaults to `0`: cached data is stale the moment it settles, so every tracked read fires a background refetch — and a refetch that resolves after an optimistic write overwrites it ("my optimistic update randomly reverts"). While a `mutation({ optimistic })` run's writes are live, their keys are held against revalidation (any inflight refetch is aborted; invalidations mark stale without refetching) and revalidate when the run settles — commit flows through your `invalidates`, rollback re-fetches the truth. Opt out per mutation with `holdRevalidation: false`. For keys that accept optimistic writes, still prefer a nonzero window sized to your server's settle time — e.g. a chat page pinning `swr: 30_000` on its message resources while optimistic appends and streamed deltas race background revalidation. Standalone `updateResource` writes are not transactions and get no hold.

**Subscribing from outside the graph.** Resources implement the kernel's `Versioned` surface: `subscribe()` (untracked listener, returns unsubscribe) and a live monotonic `version`, passed through from the entry's kernel signal. Framework adapters can plug straight in — `useSyncExternalStore(res.subscribe, res.peek)` in React, `subscribe` in Svelte stores, a source in Vue refs — no effect-and-scope bridge, and no writer: resource state is only written by the fetch pipeline and `updateResource()`. `mutation().pending` carries the same `subscribe`/`version` surface (`set`/`update` deliberately excluded) so external stores can watch a mutation's pending flag too.

## Binding rules (the whole contract)

An interpolated value in `html` is, by context:

1. **Signal/Computed** → reactive binding (text: `textContent`; attribute: set/remove; `<input value>`/`<textarea value>`: two-way).
2. **Plain function** → event listener on `on*` attributes (`onclick` → `click`).
3. **TemplateResult** → nested insertion.
4. **Array** → list rendering. For lists that change over time, use `keyed(source, { key }, render)` to reconcile by stable identity — surviving items keep the exact same DOM nodes (moved, never re-created), so focus, input state, and live bindings survive reorder/insert/delete. **Nested lists:** a reactive source updates its own list only — an unchanged key never re-runs `render`. A nested `keyed()` source must be a `computed` re-derived from the top-level reactive source by key (a plain array off the item is captured once and goes stale), and content that must update for an unchanged key must go through bindings or the key itself. See `packages/core/examples/nested-keyed.ts`.
5. **Anything else** → `String(value)`.

## Troubleshooting

### “My nested list doesn’t update when the parent changes”

`keyed()` renders an item once per appearance: when a key survives a reconcile the entry is reused and `render(item)` never runs again. A nested `keyed()` built from a plain array captured off the item (e.g. `column.groups`) is therefore frozen at first render — upstream data changing under an unchanged key can’t reach it. Fix, in two parts:

1. Re-derive every nested source from the top-level reactive source by key, so it is a `computed` the inner `keyed()` observes: `computed(() => board().find((c) => c.name === column.name)?.groups ?? [])`. This propagates **structure** — inserts and evictions.
2. Render mutable **content** through a binding: a `computed` interpolated in the item template, or the mutable field as part of the key (which recreates the item, losing its DOM state). Content under an unchanged key does not update from source changes alone.

The full rule is in `keyed()`’s JSDoc; a working two-level example is in `packages/core/examples/nested-keyed.ts`.

## Server rendering

```ts
// Server
const payload = dehydrate();            // snapshot the resource cache
const markup = renderToString(view);    // data already present — no pending flash

// Client
rehydrate(payload);                     // restore cache state
const dispose = hydrate(root, () => view); // bind onto the existing markup,
                                           // node identity preserved, mismatch throws
```

`hydrate()` reuses the server's elements: signals, two-way inputs, and listeners are live immediately, and structural mismatch throws a clear error instead of silently re-rendering.

## Data on the wire

- `table()` / `query()` — the columnar in-memory contract: borrowed columns, zero-copy `slice()` views, lazy plans.
- `createGrid()` — the headless UI grid: sort/filter/selection/pagination/visibility as plain signals, a lazy `windowed` source (`count()` + `slice()`) that `virtualKeyed()` windows directly, and `groupBy: { column, aggregate? }` (#100): windowed items become `{ kind: "group", key, label, rowIds } | { kind: "row", row }` — group headers window and key like rows (stable `String`-derived keys, group order follows the sort, `aggregate(rows)` labels the header), and `toggleGroup()` collapses a group to its header. Without `groupBy`, items are exactly the plain rows.
- `encodeTable` / `decodeTable` / `roundTripTable` — ordito's own versioned binary wire format: zero-copy numeric columns, bool validity bitmaps, and a documented Arrow mapping for the transport seam between workers/servers.
- **`@orditojs/arrow`** (companion package) — `arrowTable(bytes)` decodes an Arrow IPC stream (primitive types, utf8, dictionary encoding, validity bitmaps, multi-batch append) into a `Table`; numeric columns are typed-array views into the input buffer. `rawTable()` in core is the public seam for adapter authors.

## Streaming chat/assistant text

`stream()` is an append-only reactive text buffer with a ResourceState-shaped status channel: `send()` streams a response into `text` (chunks batch through the scheduler — N chunks in a microtask cost ONE recompute), `abort()` mid-stream keeps what arrived, and `transform` unwraps transport framing (SSE `data:` lines, JSON deltas). Agent runs emit several assistant messages per turn (text → tool calls → results → final text), and the buffer layers per-message views over the whole-turn accumulation without resetting it (#97):

```ts
const s = stream();
s.push("Hello "); s.push("world");   // message 1 streams into tail
s.mark();                            // boundary → segments: ["Hello world"], tail resets
s.mark();                            // a tool-call message: no text, commits nothing
s.push("! Done");                    // final message streams into tail
s.discard();                         // hide an aborted partial — stays in text, never rendered
s.text();                            // "Hello world! Done" — the FULL turn, intact
```

`mark()` drains the pending chunk queue before committing, so no chunk can land on the wrong side of a boundary, and the drain replaces the scheduled flush rather than adding a wake — the streaming-markdown renderer's wake discipline is unaffected. `discard()` hides an aborted partial message from the per-message views while keeping the full-turn buffer.

## Also in the box

- **Drag and drop** — `draggable()` / `dropZone()`: drag sources (payload getter or value, optional drag-handle selector) and drop targets (signal-driven highlight class, `accept` filter). Payloads travel as opaque registry tokens — never serialized — and every draggable gets a keyboard move mode (Space grabs, arrows target zones in document order, Enter commits the drop, Escape cancels), so the same move is mouse-free. All listeners are scope-managed: disposal (explicit or via the kernel scope) removes every one.
- **Canvas surfaces** — `surface()` bindings redrawn by graph invalidation, not per-point listeners.
- **Reactive timelines** — `timeline()` in `@orditojs/animation` provides a reactive clock with play/pause/seek/reset, looping and holds; define animations with `computed()` over `time`.
- **Codemods** (dev tooling) — `tools/codemod` mechanically transforms React hooks to ordito primitives and flags the rest with debt markers.
- **Graph tracing** — `startTracing()` counts effect runs per effect and DOM mutation records; assert that changing one signal wakes exactly the effects that read it.

## Testing

`@orditojs/core/testing` is first-party and zero-dep: `render()` (typed handle collection), real-event `userEvent`, deterministic `settle()`/`waitFor`, and tracing assertions — no sleeps, no flaky timers. The companion **`@orditojs/testing`** (`packages/testing`) layers `@testing-library/dom` on top: `renderWith()` returns the container bound to RTL's full query surface (`getByRole`, `findByText`, `within`, …), with `findBy*` polling through `settle()` rather than timers — ergonomic queries, still fully deterministic. See the package README for the settle discipline and when to use core's vs RTL's `userEvent`.

## Forms in 30 seconds

```ts
const schema = object({ name: string().min(2), email: string().email() });
const form = createForm(schema, {
  url: "/api/invites",
  initialValues: { name: "Ada", email: "ada@example.com" },
});

html`
  <input value=${form.fields.name.value} />
  <small>${form.fields.name.error}</small>
  <button disabled=${form.busy} onclick=${() => form.submit()}>Invite</button>
`;
```

- `initialValues` is a form-instance baseline (not a schema default), including nested objects and arrays. Construction starts clean; `reset()` restores that baseline and clears touched, dirty, and error channels. Initialization does not run presence validation; normal edit validation and `validateAll()` apply as before. Without it, reset keeps the existing empty-value behavior.
- `fields.x.error` is one channel: client validation beats async validation beats server errors; a `422 { errors: {…} }` response patches it with zero mapping code.
- Genuine DOM `input`/`change` events through two-way bindings mark the bound field touched; `fields.x.touch()` is available for explicit control wiring. Programmatic `value.set()`, `setValues()`, server updates, and initialization do not mark touched.
- `fields.x.dirty` is a version comparison — free, and it survives changed-then-reverted edits.

## Known limits

- Unkeyed `html` array interpolation re-renders the whole list on change — use `keyed` for lists that change.
- Template compilation is runtime, not build-time (no compiler step required, by design).
- `hydrate()` reuses the server's markup: structural mismatch throws; it never silently falls back to a client render.
- Arrow support (in `@orditojs/arrow`) covers primitive types, utf8, and dictionary encoding; big-endian streams are rejected.

## Repository layout

pnpm workspace monorepo, released with changesets (each package published from `release.yml` with OIDC provenance):

```
packages/core          @orditojs/core          — the framework (barrel + deep entry points, see below)
packages/animation     @orditojs/animation     — reactive timeline playback (peer of core)
packages/arrow         @orditojs/arrow         — Arrow IPC stream reader (peer of core)
packages/icons         @orditojs/icons         — tree-shakable icon components (peer of core)
packages/markdown      @orditojs/markdown      — first-party markdown renderer (CommonMark + GFM, sanitized)
packages/ui-components @orditojs/ui-components — component kit: button, modal, dropdown, popover, tabs, field, navbar
packages/testing       @orditojs/testing       — testing companion: RTL-dom queries over core's deterministic primitives
```

### Core entry points

`@orditojs/core` ships a full barrel (`@orditojs/core`) plus deep entry points that mirror the module layout. The barrel and the deep entries serve the **same** built modules — pick by reach, not by behavior:

| Import | Surface |
| --- | --- |
| `@orditojs/core` | everything |
| `@orditojs/core/kernel` | signals, computed, effects, batch/schedule, scopes, async context — the smallest floor |
| `@orditojs/core/dom` | html templates, mount, keyed, surfaces, virtualization, portals/overlays, lazy, error boundaries |
| `@orditojs/core/data` | table, query, grid |
| `@orditojs/core/resource` | keyed resources, cache, mutations |
| `@orditojs/core/form` | schemas + `createForm` |
| `@orditojs/core/portal` | just portals/overlays |
| `@orditojs/core/lazy` | just lazy boundaries |
| `@orditojs/core/testing` | first-party deterministic test helpers |

Bundlers tree-shake the barrel (`sideEffects: false`), so the barrel import costs nothing extra — but deep entries are the story for consumers **without** a bundler (or with a conservative resolver): plain `import { signal } from "@orditojs/core/kernel"` in Node resolves straight to the kernel module, no build step. Each entry is typed; an entry-resolution guard (`packages/core/test/deep-exports.test.ts`) pins every entry against the built dist.

## Single core instance — companions peer-depend on core

Every companion package (`animation`, `arrow`, `icons`, `markdown`, `testing`, `ui-components`)
declares `@orditojs/core` as a **peer dependency**, range `^0.11.0`:

```
peerDependencies:  "@orditojs/core": "^0.11.0"            # what YOUR app must provide
devDependencies:   "@orditojs/core": "workspace:^"        # what CI tests against (built in-repo)
```

The kernel's identity is load-bearing — signals and effects only interact within
ONE module instance of core — so your app must pin exactly one core version and
every companion must share it. The peer declaration makes that the installer's
job instead of silently installing a second, version-pinned copy under a
companion (the failure mode: companions register effects on their own core copy
that never retrigger your signals — empty renders, no error). Core's
`peerDependenciesMeta` is deliberately absent: every companion is non-functional
without core, so it is never an optional peer.

**What the range means.** CI builds and tests each companion against the
workspace core (that is the version the range is "tested against"). The range is
deliberately strict-to-current-minor (`^0.11.0`): the ecosystem is pre-1.0.0, so
no range is claimed across minor boundaries. A core minor release (e.g. 0.12.0)
falls OUT of the range by design — a CI guard (`packages/core/test/peer-range-guard.test.ts`)
then fails and the fix is a deliberate re-pin of the companions' range (after
re-running the companion suites), not a widening.

**Dedupe recipe for strict installers (pnpm).** If your app pins a core version
the companions' peer range can't satisfy (e.g. you bump core to 0.11.x), dedupe
the whole tree onto your version and re-test:

```yaml
# pnpm-workspace.yaml
overrides:
  '@orditojs/core': '<the version your app pins>'
```

then reinstall. Core minor bumps require this host-side reconciliation until the
companions ship a widened range. As a safety net, core stamps a
well-known runtime registry (`Symbol.for("@orditojs/core")`) at load: if a
SECOND core instance loads anyway, it `console.warn`s once with this recipe —
detect-and-warn only, no behavior change.

**Dedupe recipe for no-build / CDN consumers (import maps).** Browsers have no
package manager: two `esm.sh` URLs are two module instances **even at the same
version** (`https://esm.sh/@orditojs/core@0.11.1` and its internal
`.../es2022/core.mjs` build are different specifiers, and `?deps=` pins produce
yet another URL). An import map gives every specifier one resolved URL, so the
whole app — core and companions — shares one kernel:

```html
<script type="importmap">
{
  "imports": {
    "@orditojs/core": "https://esm.sh/@orditojs/core@0.11.1",
    "@orditojs/charts": "https://esm.sh/@orditojs/charts@0.1.0?deps=@orditojs/core@0.11.1"
  }
}
</script>
<script type="module">
  import { signal } from "@orditojs/core";
  // companions resolve their core through the SAME map entry
</script>
```

Pin every `@orditojs/*` specifier to one core version in the map (the `?deps=`
query on companions makes *their* internal core import resolve to the pinned
build). As with strict installers, the runtime guard above still catches any
slippage — two instances still `console.warn`.

## Development

```sh
pnpm install        # workspaces; dev deps only (typescript, jsdom, changesets)
pnpm run build      # builds every package (core, then arrow)
pnpm run typecheck  # tsc --noEmit per package
pnpm test           # build + node --test per package (Node ≥ 23.6 runs the .ts sources natively)
npx changeset      # add a changeset to any PR that changes shipped behavior
```

Package-local work: `pnpm --filter @orditojs/core <script>` (or `--filter @orditojs/arrow`).

For contributor and AI coding-agent conventions — hard rules, release discipline, verify-first expectations — see [AGENTS.md](AGENTS.md).

## License

MIT