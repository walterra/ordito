/**
 * Scheduler: one queue, one flush per tick (or per `batch()`), so writes
 * never interleave with layout or trigger cascading synchronous re-runs.
 */

let depth = 0;
const queue = new Set<() => void>();
let scheduled = false;

function drain(): void {
  while (queue.size > 0) {
    const jobs = [...queue];
    queue.clear();
    for (const job of jobs) job();
  }
}

function flush(): void {
  scheduled = false;
  drain();
}

/** Enqueue a job; runs at the end of the current batch, else on the microtask queue. */
export function schedule(job: () => void): void {
  queue.add(job);
  if (depth === 0 && !scheduled) {
    scheduled = true;
    queueMicrotask(flush);
  }
}

/**
 * Group writes: effects triggered inside `fn` run once, synchronously,
 * when the outermost batch ends.
 */
export function batch<T>(fn: () => T): T {
  depth += 1;
  try {
    return fn();
  } finally {
    depth -= 1;
    if (depth === 0) drain();
  }
}