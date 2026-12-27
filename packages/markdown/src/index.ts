/**
 * @orditojs/markdown — `markdown()` renders a markdown source string to an
 * ordito {@link TemplateResult} via the unified stack react-markdown wraps
 * internally (remark-parse + remark-gfm -> remark-rehype -> rehype-sanitize
 * -> rehype-stringify), compiled with core's `compile()` factory.
 *
 * Sanitized by default; per-source compile cache (bounded LRU) so re-renders
 * of unchanged sources reuse the compiled factory without re-running the
 * markdown pipeline. Reactive usage is ordinary: `computed(() =>
 * markdown(source()))`.
 */
import { compile, type TemplateResult } from "@orditojs/core";
import { cachedFactory, clearCache, type CompiledFactory } from "./cache.ts";
import { decodeFragment } from "./entities.ts";
import { runPipeline, type GfmExtension } from "./pipeline.ts";

export type { GfmExtension } from "./pipeline.ts";
export {
  streamingMarkdown,
  createStreamRenderer,
  clearStreamingCache,
  setStreamingCacheLimit,
  streamingCacheSize,
  DEFAULT_STREAM_CACHE_LIMIT,
  type StreamingMarkdownOptions,
  type StreamRenderer,
} from "./streaming.ts";

/** Options for markdown(). */
export interface MarkdownOptions {
  /**
   * Run rehype-sanitize (default schema) on the HTML before compiling.
   * Default: true. Setting false allows raw HTML from the source through —
   * document as unsafe.
   */
  readonly sanitize?: boolean;
  /** Restrict to a subset of GFM (e.g. `["table", "tasklist"]`). Default: all. */
  readonly gfm?: readonly GfmExtension[];
}

/**
 * Stable cache key: the source verbatim, plus a JSON serialization of the
 * normalized options (defaults applied, GFM list order-insensitive), so
 * `markdown(src)` and `markdown(src, {})` share one entry.
 */
function cacheKey(source: string, options: MarkdownOptions | undefined): string {
  const gfm = options?.gfm === undefined ? undefined : [...options.gfm].sort();
  const normalized = {
    sanitize: options?.sanitize !== false,
    gfm,
  };
  return `${source}|${JSON.stringify(normalized)}`;
}

/**
 * Render a markdown source string to a TemplateResult. The compile cache is
 * keyed by source string (bounded LRU, default 64 entries) so re-renders of
 * unchanged sources reuse the compiled factory; reactive usage is ordinary
 * computed(() => markdown(source())).
 *
 * The result is sanitized by default (rehype-sanitize's default schema
 * strips `<script>`/`<style>`, `on*` attributes, and unsafe URLs; raw HTML
 * in the source is removed). `sanitize: false` lets raw HTML through —
 * unsafe unless the source is trusted.
 *
 * `document` is expected from the environment (browser, or jsdom in tests)
 * at invocation time — the same assumption core's compiler makes.
 */
export function markdown(source: string, options?: MarkdownOptions): TemplateResult {
  const factory: CompiledFactory = cachedFactory(cacheKey(source, options), () => {
    const resolved = {
      sanitize: options?.sanitize !== false,
      gfm: options?.gfm,
    };
    // Pipeline runs here, on a cache miss only: markdown -> HTML string.
    const html = runPipeline(source, resolved);
    // Markup parsed once into a program; every invocation makes fresh nodes.
    return compile(html);
  });

  const result = factory([]);
  // rehype-stringify escapes &, <, > and "; core's compiler keeps text and
  // attribute values verbatim, so decode the fresh fragment's references
  // once (entities.ts).
  decodeFragment(result.fragment as DocumentFragment);
  return result;
}

/** Clear the compile cache (tests). */
export function clearMarkdownCache(): void {
  clearCache();
}