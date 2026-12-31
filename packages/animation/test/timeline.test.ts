import { test } from "node:test";
import assert from "node:assert/strict";
import { computed, effect, effectScope } from "@orditojs/core";
import { settle } from "@orditojs/core/testing";
import { timeline, type Timeline, type TimelineScheduler } from "../src/index.ts";

/** A manually driven clock: advance() runs exactly the currently queued frame. */
class FakeScheduler implements TimelineScheduler {
  private nowValue = 0;
  private nextId = 1;
  private callbacks = new Map<unknown, (now: number) => void>();

  now(): number {
    return this.nowValue;
  }

  request(callback: (now: number) => void): unknown {
    const id = this.nextId++;
    this.callbacks.set(id, callback);
    return id;
  }

  cancel(handle: unknown): void {
    this.callbacks.delete(handle);
  }

  advance(milliseconds: number): void {
    this.nowValue += milliseconds;
    const pending = [...this.callbacks.values()];
    this.callbacks.clear();
    for (const callback of pending) callback(this.nowValue);
  }

  get pending(): number {
    return this.callbacks.size;
  }
}

function makeTimeline(options: Partial<Parameters<typeof timeline>[0]> = {}): {
  playback: Timeline;
  scheduler: FakeScheduler;
} {
  const scheduler = new FakeScheduler();
  const playback = timeline({ duration: 1, scheduler, ...options });
  return { playback, scheduler };
}

test("timeline validates options and starts paused", (t) => {
  const scheduler = new FakeScheduler();
  assert.throws(() => timeline({ duration: 0, scheduler }), /duration/);
  assert.throws(() => timeline({ duration: -1, scheduler }), /duration/);
  assert.throws(() => timeline({ duration: 1, hold: -1, scheduler }), /hold/);
  assert.throws(() => timeline({ duration: 1, frameRate: 0, scheduler }), /frameRate/);
  assert.throws(() => timeline({ duration: Number.POSITIVE_INFINITY, scheduler }), /finite/);

  const playback = timeline({ duration: 2, hold: 0.5, scheduler });
  t.after(() => playback.dispose());
  assert.equal(playback.time(), 0);
  assert.equal(playback.playing(), false);
  assert.equal(playback.cycle(), 0);
  assert.equal(playback.duration, 2);
  assert.equal(playback.hold, 0.5);
  assert.equal(playback.total, 2.5);
  assert.equal(scheduler.pending, 0);
  assert.throws(() => playback.seek(Number.NaN), /finite/);
});

test("timeline plays, pauses, seeks, and resets without wall-clock timers", (t) => {
  const { playback, scheduler } = makeTimeline({ duration: 2 });
  t.after(() => playback.dispose());

  playback.play();
  assert.equal(playback.playing(), true);
  assert.equal(scheduler.pending, 1);
  scheduler.advance(0); // first frame at the play timestamp
  scheduler.advance(500);
  assert.equal(playback.time(), 0.5);

  playback.pause();
  assert.equal(playback.playing(), false);
  assert.equal(scheduler.pending, 0);
  scheduler.advance(500);
  assert.equal(playback.time(), 0.5);

  playback.seek(1.25);
  assert.equal(playback.time(), 1.25);
  playback.seek(-10);
  assert.equal(playback.time(), 0);
  playback.seek(99);
  assert.equal(playback.time(), 2);

  playback.seek(1.25);
  playback.play();
  scheduler.advance(0);
  scheduler.advance(250);
  assert.equal(playback.time(), 1.5);

  playback.reset();
  assert.equal(playback.time(), 0);
  assert.equal(playback.cycle(), 0);
  assert.equal(playback.playing(), false);
  assert.equal(scheduler.pending, 0);
});

test("one-shot timelines clamp at the end and can replay", (t) => {
  const { playback, scheduler } = makeTimeline();
  t.after(() => playback.dispose());

  playback.play();
  scheduler.advance(0);
  scheduler.advance(1200);
  assert.equal(playback.time(), 1);
  assert.equal(playback.playing(), false);
  assert.equal(scheduler.pending, 0);

  playback.play();
  assert.equal(playback.time(), 0);
  assert.equal(playback.playing(), true);
  scheduler.advance(0);
  scheduler.advance(250);
  assert.equal(playback.time(), 0.25);
});

test("looping timelines wrap through the hold and increment cycle", (t) => {
  const { playback, scheduler } = makeTimeline({ duration: 1, hold: 0.5, loop: true });
  t.after(() => playback.dispose());

  playback.play();
  scheduler.advance(0);
  scheduler.advance(1500);
  assert.equal(playback.time(), 0);
  assert.equal(playback.cycle(), 1);
  assert.equal(playback.playing(), true);

  scheduler.advance(500);
  assert.equal(playback.time(), 0.5);
  assert.equal(playback.cycle(), 1);
  scheduler.advance(1000);
  assert.equal(playback.time(), 0);
  assert.equal(playback.cycle(), 2);
});

test("a large frame delta can cross multiple loops without losing time", (t) => {
  const { playback, scheduler } = makeTimeline({ loop: true });
  t.after(() => playback.dispose());

  playback.play();
  scheduler.advance(0);
  scheduler.advance(2500);
  assert.equal(playback.time(), 0.5);
  assert.equal(playback.cycle(), 2);
});

test("frameRate throttles writes without dropping elapsed time", (t) => {
  const { playback, scheduler } = makeTimeline({ duration: 2, frameRate: 10 });
  t.after(() => playback.dispose());

  playback.play();
  scheduler.advance(0);
  scheduler.advance(50);
  assert.equal(playback.time(), 0);
  scheduler.advance(50);
  assert.equal(playback.time(), 0.1);
  scheduler.advance(100);
  assert.equal(playback.time(), 0.2);
});

test("time drives computed values and effects through the ordito graph", async (t) => {
  const { playback, scheduler } = makeTimeline();
  const doubled = computed(() => playback.time() * 2);
  const seen: number[] = [];
  const effectHandle = effect(() => {
    seen.push(doubled());
  });
  t.after(() => {
    effectHandle.dispose();
    playback.dispose();
  });

  playback.play();
  scheduler.advance(0);
  scheduler.advance(250);
  assert.equal(doubled(), 0.5);
  await settle();
  assert.deepEqual(seen, [0, 0.5]);
});

test("an effect scope disposes playback and cancels its pending frame", (t) => {
  const scheduler = new FakeScheduler();
  const scope = effectScope();
  let playback: Timeline | undefined;
  scope.run(() => {
    playback = timeline({ duration: 1, scheduler, autoStart: true });
  });
  t.after(() => scope.dispose());

  assert.equal(playback!.playing(), true);
  assert.equal(scheduler.pending, 1);
  scope.dispose();
  assert.equal(playback!.playing(), false);
  assert.equal(scheduler.pending, 0);
  scheduler.advance(100);
  assert.equal(playback!.time(), 0);
});
