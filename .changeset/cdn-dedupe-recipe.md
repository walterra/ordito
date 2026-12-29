---
"@orditojs/core": patch
---

docs: dual-instance guard now also suggests the import-map dedupe recipe

The "More than one copy of @orditojs/core" console warning pointed only at the
pnpm overrides mechanism. No-build/CDN pages have no package manager, so the
warning (and the README's "Single core instance" section) now also cover the
import-map recipe: pin every `@orditojs/*` specifier to one core version, with
a `?deps=` pin on companions so their internal core import resolves to the same
build. Detection behavior is unchanged — warn-once, no enforcement.