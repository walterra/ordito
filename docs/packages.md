# Packages

The pnpm workspace contains `@orditojs/core` and the following companion packages. Each companion declares `@orditojs/core` as a peer dependency so the application and companion use the same core instance; the application must resolve one core instance. See the root README's “Single core instance” section for the peer-range and deduplication details.

| Package | Purpose | npm-facing README |
| --- | --- | --- |
| `@orditojs/core` | Reactive kernel, resources, forms, templates, data, SSR, streaming, and testing primitives. | [README](../packages/core/README.md) |
| `@orditojs/animation` | Reactive timeline playback with looping, holds, playback controls, and deterministic scheduler injection. | [README](../packages/animation/README.md) |
| `@orditojs/arrow` | Arrow IPC stream reader that decodes into ordito tables. | [README](../packages/arrow/README.md) |
| `@orditojs/charts` | Reactive SVG charts from columnar data, including chart primitives and crossfiltering. | [README](../packages/charts/README.md) |
| `@orditojs/icons` | Tree-shakable icon components with per-set and per-icon imports. | [README](../packages/icons/README.md) |
| `@orditojs/markdown` | CommonMark + GFM markdown rendering to ordito templates, sanitized by default. | [README](../packages/markdown/README.md) |
| `@orditojs/react-adapter` | React hooks for ordito signals, resources, and mutations through `useSyncExternalStore`. | [README](../packages/react-adapter/README.md) |
| `@orditojs/testing` | Testing Library DOM queries bound to ordito's deterministic testing primitives. | [README](../packages/testing/README.md) |
| `@orditojs/ui-components` | Component kit with styles for buttons, overlays, tabs, fields, badges, and navigation. | [README](../packages/ui-components/README.md) |

## Core entry points

`@orditojs/core` exposes the full barrel and deep entry points for the kernel, DOM, data, resources, forms, portals, lazy boundaries, and testing. The [package export map](../packages/core/package.json) is the authoritative list of import specifiers; the [API map](api.md) provides a guide to the exports.

## Dependency notes

- Core has no runtime dependencies. `@orditojs/animation` also has no third-party runtime dependencies; core is its peer dependency.
- `@orditojs/markdown` declares the unified/remark/rehype runtime stack, and `@orditojs/testing` declares `@testing-library/dom`. Their READMEs explain these maintainer-approved exceptions to the core zero-dependency rule.
- `@orditojs/react-adapter` also declares React as a peer dependency.

## Third-party credits

- The icon package vendors [Heroicons](https://github.com/tailwindlabs/heroicons); its upstream [license](../packages/icons/src/heroicons/LICENSE) ships with the package.
- Arrow IPC support credits the [Apache Arrow project](https://github.com/apache/arrow); see the [upstream license](https://github.com/apache/arrow/blob/main/LICENSE).
- Markdown rendering uses the unified/remark/rehype ecosystem; see the [markdown README](../packages/markdown/README.md) for the dependency and sanitization details.
