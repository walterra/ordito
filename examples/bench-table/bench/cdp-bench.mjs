#!/usr/bin/env node
// Minimal CDP driver for the ordito bench-table runner page.
// Launches headless Chrome (Chrome for Testing already on this machine),
// opens /bench/, and runs scenarios via Runtime.evaluate(awaitPromise) with
// a long timeout — no freeze-killer, so multi-minute 100k tasks survive.
//
// Usage: node cdp-bench.mjs <url-base> <scenarioIds-comma> <warmups> <runs> [extraArgs...]
// Prints the runner's JSON results to stdout.

import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const [base = "http://localhost:4191", ids = "", warmups = "", runs = "", ...rest] = process.argv.slice(2);

const CHROME = process.env.CHROME_BIN ??
  `${process.env.HOME}/.agent-browser/browsers/chrome-159.0.8154.112/chrome`;
const LIBS = join(process.env.HOME, ".agent-browser/libs");
const FONTCONFIG = join(process.env.HOME, ".agent-browser/etc/fonts/fonts.conf");
const PORT = 9377;

const userData = mkdtempSync(join(tmpdir(), "bench-cdp-"));
const env = {
  ...process.env,
  LD_LIBRARY_PATH: LIBS + (process.env.LD_LIBRARY_PATH ? ":" + process.env.LD_LIBRARY_PATH : ""),
  FONTCONFIG_FILE: FONTCONFIG,
};
for (const k of ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy", "ALL_PROXY", "NO_PROXY", "no_proxy"]) delete env[k];

const child = spawn(CHROME, [
  "--headless=new",
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${userData}`,
  "--no-first-run",
  "--no-default-browser-check",
  "--disable-dev-shm-usage",
  "--disable-extensions",
  "--js-flags=--expose-gc", // forced GC between samples (runner detects it)
  ...rest,
  "about:blank",
], { env, stdio: "ignore" });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function statusOf(send) {
  try {
    const r = await send(
      "Runtime.evaluate",
      { expression: "document.getElementById('bench-status')?.textContent ?? '?'", returnByValue: true, timeout: 5000 },
      10000,
    );
    return r.result?.result?.value ?? "?";
  } catch {
    return "(status unavailable)";
  }
}

async function waitForDevtools() {
  for (let i = 0; i < 100; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/json/version`);
      if (res.ok) return res.json();
    } catch {}
    await sleep(300);
  }
  throw new Error("devtools never came up");
}

async function main() {
  await waitForDevtools();
  const tab = await (await fetch(`http://127.0.0.1:${PORT}/json/new?${encodeURIComponent(base + "/bench/")}`, { method: "PUT" })).json();
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });

  let msgId = 0;
  const pending = new Map();
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id !== undefined && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    }
  };
  const send = (method, params = {}, timeoutMs = 30000) =>
    new Promise((res, rej) => {
      const id = ++msgId;
      const timer = setTimeout(() => {
        pending.delete(id);
        rej(new Error(`CDP ${method} timed out after ${timeoutMs}ms (renderer busy or wedged?)`));
      }, timeoutMs);
      pending.set(id, (msg) => {
        clearTimeout(timer);
        res(msg);
      });
      ws.send(JSON.stringify({ id, method, params }));
    });

  await send("Runtime.enable", {}, 10000);
  // Give the page a moment to boot the module graph; probe until the page
  // answers (a wedged/busy renderer would otherwise swallow the real run).
  const started = Date.now();
  let ready = false;
  for (let i = 0; i < 30; i++) {
    try {
      const probe = await send(
        "Runtime.evaluate",
        { expression: "typeof benchRunner", returnByValue: true, timeout: 5000 },
        10000,
      );
      if (probe.result?.result?.value === "object") { ready = true; break; }
    } catch (e) {
      console.error(`probe ${i + 1}/30: ${e.message}`);
    }
    await sleep(2000);
  }
  if (!ready) throw new Error("bench page never became ready (benchRunner undefined)");

  const opts = {
    only: ids ? JSON.stringify(ids.split(",")) : "null",
    warmupOverride: warmups || "undefined",
    runsOverride: runs || "undefined",
  };
  const expr = process.env.BENCH_EXPR ?? `
    (async () => {
      const p = benchRunner.runAll({ only: ${opts.only}, warmupOverride: ${opts.warmupOverride}, runsOverride: ${opts.runsOverride} });
      window.__benchPromise = p;
      const r = await p;
      window.__benchResult = JSON.stringify(r);
      return window.__benchResult;
    })()
  `;
  // Kick it off WITHOUT awaiting (a long synchronous benchmark task would
  // otherwise block any single long-lived evaluate), then poll short
  // evaluates until the run's JSON is available. Polls issued during a long
  // synchronous build (100k rows = tens of seconds of renderer-blocking
  // work) time out; we just retry them.
  try {
    await send(
      "Runtime.evaluate",
      { expression: expr, returnByValue: false },
      15000,
    );
  } catch (e) {
    console.error("kicking off the run:", e.message);
  }

  let value = null;
  for (;;) {
    try {
      const poll = await send(
        "Runtime.evaluate",
        { expression: "window.__benchResult ?? null", returnByValue: true, timeout: 5000 },
        65000, // generous: a poll may land mid-build (100k rows)
      );
      value = poll.result?.result?.value ?? null;
      if (value) break;
      console.error("still running: " + (await statusOf(send)));
    } catch (e) {
      console.error(`poll: ${e.message} — renderer busy, retrying`);
    }
    await sleep(3000);
  }

  const elapsed = ((Date.now() - started) / 1000).toFixed(1);
  console.log(`/* wall ${elapsed}s incl. page setup */`);
  console.log(value);
  ws.close();
  child.kill("SIGKILL");
}

main().catch((e) => {
  console.error(e);
  child.kill("SIGKILL");
  process.exit(1);
});
