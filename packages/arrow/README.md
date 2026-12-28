# @orditojs/arrow

First-party Arrow IPC stream reader for [ordito](https://github.com/walterra/ordito): `arrowTable()` decodes Arrow IPC streams (little-endian primitive columns, utf8, dictionary encoding, validity bitmaps, multi-batch append) into zero-copy ordito `Table`s.

```ts
import { arrowTable } from "@orditojs/arrow";
import { surface } from "@orditojs/core";

const table = arrowTable(bytesFromYourTransport);
```

Zero runtime dependencies — `@orditojs/core` is a peer dependency (one shared kernel instance). Part of the ordito monorepo; released in lockstep via changesets.
## Single core instance — `@orditojs/core` is a peer dependency

`@orditojs/arrow` declares `@orditojs/core` as a **peer dependency** (`>=0.9.0 <0.11.0`): your app pins one core version and this package uses that exact instance. The kernel identity is load-bearing — signals and effects only interact within ONE module instance — so a second core copy fails silently: effects registered here never retrigger your app's signals.

If your package manager resolves a second copy anyway (e.g. after your app bumps core past the range), dedupe with an override and re-test:

```yaml
# pnpm-workspace.yaml
overrides:
  '@orditojs/core': '<the version your app pins>'
```

A runtime guard in core `console.warn`s once when a duplicate instance is detected. Range rationale: the monorepo README's "Single core instance" section (CI tests companions against the workspace core, currently 0.10.x).
