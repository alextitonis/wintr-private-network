/**
 * Swaps (the better of KyberSwap and Relay) and bridges (Relay), with Wintr's token list and fee (the same as wintrvault.com). The list and the fee
 * come from https://www.wintrvault.com/api/tokens, which drops any token the rug check or the Caught list flags.
 * Routes are checked before anything is signed: every transaction on this network, approvals only of the token being
 * paid and only to the contract the route calls, never more than the amount, the ETH value matching.
 */
import { afterFee } from "./plans.js";
import { decodeFunctionData, encodeFunctionData, erc20Abi, zeroAddress } from "viem";
import { netFetch } from "./mixnet.js";

const TESTNETS = new Set([84532, 11155111]);
export const BRIDGE_CHAINS = new Set([8453, 1, 42161, 56, 4663, 84532, 11155111]);
/** Where Relay can swap (Robinhood Chain uses GIGA first). */
export const RELAY_SWAPS = new Set([...BRIDGE_CHAINS, 57073]);
export const WINTR_API = "https://www.wintrvault.com";

/** Wintr's token list for a network: { tokens: [{ address, symbol, decimals }], fee: { bps, recipient } }. */
export async function tokenList(chainId, api = WINTR_API) {
  const r = await netFetch(`${api}/api/tokens?chainId=${chainId}`);
  if (!r.ok) throw new Error(`the token list is unavailable (${r.status})`);
  return r.json();
}

const lower = (a) => (a ?? zeroAddress).toLowerCase();
const isApprove = (t) => t.data.startsWith("0x095ea7b3");

/** The route, asked through Wintr's server (Relay answers only to a key, which the server holds). Checked below before use. */
async function quote(api, body, fee) {
  const r = await netFetch(`${api}/api/quote`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const d = await r.json().catch(() => null);
  if (!r.ok || !Array.isArray(d?.txs)) throw new Error(d?.error || `no quote (${r.status})`);
  // who takes the fee was read twice (here and by the server): a network hiccup on one side must not charge it twice
  if (d.fee.bps !== fee.bps || !!d.fee.inVault !== !!fee.inVault) throw new Error("the fee couldn't be confirmed; get the quote again");
  return d;
}

/** The checked route: one call (plus approvals of tokenIn to it), all on `chainId`. */
function checkRoute(d, chainId, vault, tokenIn, amountIn) {
  const txs = d.txs;
  if (txs.some((t) => t.chainId !== chainId)) throw new Error("the route asks for a transaction on another network");
  const rest = txs.filter((t) => !isApprove(t));
  if (rest.length !== 1) throw new Error("the route needs more than one call; not supported in the vault");
  const call = rest[0];
  if (lower(call.to) === lower(vault)) throw new Error("the route calls the vault itself");
  for (const a of txs.filter(isApprove)) {
    if (!tokenIn || lower(a.to) !== lower(tokenIn)) throw new Error("the route approves a different token");
    const { args } = decodeFunctionData({ abi: erc20Abi, data: a.data });
    if (lower(args[0]) !== lower(call.to)) throw new Error("the route approves a different contract than it calls");
    if (args[1] > amountIn) throw new Error("the route asks for more than the amount");
  }
  const value = BigInt(call.value ?? "0");
  if (tokenIn && value !== 0n) throw new Error("the route asks for ETH on a token trade");
  if (!tokenIn && value !== amountIn) throw new Error("the route's ETH amount doesn't match");
  return { to: call.to, data: call.data, value };
}

/** A same-network swap, run by the vault's own `swap` (it refuses less than minOut). tokenOut must be on Wintr's list. */
export async function relaySwap({ chainId, vault, tokenIn, tokenOut, amountIn, slippageBps = 100, list, fee, api = WINTR_API }) {
  if (tokenOut && !list.tokens.some((t) => lower(t.address) === lower(tokenOut))) throw new Error("tokenOut isn't on Wintr's token list");
  const net = (v) => (fee.inVault ? afterFee(v, fee.bps) : v);            // the route's numbers are before a fee the vault takes
  const d = await quote(api, { chainId, vault, tokenIn: tokenIn ?? null, tokenOut: tokenOut ?? null, amountIn: amountIn.toString(), slippageBps }, fee);
  const r = checkRoute(d, chainId, vault, tokenIn, amountIn);
  const out = net(BigInt(d.out));
  const ours = (out * BigInt(10_000 - slippageBps)) / 10_000n;
  const theirs = d.min ? net(BigInt(d.min)) : 0n;
  const minOut = theirs > ours ? theirs : ours;
  if (out === 0n || minOut === 0n) throw new Error("the route returns nothing");
  return { router: r.to, data: r.data, out, minOut, via: d.via === "KyberSwap" ? "kyberswap" : "relay" };
}

/** A bridge to the SAME vault address on `toChain`: [approve (tokens), deposit] from the vault, waiting out its delay
 * unless the owner trusts the bridge contract. */
export async function relayBridge({ fromChain, toChain, vault, tokenIn, tokenOut, amountIn, slippageBps = 100, fee, api = WINTR_API }) {
  if (!BRIDGE_CHAINS.has(fromChain) || !BRIDGE_CHAINS.has(toChain) || fromChain === toChain || TESTNETS.has(fromChain) !== TESTNETS.has(toChain))
    throw new Error("bridging isn't available between these networks");
  const d = await quote(api, { chainId: fromChain, toChain, vault, tokenIn: tokenIn ?? null, tokenOut: tokenOut ?? null, amountIn: amountIn.toString(), slippageBps }, fee);
  const r = checkRoute(d, fromChain, vault, tokenIn, amountIn);
  const out = BigInt(d.out);
  if (out === 0n) throw new Error("the route delivers nothing");
  const calls = tokenIn
    ? [{ to: tokenIn, value: 0n, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [r.to, amountIn] }) }, { to: r.to, value: 0n, data: r.data }]
    : [{ to: r.to, value: r.value, data: r.data }];
  return { calls, out, minOut: d.min ? BigInt(d.min) : (out * BigInt(10_000 - slippageBps)) / 10_000n,
    seconds: d.seconds };
}
