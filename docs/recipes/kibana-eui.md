# Recipe: Kibana and Elastic UI (EUI)

Kibana's React UI uses Elastic UI Framework (EUI). The integration should read EUI's calculated theme in a React component and pass plain CSS custom-property values to ordito. EUI and ordito remain separate component systems; this recipe themes ordito's semantic variables rather than trying to render EUI components inside an ordito template.

## Read `useEuiTheme` in React

`useEuiTheme()` returns the current `euiTheme`, `modifications`, `colorMode`, and `highContrastMode`. The `euiTheme.colors` values are calculated for the active color mode. Call the hook in a React component below the appropriate EUI provider, then pass the resulting object to `OrditoView`:

```tsx
import { useEuiTheme } from "@elastic/eui";
import { OrditoView } from "@orditojs/react-adapter";
import { button } from "@orditojs/ui-components";

function KibanaOrditoView() {
  const { euiTheme, colorMode } = useEuiTheme();
  const cssVariables = {
    "--oc-color-primary": euiTheme.colors.primary,
    "--oc-color-bg": euiTheme.colors.backgroundBasePlain,
    "--oc-color-surface": euiTheme.colors.backgroundBaseSubdued,
    "--oc-color-text": euiTheme.colors.textParagraph,
    "--oc-color-text-muted": euiTheme.colors.textSubdued,
    "--oc-color-border": euiTheme.colors.borderBaseSubdued,
    "--oc-color-focus": euiTheme.colors.primary,
    "--oc-color-danger": euiTheme.colors.danger,
    "--oc-color-success": euiTheme.colors.success,
    "--oc-color-warning": euiTheme.colors.warning,
    "--oc-color-info": euiTheme.colors.accentSecondary,
    "--oc-radius": euiTheme.border.radius.control,
    "--oc-radius-sm": euiTheme.border.radius.inline,
    "--oc-radius-full": "9999px",
    "--oc-space-1": euiTheme.size.xxs,
    "--oc-space-2": euiTheme.size.xs,
    "--oc-space-3": euiTheme.size.s,
    "--oc-space-4": euiTheme.size.m,
    "--oc-space-5": euiTheme.size.l,
    "--oc-space-6": euiTheme.size.xl,
    "--oc-overlay-bg": euiTheme.colors.backgroundBaseInteractiveOverlay,
  } as const;

  return (
    <OrditoView
      render={() => button({ variant: "primary", children: "Save" })}
      cssVariables={cssVariables}
      themeKey={colorMode}
    />
  );
}
```

This is a starting map, not a substitute for checking the EUI version in the host. In particular:

- Use EUI's hover/fill token for `--oc-color-primary-hover` and the other hover variables; do not assume the base color is the hover color.
- Choose the EUI text-on-fill role for `--oc-color-primary-text` and verify contrast in both modes. EUI's `textGhost`/`textInk` roles are not interchangeable with every filled background.
- EUI has separate text and background status tokens. Use `textDanger`, `textSuccess`, `textWarning`, and related tokens for text, and the corresponding filled/background tokens for filled controls.
- Use EUI's font and shadow tokens where available. `euiFontSizeFromScale` can provide ordito's small/base/large font sizes; use host layer tokens or preserve ordito's z-index ordering if the EUI version does not expose equivalent layer tokens.

EUI theme keys generally stay the same when light/dark values change; only their calculated values change. Recompute the map from `useEuiTheme` rather than caching one global palette.

## Providers and color modes

Keep one `EuiProvider` at the Kibana application root. Do not add another `EuiProvider` around each ordito view: nested providers can warn or return early and duplicate global setup. Nested `EuiThemeProvider` instances are the supported way to override a section or component theme:

```tsx
<EuiProvider>
  <EuiThemeProvider colorMode="inverse">
    <KibanaOrditoView />
  </EuiThemeProvider>
</EuiProvider>
```

The provider prop accepts `light`, `dark`, or `inverse`; the value returned by `useEuiTheme().colorMode` is the resolved `LIGHT` or `DARK` mode. Keep those vocabularies distinct. If two nested providers have the same resolved color mode but different `modify` values, include a host theme/modification revision in `themeKey` as well, or ensure the updated `cssVariables` are applied without remounting.

A nested `inverse` provider can intentionally make a section different from the page. Pass the variables from that nested provider to ordito; reading the root provider's theme in a sibling component will not reproduce the inverse section.

## Mounting and portal caveats

- Render `OrditoView` as a React child below the EUI provider. Its `render` prop is a factory returning a `TemplateResult`; do not pass an already-created template as React children or call `mount()` manually inside the component. The adapter owns mounting and disposal.
- Keep ordito state and the React view in one deliberate lifetime. A `themeKey` change can remount the view if that is the adapter's reconciliation strategy; do not change it on every render or lose form/focus state accidentally.
- For imperative `modal`, `dropdown`, and `popover` calls, pass `target?: Element` and `cssVariables` explicitly. `target` is the destination element, not a React ref or selector, and does not replace a dropdown/popover anchor.
- EUI portals can remain within EUI's React context even when their DOM is outside the original subtree. An ordito portal moves DOM nodes and does not carry React context or scoped CSS variables with it. Compute variables in the nested provider and forward them to the ordito surface, or use a target inside the themed subtree.
- Coordinate z-index and focus behavior when EUI and ordito overlays are used together. Avoid stacking two modal focus traps or letting an ordito overlay disappear behind an EUI portal; test outside-click and Escape handling in the composed UI.
- EUI/Emotion style injection has its own CSP and cache requirements. The ordito `cssVariables` CSSOM path does not relax a host CSP for EUI's styles.

Test light, dark, inverse, and nested modified providers in both the original tree and portalled modals/dropdowns/popovers, including unmount and reopen cycles.
