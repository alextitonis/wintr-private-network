/**
 * Private network (browser): with it on, every request this page makes goes through the Nym mixnet
 * (@nymproject/mix-fetch), so RPC providers, explorers, Relay and even Wintr's own server see a Nym exit gateway's IP,
 * never yours. On per device (localStorage); turning it on or off reloads the page so nothing starts on the wrong path.
 *
 * How: window.fetch is wrapped once, before anything else runs (Providers.tsx). Each request is either sent through the
 * mixnet or is one of the listed clearnet exceptions below (each with its reason). Requests the mixnet can't carry from a
 * web page (XMLHttpRequest, sendBeacon) to anything that isn't an exception are refused and counted as leaks: that's the
 * bypass guard. WebSockets (WalletConnect's relay) can't be routed; they are counted as a clearnet exception.
 */

export type Via = "mixnet" | "clearnet" | "blocked";
export type Flow = { host: string; via: Via; why: string; count: number; ms: number[]; errors: number };
export type Leak = { at: number; kind: string; url: string };

const KEY = "wintr.privateNetwork";
const flows = new Map<string, Flow>();
const leaks: Leak[] = [];
const listeners = new Set<() => void>();
let installed = false;
let realFetch: typeof fetch | null = null;
let tunnel: Promise<typeof fetch> | null = null;
let tunnelState: "off" | "connecting" | "up" | "error" = "off";
let tunnelError = "";

export const privateNetworkOn = () => typeof window !== "undefined" && localStorage.getItem(KEY) === "1";

export function setPrivateNetwork(on: boolean) {
  if (on) localStorage.setItem(KEY, "1"); else localStorage.removeItem(KEY);
  location.reload();
}

/** Clearnet exceptions: [test, reason]. Everything else goes through the mixnet. */
const EXCEPTIONS: [(u: URL, h: Headers) => boolean, string][] = [
  [(u, h) => u.origin === location.origin && (u.pathname.startsWith("/_next/") || h.has("RSC") || u.searchParams.has("_rsc")),
    "the site's own pages and scripts (the browser loads the site itself before any code runs)"],
  [(u) => u.origin === location.origin && u.pathname.startsWith("/api/chat"), "chat keeps its sign-in in a cookie, which the mixnet doesn't carry"],
  [(u) => /(^|\.)nymtech\.net$|(^|\.)nym\.com$/.test(u.hostname), "Nym's own directory, needed to join the mixnet"],
  [(u) => u.protocol === "http:" || u.hostname === "localhost" || u.hostname === "127.0.0.1", "local development (a Nym exit can't reach this computer)"],
  [(u) => u.protocol === "blob:" || u.protocol === "data:", "in-page data, no network"],
];

const exceptionOf = (u: URL, h: Headers) => EXCEPTIONS.find(([t]) => t(u, h))?.[1] ?? null;

function note(host: string, via: Via, why: string, ms?: number, error = false) {
  const k = `${via}|${host}`;
  const f = flows.get(k) ?? { host, via, why, count: 0, ms: [], errors: 0 };
  f.count++;
  if (ms !== undefined) { f.ms.push(ms); if (f.ms.length > 50) f.ms.shift(); }
  if (error) f.errors++;
  flows.set(k, f);
  emit();
}
function leak(kind: string, url: string) {
  leaks.push({ at: Date.now(), kind, url });
  note(hostOf(url), "blocked", "bypass guard: this request type can't go through the mixnet");
}
let cached: ReturnType<typeof build> | null = null;
const emit = () => { cached = null; listeners.forEach((f) => f()); };
const hostOf = (u: string) => { try { return new URL(u, location.href).host; } catch { return u; } };

/** Delete the mixnet identities of earlier page loads (one still open in another tab stays until that tab closes). */
async function forgetOldIdentities(current: string) {
  try {
    for (const { name } of await indexedDB.databases()) if (name && /wintr-[0-9a-f-]{36}|smolmix/.test(name) && !name.includes(current)) indexedDB.deleteDatabase(name);
  } catch { /* not in this browser: they stay */ }
}

const JOIN_MS = 30_000, TRIES = "wintr.privateNetwork.tries";
/** Joining can hang on a gateway that doesn't answer, and the library picks another only after a reload: reload by itself
 *  (up to 3 times) while nobody has touched the page yet, else say so and leave it to the person. */
function stuck() {
  if (tunnelState === "up") return;
  const n = Number(sessionStorage.getItem(TRIES) ?? 0);
  if (n < 3 && !navigator.userActivation?.hasBeenActive) { sessionStorage.setItem(TRIES, String(n + 1)); location.reload(); return; }
  if (tunnelState === "connecting") { tunnelState = "error"; tunnelError = "the mixnet didn't answer. Reload the page to try another way in."; emit(); }
}

/** The mixnet's fetch (joins the mixnet the first time). */
export function mixnet(): Promise<typeof fetch> {
  if (!tunnel) {
    tunnelState = "connecting"; emit();
    setTimeout(stuck, JOIN_MS);
    tunnel = import("@nymproject/mix-fetch").then(async (m) => {
      // a new mixnet identity on every page load: by default the library keeps one in IndexedDB, and with it one entry
      // gateway, which would tie this browser's visits together
      const clientId = `wintr-${crypto.randomUUID()}`;
      void forgetOldIdentities(clientId);
      // a gateway picked at random can drop the connection: try others before giving up
      for (let i = 0; ; i++) {
        try { await m.setupMixTunnel({ clientId, connectTimeoutMs: 15_000, iprAttemptTimeoutMs: 8_000 }); break; } catch (e) { if (i >= 3) throw e; }
      }
      tunnelState = "up"; sessionStorage.removeItem(TRIES); emit();
      return m.mixFetch as unknown as typeof fetch;
    }).catch((e) => { tunnel = null; tunnelState = "error"; tunnelError = String(e?.message ?? e); emit(); throw e; });
  }
  return tunnel;
}

const TRY_MS = 30_000;          // a mixnet request that hasn't answered by then is given up on and tried again

/**
 * Through the mixnet, tried again if it fails to go through or doesn't answer within TRY_MS (not on an HTTP error
 * status). A given-up request isn't cancelled by mix-fetch; for RPC reads that's harmless, and a resent signed
 * transaction is only ever "already known".
 */
async function viaMixnet(url: string, init: RequestInit | undefined, tries = 3): Promise<Response> {
  const mf = await mixnet();
  for (let i = 0; ; i++) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      // the whole response inside the time limit (a body can stall after the headers came)
      return await Promise.race([
        mf(url, init).then(async (r) => new Response(r.status === 204 || r.status === 304 ? null : await r.arrayBuffer(),
          { status: r.status, statusText: r.statusText, headers: r.headers })),
        new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error("the mixnet didn't answer in time")), TRY_MS); }),
      ]);
    } catch (e) {
      if (i + 1 >= tries || init?.signal?.aborted) throw e;
    } finally {
      clearTimeout(timer);
    }
  }
}

/** How long a chain request may take: through the mixnet, all of its tries. */
export const rpcTimeout = (direct = 10_000) => (privateNetworkOn() ? 100_000 : direct);

/** The mixnet's fetch with the same tries and time limit the page uses. */
export const mixnetFetch = (input: RequestInfo | URL, init?: RequestInit) =>
  viaMixnet(input instanceof Request ? input.url : new URL(String(input), location.href).href, init);

/** The page's fetch without the private network (for the "without the mixnet" half of the checks). */
export const clearnetFetch = (input: RequestInfo | URL, init?: RequestInit) => (realFetch ?? fetch)(input, init);

/** Wrap the page's network calls. Call once, as early as possible; does nothing with the private network off. */
export function installPrivateNetwork() {
  if (installed || typeof window === "undefined" || !privateNetworkOn()) return;
  installed = true;
  realFetch = window.fetch.bind(window);

  window.fetch = async function privateFetch(input: RequestInfo | URL, init?: RequestInit) {
    const req = input instanceof Request ? input : null;
    const url = new URL(req ? req.url : String(input), location.href);
    const headers = new Headers(init?.headers ?? req?.headers);
    const why = exceptionOf(url, headers);
    if (why) { note(url.host, "clearnet", why); return realFetch!(input, init); }
    const method = (init?.method ?? req?.method ?? "GET").toUpperCase();
    let body = init?.body;
    if (body === undefined && req && method !== "GET" && method !== "HEAD") body = await req.clone().arrayBuffer();
    const t0 = performance.now();
    try {
      const r = await viaMixnet(url.href, { method, headers, body, redirect: init?.redirect ?? req?.redirect, signal: init?.signal ?? req?.signal });
      note(url.host, "mixnet", "", performance.now() - t0);
      return r;
    } catch (e) {
      note(url.host, "mixnet", "", performance.now() - t0, true);
      throw e;
    }
  };

  // the bypass guard for what the mixnet can't carry from a web page
  const open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (this: XMLHttpRequest, method: string, u: string | URL, ...rest: unknown[]) {
    const url = new URL(String(u), location.href);
    if (!exceptionOf(url, new Headers())) { leak("XMLHttpRequest", url.href); throw new Error(`blocked by the private network: ${url.host}`); }
    return (open as (...a: unknown[]) => void).call(this, method, u, ...rest);
  } as typeof XMLHttpRequest.prototype.open;
  if (navigator.sendBeacon) {
    const beacon = navigator.sendBeacon.bind(navigator);
    navigator.sendBeacon = (u: string | URL, data?: BodyInit | null) => {
      const url = new URL(String(u), location.href);
      if (!exceptionOf(url, new Headers())) { leak("sendBeacon", url.href); return false; }
      return beacon(u, data);
    };
  }
  const WS = window.WebSocket;
  window.WebSocket = new Proxy(WS, {
    construct(target, args: [string | URL, (string | string[])?]) {
      const url = new URL(String(args[0]));
      note(url.host, "clearnet", "a WebSocket (e.g. WalletConnect's relay): the mixnet can't carry it from a web page");
      return new target(...args);
    },
  });
  void mixnet().catch(() => {});      // join now, so the first real request isn't a cold one
}

function build() {
  return { on: privateNetworkOn(), tunnel: tunnelState, tunnelError, flows: [...flows.values()], leaks: [...leaks] };
}
/** The current state, the same object until something changes (for useSyncExternalStore). */
export const snapshot = () => (cached ??= build());
const OFF = { on: false, tunnel: "off" as const, tunnelError: "", flows: [] as Flow[], leaks: [] as Leak[] };
export const serverSnapshot = () => OFF;
export function subscribe(f: () => void) { listeners.add(f); return () => { listeners.delete(f); }; }

/** The bypass guard's self-test: a deliberate XMLHttpRequest to a routed host must be refused. */
export function testBypassGuard(url: string): boolean {
  try { const x = new XMLHttpRequest(); x.open("GET", url); x.send(); return false; } catch { return true; }
}
