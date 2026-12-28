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

Companions peer-depend on core (`>=0.9.0 <0.11.0`) so hosts resolve ONE kernel instance. When a release publishes a new core **minor** (e.g. 0.11.0), the release notes must carry:

1. a line that the companions' peer range still tops out below it — strict installers (pnpm) will resolve a second core copy until the companions ship a widened range;
2. the host-side dedupe recipe, verbatim:

   ```yaml
   # pnpm-workspace.yaml
   overrides:
     '@orditojs/core': '<the new core version>'
   ```

   followed by a reinstall and a re-test of the host suite (core's runtime guard `console.warn`s once if a duplicate instance is still loaded).

If the release also widens the companions' range (companions re-tested against the new minor in the same release train), note that instead — then no override is needed.

## Prerequisites (repo settings, one-time)

- `vars.APP_ID` + `secrets.APP_PRIVATE_KEY` — the release GitHub App (Contents + Pull requests write)
- `npm-publish` environment (optionally with required reviewers)
- npm trusted publisher for `@orditojs/core` → GitHub Actions → `walterra/ordito` / `release.yml`
  (requires the package to already exist on npm)