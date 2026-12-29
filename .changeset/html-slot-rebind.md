---
"@orditojs/core": patch
---

fix(core): text slots re-bind when a reactive value switches between a single template and a list (#131)

A text-slot binding classified its child kind ONCE, from the first
evaluation of the interpolated signal/computed: a value that peeked as an
array became a list binding whose updates ignored any later non-array
value, and a value that peeked as anything else became a text binding that
stringified a TemplateResult to "[object Object]". A computed switching
between a single TemplateResult and a TemplateResult[] (both directions)
therefore rendered the wrong kind — "[object Object]" or a frozen list —
after the switch.

Text slots now re-bind on a kind change, in both directions: single text,
a bare TemplateResult, and lists re-enter with proper teardown (leaving a
list disposes its item templates; re-entering a list resumes the
identity-based node reuse). The stable-kind path keeps its semantics — a
computed of strings is still a text effect and a signal of an array is
still a list — and the switching bookkeeping only runs when a reactive
slot actually notifies, never on the unchanging skeleton build. The
compiled factories in `compile()` mirror the runtime and got the same fix.