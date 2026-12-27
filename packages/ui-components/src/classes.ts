/**
 * Shared class-name helpers for the component kit.
 *
 * Every component composes its semantic `oc-*` classes through {@link cx}
 * and appends the caller's `class` passthrough last, so app overrides win
 * on specificity ties by source order and the passthrough is never dropped.
 */

/**
 * Join class-name parts, dropping empties:
 * `cx("oc-btn", false, "oc-btn--primary", undefined, "extra")` →
 * `"oc-btn oc-btn--primary extra"`. Returns `""` for no parts, which the
 * components normalize to an omitted attribute.
 */
export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter((part): part is string => typeof part === "string" && part.length > 0).join(" ");
}

/**
 * Normalize a composed class string for attribute interpolation: an empty
 * result becomes `undefined`, which the `html` runtime strips from the
 * attribute instead of writing `class=""`.
 */
export function cls(value: string): string | undefined {
  return value.length > 0 ? value : undefined;
}