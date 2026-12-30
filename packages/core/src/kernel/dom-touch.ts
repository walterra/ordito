/**
 * Internal bridge between form fields and DOM two-way bindings.
 *
 * A field value remains an ordinary writable signal. The binding runtime
 * calls the optional hook only from a real `input`/`change` listener; signal
 * writes made by application code never call it. `Symbol.for` keeps the
 * bridge stable across module instances without adding a public signal API.
 *
 * @internal
 */
export const DOM_TOUCH = Symbol.for("ordito.dom.touch");

export interface DomTouchTarget {
  [DOM_TOUCH]?: () => void;
  /** Optional hook for a wrapper around a form field's value signal. */
  touch?: () => void;
}

/** Attach the event-only touch hook to a field's value signal. @internal */
export function setDomTouch(target: object, touch: () => void): void {
  Object.defineProperty(target, DOM_TOUCH, {
    value: touch,
    configurable: true,
    enumerable: false,
  });
}

/** Run a field's touch hook when a DOM binding receives a user event. @internal */
export function touchFromDomEvent(target: unknown): void {
  if (typeof target !== "function" && (typeof target !== "object" || target === null)) return;
  const binding = target as DomTouchTarget;
  const hook = typeof binding[DOM_TOUCH] === "function" ? binding[DOM_TOUCH] : binding.touch;
  if (typeof hook === "function") hook.call(target);
}
