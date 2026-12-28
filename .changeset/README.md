# Changesets

Package releases for `@orditojs/core` are managed with [changesets](https://github.com/changesets/changesets), matching the `walterra/agent-tools` release pipeline.

## Daily flow

1. In a feature PR that changes shipped behavior, add a changeset:
   ```sh
   npx changeset        # pick the bump type, write one sentence
   ```
2. Merge the PR. The **Release** workflow (`.github/workflows/release.yml`) opens (or updates) a *"Version Packages"* PR that bumps versions and writes `CHANGELOG.md` entries.
3. Merging the Version Packages PR **publishes to npm** (OIDC trusted publishing with provenance — no npm token stored anywhere), creates the `@orditojs/core@x.y.z` tag, and a GitHub Release.

## Core minor bumps (release-notes checklist)

Companions peer-depend on core at a strict-to-current-minor range (`^<core's next minor>.0`, pre-1.0.0 stance: no cross-minor overclaim), and `.changeset/config.json` sets `onlyUpdatePeerDependentsWhenOutOfRange` so changesets never escalates a companion to a major while core's next version stays in range. The CI peer-range guard (`packages/core/test/peer-range-guard.test.ts`) fails when core's upcoming version (per pending changesets) falls out of a companion's range — that failure means a deliberate re-pin of that companion's peer range (normally to the new `^<minor>.0`), never a range widening and never letting changesets bump it to 1.0.0.

If a release publishes a new core **minor** without re-testing/re-pinning the companions in the same release train, the release notes must carry:

1. a line that the companions' peer range tops out below it — strict installers (pnpm) will resolve a second core copy until the companions re-pin;
2. the host-side dedupe recipe, verbatim:

   ```yaml
   # pnpm-workspace.yaml
   overrides:
     '@orditojs/core': '<the new core version>'
   ```

   followed by a reinstall and a re-test of the host suite (core's runtime guard `console.warn`s once if a duplicate instance is still loaded).

If the release also re-pins the companions' range (companions re-tested against the new minor in the same release train), note that instead — then no override is needed.

## Prerequisites (repo settings, one-time)

- `vars.APP_ID` + `secrets.APP_PRIVATE_KEY` — the release GitHub App (Contents + Pull requests write)
- `npm-publish` environment (optionally with required reviewers)
- npm trusted publisher for `@orditojs/core` → GitHub Actions → `walterra/ordito` / `release.yml`
  (requires the package to already exist on npm)