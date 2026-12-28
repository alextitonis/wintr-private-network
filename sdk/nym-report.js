#!/usr/bin/env node
/**
 * The private network's routing report (Nym track, BNB Chain Privacy Hackathon): proves the SDK's traffic goes through
 * the Nym mixnet on BNB Smart Chain testnet.
 *
 *   node nym-report.js [--runs 10] [--out nym-report] [--owner-key 0x… (a funded BSC testnet key, for the vault flow)]
 *
 * 1. Echo: the source IP an echo service sees, with and without the mixnet.
 * 2. Bypass: the guard catching (and, fail-closed, refusing) a deliberate direct request to a routed host.
 * 3. Latency: real flows, with and without the mixnet, `runs` times each (median and p90).
 * 4. End to end: a vault made, funded and sending on BSC testnet, every request through the mixnet.
 * Writes <out>/report.json and <out>/report.md.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createPublicClient, createWalletClient, formatEther, http, parseEther } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { guardBypass, Keep, leaksSeen, mixnetFetch, NETWORKS, newPhrase, route, routed, startMixnet } from "./index.js";

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const RUNS = Number(arg("runs", 10));
const OUT = arg("out", "nym-report");
const OWNER_KEY = arg("owner-key", process.env.BSC_TESTNET_KEY);
const NET = NETWORKS["bsc-testnet"];
const RPC = NET.rpc;
const API = "https://www.wintrvault.com";
const ECHO = "https://api.ipify.org?format=json";

const t = () => performance.now();
const stats = (xs) => { const s = [...xs].sort((a, b) => a - b); const q = (p) => s[Math.min(s.length - 1, Math.floor(p * s.length))];
  return { n: s.length, median: Math.round(q(0.5)), p90: Math.round(q(0.9)), min: Math.round(s[0]), max: Math.round(s[s.length - 1]) }; };
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const report = { at: new Date().toISOString(), network: "BNB Smart Chain testnet (97)", rpc: RPC, runs: RUNS };

// ---------------------------------------------------------------- tunnel + guard
const tunnelStart = t();
await startMixnet();
report.tunnelSetupMs = Math.round(t() - tunnelStart);
log(`mixnet tunnel up in ${report.tunnelSetupMs} ms`);

// ---------------------------------------------------------------- 1. echo
// the "without the mixnet" halves of the comparisons (echo, latency) run before the guard is on; from section 2 on,
// the routed hosts are only ever reached through the mixnet and any direct request is a leak
const ipOf = async (f, url) => (await (await f(url)).json()).ip;
const clearIp = await ipOf(fetch, ECHO);
const mixIp = await ipOf(mixnetFetch, ECHO);
const mixIp2 = await ipOf(mixnetFetch, "https://ifconfig.co/json").catch(() => null);
const mask = (ip) => (ip.includes(":") ? `${ip.split(":")[0]}:…` : `${ip.split(".")[0]}.x.x.x`);
report.echo = { clearnet: mask(clearIp), mixnet: mixIp, mixnetSecondEcho: mixIp2,
  differ: clearIp !== mixIp, note: "clearnet IP masked in the report; the mixnet IP is the Nym exit gateway's" };
log("echo", report.echo);

// ---------------------------------------------------------------- 3. latency
const clientOf = (fetchFn) => createPublicClient({ chain: NET.chain, cacheTime: 0,
  transport: http(RPC, { ...(fetchFn ? { fetchFn } : {}), timeout: 90_000, retryCount: 0 }) });
const direct = clientOf(null), mixed = clientOf(mixnetFetch);
const someVault = "0x04C69631C81544AB3DDe3da9582550782C4f74Bb";       // the factory: a real contract to read
const flows = {
  "eth_blockNumber": (pc) => pc.request({ method: "eth_blockNumber" }),
  "eth_getBalance + eth_getCode": async (pc) => Promise.all([pc.getBalance({ address: someVault }), pc.getCode({ address: someVault })]),
  "Wintr API: token list (BSC testnet)": (pc, f) => f(`${API}/api/tokens?chainId=97`).then((r) => r.text()),
};
report.latency = {};
for (const [name, run] of Object.entries(flows)) {
  const res = { clearnet: [], mixnet: [], errors: { clearnet: 0, mixnet: 0 } };
  for (let i = 0; i < RUNS; i++) {
    for (const [mode, pc, f] of [["clearnet", direct, fetch], ["mixnet", mixed, mixnetFetch]]) {
      const s = t();
      try { await run(pc, f); res[mode].push(t() - s); } catch { res.errors[mode]++; }
    }
  }
  report.latency[name] = { clearnet: stats(res.clearnet), mixnet: stats(res.mixnet), errors: res.errors };
  log("latency", name, report.latency[name].clearnet.median, "ms vs", report.latency[name].mixnet.median, "ms");
}

// ---------------------------------------------------------------- 2. bypass guard
route(RPC, API, ECHO);                       // only ever through the mixnet from here on
const leaksOf = guardBypass({ failClosed: false, onLeak: (l) => log("LEAK", l.kind, l.what) });
const before = leaksOf().length;
await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }) }).catch(() => {});
const detected = leaksOf().slice(before);
guardBypass({ failClosed: true });
let blocked = false;
try { await fetch(RPC, { method: "POST", body: "{}" }); } catch (e) { blocked = /blocked/.test(String(e.message)); }
guardBypass({ failClosed: true });            // and fail-closed for everything after: a leak in the real flows is refused
const deliberate = leaksOf().length;
report.bypass = { deliberateDirectRequest: "eth_chainId to the routed RPC with plain fetch()",
  detected: detected.length > 0, detectedAs: detected.map((l) => l.kind), refusedWhenFailClosed: blocked };
log("bypass", report.bypass);

// ---------------------------------------------------------------- 4. end to end on BSC testnet
if (OWNER_KEY) {
  const e2e = { steps: [] };
  const step = async (name, fn) => { const s = t(); const r = await fn(); e2e.steps.push({ name, ms: Math.round(t() - s), ...(r ?? {}) }); log("e2e", name, Math.round(t() - s), "ms"); return r; };
  try {
    const funder = privateKeyToAccount(OWNER_KEY);
    const ownerKey = generatePrivateKey();
    const owner = privateKeyToAccount(ownerKey);
    const phrase = newPhrase();
    const fw = createWalletClient({ chain: NET.chain, transport: http(RPC, { fetchFn: mixnetFetch, timeout: 90_000 }), account: funder });
    const prices = await mixed.readContract({ address: NET.factory, abi: (await import("./abi.js")).factoryAbi, functionName: "prices" });
    await step("fund a new owner wallet (send tBNB)", async () => {
      const hash = await fw.sendTransaction({ to: owner.address, value: prices[1] + parseEther("0.004") });
      await mixed.waitForTransactionReceipt({ hash, pollingInterval: 4_000 });
      return { tx: hash };
    });
    const stateDir = join(OUT, "state");
    const made = await step("create a vault (delay 0)", async () => {
      const r = await Keep.create({ chain: "bsc-testnet", ownerKey, phrase, delaySeconds: 0, stateDir, privateNetwork: true });
      return { vault: r.vault, tx: r.tx };
    });
    const k = await Keep.open({ chain: "bsc-testnet", vault: made.vault, ownerKey, phrase, stateDir, privateNetwork: true });
    await step("fund the vault", async () => {
      const hash = await fw.sendTransaction({ to: made.vault, value: parseEther("0.001") });
      await mixed.waitForTransactionReceipt({ hash, pollingInterval: 4_000 });
      return { tx: hash };
    });
    await step("two-key send from the vault (sign with a one-time key, submit, receipt)", async () => {
      const r = await k.send({ to: funder.address, amount: "0.0005" });
      return { tx: r.hash, status: r.status };
    });
    await step("read the vault state", async () => {
      const s = await k.state();
      return { index: String(s.index), balance: formatEther(s.balance ?? 0n) };
    });
    await step("the second key alone freezes the vault", async () => {
      const r = await k.guardFreeze(3600);
      return { tx: r.hash, status: r.status };
    });
    e2e.ok = true;
  } catch (e) {
    e2e.ok = false; e2e.error = String(e.shortMessage ?? e.message).split("\n")[0];
    log("e2e failed:", e2e.error);
  }
  report.endToEnd = e2e;
}

// ---------------------------------------------------------------- flows + leaks
report.routedHosts = routed();
report.leaks = leaksSeen().map((l, i) => ({ ...l, expected: i < deliberate }));
mkdirSync(OUT, { recursive: true });
writeFileSync(join(OUT, "report.json"), JSON.stringify(report, (k, v) => (typeof v === "bigint" ? String(v) : v), 2));
writeFileSync(join(OUT, "report.md"), markdown(report));
log(`written: ${join(OUT, "report.md")}`);
process.exit(0);

function markdown(r) {
  const L = [`# Wintr private network: routing report`, ``, `${r.at} · ${r.network} · RPC ${r.rpc} · ${r.runs} runs per flow`, ``,
    `Mixnet tunnel setup: ${r.tunnelSetupMs} ms.`, ``, `## Source IP (echo service)`, ``,
    `| | IP seen |`, `|---|---|`, `| Without the mixnet | ${r.echo.clearnet} (masked) |`, `| Through the mixnet | ${r.echo.mixnet} (Nym exit gateway) |`,
    ...(r.echo.mixnetSecondEcho ? [`| Through the mixnet, second echo service | ${r.echo.mixnetSecondEcho} |`] : []),
    ``, `Different: **${r.echo.differ ? "yes" : "NO"}**`, ``, `## Bypass guard`, ``,
    `A deliberate direct request (${r.bypass.deliberateDirectRequest}): detected **${r.bypass.detected ? "yes" : "NO"}**` +
    ` (${r.bypass.detectedAs.join(", ")}); refused in fail-closed mode **${r.bypass.refusedWhenFailClosed ? "yes" : "NO"}**.`, ``,
    `## Latency (ms)`, ``, `| Flow | Without: median / p90 | Through the mixnet: median / p90 | Errors (without / through) |`, `|---|---|---|---|`,
    ...Object.entries(r.latency).map(([k, v]) => `| ${k} | ${v.clearnet.median} / ${v.clearnet.p90} | ${v.mixnet.median} / ${v.mixnet.p90} | ${v.errors.clearnet} / ${v.errors.mixnet} |`)];
  if (r.endToEnd) {
    L.push(``, `## End to end on BSC testnet, every request through the mixnet`, ``, `Result: **${r.endToEnd.ok ? "worked" : `failed: ${r.endToEnd.error}`}**`, ``,
      `| Step | ms | Detail |`, `|---|---|---|`,
      ...r.endToEnd.steps.map((s) => `| ${s.name} | ${s.ms} | ${[s.vault && `vault [${s.vault}](https://testnet.bscscan.com/address/${s.vault})`, s.tx && `[${s.tx.slice(0, 10)}…](https://testnet.bscscan.com/tx/${s.tx})`, s.status, s.index && `key #${s.index}`].filter(Boolean).join(", ")} |`));
  }
  L.push(``, `## Routed hosts`, ``, ...r.routedHosts.map((h) => `- ${h}`), ``,
    `## Leaks seen`, ``, r.leaks.length ? r.leaks.map((l) => `- ${l.kind} ${l.what}${l.expected ? " (expected: the deliberate bypass test)" : ""}`).join("\n") : "None.");
  return L.join("\n") + "\n";
}
