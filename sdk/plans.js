// Wintr's plans (contracts/src/plans/WintrPlans.sol): a wallet's plan is on chain and covers all its vaults on that
// network. Vaults from level 15 on pay the plan's swap fee inside their own `swap`; for older ones the route carries it.
// Mirrors app/src/lib/plans.ts.
import { parseAbi, zeroAddress } from "viem";

export const PLANS = "0xea5ad3BE70d743FF6355Abdd1e8a0ab1604c8E72";
export const TIER_NAMES = ["Free", "Basic", "Pro", "Business"];
export const plansAbi = parseAbi([
  "function planOf(address who) view returns (address owner, uint8 tier, uint64 until, uint16 swapFeeBps, uint16 marketFeeBps)",
  "function swapFee(address who, address target) view returns (uint256 bps, address to)",
  "function cost(uint8 tier, uint16 months) view returns (uint256)",
  "function priceOf(uint8 tier, uint16 months) view returns (uint256)",
  "function payToken() view returns (address)",
  "function buy(address owner, uint8 tier, uint16 months, uint256 maxUsd)",
]);
const vaultAbi = parseAbi(["function plans() view returns (address)"]);

/** The chain answered that nothing is there (no contract; with `reverts`, no such function). A timeout isn't that. */
export function absent(e, reverts = false) {
  for (let x = e, n = 0; x && n < 8; x = x.cause, n++) {
    if (x.name === "ContractFunctionZeroDataError" || x.name === "AbiDecodingZeroDataError") return true;
    if (reverts && x.name === "ExecutionRevertedError") return true;
    // viem gives a node's own failure (-32603) this name too: only a revert that says so, or carries data, is the contract's
    if (reverts && x.name === "ContractFunctionRevertedError") return (!!x.raw && x.raw !== "0x") || !!x.signature || /revert|invalid opcode/i.test(x.reason ?? "");
  }
  return false;
}
const orThrow = (reverts, value) => (e) => { if (absent(e, reverts)) return value; throw e; };

/** A wallet's or vault's plan on this network; null where plans aren't deployed. Throws when the network doesn't answer. */
export async function readPlan(pc, who) {
  const r = await pc.readContract({ address: PLANS, abi: plansAbi, functionName: "planOf", args: [who] }).catch(orThrow(false, null));
  return r && { owner: r[0], tier: r[1], name: TIER_NAMES[r[1]] ?? `plan ${r[1]}`, until: Number(r[2]), swapFeeBps: r[3], marketFeeBps: r[4] };
}

/** What this vault pays on a swap ({ bps, inVault }); inVault: the vault takes it itself, so the route must not.
 *  Throws when the network doesn't answer: a guess could charge the fee twice. */
export async function swapFeeOf(pc, vault, standard = 25) {
  const own = await pc.readContract({ address: vault, abi: vaultAbi, functionName: "plans" }).catch(orThrow(true, zeroAddress));
  if (own !== zeroAddress) {
    const r = await pc.readContract({ address: own, abi: plansAbi, functionName: "swapFee", args: [vault, zeroAddress] }).catch(orThrow(true, null));
    return { bps: r ? Math.min(100, Number(r[0])) : 0, inVault: true };
  }
  return { bps: (await readPlan(pc, vault))?.swapFeeBps ?? standard, inVault: false };
}
export const afterFee = (v, bps) => v - (v * BigInt(bps)) / 10_000n;
