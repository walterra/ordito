import {
  batch,
  computed,
  getCurrentScope,
  signal,
  type Computed,
} from "@orditojs/core";

/**
 * A frame source for {@link timeline}. Times are milliseconds, like
 * `requestAnimationFrame` timestamps. The handle is opaque so hosts can use
 * either RAF ids or timer objects.
 */
export interface TimelineScheduler {
  now(): number;
  request(callback: (now: number) => void): unknown;
  cancel(handle: unknown): void;
}

export interface TimelineOptions {
  /** Active timeline duration in seconds. Must be greater than zero. */
  duration: number;
  /** Repeat after `duration + hold`; defaults to false. */
  loop?: boolean;
  /** Time to remain at the end of the active timeline, in seconds. */
  hold?: number;
  /** Optional maximum update rate in frames per second. */
  frameRate?: number;
  /** Start playing immediately; defaults to false. */
  autoStart?: boolean;
  /** Inject a clock/frame source, primarily for deterministic tests. */
  scheduler?: TimelineScheduler;
}

/** A reactive, manually controlled timeline clock. */
export interface Timeline {
  /** Seconds within the current cycle, including the optional hold. */
  readonly time: Computed<number>;
  /** Whether the timeline is currently playing. */
  readonly playing: Computed<boolean>;
  /** Number of loop wraps in the current playback session. */
  readonly cycle: Computed<number>;
  /** Active duration in seconds. */
  readonly duration: number;
  /** End hold in seconds. */
  readonly hold: number;
  /** `duration + hold`, in seconds. */
  readonly total: number;
  play(): void;
  pause(): void;
  /** Seek within the current cycle, clamped to `[0, total]`. */
  seek(seconds: number): void;
  /** Stop and return to time zero and cycle zero. */
  reset(): void;
  /** Stop playback and cancel the pending frame. Idempotent. */
  dispose(): void;
}

type BrowserGlobals = {
  requestAnimationFrame?: (callback: (now: number) => void) => number;
  cancelAnimationFrame?: (handle: number) => void;
  performance?: { now(): number };
};

type BrowserFrame =
  | { kind: "raf"; id: number }
  | { kind: "timeout"; id: ReturnType<typeof setTimeout> };

/** Use RAF in a browser and a timer in non-visual hosts. */
function browserScheduler(): TimelineScheduler {
  const globals = globalThis as unknown as BrowserGlobals;
  const now = (): number => globals.performance?.now() ?? Date.now();

  return {
    now,
    request(callback) {
      if (typeof globals.requestAnimationFrame === "function") {
        const id = globals.requestAnimationFrame(callback);
        return { kind: "raf", id };
      }
      const id = setTimeout(() => callback(now()), 16);
      return { kind: "timeout", id };
    },
    cancel(handle) {
      const frame = handle as BrowserFrame;
      if (frame.kind === "raf") {
        globals.cancelAnimationFrame?.(frame.id);
      } else {
        clearTimeout(frame.id);
      }
    },
  };
}

function assertFinite(value: number, name: string): void {
  if (!Number.isFinite(value)) {
    throw new RangeError(`ordito: timeline ${name} must be finite`);
  }
}

/**
 * Create a reactive timeline clock.
 *
 * The package deliberately does not define a declarative keyframe format.
 * Consumers derive their animation from `time` with `computed()`; `cycle`
 * increments on each loop wrap so a consumer can reset state or advance a
 * query. Visibility and reduced-motion policy stay with the caller.
 */
export function timeline(options: TimelineOptions): Timeline {
  const { duration } = options;
  assertFinite(duration, "duration");
  if (duration <= 0) {
    throw new RangeError("ordito: timeline duration must be greater than zero");
  }

  const hold = options.hold ?? 0;
  assertFinite(hold, "hold");
  if (hold < 0) {
    throw new RangeError("ordito: timeline hold must not be negative");
  }
  const total = duration + hold;
  assertFinite(total, "total duration");

  const frameRate = options.frameRate;
  if (frameRate !== undefined) {
    assertFinite(frameRate, "frameRate");
    if (frameRate <= 0) {
      throw new RangeError("ordito: timeline frameRate must be greater than zero");
    }
  }
  const minFrameMs = frameRate === undefined ? 0 : 1000 / frameRate;
  if (!Number.isFinite(minFrameMs)) {
    throw new RangeError("ordito: timeline frameRate is too small");
  }

  const loop = options.loop ?? false;
  const scheduler = options.scheduler ?? browserScheduler();
  const elapsed = signal(0);
  const cycleState = signal(0);
  const playingState = signal(false);
  const time = computed(() => elapsed());
  const playing = computed(() => playingState());
  const cycle = computed(() => cycleState());

  let disposed = false;
  let framePending = false;
  let frameHandle: unknown = null;
  let frameGeneration = 0;
  let lastNow: number | null = null;
  let lastPaint: number | null = null;

  function cancelFrame(): void {
    // Invalidate callbacks even if a host cannot cancel an already-dequeued
    // RAF. A stale callback must not clear or advance a newer session.
    frameGeneration += 1;
    if (framePending) scheduler.cancel(frameHandle);
    framePending = false;
    frameHandle = null;
  }

  function scheduleFrame(): void {
    if (disposed || !playingState.peek() || framePending) return;
    framePending = true;
    const generation = ++frameGeneration;
    frameHandle = scheduler.request((now) => frame(now, generation));
  }

  function clearBaseline(): void {
    lastNow = null;
    lastPaint = null;
  }

  function baselineNow(): void {
    const now = scheduler.now();
    lastNow = now;
    lastPaint = now;
  }

  function advance(deltaSeconds: number): void {
    const next = elapsed.peek() + deltaSeconds;
    if (loop && next >= total) {
      const cycles = Math.floor(next / total);
      const wrapped = next - cycles * total;
      batch(() => {
        cycleState.update((value) => value + cycles);
        elapsed.set(wrapped);
      });
      return;
    }
    if (!loop && next >= total) {
      batch(() => {
        elapsed.set(total);
        playingState.set(false);
      });
      return;
    }
    elapsed.set(next);
  }

  function frame(now: number, generation: number): void {
    if (generation !== frameGeneration) return;
    framePending = false;
    frameHandle = null;
    if (disposed || !playingState.peek()) return;

    if (lastNow === null || lastPaint === null) {
      lastNow = now;
      lastPaint = now;
      scheduleFrame();
      return;
    }

    const deltaSeconds = Math.max(0, (now - lastNow) / 1000);
    if (minFrameMs > 0 && now - lastPaint < minFrameMs) {
      // Keep lastNow unchanged so skipped frames accumulate into the next
      // emitted delta instead of losing elapsed time.
      scheduleFrame();
      return;
    }
    lastNow = now;
    lastPaint = now;
    advance(deltaSeconds);
    if (!disposed && playingState.peek()) scheduleFrame();
  }

  function play(): void {
    if (disposed || playingState.peek()) return;

    if (elapsed.peek() >= total) {
      if (loop) {
        const cycles = Math.floor(elapsed.peek() / total);
        batch(() => {
          cycleState.update((value) => value + cycles);
          elapsed.set(elapsed.peek() - cycles * total);
        });
      } else {
        // A completed one-shot timeline can be replayed from the beginning.
        batch(() => {
          elapsed.set(0);
          cycleState.set(0);
        });
      }
    }

    baselineNow();
    playingState.set(true);
    scheduleFrame();
  }

  function pause(): void {
    if (disposed) return;
    playingState.set(false);
    cancelFrame();
    clearBaseline();
  }

  function seek(seconds: number): void {
    if (disposed) return;
    assertFinite(seconds, "seek time");
    const next = Math.min(total, Math.max(0, seconds));
    if (playingState.peek()) baselineNow();
    else clearBaseline();
    elapsed.set(next);
  }

  function reset(): void {
    if (disposed) return;
    cancelFrame();
    clearBaseline();
    batch(() => {
      elapsed.set(0);
      cycleState.set(0);
      playingState.set(false);
    });
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    cancelFrame();
    clearBaseline();
    playingState.set(false);
  }

  getCurrentScope()?.onDispose(() => dispose());
  if (options.autoStart ?? false) play();

  return {
    time,
    playing,
    cycle,
    duration,
    hold,
    total,
    play,
    pause,
    seek,
    reset,
    dispose,
  };
}
