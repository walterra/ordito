/**
 * Reactive SVG on top of ordito's `html` runtime.
 *
 * The problem: ordito core has no SVG namespace handling. A nested `html`
 * template fragment is parsed with `DOMParser` in HTML mode, so a fragment
 * rooted at a bare SVG element (`html`\`<rect …>\``) parses its root as HTML
 * and lands in the xhtml namespace, where the browser draws nothing. (Assigning
 * markup strings to an `<svg>` element's `innerHTML` works but is static only —
 * no reactivity.)
 *
 * The strategy, proven by test/svg-strategy.test.ts:
 *
 * 1. A single `html` template whose ROOT is `<svg>` parses correctly: the HTML
 *    parser's foreign-content mode namespaces the `<svg>` element and every
 *    element inside it as SVG. ordito's attribute bindings (`setAttribute`)
 *    and text bindings work unchanged on those nodes. So any chart is one
 *    `<svg>`-rooted template with all its static structure inline.
 * 2. Composed pieces (one bar, one row, a repeated mark) cannot each be a
 *    standalone `html` template — those parse in isolation and lose the SVG
 *    context. {@link svgPart} solves it: parse the piece wrapped in an `<svg>`
 *    shell (so the parser is in foreign-content mode), then move the intended
 *    element(s) back out. The bindings wired by ordito's runtime reference the
 *    elements themselves, so reactivity survives the move; disposal still
 *    cascades through the owning template.
 *
 * Note for upstream (follow-up issue for ordito core): the `html` runtime could
 * adopt a foreign-content root natively (e.g. a `svg` tagged template, or a
 * parser-context hint), which would remove the wrap-and-extract step from
 * consumers. This package does not modify core.
 */
import { html, type TemplateResult } from "@orditojs/core";

const SVG_NS = "http://www.w3.org/2000/svg";

/** Is this node an SVG-namespace element? */
export function isSvgElement(node: Node): boolean {
	return (node as { namespaceURI?: string | null }).namespaceURI === SVG_NS;
}

/**
 * Cache: the caller's literal identity -> the `<svg>`-wrapped literal identity.
 * Keyed on the same WeakMap discipline core's parse cache uses, so a piece
 * template written once and invoked in a loop is parsed once.
 */
const wrappedCache = new WeakMap<TemplateStringsArray, TemplateStringsArray>();

function wrapSvg(strings: TemplateStringsArray): TemplateStringsArray {
	let wrapped = wrappedCache.get(strings);
	if (wrapped === undefined) {
		const parts: string[] = [`<svg>${strings[0] ?? ""}`, ...strings.slice(1)];
		// Append the closing tag to the final segment, preserving the template's
		// arity. Adding it as another segment would make `html` read an extra,
		// undefined interpolation value.
		parts[parts.length - 1] = `${parts[parts.length - 1] ?? ""}</svg>`;
		// A TemplateStringsArray-shaped array: `html` reads indices and length only.
		const frozen = parts as unknown as TemplateStringsArray;
		Object.defineProperty(frozen, "raw", { value: frozen });
		Object.freeze(frozen);
		wrapped = frozen;
		wrappedCache.set(strings, wrapped);
	}
	return wrapped;
}

/**
 * A complete `<svg>`-rooted template: the markup's root must be the `<svg>`
 * element. Parsing enters foreign-content mode at the root, so the subtree is
 * namespaced as SVG and every binding inside it (attributes, text, nested
 * {@link svgPart} pieces, lists) works. Static styles are lifted to CSSOM by
 * core, so CSP-strict hosts accept the output.
 */
export function svgRoot(strings: TemplateStringsArray, ...values: unknown[]): TemplateResult {
	return html(strings, ...values);
}

/**
 * One composed piece of an SVG tree (a `<g>` row, a `<rect>` bar, …) with
 * ordito bindings, parsed in SVG context and extracted back out:
 *
 * ```ts
 * const bars = values.map((v) => svgPart`<rect width=${v}></rect>`);
 * svgRoot`<svg viewBox="0 0 100 20">${bars}</svg>`;
 * ```
 *
 * Returns a `TemplateResult` whose fragment holds the intended element(s);
 * disposing the owning template disposes this piece with it. Every interpolation
 * follows core's `html` rules (signals bind reactively; `style` goes through
 * CSSOM; `ref` works).
 */
export function svgPart(strings: TemplateStringsArray, ...values: unknown[]): TemplateResult {
	const wrapped = html(wrapSvg(strings), ...values);
	const shell = wrapped.fragment.firstElementChild;
	const fragment = document.createDocumentFragment();
	if (shell !== null) {
		// Move the shell's children out; ordito's effects hold element
		// references, so bindings survive the move.
		for (const child of [...shell.childNodes]) fragment.appendChild(child);
	}
	return { fragment, dispose: () => wrapped.dispose() };
}