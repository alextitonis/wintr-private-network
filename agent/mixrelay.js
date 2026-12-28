/**
 * The engine's way through the mixnet. The engine is Python and mix-fetch is JavaScript, so with the private network on
 * the worker runs this small relay on 127.0.0.1 and the engine sends every web request here instead of to the host
 * (engine/wintr/mixnet.py): POST /fetch {"url", "method", "headers", "body"} -> through the Nym mixnet -> {"status", "body"}.
 * GET and POST to the hosts the engine uses (a fixed list): it is not a general proxy.
 */
import { createServer } from "node:http";
import { mixnetFetch } from "wintr-vault";

const hostsOf = (urls) => urls.flatMap((u) => { try { return [new URL(u).hostname]; } catch { return []; } });
export const RELAY_HOSTS = [
  "api.dexscreener.com", "api.geckoterminal.com", "api.robinhood.com", "api.hyperliquid.xyz",       // prices, pools
  "www.wintrvault.com",                                                                                                  // scam checks
  "base-rpc.publicnode.com", "ethereum-rpc.publicnode.com", "bsc-rpc.publicnode.com", "berachain-rpc.publicnode.com",      // followed wallets
  "arb1.arbitrum.io", "rpc.mainnet.chain.robinhood.com", "rpc-gel.inkonchain.com",
  ...hostsOf([process.env.WINTR_API, ...Object.keys(process.env).filter((k) => k.startsWith("ENGINE_RPC_")).map((k) => process.env[k])]),
];
const PASS = new Set(["accept", "content-type", "user-agent"]);
const MAX_BODY = 262_144;

export function startRelay(port = Number(process.env.TRADER_MIX_RELAY_PORT ?? 7071)) {
  const server = createServer((req, res) => {
    const send = (code, obj) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(obj)); };
    if (req.method !== "POST" || req.url !== "/fetch") return send(404, { error: "POST /fetch" });
    let raw = "";
    req.on("data", (c) => { raw += c; if (raw.length > MAX_BODY) req.destroy(); });
    req.on("end", async () => {
      let url, ask;
      try { ask = JSON.parse(raw); url = new URL(ask.url); } catch { return send(400, { error: "bad url" }); }
      if (url.protocol !== "https:" || !RELAY_HOSTS.includes(url.hostname)) return send(403, { error: `not a host the engine uses: ${url.hostname}` });
      const method = ask.method ?? "GET";
      if (method !== "GET" && method !== "POST") return send(405, { error: "GET or POST" });
      const headers = { accept: "application/json", "user-agent": "wintr-trader/0.1" };
      for (const [k, v] of Object.entries(ask.headers ?? {})) if (PASS.has(k.toLowerCase())) headers[k.toLowerCase()] = String(v);
      const t0 = Date.now();
      try {
        const r = await mixnetFetch(url.href, { method, headers, ...(method === "POST" ? { body: String(ask.body ?? "") } : {}) });
        send(200, { status: r.status, body: await r.text(), ms: Date.now() - t0 });
      } catch (e) {
        send(502, { error: String(e?.message ?? e).slice(0, 300), ms: Date.now() - t0 });
      }
    });
  });
  server.listen(port, "127.0.0.1");
  return server;
}
