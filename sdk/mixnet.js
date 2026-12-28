/**
 * Private network: the SDK's network traffic through the Nym mixnet (https://nym.com), so RPC providers, Wintr's API and
 * every other service see a Nym exit gateway's IP instead of yours, and nothing on the way can tie the requests to you.
 *
 *   import { usePrivateNetwork } from "wintr-vault";
 *   await usePrivateNetwork();               // or Keep.open({ ..., privateNetwork: true })
 *
 * Needs the optional package @nymproject/mix-fetch (npm install @nymproject/mix-fetch) and Node 22+ (or a browser).
 * One mixnet tunnel per process: once it's on, every request the SDK makes goes through it (chain RPC, Relay quotes,
 * Wintr's API, Arweave reads). Expect seconds per request instead of milliseconds.
 *
 * Bypass guard: a direct (non-mixnet) request to a host that has gone through the mixnet is a leak. Node's diagnostics
 * channels report every HTTP request made with fetch (undici) or node:http(s); `guardBypass()` checks each one, logs
 * leaks, and with failClosed refuses direct fetch() calls to routed hosts before they leave.
 */
import dc from "node:diagnostics_channel";

let tunnel = null;              // the setup promise (one per process)
let mf = null;                  // mix-fetch's fetch
let on = false;                 // process-wide: the SDK routes its requests
const routedHosts = new Set();  // hosts that have gone through the mixnet (or were declared with route())
const leaks = [];
const listeners = [];

const hostOf = (u) => { try { return new URL(String(u?.url ?? u)).hostname.toLowerCase(); } catch { return ""; } };

/** Declare hosts that must only ever be reached through the mixnet (the guard watches them from the first request). */
export function route(...hosts) {
  for (const h of hosts.flat()) routedHosts.add(hostOf(h.includes("://") ? h : `https://${h}`) || String(h).toLowerCase());
}

/**
 * Join the mixnet (once per process). Options go to mix-fetch's setupMixTunnel (e.g. { preferredIpr } to pin the exit
 * gateway). `warm`: a URL to HEAD once so the first real request isn't a cold one.
 */
export async function startMixnet({ tunnel: opts = {}, warm } = {}) {
  if (!tunnel) {
    tunnel = (async () => {
      let m;
      try { m = await import("@nymproject/mix-fetch"); } catch {
        throw new Error("the private network needs @nymproject/mix-fetch: npm install @nymproject/mix-fetch (Node 22+)");
      }
      // a gateway picked at random can drop the connection: try others before giving up
      for (let i = 0; ; i++) {
        try { await m.setupMixTunnel({ connectTimeoutMs: 15_000, iprAttemptTimeoutMs: 8_000, ...opts }); break; } catch (e) { if (i >= 3) throw e; }
      }
      mf = m.mixFetch;
      return m;
    })().catch((e) => { tunnel = null; throw e; });
  }
  await tunnel;
  if (warm) await mixnetFetch(warm, { method: "HEAD" }).catch(() => {});
  return mixnetFetch;
}

const TRY_MS = 30_000;         // one try; not for downloads of several MB

/**
 * fetch() through the mixnet (same signature; viem takes it as the http transport's fetchFn). A request that fails to
 * go through (a mixnet timeout or a dropped route, not an HTTP error status) is tried again, up to `retries` times:
 * fine for reads, and a resent signed transaction is only ever "already known".
 */
export async function mixnetFetch(input, init, retries = 2) {
  await startMixnet();
  const h = hostOf(input);
  if (h) routedHosts.add(h);
  const url = typeof input === "string" || input instanceof URL ? String(input) : input.url;
  for (let i = 0; ; i++) {
    let timer;
    try {
      // the whole answer inside the time limit: a body can stall after its headers came
      return await Promise.race([
        mf(url, init).then(async (r) => new Response([204, 205, 304].includes(r.status) ? null : await r.arrayBuffer(),
          { status: r.status, statusText: r.statusText, headers: r.headers })),
        new Promise((_, no) => { timer = setTimeout(() => no(new Error("the mixnet didn't answer in time")), TRY_MS); }),
      ]);
    } catch (e) {
      if (i >= retries || init?.signal?.aborted) throw e;
    } finally {
      clearTimeout(timer);
    }
  }
}

/** Route every request the SDK makes in this process through the mixnet. Resolves once the tunnel is up. */
export async function usePrivateNetwork(opts) {
  on = true;
  await startMixnet(opts);
  return mixnetFetch;
}

export const privateNetworkOn = () => on;

/** The fetch the SDK uses: the mixnet's when the private network is on, else the platform's. */
export const netFetch = (input, init) => (on ? mixnetFetch(input, init) : fetch(input, init));

export async function stopMixnet() {
  if (!tunnel) return;
  const m = await tunnel.catch(() => null);
  tunnel = null; mf = null; on = false;
  await m?.disconnectMixTunnel?.();
}

// ---------------------------------------------------------------- bypass guard

let guarding = false;
let failClosed = false;
let realFetch = null;

function leak(kind, host, what) {
  const l = { at: Date.now(), kind, host, what };
  leaks.push(l);
  for (const f of listeners) { try { f(l); } catch { /* a listener's error isn't the request's */ } }
}

/**
 * Watch for requests that skip the mixnet. Detection: every fetch (undici) and node:http(s) request in the process is
 * checked against the routed hosts. Prevention (failClosed): a direct fetch() to a routed host throws before it is sent.
 * @param {{ failClosed?: boolean, onLeak?: (l: {at:number, kind:string, host:string, what:string}) => void }} [o]
 * @returns {() => {at:number, kind:string, host:string, what:string}[]} the leaks seen so far
 */
export function guardBypass({ failClosed: fc = false, onLeak } = {}) {
  failClosed = fc;
  if (onLeak) listeners.push(onLeak);
  if (!guarding) {
    guarding = true;
    // detection: undici (global fetch) and node:http(s)
    dc.subscribe("undici:request:create", ({ request }) => {
      const h = hostOf(request?.origin);
      if (h && routedHosts.has(h)) leak("fetch", h, `${request.method} ${request.origin}${request.path ?? ""}`);
    });
    dc.subscribe("http.client.request.start", ({ request }) => {
      const h = String(request?.host ?? "").toLowerCase();
      if (h && routedHosts.has(h)) leak("http", h, `${request.method} ${h}${request.path ?? ""}`);
    });
    // prevention: refuse direct fetch() to routed hosts (mix-fetch doesn't use the global fetch for routed requests)
    realFetch = globalThis.fetch;
    globalThis.fetch = function guardedFetch(input, init) {
      const h = hostOf(input);
      if (failClosed && h && routedHosts.has(h)) {
        leak("blocked", h, `fetch ${String(input?.url ?? input)}`);
        return Promise.reject(new Error(`blocked: ${h} is only reached through the mixnet (private network bypass guard)`));
      }
      return realFetch(input, init);
    };
  }
  return () => leaks.slice();
}

export const leaksSeen = () => leaks.slice();
export const routed = () => [...routedHosts];
