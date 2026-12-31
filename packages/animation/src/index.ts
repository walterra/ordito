/**
 * @orditojs/animation — first-party reactive timeline playback for ordito.
 *
 * The package provides a clock, not a declarative keyframe format. Define
 * animations with `computed()` over `timeline().time`; use `cycle` for loop
 * resets and `scheduler` injection for deterministic tests.
 */
export {
  timeline,
  type Timeline,
  type TimelineOptions,
  type TimelineScheduler,
} from "./timeline.ts";
