---
"@orditojs/core": patch
"@orditojs/ui-components": patch
---

feat(forms): add `initialValues` baselines and event-driven touched tracking

`createForm` now accepts `initialValues?: Partial<T>` for scalar, nested-object, and array fields. Initial values start clean, and `reset()` restores that baseline (or the existing empty baseline when omitted) while clearing touched, dirty, and error channels. Initialization does not run presence validation; normal edit validation and `validateAll()` apply as before. Dirty remains version-stamped, including changed-then-reverted edits.

Field APIs expose `touch()`. Genuine DOM `input`/`change` events through core two-way bindings and `@orditojs/ui-components` `field()` text/checkbox controls mark only the bound field touched; programmatic writes, server updates, playback, and initialization do not. Input+change pairs avoid duplicate value writes, and reset invalidates stale async validation.
