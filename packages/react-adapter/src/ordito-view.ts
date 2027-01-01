import { createElement, useEffect, useRef } from "react";
import { mount, type TemplateResult } from "@orditojs/core";

/** Props for bridging an ordito template factory into a React-owned DOM host. */
export interface OrditoViewProps {
  /** Build a fresh template each time the view is mounted. */
  render: () => TemplateResult;
  /** CSS custom properties to apply to the host element. */
  cssVariables?: Readonly<Record<string, string>>;
  /** Change this value to dispose of the current template and mount a fresh one. */
  themeKey?: unknown;
  /** Optional class for the host element. */
  className?: string;
}

/**
 * Apply custom properties without going through a `style` attribute.
 *
 * The previous names are tracked so removing a property from `cssVariables`
 * also removes it from the host. The host is private to this component, so
 * clearing the names it owns cannot disturb a template's own inline styles.
 */
function applyCssVariables(
  host: HTMLDivElement,
  variables: Readonly<Record<string, string>> | undefined,
  applied: Set<string>,
): void {
  const next = variables ?? {};

  for (const name of [...applied]) {
    if (!Object.prototype.hasOwnProperty.call(next, name)) {
      host.style.removeProperty(name);
      applied.delete(name);
    }
  }

  for (const [name, value] of Object.entries(next)) {
    host.style.setProperty(name, value);
    applied.add(name);
  }
}

/**
 * Mount an ordito {@link TemplateResult} into a React-owned `<div>`.
 *
 * The factory is called from an effect, never during React render. This makes
 * StrictMode's setup/cleanup replay safe: each setup gets a fresh template,
 * and each cleanup disposes it and removes the nodes that `mount()` adopted.
 * Effects also keep server rendering free of DOM work; on the server the
 * component renders only its empty host element.
 */
export function OrditoView({
  render,
  cssVariables,
  themeKey,
  className,
}: OrditoViewProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const appliedVariablesRef = useRef<Set<string>>(new Set());

  // Keep variable updates independent of template mounting. In particular, a
  // new inline cssVariables object must not needlessly remount the template.
  useEffect(() => {
    const host = hostRef.current;
    if (host !== null) {
      applyCssVariables(host, cssVariables, appliedVariablesRef.current);
    }
  }, [cssVariables]);

  useEffect(() => {
    const host = hostRef.current;
    if (host === null) return;

    // The variable effect runs first on initial mount. Apply them here too so
    // a themeKey/render remount always has the current values, even when the
    // variable object itself is unchanged.
    applyCssVariables(host, cssVariables, appliedVariablesRef.current);

    const result = render();
    const dispose = mount(result, host);

    return () => {
      try {
        dispose();
      } finally {
        // core's mount disposer tears down bindings but deliberately leaves
        // the adopted DOM nodes in place. This host is owned by OrditoView.
        host.replaceChildren();
        for (const name of appliedVariablesRef.current) {
          host.style.removeProperty(name);
        }
        appliedVariablesRef.current.clear();
      }
    };
    // cssVariables has its own effect above; including it here would remount
    // the template for a style-only update.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [render, themeKey]);

  return createElement("div", { ref: hostRef, className });
}
