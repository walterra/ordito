# ordito — 1,000,000-row typed-array data explorer

A data-grid explorer that pushes ordito's data plane to its limit: **one
million rows**, filtered, sorted and scrolled entirely client-side — no
bundler, no chart/table library, no vDOM, no runtime dependencies.

![the explorer](screenshot.png)

## What it demonstrates

- **The columnar data plane at scale.** A seeded generator
  (`scripts/generate-data.mjs`, mulberry32 PRNG — attribution below) writes
  1,000,000 sensor readings (~26.7 MiB) as an **ordito IPC buffer**
  (`encodeTable`). The browser `fetch`es it and `decodeTable()`s it into
  **zero-copy typed-array views** over a single `ArrayBuffer`.
- **Current ordito APIs.** The example is rebased onto current `main` and uses
  `Resource.fetching` for reactive loading/refresh state, plus streamed byte
  progress with an indeterminate spinner fallback. The immutable dataset
  uses `swr: Infinity` so an idle explorer does not refetch a 26.7 MiB buffer;
  the refresh button still exercises `resource().refresh()` and the fetching
  flag. `effectScope()` and mount disposers make repeated mounts safe.
- **Filter + sort as one computed.** Filter state (value range, sensor,
  site, status mask) and sort state are plain immutable records in
  `signal`s. One `computed` runs the whole query: a **single pass** over the
  typed arrays producing an `Int32Array` of matching row indices, then an
  optional sort of that index set. Timings are reported in the HUD rather
  than presented as portable benchmark claims.
- **Virtualized scroll.** ordito's `virtualKeyed` renders only the visible
  window plus overscan; rows scrolled out are disposed. The windowed source
  materializes only what's on screen — the DOM never sees more than a few
  dozen of the 1M rows.
- **Scroll anchoring under filter/sort changes.** Changing the filter
  renumbers the result set. The app remembers which *row* (by stable row
  id) the viewport top was showing and restores the scroll so that row is
  on top again — a linear scan over the `Int32Array` index set is the entire
  mechanism. Rows filtered away fall back to the top.
- **Column resize.** Drag the edge of any header, or focus it and use the
  arrow keys. Widths are a `signal` feeding one CSS custom property
  (`--cols`) shared by the header and every row.
- **orditojs.dev theme.** The stylesheet uses the website's ink/linen tokens,
  Newsreader/IBM Plex typography, hairline panels and amber accent. The
  `--mr-*` aliases inherit site tokens when present and provide standalone
  dark/light fallbacks, so the same page works in both hosting modes.
- **Perf HUD and resource state.** A panel reports dataset size, decode time,
  filter/sort/total query time, match count, rendered-window size and the
  reactive resource state.

## How to run the standalone example

Prerequisites: Node ≥ 23.6, pnpm (via `corepack enable`).

```sh
# repo root
corepack enable
pnpm install --frozen-lockfile
pnpm run build                      # produces packages/core/dist/

# generate the 1M-row dataset (deterministic; ~26.7 MiB)
node examples/million-rows/scripts/generate-data.mjs

# serve the demo (http://localhost:4173)
node examples/million-rows/server.mjs
```

`server.mjs` is a zero-dependency static server with a prefix allowlist:
`/_core/*` → `packages/core/dist/`, everything else → this directory. The
browser resolves `@orditojs/core` through `/ordito-core.js`, a small adapter
that re-exports the workspace build. Use `PORT=8080 node server.mjs` to pick
another port. `createDemoServer()` is also exported for tests; importing the
module does not start a listener.

For a smaller e2e fixture, the generator accepts an explicit row count and
output path:

```sh
node examples/million-rows/scripts/generate-data.mjs \
  --rows 1000 --out /tmp/million-rows-e2e.bin
```

## Tests and UI e2e hooks

```sh
node examples/million-rows/scripts/generate-data.mjs   # once for the full demo
node --test "examples/million-rows/test/*.test.mjs"
```

- `test/engine.test.mjs` — pure, DOM-free: generator determinism, dataset
  structure, filter correctness against a brute-force reference, sort
  orderings for every column, the anchor scan, and a full IPC round trip
  (encode → decode → query).
- `test/app-smoke.test.mjs` — boots the real browser app in jsdom against a
  small generated dataset, then filters, toggles a status chip and sorts.
  It uses `waitFor()` rather than fixed sleeps.
- `test/resource-state.test.mjs` — verifies `Resource.fetching` during the
  initial load and a manual refresh, and checks clean mount disposal.
- `test/loading-progress.test.mjs` — verifies streamed byte progress updates
  in place and the indeterminate spinner fallback for non-streaming responses.
- `test/prepare-static.test.mjs` — verifies both static preparation modes,
  including the website import map and self-contained asset output.
- `test/server.test.mjs` — verifies the importable development server and its
  ephemeral-port API used by browser e2e harnesses.

For real-browser e2e tests, the page exposes stable hooks rather than relying
on generated class names or row positions:

| Hook | Purpose |
| --- | --- |
| `[data-testid="million-rows-explorer"]` | mounted root; also has `aria-busy` and `data-fetching` |
| `[data-testid="loading"]`, `[data-testid="error"]` | resource states |
| `[data-testid="loading-progress"]`, `[data-testid="loading-spinner"]` | download progress and fallback activity |
| `[data-testid="resource-state"]` | `ready` / `refreshing` |
| `[data-testid="row"]`, `[data-row-id]` | visible virtualized rows and stable identity |
| `[data-testid="match-count"]`, `[data-testid="match-line"]` | query result counts |
| `[data-testid="filter-min"]`, `[data-testid="filter-max"]` | value filters |
| `[data-testid="filter-sensor"]`, `[data-testid="filter-site"]` | categorical filters |
| `[data-testid="status-ok"]`, `status-warn`, `status-fault` | status chips with `aria-pressed` |
| `[data-testid="sort-<column>"]`, `[data-sort-key]` | sortable header buttons |
| `[data-testid="column-resizer"]` | pointer/keyboard column resizing |
| `[data-testid="table-scroll"]` | virtualized scroll container |
| `[data-testid="refresh"]`, `[data-testid="reset"]` | resource refresh and reset |
| `[data-testid="theme-toggle"]` | dark/light theme control |

`mountExplorer(root, options)` is exported for hosts and tests. It accepts
`dataUrl`, `resourceKey`, and `fetchImpl` overrides; the module also
auto-mounts `[data-ordito-explorer]` elements. `disposeAllExplorers()` is
available for test cleanup. Use seeded fixtures and condition-based waits;
do not assert wall-clock timings in UI tests.

## Prepare a static demo page

The same source can be prepared as static files for `orditojs.dev` or any
other static host. No Node server is needed in the deployed page.

### Website mode

```sh
node examples/million-rows/scripts/prepare-static.mjs \
  /path/to/orditojs-dev/public/examples/million-rows
```

This copies only the public HTML/JS/CSS and the IPC dataset. It rewrites the
stylesheet, app and dataset URLs to absolute `/examples/million-rows/...`
paths, so the page works with Astro's `trailingSlash: never`. The import map
uses the website's existing `/ordito-core.js` facade and includes the matching
`@orditojs/core-original` entry required by that facade. The page uses the
website's existing `/theme.js`.

Add `public/examples/million-rows/` to the website's generated-file ignore
rules and run this preparation during its build/sync step, using the same
ordito checkout/ref as the documentation sync so the facade version matches.
The resulting page
can be linked at `/examples/million-rows/` (the absolute asset URLs also work
at the slash-less URL). Do not copy the example's `ordito-core.js` over the
website facade. If embedding the app in an Astro layout instead of using the
prepared standalone HTML document, reuse the layout's import map and omit a
second theme script/import map.

### Self-contained static mode

```sh
node examples/million-rows/scripts/prepare-static.mjs \
  /tmp/million-rows-static --standalone \
  --data /tmp/million-rows-e2e.bin
```

This copies the built core JavaScript and theme controller and rewrites the
import map to `/_core/index.js`. Serve the resulting directory with any static
file server; it is also a convenient fixture for browser e2e tests. Omit
`--data` to generate the full 1M-row dataset automatically. Use `--base-path`
to change the public prefix in website mode.

## Layout

    scripts/generate-data.mjs   seeded generator → data/telemetry.bin (ordito IPC)
    scripts/prepare-static.mjs  website/self-contained static preparation
    server.mjs                  importable zero-dependency development server
    index.html                  standalone entry and import map
    ordito-core.js              workspace-core adapter for the standalone server
    theme.js                    standalone copy of the site theme controller
    src/engine.js               pure columnar query engine (no DOM/framework)
    src/app.js                  mountable app: resource → query → virtualKeyed
    src/style.css               orditojs.dev theme tokens and scoped styles

## Attribution

- The PRNG is **mulberry32**, a 32-bit PRNG variant published by Bryc
  (see e.g. stackoverflow.com/a/47593316); the implementation here is an
  independent transcription of that published algorithm. No code from any
  third-party package is used or bundled.
- The binary transport is ordito's own IPC format (`@orditojs/core`), with an
  Arrow-shaped wire layout; the Apache Arrow project is the upstream format
  reference. No third-party runtime code is bundled.
