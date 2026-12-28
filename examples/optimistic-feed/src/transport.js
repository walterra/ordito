/**
 * The network edge: a tiny client around fetch() with a chaos knob.
 *
 * The transport is the only place that talks HTTP. Everything above it (the
 * store and the queue) sees three outcomes and nothing else:
 *   - resolved ack  → the server's authoritative snapshot
 *   - NetworkError  → transient; the queue will retry with backoff
 *   - OfflineError  → we are offline; the queue parks until reconnect
 *
 * `rng` is injectable so tests can make failures deterministic.
 */

export class NetworkError extends Error {
  constructor(message) {
    super(message);
    this.name = "NetworkError";
  }
}

export class OfflineError extends Error {
  constructor(message = "offline") {
    super(message);
    this.name = "OfflineError";
  }
}

export function createTransport({
  baseUrl = "",
  rng = Math.random,
  chaos = {},
} = {}) {
  const cfg = {
    failRate: 0.15, // fraction of requests that fail as "network" errors
    latencyMin: 120, // ms
    latencyMax: 600, // ms
    ...chaos,
  };
  let online = true;

  /** Simulate a trip over the wire: latency, offline, chaos failures. */
  async function trip() {
    if (!online) throw new OfflineError();
    const span = Math.max(0, cfg.latencyMax - cfg.latencyMin);
    await new Promise((r) => setTimeout(r, cfg.latencyMin + rng() * span));
    if (!online) throw new OfflineError();
    if (rng() < cfg.failRate) {
      throw new NetworkError("request failed (chaos: injected failure)");
    }
  }

  async function getJSON(path) {
    const res = await fetch(`${baseUrl}${path}`);
    if (!res.ok) throw new NetworkError(`HTTP ${res.status} for ${path}`);
    return res.json();
  }

  return {
    isOnline: () => online,
    setOnline(v) {
      online = Boolean(v);
    },
    setChaos(patch) {
      Object.assign(cfg, patch);
    },
    getChaos: () => ({ ...cfg }),

    async fetchPage(cursor, limit) {
      await trip();
      return getJSON(`/api/feed?cursor=${cursor}&limit=${limit}`);
    },

    async mutate(op) {
      await trip();
      const res = await fetch(`${baseUrl}/api/mutate`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(op),
      });
      if (!res.ok) throw new NetworkError(`HTTP ${res.status} for /api/mutate`);
      return res.json();
    },
  };
}