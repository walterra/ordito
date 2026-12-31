# AGENTS.md

Instructions for AI coding agents working in this repo. This file is for
*contributors and agents editing ordito* — for using the framework, read
[README.md](README.md) (it is the canonical, consumer-facing doc; this file
deliberately does not repeat it).

## Project

pnpm workspace monorepo (`packages/*`), TypeScript ESM, released to npm via
changesets + OIDC trusted publishing (`release.yml`). Node ≥ 23.6 required
(CI runs Node 24); Node runs the `.ts` test sources natively — there is no
compile step for tests.

Packages: `@orditojs/core` (the framework), companions `arrow`, `icons`,
`markdown`, `testing`, `ui-components` (each peers on core).

## Commands

    pnpm install --frozen-lockfile   # never regenerate the lockfile casually
    pnpm run build                   # tsc per package; pnpm -r handles order
    pnpm run typecheck
    pnpm test                        # builds, then node --test per package

Per package: `pnpm --filter @orditojs/core <script>` (e.g. `test`,
`typecheck`). Single test file: `pnpm --filter @orditojs/core exec node
--test test/<name>.test.ts`.

The full CI gate (`.github/workflows/ci.yml`) is build → typecheck → test.
**Run all three and get them green before opening or updating a PR.**

## Hard rules

1. **`@orditojs/core` ships with zero runtime dependencies.** The kernel is
   first-party code, always — new functionality comes from core's own code.
   **Adding a third-party runtime dependency to any package requires explicit
   human (maintainer) approval.** First-party `@orditojs/*` workspace
   dependencies are allowed, but must be declared explicitly and follow the
   peer-range and single-instance rules below. `@orditojs/core` itself must
   still ship with zero runtime dependencies. Companions that carry declared
   third-party runtime deps do so under that approval and must say why in their
   README: `@orditojs/markdown` (the unified/remark/rehype stack — a
   CommonMark+GFM parser is not worth hand-rolling), `@orditojs/testing`
   (`@testing-library/dom`). Dev-only deps (typescript, jsdom, @types/*) are
   always acceptable without sign-off.
2. **Pre-1.0: never bump any package to 1.0.0, and never emit a major
   changeset.** Patch and minor only.
3. **Peer ranges are strict-to-current-minor.** Companions declare
   `"@orditojs/core": "^<minor>.0"`. `peer-range-guard.test.ts` fails when
   core's *next* version (per pending changesets) falls outside a companion's
   range; the fix is a deliberate re-pin of the ranges (after re-running the
   companion suites) — never widen a range across minor boundaries.
4. **Kernel identity is single-instance.** Never introduce a mechanism that
   could load two copies of core (e.g. do not add a bundled/duplicated copy of
   core internals into a companion).
5. **Changesets:** any PR that changes shipped behavior needs a changeset
   (`npx changeset`). Never hand-edit versions or CHANGELOG.md — the release
   PR owns those.
6. **Proper attribution:** proper attribution is required regarding licenses.
   Any third-party asset, format, or code that ordito references or incorporates
   must be credited to its source with its upstream license intact — e.g., the
   heroicons set under `packages/icons/src/` keeps its own license, and Arrow IPC
   support credits the Apache Arrow project. Naming a third-party product with
   proper credit is fine — the failure mode is obscuring who made something, not
   saying its name.

## Verify-first

- Behavior changes come with tests in `packages/<pkg>/test/` using `node:test`
  + core's `/testing` helpers (deterministic: `settle()`/`waitFor`, no sleeps).
- Entry-point changes must keep `deep-exports.test.ts` green; peer-range
  changes must keep `peer-range-guard.test.ts` green — these guards exist
  because release regressions already happened once.
- After moving files or changing imports, run the full gate, not just the
  touched package's tests.

## PRs

- Work on a branch; open a PR against `main`; never push to `main` directly.
- Do not open or update a pull request unless explicitly authorized by the
  maintainer; use an issue for proposed changes instead.
- Squash-merged conventional titles, issue refs: `feat(core): summary (#NN)`.
- Do not touch `.github/workflows/`, `.changeset/config.json`, or the
  `packageManager` field without explicit maintainer sign-off — the release
  pipeline has version-specific constraints documented inline in `release.yml`.

## Related docs

- `README.md` — consumer-facing landing page (keep it that way).
- `packages/core/test/peer-range-guard.test.ts` — the normative comment on
  re-pin discipline.