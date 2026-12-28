/**
 * Real-browser drag-and-drop verification for the draggable/dropZone
 * primitives (issue #92).
 *
 * jsdom ships no DragEvent and no DataTransfer (verified in drag.test.ts),
 * so the unit tests drive the primitives' state machine with stubbed drag
 * events. This script provides the complementary END-TO-END path against a
 * REAL browser:
 *
 *  1. SYNTHETIC phase (in-page): real `DragEvent` objects with real
 *     `DataTransfer` instances (both constructor-supported in Chromium) —
 *     dragstart → dragover → drop over a second column, plus the keyboard
 *     move mode with real KeyboardEvents on a focused card, plus the
 *     listener-cleanup spy (addEventListener/removeEventListener counts).
 *  2. NATIVE phase (driven over CDP from this script): a real mouse-driven
 *     HTML5 drag — `Input.setInterceptDrags` + mouse press/move +
 *     `Input.dispatchDragEvent` dragOver/drop — exercising the native drag
 *     pipeline: the `draggable="true"` wiring, `dataTransfer.setData` in
 *     dragstart, and payload resolution at drop through the token registry.
 *
 * Usage:
 *   node test/browser-drag-verify.mjs
 *
 * The script finds a Chromium-based browser (the agent-browser-managed
 * download, else chrome/chromium on PATH), serves this repo's built dist/
 * on 127.0.0.1 (ephemeral port, no network), drives the page over CDP, and
 * prints a PASS/FAIL report per check with a non-zero exit on failure.
 * Run `pnpm run build` first (it serves packages/core/dist).
 */
import http from "node:http";
import { spawn } from "node:child_process";
import { readFile, readdir, rm } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";

const here = dirname(fileURLToPath(import.meta.url));
const distDir = join(here, "..", "dist");

// ---------------------------------------------------------------------------
// the page
// ---------------------------------------------------------------------------

const PAGE = `<!doctype html>
<html><head><meta charset="utf-8"><title>drag-verify</title></head>
<body>
<div id="board" style="display:flex;gap:16px;padding:16px">
  <section class="col" id="colA" style="width:200px;min-height:160px;border:1px solid #ccc">
    <div class="card" id="card" style="border:1px solid #888;padding:8px;margin:8px">
      <span class="grip" id="grip" style="cursor:grab">\u22ee\u22ee</span>
      <span class="label">task one</span>
    </div>
  </section>
  <section class="col" id="colB" style="width:200px;min-height:160px;border:1px solid #ccc"></section>
</div>
<pre id="out">pending</pre>
<script type="module" src="/app.js"></script>
</body></html>`;

const APP = `
import { html, draggable, dropZone, effectScope } from '/core/index.js';

const report = {};
const $ = (sel) => document.querySelector(sel);
const out = document.getElementById('out');
const flush = () => new Promise((r) => setTimeout(r, 30)); // scheduled effects

// Cleanup spy: count listener registrations across the whole session.
let added = 0;
let removed = 0;
const nativeAdd = Element.prototype.addEventListener;
const nativeRemove = Element.prototype.removeEventListener;
Element.prototype.addEventListener = function (...a) { added += 1; return nativeAdd.apply(this, a); };
Element.prototype.removeEventListener = function (...a) { removed += 1; return nativeRemove.apply(this, a); };

const card = $('#card');
const grip = $('#grip');
const colA = $('#colA');
const colB = $('#colB');

const scope = effectScope();
scope.run(() => {
  const view = html\`<div style="display:none"></div>\`; // exercise the template runtime alongside
  document.body.appendChild(view.fragment);

  window.drops = [];
  const drag = draggable(card, {
    payload: () => ({ id: 'task-1', done: false }),
    handle: '.grip',
    onDragEnd: () => {},
  });
  const zoneB = dropZone(colB, {
    onDrop: (payload, e) => {
      window.drops.push({ payload, via: e.type });
      if (e.type === 'drop') window.__realDrag = { payload };
    },
    accept: (p) => typeof p === 'object' && p !== null && typeof p.id === 'string',
  });
  dropZone(colA, { onDrop: (payload, e) => window.drops.push({ payload, via: e.type }) });
  window.__drag = drag;
  window.__zoneB = zoneB;
});

// ---- phase 1: synthetic DragEvents with real DataTransfer ----
const dt = new DataTransfer();
// dragstart listeners live on the drag source (the handle), so the event
// starts there — exactly as a real drag on the grip would. The dragging
// class lands on the draggable element (the card), not the handle.
grip.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
report.tokenOnWire = dt.getData('text/plain').startsWith('o-dnd-');
report.draggingClass = card.classList.contains('o-dragging');
report.handleIsSource = grip.getAttribute('draggable') === 'true' && card.getAttribute('draggable') === null;

colB.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
await flush();
report.highlightDuringOver = colB.classList.contains('o-drop-active');

colB.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
await flush();
report.highlightClearedOnDrop = !colB.classList.contains('o-drop-active');
report.syntheticDrop = window.drops.length === 1 &&
  window.drops[0].via === 'drop' &&
  window.drops[0].payload && window.drops[0].payload.id === 'task-1';

grip.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: dt }));
report.draggingClearedOnEnd = !card.classList.contains('o-dragging');

// ---- keyboard move mode: real KeyboardEvents on the focused card ----
card.focus();
const key = (k) => card.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
key(' '); // grab
report.grabbed = card.classList.contains('o-drag-grabbed') && card.getAttribute('aria-grabbed') === 'true';
key('ArrowDown'); // zones in document order: colA first
await flush();
report.keyboardTargetsColA = colA.classList.contains('o-drop-active');
key('ArrowDown'); // step to colB
await flush();
report.keyboardTargetsZone = colB.classList.contains('o-drop-active') &&
  !colA.classList.contains('o-drop-active');
const dropsBefore = window.drops.length;
key('Enter'); // commit
await flush();
report.keyboardCommit = window.drops.length === dropsBefore + 1 &&
  window.drops[dropsBefore].payload.id === 'task-1';
report.keyboardReleased = !card.classList.contains('o-drag-grabbed') &&
  !colB.classList.contains('o-drop-active');

// ---- phase 2 setup: geometry for the native CDP drag ----
const center = (el) => {
  const r = el.getBoundingClientRect();
  return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
};
window.__geometry = { grip: center(grip), colB: center(colB) };
window.__realDrag = null;

// ---- phase 3 (driven externally): listener-cleanup spy snapshot ----
window.__spy = () => ({ added, removed });

// Tear down via the scope; the spy must balance afterwards.
window.__teardown = async () => {
  scope.dispose();
  await flush();
  const s = window.__spy();
  report.listenersBalanced = s.added === s.removed;
  out.textContent = JSON.stringify(report, null, 2);
  window.__phase1Done = true;
};

out.textContent = JSON.stringify(report, null, 2);
window.__phase1Done = true;
`;

// ---------------------------------------------------------------------------
// static server (hermetic: only this repo's dist/)
// ---------------------------------------------------------------------------

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".map": "application/json",
  ".json": "application/json",
};

function startServer() {
  const server = http.createServer(async (req, res) => {
    const url = (req.url ?? "/").split("?")[0];
    const send = (status, type, body) => {
      res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store" });
      res.end(body);
    };
    try {
      if (url === "/" || url === "/index.html") return send(200, TYPES[".html"], PAGE);
      if (url === "/app.js") return send(200, TYPES[".js"], APP);
      if (url.startsWith("/core/")) {
        const rel = url.slice("/core/".length);
        if (rel.includes("..")) return send(403, "text/plain", "forbidden");
        const file = join(distDir, rel);
        if (!existsSync(file)) return send(404, "text/plain", "not found");
        const body = await readFile(file);
        return send(200, TYPES[extname(file)] ?? "application/octet-stream", body);
      }
      return send(404, "text/plain", "not found");
    } catch {
      return send(404, "text/plain", "not found");
    }
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({ server, port });
    });
  });
}

// ---------------------------------------------------------------------------
// browser discovery + minimal CDP client
// ---------------------------------------------------------------------------

async function findChrome() {
  const root = join(process.env.HOME ?? "", ".agent-browser");
  const browsersDir = join(root, "browsers");
  try {
    for (const entry of await readdir(browsersDir)) {
      const candidate = join(browsersDir, entry, "chrome");
      if (existsSync(candidate)) return { path: candidate, agentHome: root };
    }
  } catch {
    // fall through to PATH
  }
  for (const name of ["chrome", "chromium", "google-chrome", "chromium-browser"]) {
    for (const dir of ["/usr/bin", "/usr/local/bin"]) {
      if (existsSync(join(dir, name))) return { path: join(dir, name), agentHome: null };
    }
  }
  throw new Error("no Chromium-based browser found (agent-browser browsers dir or PATH)");
}

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    this.handlers = new Map();
    ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id !== undefined && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(`${msg.error.message}`));
        else resolve(msg.result);
      } else if (msg.method) {
        for (const fn of this.handlers.get(msg.method) ?? []) fn(msg.params, msg.sessionId);
      }
    });
  }
  send(method, params = {}, sessionId) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }));
      setTimeout(() => {
        if (this.pending.delete(id)) reject(new Error(`CDP timeout: ${method}`));
      }, 15_000);
    });
  }
  on(method, fn) {
    if (!this.handlers.has(method)) this.handlers.set(method, []);
    this.handlers.get(method).push(fn);
  }
  once(method) {
    return new Promise((resolve) => {
      const fn = (params) => {
        this.handlers.set(method, (this.handlers.get(method) ?? []).filter((f) => f !== fn));
        resolve(params);
      };
      this.on(method, fn);
    });
  }
}

async function evaluate(cdp, sessionId, expression) {
  const result = await cdp.send(
    "Runtime.evaluate",
    { expression, returnByValue: true, awaitPromise: true },
    sessionId,
  );
  if (result.exceptionDetails) {
    throw new Error(`page exception: ${result.exceptionDetails.text ?? "?"}`);
  }
  return result.result.value;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Read an env var without crashing when unset (no `??` on `undefined` access). */
function processEnv(name) {
  return process.env[name] ?? "";
}

// ---------------------------------------------------------------------------
// the run
// ---------------------------------------------------------------------------

async function main() {
  if (!existsSync(join(distDir, "index.js"))) {
    throw new Error("packages/core/dist is missing — run `pnpm run build` first");
  }
  const { server, port } = await startServer();
  const { path: chromePath, agentHome } = await findChrome();
  const userDataDir = await (async () => {
    const { mkdtemp } = await import("node:fs/promises");
    return mkdtemp(join(tmpdir(), "drag-verify-"));
  })();

  // Chrome from the agent-browser home needs its locally extracted system
  // libraries and fontconfig; proxy env vars break its network stack.
  const chromeEnv = { ...process.env };
  if (agentHome) {
    const libs = join(agentHome, "libs");
    chromeEnv.LD_LIBRARY_PATH = libs +
      (processEnv("LD_LIBRARY_PATH") ? `:${processEnv("LD_LIBRARY_PATH")}` : "");
    const fonts = join(agentHome, "etc", "fonts", "fonts.conf");
    if (existsSync(fonts)) chromeEnv.FONTCONFIG_FILE = fonts;
  }
  for (const key of ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy", "ALL_PROXY", "NO_PROXY", "no_proxy"]) {
    delete chromeEnv[key];
  }

  const chrome = spawn(chromePath, [
    "--headless=new",
    "--disable-gpu",
    "--no-first-run",
    "--no-default-browser-check",
    "--remote-debugging-port=0",
    `--user-data-dir=${userDataDir}`,
    "about:blank",
  ], { stdio: "ignore", env: chromeEnv });
  let ws;

  try {
    // Wait for the DevToolsActivePort file to appear.
    const portFile = join(userDataDir, "DevToolsActivePort");
    let browserPort = 0;
    for (let i = 0; i < 100 && !browserPort; i += 1) {
      if (existsSync(portFile)) {
        browserPort = Number(readFileSync(portFile, "utf8").split("\n")[0]);
        break;
      }
      await sleep(100);
    }
    if (!browserPort) throw new Error("browser did not expose a DevTools port");

    const version = await (await fetch(`http://127.0.0.1:${browserPort}/json/version`)).json();
    ws = new WebSocket(version.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener("open", resolve, { once: true });
      ws.addEventListener("error", reject, { once: true });
    });
    const cdp = new Cdp(ws);

    const { targetId } = await cdp.send("Target.createTarget", { url: `http://127.0.0.1:${port}/` });
    const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
    await cdp.send("Page.enable", {}, sessionId);
    await cdp.send("Runtime.enable", {}, sessionId);

    // Phase 1+2: the page runs its synthetic + keyboard checks on load.
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      if (await evaluate(cdp, sessionId, "window.__phase1Done === true")) break;
      await sleep(100);
    }
    const phase1 = await evaluate(cdp, sessionId, "JSON.parse(document.getElementById('out').textContent)");
    if (!phase1 || phase1 === "pending" || phase1 === undefined) {
      throw new Error("page never produced a report (module load failure?)");
    }

    // Phase 3: native mouse-driven drag over CDP. The intercepted drag
    // data (what the page's dragstart put on the dataTransfer) must ride
    // along on every dispatched drag event, exactly like a real drag.
    const geom = await evaluate(cdp, sessionId, "window.__geometry");
    // Current Chromium names the interception event Input.dragIntercepted;
    // older builds used Drag.intercepted. Either delivers the drag data
    // the page's dragstart put on the dataTransfer.
    const intercepted = Promise.race([
      cdp.once("Input.dragIntercepted"),
      cdp.once("Drag.intercepted"),
    ]);
    await cdp.send("Input.setInterceptDrags", { enabled: true }, sessionId);
    await cdp.send("Input.dispatchMouseEvent", {
      type: "mousePressed", x: geom.grip.x, y: geom.grip.y,
      button: "left", buttons: 1, clickCount: 1,
    }, sessionId);
    await cdp.send("Input.dispatchMouseEvent", {
      type: "mouseMoved", x: geom.grip.x + 30, y: geom.grip.y + 30,
      button: "left", buttons: 1,
    }, sessionId);
    const { data: dragData } = await Promise.race([
      intercepted,
      sleep(8_000).then(() => {
        throw new Error("native drag never started (no interception within 8s)");
      }),
    ]); // native drag started; dataTransfer carries the dragstart data
    await cdp.send("Input.dispatchDragEvent", {
      type: "dragEnter", x: geom.colB.x, y: geom.colB.y, data: dragData,
    }, sessionId);
    await cdp.send("Input.dispatchDragEvent", {
      type: "dragOver", x: geom.colB.x, y: geom.colB.y, data: dragData,
    }, sessionId);
    await evaluate(cdp, sessionId, "new Promise((r) => setTimeout(r, 50))");
    const highlightedDuringNativeDrag = await evaluate(
      cdp, sessionId,
      "document.getElementById('colB').classList.contains('o-drop-active')",
    );
    await cdp.send("Input.dispatchDragEvent", {
      type: "drop", x: geom.colB.x, y: geom.colB.y, data: dragData,
    }, sessionId);
    await cdp.send("Input.dispatchMouseEvent", {
      type: "mouseReleased", x: geom.colB.x, y: geom.colB.y,
      button: "left",
    }, sessionId);
    await cdp.send("Input.setInterceptDrags", { enabled: false }, sessionId);

    let realDrag = null;
    for (let i = 0; i < 50 && !realDrag; i += 1) {
      realDrag = await evaluate(cdp, sessionId, "window.__realDrag");
      if (!realDrag) await sleep(100);
    }

    // Phase 4: teardown — the cleanup spy must balance.
    await evaluate(cdp, sessionId, "window.__teardown()");
    const final = await evaluate(cdp, sessionId, "JSON.parse(document.getElementById('out').textContent)");

    const checks = [
      ["token rides on dataTransfer", phase1.tokenOnWire === true],
      ["handle is the drag source", phase1.handleIsSource === true],
      ["dragging class during drag", phase1.draggingClass === true],
      ["highlight during dragover", phase1.highlightDuringOver === true],
      ["highlight cleared on drop", phase1.highlightClearedOnDrop === true],
      ["synthetic drop delivers payload", phase1.syntheticDrop === true],
      ["dragging class cleared on dragend", phase1.draggingClearedOnEnd === true],
      ["keyboard grab marks the card", phase1.grabbed === true],
      ["keyboard arrows walk zones in order", phase1.keyboardTargetsColA === true && phase1.keyboardTargetsZone === true],
      ["keyboard Enter commits the move", phase1.keyboardCommit === true],
      ["keyboard commit releases cleanly", phase1.keyboardReleased === true],
      ["native drag highlighted the zone", highlightedDuringNativeDrag === true],
      ["native drag drop delivered payload", !!realDrag && realDrag.payload?.id === "task-1"],
      ["no listeners leaked past dispose", final.listenersBalanced === true],
    ];

    let failed = 0;
    console.log("drag-and-drop browser verification:");
    for (const [name, ok] of checks) {
      console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}`);
      if (!ok) failed += 1;
    }
    console.log(failed === 0 ? "\nALL CHECKS PASSED" : `\n${failed} CHECK(S) FAILED`);
    console.log("\nreport:", JSON.stringify({ ...final, nativeDropPayload: realDrag?.payload }, null, 2));
    process.exitCode = failed === 0 ? 0 : 1;
  } finally {
    chrome.kill("SIGKILL");
    server.close();
    await rm(userDataDir, { recursive: true, force: true, maxRetries: 3 });
    ws?.close();
  }
}

main().catch((err) => {
  console.error("browser-drag-verify failed:", err.message ?? err);
  process.exit(1);
});