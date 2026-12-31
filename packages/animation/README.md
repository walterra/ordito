# @orditojs/animation

First-party reactive timeline playback for ordito. The package provides a
zero-third-party-dependency clock with `time`, `playing`, and `cycle` signals,
plus playback controls. `@orditojs/core` is a peer dependency, so the host
application and this package share one kernel instance.

The package intentionally does **not** define a declarative keyframe or
`tween` format. Define an animation as an ordito computation over `time`:

```ts
import { computed } from "@orditojs/core";
import { timeline } from "@orditojs/animation";

const playback = timeline({
  duration: 7.5,
  loop: true,
  frameRate: 30,
});

// The hero-style stage and pulse can be derived without another RAF loop.
const stage = computed(() => Math.floor(playback.time() / 1.5) % 5);
const pulseX = computed(() => interpolateX(stage(), playback.time()));

playback.play();
// Later, when offscreen or when reduced motion is requested:
playback.pause();
// Or show a representative static frame:
playback.seek(3.75);
```

`interpolateX` is application/chart code, not part of this package. The same
pattern works for a form playback: derive each field's value from `time`, then
write it through the form's field signals. Use `cycle` in an effect when a loop
should reset that state.

## API

### `timeline(options)`

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `duration` | `number` | required | Active timeline duration in seconds; must be greater than zero. |
| `loop` | `boolean` | `false` | Wrap after `duration + hold` and increment `cycle`. |
| `hold` | `number` | `0` | End hold in seconds, included in `total`. |
| `frameRate` | `number` | unthrottled | Optional maximum update rate in frames per second. |
| `autoStart` | `boolean` | `false` | Start playing as soon as the timeline is created. |
| `scheduler` | `TimelineScheduler` | browser RAF/timer | Injectable clock and frame source for tests or non-browser hosts. |

The returned `Timeline` exposes:

- `time: Computed<number>` — seconds within the current cycle, including the
  hold. It is read-only; use `seek()` to change it.
- `playing: Computed<boolean>` — whether playback is active.
- `cycle: Computed<number>` — the number of loop wraps in this playback
  session. It starts at zero and increments when a loop wraps.
- `duration`, `hold`, and `total` — the resolved durations in seconds.
- `play()` — start or resume. A completed one-shot timeline replays from zero.
- `pause()` — stop without changing `time`.
- `seek(seconds)` — clamp and seek within `[0, total]`; does not reset `cycle`.
- `reset()` — stop and return to time zero and cycle zero.
- `dispose()` — cancel the pending frame and stop playback. Idempotent.

A non-looping timeline clamps at `total` and pauses. A looping timeline wraps
to zero and increments `cycle`; a large frame delta can cross multiple loops.
Creating a timeline inside an `effectScope()` registers disposal with that
scope. Visibility and reduced-motion policy remain caller-controlled.

### `TimelineScheduler`

```ts
interface TimelineScheduler {
  now(): number; // milliseconds
  request(callback: (now: number) => void): unknown;
  cancel(handle: unknown): void;
}
```

The default uses `requestAnimationFrame` when available and a 16 ms timer
fallback otherwise. Tests can inject a manually advanced scheduler, avoiding
wall-clock sleeps and making loop/seek/frame-rate behavior deterministic.

## License

MIT. See [LICENSE](./LICENSE).

## Single core instance

`@orditojs/animation` declares `@orditojs/core` as a peer dependency with the
same strict-to-current-minor range as the other companions. Do not bundle a
second copy of core into this package or the host application.
