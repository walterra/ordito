---
"@orditojs/core": patch
---

fix(core): `FieldApiFor`/`ArrayItemApi` no longer distribute over unions — a `boolean()` schema field (`FieldApiFor<boolean>`) used to resolve to `FieldApi<false> | FieldApi<true>`, whose intersected `value.set` took neither boolean, so boolean fields were untypewritable. The conditionals are tuple-wrapped; non-union value types are unaffected. Fixes the type half of #124.