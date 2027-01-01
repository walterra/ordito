# Agent host-integration checklist

Use this checklist when adding an ordito view to a host application. The API names below are the host-theming contract; do not invent parallel theme props.

## Checklist

- [ ] Read [Host theming](host-theming.md) and the relevant [Pi Roam](recipes/pi-roam.md) or [Kibana/EUI](recipes/kibana-eui.md) recipe.
- [ ] Identify the host's semantic tokens, color-mode behavior, CSP, cascade layers, and approved portal target.
- [ ] Use `cssVariables?: Readonly<Record<string, string>>` with `--oc-*` keys and CSS values; do not replace ordito's semantic classes.
- [ ] Use `target?: Element` and `cssVariables` on `modal`, `dropdown`, and `popover` when their content is portalled. Preserve anchors, dismissal, focus, and disposal behavior.
- [ ] In React, use `OrditoView` with `render: () => TemplateResult`, `cssVariables?`, and a stable `themeKey?`; let the adapter own mounting and cleanup.
- [ ] Keep one EUI provider at the host root and use nested `EuiThemeProvider` only for section-specific overrides. Call `useEuiTheme` in React, not in the ordito template.
- [ ] Test in-tree and portalled content in light/dark modes, with strict CSP and the host's cascade/stacking rules.
- [ ] Keep one shared core instance. Do not add runtime dependencies or edit package versions; follow the repository's changeset policy for shipped behavior.

## Anti-patterns

- Globally overriding `:root` or hard-coding a light palette instead of mapping host semantic tokens.
- Assuming `document.body` portals inherit variables or React context from the original view.
- Injecting `<style>` or writing a `style` attribute under a strict CSP; use linked CSS and CSSOM.
- Nesting `EuiProvider` instances, calling `useEuiTheme` outside React, or ignoring a nested `EuiThemeProvider`/`inverse` mode.
- Changing `themeKey` on every render, manually calling `mount`, or remounting in a way that loses state and portals.
- Reusing one `TemplateResult` for a popover that must reopen; use a content factory.
- Editing source, tests, package files, AGENTS.md, or release files for a documentation-only integration task.
