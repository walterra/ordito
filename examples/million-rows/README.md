# ordito — 1,000,000-row data explorer

A data-grid explorer that pushes ordito's data plane to its limit: **one
million rows**, filtered, sorted and scrolled entirely client-side — no
bundler, no chart/table library, no vDOM, no runtime dependencies.

![the explorer](screenshot.png)

## What it demonstrates

- **The columnar data plane at scale.** A seeded generator
  (`scripts/generate-data.mjs`, mulberry32 PRNG — attribution below) writes
  1,000,000 sensor readings (~26.7 MiB) as an **ordito IPC buffer**
  (`encodeTable`). The browser `fetch`es it and `decodeTable()`s it into
  **zero-copy typed-array views** over a single `ArrayBuffer` — decode of
  the full 1M-row dataset takes single-digit milliseconds because it copies
  payloads into views, never boxes rows.
- **Filter + sort as one computed.** Filter state (value range, sensor,
  site, status mask) and sort state are plain immutable records in
  `signal`s. One `computed` runs the whole query: a **single pass** over the
  typed arrays producing an `Int32Array` of matching row indices, then an
  optional sort of that index set. Over 1M rows: ~30 ms filter, ~3 ms sort
  (native-order columns), ~1.5 s worst case (comparator sort over 1M).
- **Virtualized scroll.** ordito's `virtualKeyed` renders only the visible
  window (~32 rows) plus overscan; rows scrolled out are disposed. The
  windowed source materializes only what's on screen — the DOM never sees
  more than a few dozen of the 1M rows.
- **Scroll anchoring under filter/sort changes.** Changing the filter
  renumbers the result set. The app remembers which *row* (by stable row
  id) the viewport top was showing and restores the scroll so that row is
  on top again — a linear scan over the `Int32Array` index set (~1–2 ms for
  1M entries) is the entire mechanism. Rows filtered away fall back to the
  top.
- **Column resize.** Drag the edge of any header; widths are a `signal`
  feeding one CSS custom property (`--cols`) shared by the header and every
  row — a resize is one style write, no layout thrash beyond the reflow.
- **Perf HUD.** A fixed panel reports dataset size, decode time, filter /
  sort / total query time, match count and rendered-window size, all as
  live `computed` bindings.

## How to run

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
browser resolves `@orditojs/core` through an import map — there is no
bundler anywhere in the pipeline. Use `PORT=8080 node server.mjs` to pick
another port.

## Tests

```sh
node examples/million-rows/scripts/generate-data.mjs   # once (engine tests use a small slice)
node --test examples/million-rows/test/
```

- `test/engine.test.mjs` — pure, DOM-free: generator determinism, dataset
  structure, filter correctness against a brute-force reference, sort
  orderings for every column, the anchor scan, and a full IPC round trip
  (encode → decode → query).
- `test/app-smoke.test.mjs` — boots the real browser app in jsdom against a
  small generated dataset (same pipeline: generate → encode → fetch →
  decode), then filters, toggles a status chip and sorts.

## Layout

    scripts/generate-data.mjs   seeded 1M-row generator → data/telemetry.bin (ordito IPC)
    server.mjs                  zero-dependency static server
    index.html                  import map → /_core/index.js (the workspace build)
    src/engine.js               pure columnar query engine (no DOM, no framework)
    src/app.js                  the app: signals → computed query → virtualKeyed window
    src/style.css               the demo's own CSS

## Attribution

- The PRNG is **mulberry32**, a 32-bit PRNG variant published by Bryc
  (see e.g. stackoverflow.com/a/47593316); the implementation here is an
  independent transcription of that published algorithm. No code from any
  third-party package is used or bundled.
- The binary transport is ordito's own IPC format (`@orditojs/core`), an
  Arrow-shaped wire format: fixed-width columns ship as raw typed-array
  bytes with little-endian payloads.