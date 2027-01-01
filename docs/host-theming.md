# Host theming

ordito components use semantic `oc-*` classes and CSS custom properties. A host application can theme an ordito subtree without replacing ordito's components or globally rewriting its stylesheet. This guide describes the host-theming contract implemented in this branch: `cssVariables`, component `target` options, and the React `OrditoView` bridge. Check the exported declarations before using an option with an older published release.

## Framework and host responsibilities

| Framework | Consuming application |
| --- | --- |
| Owns the semantic markup, `oc-*` classes, default variables, reactive bindings, and portal/overlay lifetimes. | Owns the visual theme: semantic token values, light/dark behavior, and any host-specific component rules. |
| Applies `cssVariables` through CSSOM to the rendered content and, for overlays, the overlay wrapper. | Loads the ordito stylesheet and supplies the variables for both in-tree content and portalled content. |
| Supports an explicit portal `target` so a host can choose its overlay container. | Chooses a host-owned `target`, stacking order, and focus/dismissal behavior for modals, dropdowns, and popovers. |
| Provides the React `OrditoView` mounting bridge. | Keeps React providers, ordito state, and theme identity in the correct React/ordito lifetimes. |

The host remains responsible for loading `@orditojs/ui-components/styles.css` (or using its CSP-compatible equivalent). `cssVariables` changes custom-property values; it does not load a stylesheet or make host CSS available inside a portal.

## The generic contract

```ts
type CssVariables = Readonly<Record<string, string>>;

portal(content, {
  target?: Element,
  cssVariables?: CssVariables,
});

overlay(anchor, content, {
  target?: Element,
  cssVariables?: CssVariables,
  // Existing placement, measurement, dismissal, and zIndex options remain available.
});

modal({ /* existing options */ target?: Element, cssVariables?: CssVariables });
dropdown({ /* existing options */ target?: Element, cssVariables?: CssVariables });
popover({ /* existing options */ target?: Element, cssVariables?: CssVariables });

interface OrditoViewProps {
  render: () => TemplateResult;
  cssVariables?: CssVariables;
  themeKey?: unknown;
  className?: string;
}
```

Keys are CSS custom-property names, including the leading `--`; values are CSS values, not React style objects. For example:

```ts
const variables = {
  "--oc-color-bg": "var(--host-color-surface)",
  "--oc-color-text": "var(--host-color-text)",
  "--oc-color-focus": "var(--host-color-focus)",
} as const;
```

Use `var()` references when the host already has semantic tokens. That lets a host color-mode change update the CSS without rebuilding an ordito template. Pass the same theme to every relevant surface; an in-tree variable does not automatically follow content moved to `document.body` or another portal target.

`themeKey` is a stable host-defined identity for the React view's theme scope, not a CSS variable. Changing it disposes the current template and mounts a fresh one. Use it when chart colors or other values are baked into the template rather than expressed as `var()` references. Keep it stable across unrelated renders and preserve ordito state and portal lifetimes deliberately.

## Portal and overlay limitations

- A portal **moves** template nodes; it does not clone them. Disposal removes the portalled nodes and stops their bindings. The host-owned target remains in the document.
- For `portal`, `cssVariables` are applied to each top-level element moved into the target, not to the target itself. Text-only top-level nodes cannot carry custom properties. Descendants inherit from the element that received them. `overlay` also applies the variables to its wrapper.
- A target outside the original themed subtree does not inherit variables scoped only to that subtree. Use a target inside the themed subtree, put the tokens on a common ancestor such as `:root`, or pass the resolved values through `cssVariables`.
- Portal and overlay `cssVariables` are captured when they are created. Reopen or recreate the surface to replace the record; use `var()` references when the host's token values should change live. An already-open portal does not receive later React `cssVariables` updates automatically.
- `target` is the destination, not the positioning anchor. Dropdowns and popovers still need their anchor/trigger behavior; a modal still needs its open/close and focus behavior.
- Portals escape overflow and stacking contexts, but they also leave the original DOM ancestry. Check z-index on the overlay wrapper, transformed ancestors, focus restoration, outside-click handling, and scroll locking in the real host.
- A single `TemplateResult` is single-use when portalled. Use a content factory for popovers or other content that must be opened more than once.
- Portals and explicit DOM targets are client-side concerns. Do not require a DOM target during server rendering.

## CSP and cascade-layer guidance

With a strict CSP such as `style-src 'self'` without `'unsafe-inline'`, inline `<style>` elements and style attributes can be refused. Use a linked stylesheet for ordito's CSS and CSSOM (`element.style.setProperty(...)`) for `cssVariables`; do not serialize variables with `setAttribute("style", ...)` or inject `uiStyles` through a `<style>` element. Test in a real browser: jsdom does not enforce CSP.

Cascade layers control stylesheet precedence, not DOM inheritance. Declare the layer order before imports, and remember that unlayered rules outrank layered rules regardless of source order. Avoid global `!important` overrides and do not use a layer strategy as a substitute for passing variables to portals. Inline custom properties and layered host rules can interact differently, so verify the final computed styles in both the original tree and the portal.

## Test checklist

- [ ] In-tree light and dark themes produce the expected computed colors, borders, radii, spacing, typography, shadows, and focus rings.
- [ ] `portal` and `overlay` work with the default body target and an explicit host `target`; multiple top-level elements and nested content retain the intended variables.
- [ ] The portal target itself is not unexpectedly modified, and disposal/reopening does not leave stale nodes, listeners, or theme state.
- [ ] `modal`, `dropdown`, and `popover` forward `target` and `cssVariables`; anchor positioning, Escape/outside dismissal, focus trapping/restoration, and scroll locking still work.
- [ ] React `OrditoView` mounts the result of `render`, updates correctly, cleans up on unmount, and handles a deliberate `themeKey` change without duplicate mounts.
- [ ] A real strict-CSP browser loads the stylesheet and applies CSSOM variables without inline style elements or style-attribute writes.
- [ ] Host and ordito cascade layers produce the intended precedence, including content portalled outside the original root.
- [ ] Light/dark/system changes and nested host theme scopes are checked in both the original tree and every portal.
- [ ] SSR does not require a DOM target, and the application still resolves one shared core instance.
