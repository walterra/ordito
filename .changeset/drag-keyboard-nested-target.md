---
"@orditojs/core": patch
---

fix(dom): `draggable()` keyboard mode no longer grabs on keys pressed on nested interactive controls (#106) — the keydown handler now ignores events whose `target` is not the draggable element itself, so Enter/Space on a card's buttons, checkboxes, or popover triggers activates only that control and never starts an unintended keyboard grab. Grabbing is unchanged when the card itself is focused (Space grab, arrows target zones, Enter commits, Escape cancels).