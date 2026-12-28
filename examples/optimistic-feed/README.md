# ordito example — optimistic feed with an offline mutation queue

An infinite feed where **every like and follow applies instantly**, backed by a
small mutation queue that retries, rolls back, and survives reconnects — all
modeled with [ordito](../../README.md) signals instead of a data-fetching
library.

It is the *correctness-UX* showcase: the framework's job here is only to make
a handful of reactive values paint themselves. Everything interesting is the
state machine around the network, and that whole state machine is a few
hundred lines of plain JS over `signal` / `computed` / `batch`.

## What it demonstrates

- **Optimistic apply** — a like flips immediately. The UI renders
  *server truth merged with un-acked intent*, never raw server state, so
  there is no flicker and no spinner.
- **FIFO mutation queue with exactly one op in flight** — ops leave in the
  order the user made them; an ack releases the next one.
- **Coalescing & cancel** — toggling a like back off while its op is still
  queued (not yet sent) cancels it: the intent is forgotten and **zero
  requests** hit the wire. Like → unlike → like collapses to a single op.
- **Retry with exponential backoff** — a transient failure re-sends the same
  op (up to `MAX_ATTEMPTS`); a success ends it quietly.
- **Rollback by forgetting** — after the final failure the op is dropped and
  the pending intent with it, so the optimistic value disappears with no
  separate "undo" code path. A notice tells you the update was rolled back.
- **Authoritative acks** — the server's snapshot replaces the local math on
  ack, so concurrent server-side changes (someone else liked the post) win.
- **Reconnect handling** — going offline parks the queue mid-flight; the
  status pill reads `offline · N queued`; reconnecting resumes where it left
  off, ops and all.
- **Infinite scroll** — `keyed()` list + pagination; DOM nodes are created
  once per post and surgically updated as counts change.

## How to run

From the **repo root** (builds `packages/core/dist`, which the import map and
the dev server need):

```sh
pnpm install --frozen-lockfile
pnpm run build
node examples/optimistic-feed/server.mjs      # → http://localhost:4181
```

(`PORT=8080 node examples/optimistic-feed/server.mjs` to change the port.)

Open <http://localhost:4181> and try:

1. **Like a few posts fast.** Counts move instantly; the pill goes
   `syncing · N pending` then `synced`.
2. **Like, then unlike before the ack** (crank latency up first). The count
   returns to its original value — watch the network tab: no request was made.
3. **Go offline**, like/follow a few things: they apply instantly and queue
   (`offline · N queued`). **Reconnect** — the queue drains in order.
4. **Failure rate → 100%**, then like something: it applies optimistically,
   retries `MAX_ATTEMPTS` times, rolls back, and a notice appears.
5. Open the console: `__feedDemo.store` / `__feedDemo.transport` let you poke
   the live signals (`__feedDemo.store.queue.peek()`).

## Architecture

```
index.html            import map → /_core/index.js (workspace build of @orditojs/core)
server.mjs            zero-dependency static server + tiny fake backend
src/feed-data.js      deterministic generated data (seeded PRNG); shared by server & tests
src/transport.js      the network edge: fetch + latency/failure chaos + online flag
src/store.js          the whole state machine — signals, pending intents, FIFO queue
src/app.js            the view: keyed lists, bindings, IntersectionObserver sentinel
```

The store (`src/store.js`) is deliberately **DOM-free**: it imports only the
reactive kernel, so it unit-tests under plain `node:test` with a fake
transport that lets the tests decide when every ack lands.

### The model

```
posts / users          server truth, as last acknowledged
pendingLikes /         targetId → desired value ("intent"), last write wins
pendingFollows
queue                  FIFO ops: { kind, targetId, value, attempts, status }
```

- **Display** = `computed(() => server.merge(intent))` — e.g. a like count is
  `post.likes + (pending && !post.liked ? 1 : 0)`.
- **Queuing** — an intent change enqueues (or coalesces into) an op. A
  debounced runner (one `setTimeout`) lets rapid taps coalesce before
  anything goes out. Ops already in flight cannot be recalled; the queue is
  strictly FIFO and the ack will make server truth authoritative again.
- **Ack** — applies the server's snapshot (never the client's arithmetic),
  drops the op, and clears the intent once no un-acked op for that target
  remains.
- **Failure** — retry with backoff; after `MAX_ATTEMPTS`, drop the op and the
  intent. Rollback *is* forgetting the intent — there is no compensating
  write, because the optimistic value was always derived.
- **Offline** — the runner parks (the in-flight op returns to the queue);
  `setOnline(true)` resumes it.

## Why signals instead of a data-fetching library?

A library like React Query / SWR / RTK Query gives you caching, retries and
optimistic updates behind a large runtime. Here the same behaviors fall out
of three primitives:

| library concept          | ordito equivalent                                  |
| ------------------------ | -------------------------------------------------- |
| cache / server state     | `signal` holding the last acked snapshot           |
| optimistic update        | `computed` merging server state with pending intent |
| mutation queue + retry   | ~80 lines: `signal` FIFO + one async loop          |
| invalidation / rollback  | forget the intent — every view is derived          |
| cache updates            | surgical DOM writes from fine-grained bindings     |

The point is not "libraries are bad" — it's that correctness-UX is a
*modeling* problem, and a ~1 kB reactive core makes the whole model visible
in one file you can test.

## Tests

```sh
pnpm --filter optimistic-feed-demo test
# or: cd examples/optimistic-feed && node --test test/
```

- `test/queue.test.mjs` — the state machine, DOM-free: optimistic apply,
  coalescing/cancel, strict FIFO with one op in flight, retry-then-success,
  rollback + notice after max attempts, offline park/reconnect, authoritative
  acks, pagination.
- `test/app-smoke.test.mjs` — boots the real `src/app.js` in jsdom against
  the real generated backend with `?chaos=off`: renders the feed, likes
  optimistically, queues while offline, drains on reconnect, follows.

## Attribution

All data is generated procedurally from a fixed seed
(`src/feed-data.js`, mulberry32 PRNG) — names, avatars (colored initials) and
post text are invented for this demo. **No third-party datasets, fonts, or
assets are used.** The demo itself ships zero runtime dependencies;
`@orditojs/core` and `jsdom` are dev-only (the browser resolves core through
the import map from the workspace build).