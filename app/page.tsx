"use client";
/**
 * Private network: the switch, every connection this page has made (through the Nym mixnet, a listed exception, or
 * blocked by the bypass guard), and the checks: the IP an echo service sees with and without the mixnet, the guard
 * refusing a deliberate bypass, and latency for real flows. lib/privateNetwork.ts does the routing.
 */
import { useState, useSyncExternalStore } from "react";
import { EyeOff, Info, Play, ShieldCheck } from "lucide-react";
import { Card, Note, useAction } from "@/components/ui";
import { FACTORY } from "@/lib/chains";
import { clearnetFetch, mixnetFetch, serverSnapshot, setPrivateNetwork, snapshot, subscribe, testBypassGuard, type Flow } from "@/lib/privateNetwork";

const RPC = "https://bsc-testnet.publicnode.com";
const ECHO = "https://api.ipify.org?format=json";
const med = (xs: number[]) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); return Math.round(s[Math.floor(s.length / 2)]); };
const p90 = (xs: number[]) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); return Math.round(s[Math.min(s.length - 1, Math.floor(0.9 * s.length))]); };
const mask = (ip: string) => (ip.includes(":") ? `${ip.split(":")[0]}:…` : `${ip.split(".")[0]}.x.x.x`);

type Lat = { flow: string; clear: number[]; mix: number[]; failed: { clear: number; mix: number } };
type Checks = { echo?: { clear: string; mix: string }; guard?: boolean; latency?: Lat[]; error?: string; progress?: string };

export default function PrivateNetworkPage() {
  const s = useSyncExternalStore(subscribe, snapshot, serverSnapshot);
  const [checks, setChecks] = useState<Checks>({});
  const act = useAction();

  async function run() {
    const out: Checks = {};
    const mf = mixnetFetch as typeof fetch;
    const ipOf = async (f: typeof fetch) => (await (await f(ECHO)).json()).ip as string;
    out.echo = { clear: mask(await ipOf(clearnetFetch as typeof fetch)), mix: await ipOf(mf) };
    setChecks({ ...out });
    out.guard = testBypassGuard(RPC);
    setChecks({ ...out });
    const rpc = (method: string, params: unknown[] = []) => ({ method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
    const flows: [string, (f: typeof fetch) => Promise<unknown>][] = [
      ["BSC testnet eth_blockNumber", (f) => f(RPC, rpc("eth_blockNumber")).then((r) => r.json())],
      ["BSC testnet eth_getBalance", (f) => f(RPC, rpc("eth_getBalance", [FACTORY, "latest"])).then((r) => r.json())],
      ["BSC testnet eth_getCode (the factory)", (f) => f(RPC, rpc("eth_getCode", [FACTORY, "latest"])).then((r) => r.json())],
      // Wintr's own server, on the live site only: a Nym exit can't reach this computer, and another site's page can't read it directly
      ...(location.protocol === "https:" ? [["Wintr API token list", (f: typeof fetch) => f(`${location.origin}/api/tokens?chainId=97`, { cache: "no-store" }).then((r) => r.text())] as [string, (f: typeof fetch) => Promise<unknown>]] : []),
    ];
    out.latency = [];
    for (const [flow, go] of flows) {
      const l: Lat = { flow, clear: [], mix: [], failed: { clear: 0, mix: 0 } };
      for (let i = 0; i < 5; i++) {
        for (const [k, f] of [["clear", clearnetFetch], ["mix", mf]] as const) {
          setChecks({ ...out, progress: `${flow}: run ${i + 1} of 5, ${k === "mix" ? "through the mixnet" : "without"}` });
          const t0 = performance.now();
          try {
            await Promise.race([go(f as typeof fetch), new Promise((_, no) => setTimeout(() => no(new Error("timeout")), 100_000))]);
            l[k].push(performance.now() - t0);
          } catch { l.failed[k]++; }
        }
      }
      out.latency = [...out.latency, l];          // a new array: the React compiler keeps renders by reference
      setChecks({ ...out });
    }
    setChecks({ ...out, progress: undefined });
    return "Checks done.";
  }

  const byVia = (v: string) => s.flows.filter((f: Flow) => f.via === v).sort((a, b) => b.count - a.count);
  return (
    <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-8">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="flex items-center gap-2"><h1 className="font-display text-3xl font-semibold tracking-tight">Private network</h1>
            {s.on && <span className="rounded-full bg-accent-soft px-2.5 py-0.5 text-xs font-medium text-accent">On</span>}</div>
          <p className="mt-1 max-w-2xl text-muted">Send everything Wintr does through the Nym mixnet: RPC providers, explorers, swap quotes and
            Wintr&apos;s own server see a Nym exit, never your IP, and nothing on the way can link your requests to you.</p>
        </div>
      </div>
      <div className="mt-4"><Note><Info className="mr-1 inline h-4 w-4" />Network privacy only: what you do on chain is still public, as with any
        wallet. Requests take seconds instead of milliseconds. Use the wallet made in your browser: an extension wallet sends
        through its own connection, which Wintr can&apos;t route.</Note></div>

      <div className="mt-5 grid gap-5 lg:grid-cols-[1fr_1.4fr]">
        <div className="grid content-start gap-5">
          <Card title="Switch">
            <p className="text-sm text-muted">{s.on ? "On for this browser." : "Off: requests go straight to each service."} Changing it reloads the page.</p>
            <div className="mt-2 text-sm">Mixnet: <b>{s.tunnel === "up" ? "connected" : s.tunnel === "connecting" ? "connecting…" : s.tunnel === "error" ? `error: ${s.tunnelError}` : "not joined"}</b></div>
            <button className="btn mt-3" onClick={() => setPrivateNetwork(!s.on)}><EyeOff className="mr-1 inline h-4 w-4" />{s.on ? "Turn off" : "Turn on"}</button>
          </Card>
          <Card title="Checks" right={<ShieldCheck className="h-4 w-4 text-muted" />}>
            <p className="text-sm text-muted">The IP an echo service sees with and without the mixnet, the bypass guard, and latency for three real flows.</p>
            <button className="btn-quiet mt-3" disabled={!s.on || !!act.busy} onClick={() => act.run("Running the checks (a minute or two)", run)}>
              <Play className="mr-1 inline h-4 w-4" />Run checks</button>
            {!s.on && <p className="mt-2 text-xs text-muted">Turn the private network on first.</p>}
            <div className="mt-3">{act.status}</div>
            {checks.progress && <p className="mt-2 text-xs text-muted">{checks.progress}</p>}
            {checks.echo && <table className="mt-3 w-full text-sm"><tbody>
              <tr className="border-t border-line"><td className="py-1 text-muted">Without the mixnet</td><td className="mono">{checks.echo.clear}</td></tr>
              <tr className="border-t border-line"><td className="py-1 text-muted">Through the mixnet</td><td className="mono">{checks.echo.mix} <span className="text-xs text-muted">(Nym exit)</span></td></tr>
              <tr className="border-t border-line"><td className="py-1 text-muted">Different</td><td><b>{checks.echo.clear.split(".")[0] !== checks.echo.mix.split(".")[0] || checks.echo.clear !== checks.echo.mix ? "yes" : "no"}</b></td></tr>
            </tbody></table>}
            {checks.guard !== undefined && <p className="mt-3 text-sm">Bypass guard (a deliberate direct request to the RPC): <b>{checks.guard ? "refused" : "NOT refused"}</b></p>}
            {checks.latency && <table className="mt-3 w-full text-sm">
              <thead className="text-left text-xs text-muted"><tr><th className="py-1">5 runs, ms</th><th className="pl-3 text-right">Without</th><th className="pl-3 text-right">Mixnet</th></tr></thead>
              <tbody>{checks.latency.map((l) => (
                <tr key={l.flow} className="border-t border-line align-top"><td className="py-1 text-xs">{l.flow}</td>
                  {(["clear", "mix"] as const).map((k) => (
                    <td key={k} className="whitespace-nowrap pl-3 text-right">{l[k].length ? `${med(l[k])} / ${p90(l[k])}` : "–"}
                      {l.failed[k] > 0 && <div className="text-xs text-warn">{l.failed[k]} failed</div>}</td>))}</tr>))}</tbody>
            </table>}
            {checks.latency && <p className="mt-1 text-xs text-muted">median / p90</p>}
          </Card>
        </div>

        <Card title="Every connection this page made">
          {!s.on && <p className="text-sm text-muted">Turn the private network on to see them.</p>}
          {s.on && (["mixnet", "clearnet", "blocked"] as const).map((v) => (
            <div key={v} className="mb-4">
              <div className="text-xs font-medium uppercase tracking-wide text-muted">{v === "mixnet" ? "Through the mixnet" : v === "clearnet" ? "Clearnet exceptions" : "Blocked by the bypass guard"}</div>
              {byVia(v).length ? <table className="mt-1 w-full text-sm"><tbody>{byVia(v).map((f) => (
                <tr key={f.host + f.via} className="border-t border-line align-top">
                  <td className="py-1 mono text-xs">{f.host}</td><td className="text-right">{f.count}×</td>
                  <td className="pl-3 text-xs text-muted">{v === "mixnet" ? `median ${med(f.ms) ?? "–"} ms${f.errors ? `, ${f.errors} failed` : ""}` : f.why}</td>
                </tr>))}</tbody></table> : <p className="mt-1 text-sm text-muted">None.</p>}
            </div>
          ))}
        </Card>
      </div>
    </main>
  );
}
