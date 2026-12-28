/**
 * The agent's half of the routing report: the hosts Wintr's trading agent talks to, reached through the Nym mixnet, and the
 * bypass guards in Node and in Python. No keys needed.
 *
 *   pip install -r engine/requirements.txt && npm install && npm run report
 *
 * The published numbers (../report/agent.json) come from the same checks run on the agent's own engine, which isn't in this
 * repository. This version asks the same hosts the same questions with plain `requests` calls.
 */
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createPublicClient, http } from "viem";
import { guardBypass, leaksSeen, mixnetFetch, NETWORKS, route, usePrivateNetwork } from "wintr-vault";
import { RELAY_HOSTS, startRelay } from "./mixrelay.js";

const flows = [], out = join(import.meta.dirname, "report");
const net = NETWORKS["bsc-testnet"], rpcHost = new URL(net.rpc).hostname;
await usePrivateNetwork();
route(rpcHost, RELAY_HOSTS);
guardBypass({ failClosed: true });
const exit = (await (await mixnetFetch("https://api.ipify.org?format=json")).json()).ip;

const t = performance.now();
const block = await createPublicClient({ chain: net.chain, transport: http(net.rpc, { fetchFn: mixnetFetch, timeout: 90_000 }) }).getBlockNumber();
flows.push({ name: "chain RPC: BSC testnet block number", host: rpcHost, ok: true, ms: Math.round(performance.now() - t), got: String(block) });
console.log(flows[0]);

// a deliberate direct request must be refused
let nodeRefused = false;
try { await fetch(net.rpc, { method: "POST", body: "{}" }); } catch (e) { nodeRefused = /blocked/.test(e.message); }
const expected = leaksSeen().length;

const server = startRelay();
const py = `
import json, time
import wintr
from wintr import mixnet
import requests
def flow(name, url, body=None):
    s = time.time()
    try:
        r = requests.post(url, json=body, timeout=120) if body else requests.get(url, timeout=120)
        ok, got = r.ok, f"HTTP {r.status_code}, {len(r.text)} characters"
    except Exception as e: ok, got = False, str(e)[:200]
    print(json.dumps({"name": name, "host": url.split("/")[2], "ok": ok, "ms": round((time.time() - s) * 1000), "got": got}), flush=True)
flow("market data: a BNB Chain token's pools", "https://api.dexscreener.com/tokens/v1/bsc/0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c")
flow("market data: BNB Chain's top pools", "https://api.geckoterminal.com/api/v2/networks/bsc/trending_pools")
flow("scam check of a BNB Chain token", "https://www.wintrvault.com/api/safety?kind=token&chainId=56&target=0x0e09fabb73bd3ade0a17ecc321fd13a19e81ce82")
flow("followed wallets: BNB Chain RPC", "https://bsc-rpc.publicnode.com/", {"jsonrpc": "2.0", "id": 1, "method": "eth_blockNumber", "params": []})
flow("perps prices", "https://api.hyperliquid.xyz/info", {"type": "allMids"})
n = len(mixnet.LEAKS); refused = False
try: mixnet._send(requests.Session(), requests.Request("GET", "https://api.dexscreener.com/").prepare(), timeout=10)
except requests.RequestException: refused = True
print(json.dumps({"guard": {"refused": refused, "logged": mixnet.LEAKS[n:], "otherLeaks": mixnet.LEAKS[:n]}}), flush=True)
`;
const python = {};
await new Promise((done) => {
  const p = spawn(process.env.PYTHON ?? "python", ["-c", py], { cwd: join(import.meta.dirname, "engine"), env: { ...process.env, TRADER_PRIVATE_NETWORK: "1" } });
  let rest = "";
  p.stdout.on("data", (d) => {
    const lines = (rest + d).split("\n"); rest = lines.pop();
    for (const l of lines) { try { const o = JSON.parse(l); if (o.guard) Object.assign(python, o.guard); else flows.push(o); } catch { /* a log line */ } console.log(l.trim()); }
  });
  p.stderr.on("data", (d) => process.stderr.write(d));
  p.on("close", done);
});
server.close();
const unexpectedLeaks = leaksSeen().slice(expected);
mkdirSync(out, { recursive: true });
writeFileSync(join(out, "agent.json"), JSON.stringify({ at: new Date().toISOString(), exitIp: exit, flows, nodeGuard: { refused: nodeRefused }, pythonGuard: python, unexpectedLeaks }, null, 2));
const good = flows.every((f) => f.ok) && nodeRefused && python.refused && !python.otherLeaks.length && !unexpectedLeaks.length;
console.log({ exit, ok: flows.filter((f) => f.ok).length, of: flows.length, nodeRefused, pythonRefused: python.refused, unexpectedLeaks: unexpectedLeaks.length });
process.exit(good ? 0 : 1);
