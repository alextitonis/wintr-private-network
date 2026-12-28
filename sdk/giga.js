// GIGA DEX (Robinhood Chain): the best route over its concentrated-liquidity pools (direct or via WETH / USDG), as a
// vault swap; and creator fees paid into a vault. Mirrors app/src/lib/giga.ts.
import { afterFee } from "./plans.js";
import { concat, encodeFunctionData, numberToHex, zeroAddress } from "viem";

export const GIGA_MAINNET = {
  router: "0x57a148316B58C6a20d748a8581Cd416ed7dBE82D",
  quoter: "0x78cD9561bd33e5A3Bdb6D4A92cE67CB535289655",
  clFactory: "0xEce6eCd61177336ea6Fb9b17937AC439D85EE20B",
  controller: "0x4a9cEF841098A0D84E5A8D5882AA1E120e89163D",
  feeCenter: "0x35A31D2De2673a021534C0395e06C09154657024",
  weth: "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73",
  mids: ["0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73", "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168"],
};
/** GIGA per chain id (Robinhood testnet when GIGA deploys there). */
/** A copy of GIGA's swap contracts on Robinhood testnet (keep/giga-testnet), with test tokens tUSDG and tGIGA. */
export const GIGA_TESTNET = {
  router: "0x48938e4cfcc92681dc2f51fff8319a2f2cc144a3", quoter: "0x0411033ebae356d28df01179354665065fd84eab", clFactory: "0x0004b99836a915e3490d06e258a2f38d3722efb3", controller: "0x285ca65fa162cf30f91dcd964936555c0073541e", feeCenter: "0x56d3621c18ef9a6e797a440931155b1018abadfe", weth: "0x5a3d1d98c05a4a3c9f3407a29013407fb8278fed",
  mids: ["0x5a3d1d98c05a4a3c9f3407a29013407fb8278fed", "0xefe4b8e6e36ada4c2abb15360b043f77f11bcb50"], tUSDG: "0xefe4b8e6e36ada4c2abb15360b043f77f11bcb50", tGIGA: "0xabf20f4756a085cc4e400a95c81c41a887d23329",
};
export const GIGA = { 4663: GIGA_MAINNET, 46630: GIGA_TESTNET };
const TIERS = [50, 100, 500, 2000, 3000, 10000, 20000];
const MULTICALL3 = "0xcA11bde05977b3631167028862bE2a173976CA11";

const factoryAbi = [{ type: "function", name: "getPool", stateMutability: "view", inputs: [{ type: "address" }, { type: "address" }, { type: "uint24" }], outputs: [{ type: "address" }] }];
const poolAbi = [{ type: "function", name: "liquidity", stateMutability: "view", inputs: [], outputs: [{ type: "uint128" }] }];
const quoterAbi = [{ type: "function", name: "quoteExactInput", stateMutability: "nonpayable", inputs: [{ type: "bytes" }, { type: "uint256" }],
  outputs: [{ type: "uint256" }, { type: "uint160[]" }, { type: "uint32[]" }, { type: "uint256" }] }];
const routerAbi = [
  { type: "function", name: "exactInput", stateMutability: "payable", inputs: [{ name: "params", type: "tuple", components: [
    { name: "path", type: "bytes" }, { name: "recipient", type: "address" }, { name: "amountIn", type: "uint256" }, { name: "amountOutMinimum", type: "uint256" }] }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "unwrapWETH9", stateMutability: "payable", inputs: [{ type: "uint256" }, { type: "address" }], outputs: [] },
  { type: "function", name: "unwrapWETH9WithFee", stateMutability: "payable", inputs: [{ type: "uint256" }, { type: "address" }, { type: "uint256" }, { type: "address" }], outputs: [] },
  { type: "function", name: "sweepTokenWithFee", stateMutability: "payable", inputs: [{ type: "address" }, { type: "uint256" }, { type: "address" }, { type: "uint256" }, { type: "address" }], outputs: [] },
  { type: "function", name: "multicall", stateMutability: "payable", inputs: [{ type: "bytes[]" }], outputs: [{ type: "bytes[]" }] },
];
export const controllerAbi = [
  { type: "function", name: "launcherPools", stateMutability: "view", inputs: [], outputs: [{ type: "address[]" }] },
  { type: "function", name: "collectLauncherCLProtocolFees", stateMutability: "nonpayable", inputs: [{ type: "address" }], outputs: [{ type: "uint128" }, { type: "uint128" }] },
  { type: "function", name: "collectLauncherClassicProtocolFees", stateMutability: "nonpayable", inputs: [{ type: "address" }], outputs: [{ type: "uint256" }, { type: "uint256" }] },
];
const feeCenterAbi = [{ type: "function", name: "creatorFeeConfig", stateMutability: "view", inputs: [{ type: "address" }],
  outputs: [{ type: "tuple", components: [{ name: "recipient", type: "address" }, { name: "feeBps", type: "uint16" }, { name: "poolKind", type: "uint8" }] }] }];

const path = (tokens, fees) => concat(tokens.flatMap((t, i) => (i < fees.length ? [t, numberToHex(fees[i], { size: 3 })] : [t])));

async function liveTiers(pc, g, pairs) {
  const asks = pairs.flatMap(([a, b]) => TIERS.map((fee) => ({ a, b, fee })));
  const pools = await pc.multicall({ multicallAddress: MULTICALL3, allowFailure: true,
    contracts: asks.map((x) => ({ address: g.clFactory, abi: factoryAbi, functionName: "getPool", args: [x.a, x.b, x.fee] })) });
  const found = asks.map((x, i) => ({ ...x, pool: pools[i].status === "success" ? pools[i].result : zeroAddress })).filter((x) => x.pool !== zeroAddress);
  const liq = found.length ? await pc.multicall({ multicallAddress: MULTICALL3, allowFailure: true,
    contracts: found.map((x) => ({ address: x.pool, abi: poolAbi, functionName: "liquidity" })) }) : [];
  const out = new Map(pairs.map(([a, b]) => [`${a}:${b}`.toLowerCase(), []]));
  found.forEach((x, i) => { if (liq[i]?.status === "success" && liq[i].result > 0n) out.get(`${x.a}:${x.b}`.toLowerCase()).push(x.fee); });
  return out;
}

/** Best GIGA route as a Keep.swap call. tokenIn / tokenOut: address, or null for ETH. `fee` ({ bps, recipient, inVault },
 * 1% at most): Wintr's fee on the output, taken by the vault itself (inVault) or by GIGA's router in the same call; `out`
 * and `minOut` are after it. */
export async function gigaRoute({ pc, g, vault, tokenIn, tokenOut, amountIn, slippageBps = 100, fee = null }) {
  const a = tokenIn ?? g.weth, b = tokenOut ?? g.weth;
  if (a.toLowerCase() === b.toLowerCase()) throw new Error("two different tokens, please");
  const mids = g.mids.filter((m) => ![a, b].some((x) => x.toLowerCase() === m.toLowerCase()));
  const pairs = [[a, b], ...mids.flatMap((m) => [[a, m], [m, b]])];
  const t = await liveTiers(pc, g, pairs);
  const k = (x, y) => `${x}:${y}`.toLowerCase();
  const cands = [...t.get(k(a, b)).map((f) => ({ tokens: [a, b], fees: [f] })),
    ...mids.flatMap((m) => t.get(k(a, m)).flatMap((f1) => t.get(k(m, b)).map((f2) => ({ tokens: [a, m, b], fees: [f1, f2] }))))];
  if (!cands.length) throw new Error("no GIGA pool connects these tokens");
  const enc = cands.map((c) => path(c.tokens, c.fees));
  const q = await pc.multicall({ multicallAddress: MULTICALL3, allowFailure: true,
    contracts: enc.map((p) => ({ address: g.quoter, abi: quoterAbi, functionName: "quoteExactInput", args: [p, amountIn] })) });
  const best = cands.map((c, i) => ({ ...c, path: enc[i], out: q[i].status === "success" ? q[i].result[0] : 0n }))
    .filter((c) => c.out > 0n).sort((x, y) => (y.out > x.out ? 1 : -1))[0];
  if (!best) throw new Error("GIGA can't quote this amount");
  const net = (v) => afterFee(v, fee?.bps ?? 0);
  const bps = fee && !fee.inVault ? BigInt(fee.bps) : 0n;
  const gross = (best.out * BigInt(10_000 - slippageBps)) / 10_000n;
  const minOut = net(gross);
  if (minOut <= 0n) throw new Error("that amount is too small to swap");
  const toEth = tokenOut === null;
  const swap = encodeFunctionData({ abi: routerAbi, functionName: "exactInput", args: [{ path: best.path, recipient: toEth || bps > 0n ? g.router : vault, amountIn, amountOutMinimum: gross }] });
  const settle = toEth
    ? bps > 0n ? encodeFunctionData({ abi: routerAbi, functionName: "unwrapWETH9WithFee", args: [gross, vault, bps, fee.recipient] })
      : encodeFunctionData({ abi: routerAbi, functionName: "unwrapWETH9", args: [gross, vault] })
    : bps > 0n ? encodeFunctionData({ abi: routerAbi, functionName: "sweepTokenWithFee", args: [b, gross, vault, bps, fee.recipient] }) : null;
  const data = settle ? encodeFunctionData({ abi: routerAbi, functionName: "multicall", args: [[swap, settle]] }) : swap;
  return { tokenIn: tokenIn ?? zeroAddress, amountIn, tokenOut: tokenOut ?? zeroAddress, minOut, target: g.router, data, out: net(best.out), path: best.tokens, fees: best.fees };
}

/** GIGA creator pools whose creator fees go to `wallet`. */
export async function creatorPoolsOf(pc, g, wallet) {
  if (!g.controller || !g.feeCenter) return [];
  const pools = await pc.readContract({ address: g.controller, abi: controllerAbi, functionName: "launcherPools" });
  const cfg = await pc.multicall({ multicallAddress: MULTICALL3, allowFailure: true,
    contracts: pools.map((p) => ({ address: g.feeCenter, abi: feeCenterAbi, functionName: "creatorFeeConfig", args: [p] })) });
  return pools.map((pool, i) => ({ pool, c: cfg[i].status === "success" ? cfg[i].result : null }))
    .filter((x) => x.c && x.c.recipient.toLowerCase() === wallet.toLowerCase())
    .map((x) => ({ pool: x.pool, kind: x.c.poolKind === 1 ? "cl" : "classic", feeBps: x.c.feeBps }));
}
