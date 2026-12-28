---
"@orditojs/ui-components": patch
---

build: move `@orditojs/core` from `dependencies` to `peerDependencies` (range `>=0.9.0 <0.11.0`; `workspace:^` kept in devDependencies for standalone build/test) (#103). Shipped resolution metadata changes: strict installers (pnpm) now share ONE core instance with the host app instead of installing a version-pinned second copy whose effects never retrigger the host's signals. A core minor bump outside the range requires host-side dedupe — see the package README's "Single core instance" section for the override recipe.
