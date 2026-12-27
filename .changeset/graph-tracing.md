---
"@orditojs/core": minor
---

feat(devtools): startTracing() — effect-run and DOM-write counters making "change X wakes exactly {Y}" and wasted-update budgets testable assertions (the FCTS primitive from design plan §8); effect runs are counted through a new internal kernel hook (effects are never wrapped) and DOM writes via a MutationObserver when a document exists, with zero overhead when no trace is active.