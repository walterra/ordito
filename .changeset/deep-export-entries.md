---
"@orditojs/core": minor
---

Add deep entry points to the exports map (#89): `@orditojs/core/kernel`, `/dom`, `/data`, `/resource`, `/form`, `/portal`, `/lazy` — typed, resolving to the same built modules the `.` barrel serves. Bundler output is unchanged (`sideEffects: false` already tree-shook the barrel), but non-bundler consumers can now import the kernel floor (or any layer) directly from Node with no build step. The `.` barrel and `./testing` are unchanged.