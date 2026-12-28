---
"@orditojs/core": patch
---

fix(kernel): instance identity guard (#103) — core stamps a well-known runtime registry (`Symbol.for("@orditojs/core")`) at load and `console.warn`s ONCE when a second copy of core loads in the same runtime, with the dedupe recipe (package-manager override). The dual-instance failure (effects registered on one copy never retriggering signals on the other) used to be silent; now it surfaces at load. Detect-and-warn only — no behavior change, one check per module evaluation, never on the reactive hot path.
