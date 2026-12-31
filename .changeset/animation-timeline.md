---
"@orditojs/animation": minor
---

feat(animation): add the first release of `@orditojs/animation`

Add a first-party reactive `timeline()` playback primitive with `time`, `playing`, and `cycle` signals, play/pause/seek/reset/dispose controls, looping with an optional hold, optional frame-rate throttling, scope disposal, and an injectable scheduler for deterministic tests. Animations remain ordinary `computed()` derivations over `time`; this release deliberately does not add a declarative keyframe format. The package starts at 0.0.0 and lands as 0.1.0, with `@orditojs/core` as a peer dependency and no third-party runtime dependencies.
