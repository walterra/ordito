---
'@orditojs/ui-components': minor
---

feat(ui-components): `field()` control attribute passthrough + ref (#94) — `control` forwards `autofocus`/`name`/`maxlength`/`min`/`max`/`autocomplete`/`readonly`/`disabled` onto the rendered input/textarea (as HTML attributes; component-owned `value`/`class`/`id`/aria stay unoverridable), and `ref` hands you the control element (microtask after render, `null` on dispose) so callers can focus/measure it without DOM-query workarounds.