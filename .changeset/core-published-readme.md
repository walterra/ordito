---
"@orditojs/core": patch
---

fix(core): include the README and license in the next published npm package

The README was added after 0.11.3 was published, so the existing npm tarball has no README. This patch release includes it, preserves the MIT license in the package, and adds a packaging guard.
