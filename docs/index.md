# ordito documentation

ordito is **one reactive graph from server cache to pixel**: fine-grained state, keyed async resources, schema-native forms, and a zero-vDOM tagged-template runtime. The monorepo contains `@orditojs/core` and companion packages for animation, data transport, charts, icons, markdown, React interop, testing, and UI components.

## Guides

- [Getting started](getting-started.md) — install core and mount a reactive view.
- [Core concepts](core-concepts.md) — the kernel, resources, forms, templates, data, and server rendering.
- [Packages](packages.md) — the core package and companions, with links to their npm-facing READMEs.
- [API map](api.md) — public entry points and a curated map of the core exports.
- [Repository examples](examples.md) — the examples checked into `packages/core/examples`.
- [Host theming](host-theming.md) — framework/host responsibilities, `cssVariables`, portal limitations, CSP/cascade layers, and the test checklist.
- [Agent host integration](agent-host-integration.md) — the concise integration checklist and anti-patterns.
- [Pi Roam recipe](recipes/pi-roam.md) — semantic-token mapping, light/dark behavior, strict CSP, and portal caveats.
- [Kibana/EUI recipe](recipes/kibana-eui.md) — `useEuiTheme` mapping, nested providers/color modes, mounting, and portal caveats.

## Repository

- [Root README](../README.md) — the repository overview and contributor commands.
- [Contributor instructions](../AGENTS.md) — workspace, release, and verification conventions.
- [License](../LICENSE) — the repository license.

Package READMEs remain package-facing entry points. These guides provide the fuller documentation and link back to the source and examples for details.
