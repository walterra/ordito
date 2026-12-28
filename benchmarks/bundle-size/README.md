# bundle-size benchmark

Measurement corpus for `docs/bundle-size.md` — ordito (`@orditojs/core`) vs comparable
frameworks across fixed app profiles. **Bundles only** — no runtime perf claims here.

## App profiles

- **p0 — floor**: hello world + one reactive counter. What does a trivial app cost?
- **p1 — signal + manual DOM writes**: counter + list with append/reorder, direct DOM
  updates (ordito's mental model; each framework written idiomatically for the same app).
- **p2 — templated app**: 1000-row table with create / update / remove.
- **p3 — state mgmt + rendering**: tiny store with derived selectors + multi-view toggle.

`ordito-floor` is ordito with deep `dist/` imports (kernel only — no barrel, no dom);
`ordito-kitchen` is the core barrel + `@orditojs/ui-components`;
`solid-uncompiled` is solid's signals with hand-rolled DOM (no compiler);
`vue-runtime` is the same P0 app on Vue's runtime-only build (no compiler, `h()`).
Alpine has no build
step, so its rows are the alpine runtime itself; the app markup lives in
`apps/alpine/<profile>/markup-*.html`.

## Reproduce

1. Build the ordito workspace once at the repo root:
   `pnpm install --frozen-lockfile && pnpm -r --if-present build`
2. Install the measurement toolchain in a scratch prefix (NOT in the repo):
   ```sh
   mkdir -p /tmp/ordito-bench && cd /tmp/ordito-bench
   npm init -y
   npm install esbuild react react-dom preact solid-js vue svelte lit alpinejs \
     @babel/core babel-preset-solid
   ```
3. Run:
   ```sh
   BENCH_NM=/tmp/ordito-bench/node_modules node benchmarks/bundle-size/scripts/measure.mjs
   ```

The script symlinks `@orditojs/core` and `@orditojs/ui-components` from the workspace
into `$BENCH_NM` (so imports resolve through the packages' real exports maps), compiles
svelte/solid where the framework requires a compiler step, bundles every app with
esbuild (`--bundle --format=esm --target=esnext`, production defines), and reports
raw / minified bytes plus gzip-9 and brotli of the minified bundle. Output:
`results/results.json` + a console table.

## Pinned toolchain versions (as measured for the report)

See the `versions` block in `results/results.json`. Installed via npm on 2026-12-28:
esbuild 0.28.2, react/react-dom 19.3.1, preact 11.3.0, solid-js 1.9.21, vue 3.5.48,
svelte 5.63.0, lit 3.3.3, alpinejs 3.17.6.