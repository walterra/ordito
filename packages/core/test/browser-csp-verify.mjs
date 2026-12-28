/**
 * Real-browser CSP verification for the CSSOM style fix (issue #87).
 *
 * jsdom does NOT enforce CSP (verified: it applies setAttribute("style", …)
 * even under a CSP meta), so unit tests stub the browser's refusal instead.
 * This script provides the complementary check against a REAL browser with
 * an enforced `Content-Security-Policy: default-src 'none'; script-src
 * 'self'; style-src 'self'` header — no 'unsafe-inline' anywhere, so style
 * attributes, `setAttribute("style", …)` and inline scripts are all refused.
 *
 * Usage:
 *   node test/browser-csp-verify.mjs        # prints the URL, serves until Ctrl-C
 *   # in another terminal, drive any headless browser at the URL, e.g.:
 *   agent-browser --session csp open <url>
 *   agent-browser --session csp eval "document.getElementById('out').textContent"
 *
 * The page writes a JSON report into #out; expected values are documented
 * inline and in the PR. Hermetic: binds 127.0.0.1 on an ephemeral port and
 * serves only this repo's built dist/ (no network).
 */
import http from "node:http";
import { readFile } from "node:fs/promises";
import { dirname, join, extname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const distDir = join(here, "..", "dist");

const CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'none'; font-src 'none'";

const PAGE = `<!doctype html>
<html><head><meta charset="utf-8"><title>csp-style-verify</title></head>
<body><pre id="out">pending</pre><script type="module" src="/app.js"></script></body></html>`;

const APP = `
import { signal, html, compile } from '/core/index.js';

const report = {};
const css = (el) => getComputedStyle(el).color;
const flush = () => new Promise((r) => setTimeout(r, 20)); // let scheduled effects run

// Baseline: computed color of a div with no styles at all (default black).
const plain = document.createElement('div');
document.body.appendChild(plain);
const DEFAULT_COLOR = css(plain);

// Control A — raw attribute under CSP: EXPECTED REFUSED (attribute lands in
// the DOM but the computed style stays at the default).
const a = document.createElement('div');
a.setAttribute('style', 'color: lime');
document.body.appendChild(a);
report.a_setAttributeRefused = css(a) !== 'rgb(0, 255, 0)';

// Control B — CSSOM under CSP: EXPECTED APPLIED.
const b = document.createElement('div');
b.style.cssText = 'color: lime';
document.body.appendChild(b);
report.b_cssTextApplied = css(b) === 'rgb(0, 255, 0)';

// Control C — parsed style attribute under CSP: observed, not asserted.
document.body.insertAdjacentHTML('beforeend', '<div id="parsed" style="color: fuchsia">x</div>');
report.c_parsedStyleAttrApplied = css(document.getElementById('parsed')) === 'rgb(255, 0, 255)';

// Control D — cloneNode of a cssText-styled element: does the clone keep it?
// (cloneSkeleton clones the hoisted skeleton per mount, so this must hold.)
const d = document.createElement('div');
d.style.cssText = 'color: lime';
const dClone = d.cloneNode(true);
document.body.appendChild(dClone);
report.d_cloneKeepsStyle = css(dClone) === 'rgb(0, 255, 0)';

// The fix — static html template with a literal style attribute.
const s = html\`<div id="static" style="color: red; padding: 8px">hi</div>\`;
document.body.appendChild(s.fragment);
report.staticHtmlColor = css(document.getElementById('static')); // EXPECT "rgb(255, 0, 0)"
report.staticHtmlPadding = getComputedStyle(document.getElementById('static')).paddingTop; // EXPECT "8px"

// The fix — reactive style binding.
const theme = signal('color: blue');
const r = html\`<div id="reactive" style=\${theme}>hi</div>\`;
document.body.appendChild(r.fragment);
report.reactiveInitial = css(document.getElementById('reactive')); // EXPECT "rgb(0, 0, 255)"
theme.set('color: green');
await flush();
report.reactiveAfterUpdate = css(document.getElementById('reactive')); // EXPECT "rgb(0, 128, 0)"
theme.set(null);
await flush();
report.reactiveAfterNull = css(document.getElementById('reactive')) === DEFAULT_COLOR; // EXPECT true (cleared to default)

// The fix — compile() factory, static + reactive.
const f = compile('<div id="compiled-static" style="color: red; padding: 4px">hi</div>');
document.body.appendChild(f([]).fragment);
report.compileStatic = css(document.getElementById('compiled-static')); // EXPECT "rgb(255, 0, 0)"

const csig = signal('color: purple');
const fc = compile('<div id="compiled-reactive" style="' + '\\uE000' + '0' + '\\uE000' + '">hi</div>');
document.body.appendChild(fc([csig]).fragment);
report.compileReactive = css(document.getElementById('compiled-reactive')); // EXPECT "rgb(128, 0, 128)"
csig.set('color: orange');
await flush();
report.compileReactiveAfterUpdate = css(document.getElementById('compiled-reactive')); // EXPECT "rgb(255, 165, 0)"

document.getElementById('out').textContent = JSON.stringify(report, null, 2);
`;

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css",
  ".map": "application/json",
  ".json": "application/json",
};

const server = http.createServer(async (req, res) => {
  const url = (req.url ?? "/").split("?")[0];
  const send = (status, type, body) => {
    res.writeHead(status, {
      "Content-Type": type,
      "Content-Security-Policy": CSP,
      "Cache-Control": "no-store",
    });
    res.end(body);
  };
  try {
    if (url === "/" || url === "/index.html") return send(200, TYPES[".html"], PAGE);
    if (url === "/app.js") return send(200, TYPES[".js"], APP);
    if (url.startsWith("/core/")) {
      const rel = url.slice("/core/".length);
      if (rel.includes("..")) return send(403, "text/plain", "forbidden");
      const file = join(distDir, rel);
      const body = await readFile(file);
      return send(200, TYPES[extname(file)] ?? "application/octet-stream", body);
    }
    return send(404, "text/plain", "not found");
  } catch {
    return send(404, "text/plain", "not found");
  }
});

server.listen(0, "127.0.0.1", () => {
  const { port } = server.address();
  console.log(`serving on http://127.0.0.1:${port}/ — open it in a headless browser and read #out`);
});