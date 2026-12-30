# Repository examples

These examples are checked into `packages/core/examples` and are typechecked by the repository. Rendering them requires a DOM environment, such as a browser or jsdom. They import from `../src/index.ts` to exercise the workspace source; published-package code should use `@orditojs/core` imports.

- [`users.ts`](../packages/core/examples/users.ts) — signals, a keyed resource with SWR options, a mutation, a schema-native form, computed templates, and `mount`.
- [`dashboard.ts`](../packages/core/examples/dashboard.ts) — a columnar table, a lazy query, computed keyed rows, and markup-string compilation with `compile`.
- [`nested-keyed.ts`](../packages/core/examples/nested-keyed.ts) — nested keyed lists, reactive sources re-derived by key, and bindings for mutable content under unchanged keys.

For the binding rules behind the nested example, see [Core concepts](core-concepts.md#templates-and-bindings).
