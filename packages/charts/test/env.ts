/**
 * jsdom setup for chart tests. jsdom ships no types of its own; require it
 * and type the small surface these tests use (mirrors core's own test setup).
 * The DOM types come from TypeScript's default DOM lib.
 */
import { createRequire } from "node:module";

const { JSDOM } = createRequire(import.meta.url)("jsdom") as {
	JSDOM: new (markup?: string) => { window: Window & { DOMParser: typeof DOMParser } };
};

export interface DomEnv {
	document: Document;
	/** The jsdom window (event constructors live here). */
	window: Window & { DOMParser: typeof DOMParser; MouseEvent: typeof MouseEvent };
	/** A container element to mount into. */
	host: Element;
}

export function setupDom(): DomEnv {
	const dom = new JSDOM("<!doctype html><html><body></body></html>");
	const { window } = dom;
	globalThis.document = window.document;
	globalThis.DOMParser = window.DOMParser;
	const host = window.document.createElement("div");
	return { document: window.document, window: window as DomEnv["window"], host };
}