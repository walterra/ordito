# Changesets

Package releases for `@orditojs/core` are managed with [changesets](https://github.com/changesets/changesets), matching the `walterra/agent-tools` release pipeline.

## Daily flow

1. In a feature PR that changes shipped behavior, add a changeset:
   ```sh
   npx changeset        # pick the bump type, write one sentence
   ```
2. Merge the PR. The **Release** workflow (`.github/workflows/release.yml`) opens (or updates) a *"Version Packages"* PR that bumps versions and writes `CHANGELOG.md` entries.
3. Merging the Version Packages PR **publishes to npm** (OIDC trusted publishing with provenance — no npm token stored anywhere), creates the `@orditojs/core@x.y.z` tag, and a GitHub Release.

## Prerequisites (repo settings, one-time)

- `vars.APP_ID` + `secrets.APP_PRIVATE_KEY` — the release GitHub App (Contents + Pull requests write)
- `npm-publish` environment (optionally with required reviewers)
- npm trusted publisher for `@orditojs/core` → GitHub Actions → `walterra/ordito` / `release.yml`
  (requires the package to already exist on npm)