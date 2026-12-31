# Bundle size: ordito vs comparable frameworks

**Internal assessment, 2026-12-28.** Bundles only — no runtime-performance claims (that
methodology lives in the separate runtime-parity effort). Everything below was measured
on this machine with a fixed harness; the exact commands, versions and app sources are
committed under [`benchmarks/bundle-size/`](../benchmarks/bundle-size/) and the raw
numbers in [`benchmarks/bundle-size/results/results.json`](../benchmarks/bundle-size/results/results.json).

## TL;DR

- On every app profile, **ordito's full core is the smallest bundle in the matrix**:
  hello-world floor **3.6 kB gzip / 9.1 kB min** (barrel import), **0.8 kB gzip** for a
  kernel-only build (signal + effect, deep imports).
- That puts ordito **below Preact (5.5 kB gz), Solid (5.1 kB gz), Lit (5.8 kB gz),
  Alpine (19.4 kB gz), Svelte 5 (22.2 kB gz), Vue runtime+compiler (69.5 kB gz) and
  React 19 (67.4 kB gz)** at the floor, and it stays smallest as apps grow (P2 table
  CRUD: 4.3 kB gz; P3 store+views: 4.2 kB gz).
- ordito's `sideEffects: false` is **honest and effective**: esbuild tree-shakes the
  single barrel down to exactly the modules used — a `signal`-only import ships zero
  form/grid/dom code. Barrel overhead vs deep kernel imports measured ≈ 0.
- The one structural gap found in `packages/core/package.json`: the **exports map only
  exposes `.` and `./testing`**, so a consumer *without* a bundler cannot import the
  kernel alone — the 0.8 kB floor is only reachable through tree-shaking or raw file
  paths. Levers below.
- Honest caveats: these are workspace builds of an unpublished package (core 0.8.0),
  measured with esbuild only, on three app shapes. Framework numbers are apples-to-
  apples *within this harness*, not absolute truths about any framework.

## Methodology

### App profiles (fixed app shape, same UI, idiom per framework)

| Profile | App | What it probes |
|---|---|---|
| **p0** | hello world + one counter (button, reactive span) | the framework **floor** — what a trivial app costs |
| **p1** | counter + list with append/reorder, direct DOM writes | the "signals + manual DOM" mental model (ordito's home turf; each other framework written idiomatically for the same app) |
| **p2** | 1000-row table with create / update / remove | templated list rendering + reconciliation cost |
| **p3** | tiny store (items) + derived selectors + 3-view toggle | state management + rendering + conditional views |

Rows beyond the core matrix: `ordito-floor` (deep `dist/` imports, kernel only — no
barrel, no dom), `ordito-kitchen` (core barrel + `@orditojs/ui-components`),
`solid-uncompiled` (solid signals + hand-rolled DOM, no compiler), `vue-runtime` (same
p0 app on Vue's runtime-only build with `h()`). Alpine has no build step: its rows are
the alpine runtime itself; app markup is in
`benchmarks/bundle-size/apps/alpine/*/markup-*.html`.

### Toolchain (npm, installed 2026-12-28 in a scratch prefix, not the repo)

| Package | Version | npm last-modified |
|---|---|---|
| esbuild | 0.28.2 | 2026-08-08 |
| react / react-dom | 19.3.1 | 2026-12-22 |
| preact | 11.3.0 | 2026-12-05 |
| solid-js | 1.9.21 | 2026-12-20 |
| vue | 3.5.48 | 2026-12-25 |
| svelte | 5.63.0 | 2026-12-20 |
| lit | 3.3.3 | 2026-05-14 |
| alpinejs | 3.17.6 | 2026-12-01 |
| @babel/core + babel-preset-solid | 7.29.21 / 1.9.19 | — |
| @orditojs/core (workspace) | 0.8.0 | built from `origin/main` @ 2f4022e |
| @orditojs/ui-components (workspace) | 0.2.0 | same |

### Measurement rules

- Every app bundled with esbuild: `--bundle --format=esm --target=esnext`, once
  unminified (**raw**) and once `--minify` (**min**).
- **gzip** = zlib level 9 and **brotli** = zlib default, both applied to the *minified*
  bundle (what a CDN serves). Numbers below are bytes; kB = /1024.
- Production defines on every build: `process.env.NODE_ENV="production"`,
  `__DEV__=false`, `__VUE_PROD_DEVTOOLS__=false`,
  `__VUE_PROD_HYDRATION_MISMATCH_DETAILS__=false`, and the `production` resolve
  condition (this is what makes svelte's `esm-env` dev switch statically false; without
  it svelte bundles drag their dev tooling in dynamically).
- Compile-based frameworks are measured **as the compiler produces them**: svelte via
  `svelte/compiler` (`generate: "client"`, `dev: false`) + `mount()`; solid via
  `babel-preset-solid` (`generate: "dom"`); vue via the **runtime+compiler** esm-bundler
  build (its template-string flow) with the runtime-only variant as a contrast row.
- ordito apps import `@orditojs/core` / `@orditojs/ui-components` through the workspace
  packages' real exports maps (symlinked into the scratch prefix), resolving
  `dist/index.js` exactly like a consumer would.
- Re-run: see [`benchmarks/bundle-size/README.md`](../benchmarks/bundle-size/README.md).

### Vendor-advertised figures (vs our measurements — flagged, not authoritative)

| Framework | Advertised | Where we saw it (2026-12-28) | Our p0 min+gz |
|---|---|---|---|
| preact | "Fast 3kB alternative to React" | preactjs.com homepage | 5.5 kB (ours includes `preact/hooks` + app code) |
| lit | "around 5 KB (minified and compressed)" | lit.dev homepage | 5.8 kB ✅ consistent |
| react | no figure on react.dev at fetch time (historically cited ~44–45 kB for react+react-dom, pre-19 era) | — | **67.4 kB** — far above the old lore |
| svelte | no bundle figure ("compiled to tiny JavaScript" — refers to component code, not runtime floor) | svelte.dev | 22.2 kB |
| alpine | no figure on alpinejs.dev at fetch time (community-cited ~15 kB, unverified) | — | 19.4 kB |
| vue | no official figure | — | 69.5 kB (rt+compiler) / 25.4 kB (runtime-only) |

Treat vendor numbers as marketing-adjacent: different bundle contents, different
bundlers, different versions. Ours are one harness, one date.

## Results

### P0 — floor (hello world + counter)

| Row | raw | min | gzip | brotli |
|---|--:|--:|--:|--:|
| **ordito core (barrel)** | 22,041 | 9,274 | **3,730** | 3,366 |
| **ordito kernel-only (deep imports)** | 5,128 | 1,600 | **850** | 753 |
| **ordito kitchen (core + ui-components button)** | 23,414 | 9,873 | 3,965 | 3,604 |
| react 19.3.1 (+react-dom) | 673,041 | 222,986 | 69,015 | 59,399 |
| preact 11.3.0 (+hooks) | 19,976 | 13,241 | 5,637 | 5,100 |
| solid-js 1.9.21 (compiled) | 28,975 | 13,009 | 5,209 | 4,738 |
| solid-js uncompiled (signals + hand-rolled DOM) | 27,112 | 12,060 | 4,725 | 4,332 |
| vue 3.5.48 (runtime+compiler) | 550,984 | 190,345 | 71,158 | 63,311 |
| vue 3.5.48 (runtime-only, `h()`) | 219,006 | 65,865 | 26,078 | 23,721 |
| svelte 5.63.0 (compiled) | 185,258 | 60,695 | 22,778 | 20,492 |
| lit 3.3.3 | 22,071 | 15,413 | 5,936 | 5,364 |
| alpinejs 3.17.6 | 125,752 | 55,932 | 19,887 | 17,977 |

### P1 — signal + manual DOM writes (counter + list append/reorder)

| Row | raw | min | gzip | brotli |
|---|--:|--:|--:|--:|
| **ordito (signal + effect + direct DOM)** | 6,101 | 2,234 | **1,069** | 951 |
| react | 673,808 | 223,410 | 69,163 | 59,586 |
| preact | 20,611 | 13,576 | 5,784 | 5,249 |
| solid (compiled) | 33,694 | 14,832 | 5,985 | 5,439 |
| vue (rt+compiler) | 551,625 | 190,794 | 71,334 | 63,497 |
| svelte (compiled) | 205,714 | 68,116 | 25,566 | 22,985 |
| lit | 22,772 | 15,959 | 6,094 | 5,537 |
| alpinejs | 125,752 | 55,932 | 19,887 | 17,977 |

### P2 — 1000-row table CRUD

| Row | raw | min | gzip | brotli |
|---|--:|--:|--:|--:|
| **ordito (signal + keyed + per-row bindings)** | 27,245 | 11,448 | **4,444** | 4,020 |
| react | 673,718 | 223,434 | 69,162 | 59,557 |
| preact | 20,515 | 13,598 | 5,781 | 5,246 |
| solid (compiled) | 33,681 | 14,877 | 5,994 | 5,445 |
| vue (rt+compiler) | 551,551 | 190,782 | 71,318 | 63,519 |
| svelte (compiled) | 205,533 | 68,035 | 25,524 | 22,931 |
| lit | 22,618 | 15,841 | 6,071 | 5,510 |
| alpinejs | 125,752 | 55,932 | 19,887 | 17,977 |

### P3 — store + derived selectors + multi-view toggle

| Row | raw | min | gzip | brotli |
|---|--:|--:|--:|--:|
| **ordito (signal + computed + effect)** | 24,868 | 10,603 | **4,262** | 3,858 |
| react | 673,953 | 223,529 | 69,252 | 59,681 |
| preact | 20,959 | 13,844 | 5,916 | 5,358 |
| solid (compiled) | 35,216 | 15,495 | 6,257 | 5,693 |
| vue (rt+compiler) | 551,829 | 190,989 | 71,428 | 63,492 |
| svelte (compiled) | 213,970 | 70,428 | 26,405 | 23,678 |
| lit | 22,963 | 16,120 | 6,175 | 5,572 |
| alpinejs | 125,752 | 55,932 | 19,887 | 17,977 |

## Why the numbers land where they do

- **React's 67 kB floor is the reconciler itself.** `react-dom-client.production.js`
  alone is 625 kB unminified in 19.3.1 — host config, the full DOM property/attribute
  machinery, scheduling, and the whole tree-reconciliation model ship to every app.
  There is no compiler and no way to shake any of it: React's floor is constant across
  profiles (69.0→69.3 kB gz from hello-world to a 1000-row table). The oft-cited
  "~44 kB min+gz" is stale for this version.
- **Preact is React's model, smaller.** Same virtual-DOM approach, but a compact
  implementation with fewer batteries (no hydration/suspense surface in the core path
  we exercise): 5.5 kB gz floor. The vendor "3 kB" refers to the core alone; our floor
  adds `preact/hooks` and the app.
- **Solid pays only for its signal runtime + a small DOM-ops layer.** The compiler
  emits direct `template()`-clone DOM construction and fine-grained bindings — no vDOM,
  no diffing — so the runtime is ~5 kB gz and app code adds ~1 kB per profile. The
  uncompiled contrast row (4.7 kB gz) confirms the extra ~0.4–1 kB is compiled-output
  overhead, not runtime.
- **Vue's floor is two purchases.** Runtime-only (reactivity + vDOM + patch) is
  25.4 kB gz; the template-string flow we measured adds the compiler
  (compiler-core/compiler-dom/shared) for **+45 kB gz**. That's the honest
  user-facing cost of "just give me templates", and it's why precompiled SFC flows exist.
- **Svelte's compiler output is tiny; its runtime is not.** The compiled component is a
  few hundred bytes of direct DOM instructions, but `mount()` pulls in the full
  fine-grained engine (`reactivity/batch.js` ~13 kB min, effects, deriveds, boundaries,
  plus legacy-component and custom-renderer support that ships unconditionally in
  5.63.0): 22.8 kB gz floor. Svelte's marketing number ("tiny components") describes
  the emitted code, not the floor a first app pays. (Ours is an esbuild bundle of
  `svelte`'s published ESM sources with dev code DCE'd via the `production` condition;
  other bundlers should land close.)
- **Lit is web components + a parts system.** Reactive controller + `html` template
  engine + reactive `part` bindings: ~5.8 kB gz, flat across profiles because lit
  re-evaluates template parts on update rather than tracking dependencies. Matches its
  ~5 kB claim.
- **Alpine is a no-build bargain with a fixed price**: 19.4 kB gz of runtime (core plus
  the plugin bundle the `alpinejs` package ships) regardless of app shape, plus a
  runtime DOM scan of your page.
- **ordito is small because there is no rendering layer to ship.** The kernel
  (versioned signals, pull computed, batched effects, scopes) is ~1.3 kB of minified
  source by itself (the p0 floor row adds the hello-world app on top: 1.6 kB min /
  0.85 kB gz). The `html` tagged-template parser (`dom/template.js`) — the thing that
  makes it feel like a UI framework — adds ~2.7 kB gz; `keyed()` adds ~1.6 kB min on
  top of that for true keyed reconciliation (see P2). There is no vDOM, no scheduler
  library, no compiler: bindings are
  effects writing to specific DOM slots.

## ordito-specific notes (the honest part)

**Tree-shaking of the single barrel is excellent — verified, not assumed.**
`packages/core` declares `"sideEffects": false`, and the measurement confirms it:

- p0 importing `{ signal, mount, html }` from the barrel outputs **11 modules**
  (kernel × 7, `dom/template.js`, `dom/mount.js`, `devtools/parse-cache.js`). Zero bytes
  of form/grid/data/ssr/ipc/stream/compiler code in the output.
- p1 importing only `{ signal, effect }` outputs **8 modules** and 1,069 B gz — the dom
  layer disappears entirely.
- Barrel vs deep kernel imports (p1 vs `ordito-floor`): the shipped module set is
  *identical*; barrel overhead ≈ 0. The fair floor claim holds: **0.85 kB gz kernel-only,
  3.7 kB gz with the html runtime, 4.0 kB gz with a ui-components button**.
- The transitive kernel deps are honest but worth naming: every kernel user also pulls
  `kernel/trace.js`, `kernel/async-context.js` and `kernel/boundary.js` (~300 B min
  total) — tracing hooks and the listener/async-context plumbing are baked into the
  core, not opt-in.

**`package.json` findings (flagged loudly, per the task):**

1. ⚠️ **The exports map exposes only `.` and `./testing`.** A kernel-only consumer
   *without a bundler* cannot `import { signal } from "@orditojs/core/kernel"` — the
   subpaths aren't exported, and `dist/*` deep imports are blocked by the exports map
   (our `ordito-floor` row reaches into the workspace `dist/` by relative path to
   measure it; a real npm consumer can't). The 0.85 kB floor is currently a
   bundler-only story.
2. ✅ `"sideEffects": false` is accurate — we found no module whose import alone does
   something you'd want (parse-cache stats are lazily mutated; trace is inert until
   `startTracing`). Nothing to fix; do not "improve" it by adding side-effect marks.
3. Minor: `files` ships both `src` and `dist` (double payload in the tarball, and
   `src` uses `.ts` import specifiers that only work with `allowImportingTsExtensions`
   — fine for source maps/dev, noise for consumers). Cosmetic, not a correctness bug.

**Kitchen row**: core barrel + `ui-components` costs +599 B min / +235 B gz over core
alone for a `button()` — `ui-components` tree-shakes down to `button.js` + `classes.js`
(13 modules vs 11). A modal/dropdown/tab-heavy kitchen would grow roughly linearly with
components used; there is no hidden kit-wide tax.

## Verdict

**ordito sits below every framework in this matrix on every profile — with room to
spare, and the mechanism to back it up.** Concretely at the floor: ordito barrel
3.6 kB gz < solid 5.1 < preact 5.5 < lit 5.8 < alpine 19.4 < svelte 22.2 < vue-rt-only
25.4 < react 67.4 < vue-rt+compiler 69.5. Its kernel-only floor (0.85 kB gz) is the
smallest thing in the table by ~6×, and the html runtime + first component still land
below Preact's floor. As apps grow the gap persists (P2: 4.3 vs 5.7 kB gz next-best;
P3: 4.2 vs 5.8).

What ordito does *not* get for free: it is not compiler-assisted, so every byte of the
`html` parser and keyed reconciler is paid by the app (vs svelte/solid where the
compiler absorbs complexity at build time). That's the right trade for a runtime
that must work as plain ESM, and it's why ordito's ceiling is "small runtime" rather
than "zero runtime".

Caveats that keep this honest: workspace builds of an unpublished 0.8.0; esbuild only
(webpack/rollup/vite may reorder by a few hundred bytes); three app shapes, not a
product; `html`-template apps pay for the parser while compiled frameworks don't ship
theirs. Runtime perf parity is a separate report.

## Levers (optional — the numbers don't demand action)

1. **Split the exports map** (`./kernel`, `./dom`, `./resource`, `./form`, …). Makes
   the 0.85 kB kernel floor reachable without a bundler, documents the subsystem
   boundaries, and future-proofs per-subsystem side-effect flags. Cheapest real win.
2. **Make tracing/devtools opt-in at the module level** if it ever grows (today it's
   ~300 B min transitive; fine — but it's the kind of thing that rots into a
   devtools-bundle-by-default).
3. **If we ever publish size claims, quote the measured trio** (kernel 0.85 / core
   3.6 / kitchen 4.0 kB gz) with this harness linked — not a single cherry-picked
   number.

## Artifacts

- Report: this file (`docs/bundle-size.md` — chosen over `benchmarks/bundle-size/` so
  the number lives with the docs; the measurement corpus lives there).
- Harness + app sources: `benchmarks/bundle-size/` (see its README to re-run).
- Raw results: `benchmarks/bundle-size/results/results.json` (sizes + per-build module
  lists + versions + timestamp).