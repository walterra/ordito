# Recipe: Pi Roam semantic tokens

Pi Roam exposes semantic design tokens such as `--semantic-color-text-primary` and `--semantic-color-background-surface`. Map those tokens to ordito's `oc-*` variables rather than copying Pi Roam's current light-mode hex values. The values below are references, so Pi Roam's own light/dark token changes remain in effect.

## Semantic-token mapping

| ordito variable | Pi Roam semantic token | Use |
| --- | --- | --- |
| `--oc-color-bg` | `--semantic-color-background-canvas` | Dialog, menu, and field surfaces. |
| `--oc-color-surface` | `--semantic-color-background-fill-secondary` | Secondary controls and subtle fills. |
| `--oc-color-text` | `--semantic-color-text-primary` | Primary text and labels. |
| `--oc-color-text-muted` | `--semantic-color-text-secondary` | Supporting text and metadata. |
| `--oc-color-border` | `--semantic-color-border-primary` | Control boundaries; use `--semantic-color-border-secondary` for subtle dividers. |
| `--oc-color-focus` | `--semantic-color-focus-ring` | Keyboard focus. |
| `--oc-color-primary` | `--semantic-color-background-fill-primary` | Primary filled controls. |
| `--oc-color-primary-hover` | `--semantic-color-background-fill-primary-hover` | Primary hover state. |
| `--oc-color-primary-text` | `--semantic-color-text-on-primary-fill` | Text and icons on primary fills. |
| `--oc-color-danger` | `--semantic-color-background-fill-primary-negative` | Filled danger controls. |
| `--oc-color-success` | `--semantic-color-background-fill-primary-positive` | Filled positive badges/controls. |
| `--oc-color-warning` | `--semantic-color-background-fill-primary-warning` | Filled warning badges/controls. |
| `--oc-color-info` | `--semantic-color-background-fill-primary-information` | Filled informational badges/controls. |
| `--oc-radius` | `--semantic-dimension-radius-medium` | Standard component radius. |
| `--oc-radius-sm` | `--semantic-dimension-radius-small` | Small controls and badges. |
| `--oc-radius-full` | `--semantic-dimension-radius-full` | Pill shapes. |
| `--oc-font-family` | `--semantic-font-family-ui` | Pi Roam's UI font role. |
| `--oc-font-size-sm` | `--semantic-typography-ui-secondary-font-size` | Secondary UI text. |
| `--oc-font-size-base` | `--semantic-typography-ui-primary-font-size` | Primary UI text. |
| `--oc-font-size-lg` | `--semantic-typography-ui-lead-font-size` | Larger UI text. |
| `--oc-shadow` / `--oc-shadow-lg` | `--semantic-shadow-popup` | Floating panels; choose the host's stronger elevation if needed. |
| `--oc-overlay-bg` | `--semantic-color-background-backdrop` | Modal backdrop. |
| `--oc-transition` | `--semantic-transition-feedback` | Feedback transitions. |

Pi Roam also has text-specific status tokens: `--semantic-color-text-negative`, `--semantic-color-text-positive`, `--semantic-color-text-warning`, and `--semantic-color-text-information`. Ordito currently uses some status variables for both filled backgrounds and text. Do not use a filled-button token for error text merely because the variable names match; add a host-scoped rule for the text role (including in the portal target) or choose the appropriate fill/text mapping for the component.

For spacing, map the six ordito steps to Pi Roam's semantic gap/padding scale by visual role. For example, `--oc-space-1` can use `--semantic-dimension-space-gap-x-small`, `--oc-space-2` `--semantic-dimension-space-gap-small`, `--oc-space-4` `--semantic-dimension-space-gap-medium`, `--oc-space-5` `--semantic-dimension-space-gap-large`, and `--oc-space-6` `--semantic-dimension-space-gap-x-large`; choose a padding token where the component needs padding rather than a gap. Use `--semantic-number-layer-overlay` as the base for `--oc-z-overlay`, and preserve ordito's distinct popover/dropdown ordering instead of assigning every layer the same value.

## A starting `cssVariables` map

```ts
const piRoamCssVariables = {
  "--oc-color-bg": "var(--semantic-color-background-canvas)",
  "--oc-color-surface": "var(--semantic-color-background-fill-secondary)",
  "--oc-color-text": "var(--semantic-color-text-primary)",
  "--oc-color-text-muted": "var(--semantic-color-text-secondary)",
  "--oc-color-border": "var(--semantic-color-border-primary)",
  "--oc-color-focus": "var(--semantic-color-focus-ring)",
  "--oc-color-primary": "var(--semantic-color-background-fill-primary)",
  "--oc-color-primary-hover": "var(--semantic-color-background-fill-primary-hover)",
  "--oc-color-primary-text": "var(--semantic-color-text-on-primary-fill)",
  "--oc-color-danger": "var(--semantic-color-background-fill-primary-negative)",
  "--oc-color-success": "var(--semantic-color-background-fill-primary-positive)",
  "--oc-color-warning": "var(--semantic-color-background-fill-primary-warning)",
  "--oc-color-info": "var(--semantic-color-background-fill-primary-information)",
  "--oc-radius": "var(--semantic-dimension-radius-medium)",
  "--oc-radius-sm": "var(--semantic-dimension-radius-small)",
  "--oc-radius-full": "var(--semantic-dimension-radius-full)",
  "--oc-font-family": "var(--semantic-font-family-ui)",
  "--oc-font-size-sm": "var(--semantic-typography-ui-secondary-font-size)",
  "--oc-font-size-base": "var(--semantic-typography-ui-primary-font-size)",
  "--oc-font-size-lg": "var(--semantic-typography-ui-lead-font-size)",
  "--oc-shadow": "var(--semantic-shadow-popup)",
  "--oc-shadow-lg": "var(--semantic-shadow-popup)",
  "--oc-overlay-bg": "var(--semantic-color-background-backdrop)",
  "--oc-transition": "var(--semantic-transition-feedback)",
} as const;
```

Render the view inside the React host with the `OrditoView` bridge:

```tsx
import { button } from "@orditojs/ui-components";

<OrditoView
  render={() => button({ variant: "primary", children: "Save" })}
  cssVariables={piRoamCssVariables}
  themeKey={appearanceKey}
/>
```

`appearanceKey` is supplied by the host and identifies the current theme scope. Do not read `document` or call a React hook inside the ordito `render` callback.

## Light, dark, and system behavior

Pi Roam's tokens declare `color-scheme: light dark`. With no explicit scheme, the dark token block follows `prefers-color-scheme: dark`; Pi Roam's chrome can also set `data-color-scheme="light"` or `data-color-scheme="dark"` on `<html>` for an explicit Light or Dark preference. System mode removes that attribute and lets the device preference decide.

Therefore:

- Prefer `var(--semantic-...)` values over a one-time `getComputedStyle` snapshot or a hard-coded light palette.
- If the host remounts on appearance changes, include the resolved appearance (and any theme revision) in `themeKey`. A `system` key alone does not describe a later device dark-mode change.
- A nested `data-color-scheme` or theme scope only affects its DOM descendants. A portal outside that scope needs the same variables explicitly or a target inside the scope.

## Strict CSP and portal caveats

Pi Roam's page uses a strict `style-src 'self'` policy and disables inline style elements for its UI. Do not inject ordito's `uiStyles` with a `<style>` tag or use inline style attributes for the theme. Load ordito's stylesheet through the host's approved static-stylesheet path and let `cssVariables` use CSSOM.

Pi Roam also declares cascade layers (`reset`, `elanor`, and `katex`) and isolates its page root. Unlayered plugin styles can override layered styles, and portals outside the root need their own stacking order. Put ordito styles in an explicit, deliberate layer or scope host overrides carefully; do not rely on stylesheet order alone.

For `modal`, `dropdown`, and `popover`, pass the host's approved portal `target` and the same `cssVariables` map. The target does not inherit React context or variables scoped only to the original view. Keep the overlay wrapper's z-index above Pi Roam's chrome, and test focus, Escape/outside dismissal, and scroll locking after the nodes move.
