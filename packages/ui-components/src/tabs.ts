/**
 * `tabs()` — an accessible tabbed section wired to a caller-owned signal.
 *
 * Full ARIA tabs pattern: `role="tablist"` of `role="tab"` buttons with
 * `aria-selected`, roving `tabindex`, and one `role="tabpanel"` per tab
 * whose `hidden` state tracks the active signal. Arrow Left/Right (and
 * Up/Down, Home/End) move the active tab and its focus; clicking a tab
 * selects it.
 *
 * ```ts
 * import { signal } from "@orditojs/core";
 * import { tabs } from "@orditojs/ui-components";
 *
 * const active = signal("one");
 * tabs({
 *   active,
 *   tabs: [
 *     { id: "one", label: "First", content: "Panel one" },
 *     { id: "two", label: "Second", content: "Panel two" },
 *   ],
 * });
 * ```
 */
import { computed, html, type Signal, type TemplateResult } from "@orditojs/core";
import { cls, cx } from "./classes.ts";

/** One tab: its identity, its visible label, and its panel content. */
export interface Tab {
  /** Stable id; also the value the `active` signal holds when selected. */
  id: string;
  /** Label on the tab button. */
  label: string;
  /** Panel content: text, a {@link TemplateResult}, or an array of either. */
  content?: unknown;
}

/** Options for {@link tabs}. */
export interface TabsOptions {
  /** The tabs, in order. */
  tabs: readonly Tab[];
  /** Caller-owned active tab id — written by clicks and arrow keys. */
  active: Signal<string>;
  /** Extra classes appended after the semantic ones. */
  class?: string;
}

/**
 * An accessible tab section. See the module docs for the usage snippet.
 */
export function tabs(options: TabsOptions): TemplateResult {
  const { tabs: tabList, active, class: extra } = options;
  const className = cls(cx("oc-tabs", extra));

  const buttons: TemplateResult[] = tabList.map((tab) => {
    const isActive = computed(() => active() === tab.id);
    const buttonClass = computed(() =>
      cls(cx("oc-tabs__tab", isActive() ? "oc-tabs__tab--active" : "", extra)),
    );
    const selected = computed(() => (isActive() ? "true" : "false"));
    const tabIndex = computed(() => (isActive() ? "0" : "-1"));
    const tabId = `oc-tab-${tab.id}`;
    const panelId = `oc-panel-${tab.id}`;
    return html`<button
      type="button"
      role="tab"
      id="${tabId}"
      class="${buttonClass}"
      data-tab-id="${tab.id}"
      aria-selected="${selected}"
      aria-controls="${panelId}"
      tabindex="${tabIndex}"
      onclick=${() => active.set(tab.id)}
    >${tab.label}</button>`;
  });

  const panels: TemplateResult[] = tabList.map((tab) => {
    // NB: the html runtime removes falsy attribute values, so the inactive
    // state must interpolate a truthy string ("true"), not "".
    const hidden = computed(() => (active() === tab.id ? undefined : "true"));
    const tabId = `oc-tab-${tab.id}`;
    return html`<div
      role="tabpanel"
      id="${`oc-panel-${tab.id}`}"
      class="oc-tabs__panel"
      aria-labelledby="${tabId}"
      hidden="${hidden}"
    >${tab.content ?? ""}</div>`;
  });

  const onKeydown = (event: KeyboardEvent): void => {
    const index = tabList.findIndex((tab) => tab.id === active());
    let next: number | undefined;
    switch (event.key) {
      case "ArrowRight":
      case "ArrowDown":
        next = (index + 1) % tabList.length;
        break;
      case "ArrowLeft":
      case "ArrowUp":
        next = (index - 1 + tabList.length) % tabList.length;
        break;
      case "Home":
        next = 0;
        break;
      case "End":
        next = tabList.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    const target = tabList[next];
    if (target === undefined) return;
    active.set(target.id);
    // Follow focus to the newly active tab (roving tabindex).
    const list = event.currentTarget as Node | null;
    if (list !== null && list.nodeType === 1) {
      (list as Element).querySelector<HTMLElement>(`[data-tab-id="${target.id}"]`)?.focus();
    }
  };

  return html`<div class="${className}">
    <div role="tablist" class="oc-tabs__list" onkeydown=${onKeydown}>${buttons}</div>
    ${panels}
  </div>`;
}