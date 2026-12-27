# @orditojs/arrow

First-party Arrow IPC stream reader for [ordito](https://github.com/walterra/ordito): `arrowTable()` decodes Arrow IPC streams (little-endian primitive columns, utf8, dictionary encoding, validity bitmaps, multi-batch append) into zero-copy ordito `Table`s.

```ts
import { arrowTable } from "@orditojs/arrow";
import { surface } from "@orditojs/core";

const table = arrowTable(bytesFromYourTransport);
```

Zero runtime dependencies beyond `@orditojs/core`. Part of the ordito monorepo; released in lockstep via changesets.