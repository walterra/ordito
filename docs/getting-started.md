# Getting started

## Requirements

The packages declare **Node.js 23.6 or newer**. The `html` and `mount` APIs need a DOM at render time: use a browser, or install `document` and `DOMParser` from jsdom in tests. Core itself has no runtime dependencies.

## Install core

```sh
npm install @orditojs/core
```

Or with pnpm:

```sh
pnpm add @orditojs/core
```

Companion packages declare `@orditojs/core` as a peer dependency. Install them alongside one shared core instance; see [Packages](packages.md) for the package list and dependency notes.

## Mount a reactive view

```ts
import { signal, html, mount } from "@orditojs/core";

const count = signal(0);

const view = html`
  <button onclick=${() => count.update((n) => n + 1)}>
    Count: ${count}
  </button>
`;

const dispose = mount(view, document.body);
```

`signal(0)` creates a writable reactive value. Reading `count` inside the template tracks it, so the text binding updates when the button writes a new value. `mount` appends the template's nodes and returns a disposer for its effects and listeners; the DOM nodes themselves remain mounted when you call `dispose`.

For a larger example that combines signals, a keyed resource, a mutation, a schema-native form, and templates, see [`users.ts`](../packages/core/examples/users.ts). The repository examples import from `../src/index.ts` so they can be typechecked against the workspace source; application code should import from `@orditojs/core`.

## Next steps

- Read [Core concepts](core-concepts.md) for the reactive graph, resource cache, forms, and binding rules.
- Browse [Repository examples](examples.md) for columnar data, lazy queries, and nested keyed lists.
- Use the [API map](api.md) to find entry points and exports.
