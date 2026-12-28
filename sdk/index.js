/**
 * keep-vault: Keep vaults for AI agents and scripts.
 *
 * A Keep vault needs two keys for anything that moves value: the owner wallet sends the transaction, and a 24-word
 * phrase signs it with a one-time key (ERC-8553). Sends wait out the vault's delay unless they fit its everyday limit or
 * only use trusted apps; either key can cancel a waiting action, and the phrase alone can freeze the vault from any
 * wallet. This package does all of that from Node, and keeps the one-signature-per-key record on disk so an agent never
 * signs two different messages with the same key, even across restarts.
 *
 *   const keep = await Keep.open({ chain: "base-sepolia", vault, ownerKey: process.env.KEEP_OWNER_KEY,
 *                                  phrase: process.env.KEEP_PHRASE, stateDir: ".keep" });
 *   await keep.send({ to, amount: "0.01" });                  // ETH (or the chain's coin)
 *   await keep.send({ to, amount: "25", token: USDC });       // an ERC-20
 */
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { homedir, hostname } from "node:os";
import { basename, join } from "node:path";
import {
  createPublicClient, createWalletClient, decodeFunctionData, encodeAbiParameters, encodeFunctionData, erc20Abi, formatUnits, getAddress, http, isAddress,
  keccak256, padHex, parseEventLogs, parseUnits, stringToHex, toBytes, toHex, zeroAddress,
} from "viem";
import { mnemonicToAccount, privateKeyToAccount } from "viem/accounts";
import { arbitrumSepolia, baseSepolia, berachainBepolia, bscTestnet, base, bsc, inkSepolia, mainnet, sepolia } from "viem/chains";
import { defineChain } from "viem";
import { factoryAbi, keepAbi } from "./abi.js";
import { keyHash, mnemonicValid, newPhrase, normalize, phraseValid, seedOf, sign, verifyKeyHash } from "./wots.js";
import { controllerAbi as gigaControllerAbi, creatorPoolsOf, GIGA, gigaRoute } from "./giga.js";
import { RELAY_SWAPS, relayBridge, relaySwap, tokenList } from "./relay.js";
import { PLANS, plansAbi, readPlan, swapFeeOf } from "./plans.js";
import { VaultFiles } from "./files.js";
import { mixnetFetch, netFetch, usePrivateNetwork } from "./mixnet.js";
export { guardBypass, leaksSeen, mixnetFetch, netFetch, route, routed, startMixnet, stopMixnet, usePrivateNetwork } from "./mixnet.js";

// a viem transport: through the Nym mixnet with the private network on (seconds per request, so a longer timeout)
const transportOf = (url, priv) => (priv ? http(url, { fetchFn: mixnetFetch, timeout: 90_000, retryCount: 1 }) : http(url));
const clientOpts = (priv) => (priv ? { pollingInterval: 4_000 } : {});
export { VaultFiles, acceptAsHeir } from "./files.js";
export { tokenList } from "./relay.js";
export { PLANS, TIER_NAMES } from "./plans.js";

export { mnemonicValid, newPhrase, phraseValid } from "./wots.js";

/** The vault phrase is also its owner wallet's recovery phrase: one secret holds both keys. */
export class SamePhrase extends Error {
  constructor() {
    super("the vault phrase is also the owner wallet's recovery phrase: one secret would hold both keys. Use a separate " +
      "phrase for the vault (newPhrase()), or pass allowSamePhrase: true to sign once more and change it");
    this.name = "SamePhrase";
  }
}

/** The owner wallet at m/44'/60'/0'/0/<index> of a recovery phrase (12-24 words), as MetaMask & co derive it. */
export function ownerFromMnemonic(words, index = 0) {
  if (!mnemonicValid(words)) throw new Error("ownerMnemonic isn't a valid BIP-39 recovery phrase (12-24 words)");
  if (!Number.isInteger(index) || index < 0) throw new Error("ownerIndex is a whole number, 0 for a wallet's first account");
  return mnemonicToAccount(normalize(words), { addressIndex: index });
}

/** True when `phrase`, used as a wallet's recovery phrase, gives `owner` among its first 5 accounts. */
export function phraseIsWalletSeed(phrase, owner) {
  if (!mnemonicValid(phrase)) return false;
  for (let i = 0; i < 5; i++) if (mnemonicToAccount(normalize(phrase), { addressIndex: i }).address.toLowerCase() === owner.toLowerCase()) return true;
  return false;
}

/** The owner account from ownerKey (0x…) or ownerMnemonic (+ ownerIndex); null when neither is given. */
function ownerOf(o) {
  if (o.ownerKey && o.ownerMnemonic) throw new Error("pass ownerKey or ownerMnemonic, not both");
  if (o.ownerKey) return privateKeyToAccount(o.ownerKey);
  if (o.ownerMnemonic) return ownerFromMnemonic(o.ownerMnemonic, Number(o.ownerIndex ?? 0));
  return null;
}

/** The WintrVault version 1 factory (new vaults), the same address on every network it's on. */
export const FACTORY_V1 = "0xF79dA570e948e4323DbAE83edE29CB06a936e327";
/** Where Wintr's fees go when its token list can't be read. */
const WINTR_FEE_WALLET = "0x625862521777E19Ad54Ce6C7ABeD9Ca54D6589ea";
/** The testnet factory of the Keep versions 3-12: its vaults keep working (open them by address); new ones come from FACTORY_V1. */
export const TESTNET_FACTORY = "0x04C69631C81544AB3DDe3da9582550782C4f74Bb";

/** Networks WintrVault is deployed on, with the factory (same address on every chain where it's deployed). */
export const NETWORKS = {
  "base-sepolia": { chain: baseSepolia, factory: FACTORY_V1, rpc: "https://base-sepolia-rpc.publicnode.com" },
  sepolia: { chain: sepolia, factory: FACTORY_V1, rpc: "https://ethereum-sepolia-rpc.publicnode.com" },
  "arbitrum-sepolia": { chain: arbitrumSepolia, factory: FACTORY_V1, rpc: "https://arbitrum-sepolia-rpc.publicnode.com" },
  "bsc-testnet": { chain: bscTestnet, factory: FACTORY_V1, rpc: "https://bsc-testnet.publicnode.com" },
  "robinhood-testnet": { chain: defineChain({ id: 46630, name: "Robinhood Chain Testnet", nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: ["https://rpc.testnet.chain.robinhood.com"] } }, testnet: true }),
    factory: FACTORY_V1, rpc: "https://rpc.testnet.chain.robinhood.com" },
  "ink-sepolia": { chain: inkSepolia, factory: FACTORY_V1, rpc: "https://rpc-gel-sepolia.inkonchain.com" },
  "berachain-bepolia": { chain: berachainBepolia, factory: FACTORY_V1, rpc: "https://bepolia.rpc.berachain.com" },
  base: { chain: base, factory: null, rpc: "https://mainnet.base.org" },
  bsc: { chain: bsc, factory: null, rpc: "https://bsc-rpc.publicnode.com" },
  ethereum: { chain: mainnet, factory: null, rpc: "https://ethereum-rpc.publicnode.com" },
};

/** A vault's version: `version` as it is called (WintrVault 1, 2…; or the testnet Keep number), `testnet` (a Keep vault
 *  from the testnet factory) and `level`, the feature level in the testnet numbering that the SDK's checks use:
 *  12 for WintrVault 1's first builds, 14 since the second review's fixes (startRecovery takes the key index too). Testnet vaults answer keepVersion(), WintrVault ones vaultVersion(). */
const FIRST_V1_BUILDS = ["0x9fe8d525d67b30b47474e0c5d572972424e8b7a1", "0x634f933ec3a8d31466e172b10a231c0ceeb1cd22", "0xf71aa96a65196fa30585cd11534038dfc44d3101"];
export async function versionOf(pc, vault) {
  const old = await pc.readContract({ address: vault, abi: keepAbi, functionName: "keepVersion" }).catch(() => null);
  if (old !== null) return { version: old, testnet: true, level: old };
  const v = await pc.readContract({ address: vault, abi: keepAbi, functionName: "vaultVersion" });
  const impl = await pc.readContract({ address: vault, abi: keepAbi, functionName: "implementation" });
  return { version: v, testnet: false, level: FIRST_V1_BUILDS.includes(impl.toLowerCase()) ? 12n : v + 13n };
}

/** A NETWORKS name, or your own { chain (a viem chain), factory, rpc }. */
function netOf(chain = "base-sepolia") {
  if (chain && typeof chain === "object") return chain;
  const net = NETWORKS[chain];
  if (!net) throw new Error(`unknown chain ${chain}; one of ${Object.keys(NETWORKS).join(", ")}, or { chain, factory, rpc }`);
  return net;
}

export const ACTION = { CANCEL_OP: 1, FREEZE: 2, PING: 3, CANCEL_HANDOVER: 4, UNFREEZE: 5,
  // vault version 10: the guardian's approvals for changes of control, its veto on a recovery, and the panic exit
  APPROVE_RECOVERY: 6, APPROVE_HANDOVER: 7, APPROVE_GUARDIAN: 8, APPROVE_UPGRADE: 9, APPROVE_CLAIM: 10, VETO_RECOVERY: 11, EXIT: 12,
  // the fixed version 1 core: with a guardian, a new safe address needs its approval (arg = the address)
  APPROVE_SAFE: 13 };
const SUBMIT = keccak256(toBytes("Keep.submit"));
const GUARD = keccak256(toBytes("Keep.guard"));
const CALLS = [{ type: "tuple[]", components: [{ name: "to", type: "address" }, { name: "value", type: "uint256" }, { name: "data", type: "bytes" }] }];
const DAY = 86400n;

export const submitDigest = (chainId, vault, index, key, calls, deadline, nextKey) => keccak256(encodeAbiParameters(
  [{ type: "bytes32" }, { type: "uint256" }, { type: "address" }, { type: "uint64" }, { type: "bytes32" }, { type: "bytes32" }, { type: "uint64" }, { type: "bytes32" }],
  [SUBMIT, BigInt(chainId), vault, BigInt(index), key, keccak256(encodeAbiParameters(CALLS, [calls])), BigInt(deadline), nextKey]));

export const guardDigest = (chainId, vault, index, key, action, arg, deadline, nextKey) => keccak256(encodeAbiParameters(
  [{ type: "bytes32" }, { type: "uint256" }, { type: "address" }, { type: "uint64" }, { type: "bytes32" }, { type: "uint8" }, { type: "bytes32" }, { type: "uint64" }, { type: "bytes32" }],
  [GUARD, BigInt(chainId), vault, BigInt(index), key, action, arg, BigInt(deadline), nextKey]));

export const opId = (calls, epoch, index) =>
  keccak256(encodeAbiParameters([...CALLS, { type: "uint64" }, { type: "uint64" }], [calls, BigInt(epoch), BigInt(index)]));

/** Calls the vault makes to itself (the only way its own settings and sends happen). */
export const calls = {
  sendNative: (v, to, amount) => self(v, "sendEth", [to, amount]),
  sendToken: (v, token, to, amount) => self(v, "sendToken", [token, to, amount]),
  sendNft: (v, token, to, id) => self(v, "sendNft", [token, to, id]),
  setDelay: (v, seconds) => self(v, "setDelay", [seconds]),
  setSafeAddress: (v, safe) => self(v, "setSafeAddress", [safe]),
  setDailyLimit: (v, token, amount) => self(v, "setDailyLimit", [token, amount]),
  setDailyUsd: (v, usd6) => self(v, "setDailyUsd", [usd6]),
  setUsdRate: (v, token, rate) => self(v, "setUsdRate", [token, rate]),
  setOneTime: (v, token, amount, until) => self(v, "setOneTime", [token, amount, until]),
  setTrusted: (v, app, on) => self(v, "setTrusted", [app, on]),
  setGuardian: (v, guardian) => self(v, "setGuardian", [guardian]),
  lockToken: (v, token, amount, until) => self(v, "lockToken", [token, amount, until]),
  swap: (v, tokenIn, amountIn, tokenOut, minOut, target, data) => self(v, "swap", [tokenIn, amountIn, tokenOut, minOut, target, data]),
  signMessage: (v, text, validFor) => self(v, "signMessage", [stringToHex(text), validFor]),
  unfreeze: (v) => self(v, "unfreeze", []),
};
function self(vault, functionName, args) {
  return { to: vault, value: 0n, data: encodeFunctionData({ abi: keepAbi, functionName, args }) };
}

const json = (v) => JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? { $b: x.toString() } : x));
const unjson = (s) => JSON.parse(s, (_k, x) => (x && typeof x === "object" && typeof x.$b === "string" ? BigInt(x.$b) : x));
const sameWhat = (a, b) => json(a) === json(b);
const headroom = (est) => (est * 3n) / 2n + 100_000n;

export class AlreadySigned extends Error {
  constructor(record) {
    super("This vault's current one-time key already signed something else that hasn't gone through. Send it again (keep.resend()) or skip it (keep.skip()).");
    this.record = record;
  }
}

/** This machine (this stateDir) never signed for the vault: another device or process may hold an unsent signature. */
/** This stateDir handed signing to another place (moveOut); it signs again only after moveIn. */
export class MovedAway extends Error {
  constructor(dir) { super(`Signing for this vault moved away from ${dir} (moveOut). Bring it back with Keep.moveIn() before signing here.`); this.name = "MovedAway"; }
}

// ---- moving signing between the SDK and wintrvault.com (the site's "Move to another device" link, both ways) ----
// A move bundle is { v: 2, chainId, vault, owner, blob, highs }: blob = the phrase encrypted with a passcode the same way
// the site does it (PBKDF2-SHA256, 600,000 rounds -> AES-GCM-256, "1.<salt>.<iv>.<ciphertext>" in base64url), highs =
// the highest key index used per network, so the side taking over never signs at or below it. It travels as
// https://www.wintrvault.com/#move=<base64url JSON>; the #fragment never reaches a server, the passcode is never in it.
const b64u = (u) => Buffer.from(u).toString("base64url");
const unb64u = (s) => new Uint8Array(Buffer.from(s, "base64url"));
const PASS_ROUNDS = 600_000;
async function passKey(passcode, salt) {
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(passcode.normalize("NFKC")), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt, iterations: PASS_ROUNDS }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}
async function lockPhraseWith(phrase, passcode) {
  const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await passKey(passcode, salt), new TextEncoder().encode(normalize(phrase))));
  return `1.${b64u(salt)}.${b64u(iv)}.${b64u(ct)}`;
}
async function unlockPhraseWith(blob, passcode) {
  const [v, salt, iv, ct] = String(blob).split(".");
  if (v !== "1" || !salt || !iv || !ct) throw new Error("not a Wintr move code");
  try {
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64u(iv) }, await passKey(passcode, unb64u(salt)), unb64u(ct));
    return new TextDecoder().decode(pt);
  } catch { throw new Error("wrong passcode, or the move code is damaged"); }
}
/** The bundle in a move link (https://…/#move=…) or the bundle object itself. */
export function readMoveLink(link) {
  if (link && typeof link === "object") return link;
  const m = String(link).match(/#move=([A-Za-z0-9_-]+)/);
  if (!m) throw new Error("not a Wintr move link");
  const b = JSON.parse(Buffer.from(m[1], "base64url").toString("utf8"));
  if (!(b.v === 1 || b.v === 2) || !b.blob || !b.vault || !b.owner) throw new Error("not a Wintr move link");
  return b;
}

export class NoRecordHere extends Error {
  constructor(dir) {
    super(`No signing record for this vault in ${dir}. If you used the phrase anywhere else (the website, another machine or `
      + "stateDir), send or skip any waiting signature there first, then pass newDevice: true to Keep.open (once), or "
      + "importRecord() the other device's exportRecord().");
  }
}

/** The node shows a key this record already moved past, and the record has no entry for it. */
export class BehindChain extends Error {
  constructor(index) {
    super(`Key #${index} was already used (by this record or the one imported) and isn't recorded here. Nothing was signed. `
      + "If the node is just behind, try again in a minute; if another device holds a waiting signature, send or skip it there.");
  }
}

/** The record in stateDir is behind this machine's mark of the highest key signed for the vault: it was restored from an
 * older copy (a backup, another folder). Signing from it could use a one-time key a second time, so nothing is signed. */
export class RecordRolledBack extends Error {
  constructor(record, mark, markFile) {
    super(`This vault's signing record is older than this machine's mark (key #${mark} was already signed here; the record only knows up to #${record}). `
      + "It looks restored from an older copy, and signing from it could reuse a one-time key. Nothing was signed. Use the newest record "
      + `(or import it with importRecord()); if you are sure no signature from the missing keys exists anywhere, delete ${markFile}.`);
    this.recordHigh = record; this.markHigh = mark; this.markFile = markFile;
  }
}

const KEEP_ENTRIES = 64;
/** Where this machine keeps its marks (outside stateDir, so restoring stateDir alone can't roll them back); false: none. */
const markDirOf = (o) => (o?.markDir === false ? null : o?.markDir ?? join(homedir(), ".wintr", "marks"));
const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
/** Windows: a file another process just deleted stays "delete pending" while anyone still has it open (a reader of the
 * lock, an antivirus or indexer scan), and creating or deleting it meanwhile fails with EPERM / EACCES / EBUSY instead of
 * EEXIST. That is the same lock being busy for a moment, not a real error: retry it like EEXIST. Retrying an O_EXCL create
 * never lets two processes in; only a create that succeeds takes the lock. */
const BUSY = process.platform === "win32" ? new Set(["EPERM", "EACCES", "EBUSY"]) : new Set();
const busy = (e) => e?.code === "EEXIST" || BUSY.has(e?.code);
/** Tokens of locks this module took and couldn't delete on release (Windows kept refusing): still ours, so the next
 * acquisition here removes them instead of waiting for this process to exit. Per module instance, so per thread. */
const leftBehind = new Set();
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };
const readLock = (f) => { try { return unjson(readFileSync(f, "utf8")); } catch { return null; } };   // gone, being written, or damaged
/** A lock is abandoned only when it names a process on this machine that has exited. */
const abandoned = (h) => !!(h?.pid && h.host === hostname() && !alive(h.pid));
const sameLock = (a, b) => !!a && !!b && a.pid === b.pid && a.at === b.at && a.token === b.token && a.host === b.host;
/** Deletes a lock or guard file that holds `token` (ours). On Windows reading or deleting it can be refused for a moment
 * while another process has it open: retry for up to 2 s. If it still can't go, it goes into leftBehind and the next
 * acquisition in this module removes it; failing that it names this process and is freed as abandoned once it exits. */
function removeOwn(file, token) {
  const until = Date.now() + 2_000;
  for (;;) {
    const now = readLock(file);
    if (now && now.token !== token) { leftBehind.delete(token); return; }   // not ours (any more)
    if (!now) {
      if (!existsSync(file)) { leftBehind.delete(token); return; }
    } else {
      try { unlinkSync(file); leftBehind.delete(token); return; } catch (e) {
        if (e.code === "ENOENT") { leftBehind.delete(token); return; }
        if (!BUSY.has(e.code)) { leftBehind.add(token); return; }      // never hide the signing it wrapped
      }
    }
    if (Date.now() > until) { leftBehind.add(token); return; }   // exists but unreadable or undeletable right now
    sleepSync(5 + Math.floor(Math.random() * 20));
  }
}

/** Removes `lock` if it is still the abandoned one `seen`, holding the recovery guard; true when the caller should retry. */
function recoverLock(lock, seen) {
  const guard = lock + ".recover";
  const token = randomBytes(16).toString("hex");
  let fd;
  try { fd = openSync(guard, "wx"); } catch (e) {
    if (!busy(e)) throw e;
    const g = readLock(guard);                                             // someone else is recovering, unless it's our own
    if (g?.token && leftBehind.has(g.token)) { removeOwn(guard, g.token); return true; }   // guard that didn't go away before
    return false;
  }
  try {
    try { writeSync(fd, json({ pid: process.pid, host: hostname(), at: Date.now(), token })); } finally { closeSync(fd); }
    const now = readLock(lock);
    if (!existsSync(lock)) return true;                                    // already gone: try to take it
    if (sameLock(now, seen) && abandoned(now)) {
      try { unlinkSync(lock); } catch (e) { if (!BUSY.has(e.code) && e.code !== "ENOENT") throw e; }   // busy: the caller retries
    }
    return true;
  } finally { removeOwn(guard, token); }
}

/** Another process holds the signing lock (or a lock this machine can't prove is abandoned). */
export class LockHeld extends Error {
  constructor(lock, holder) {
    super(`another process is signing for this vault (${lock}${holder?.pid ? `, pid ${holder.pid} on ${holder.host ?? "an unknown machine"}` : ""}). `
      + "If you are sure nothing is signing for it any more (that process crashed or that machine is gone), delete the lock file "
      + "(and a leftover .lock.recover file next to it, if there is one).");
    this.lock = lock;
    this.holder = holder;
  }
}

/** The contract refused a test call, as opposed to a node that didn't answer. */
function reverted(e) {
  for (let x = e, n = 0; x && n < 8; x = x.cause, n++) {
    if (x.name === "ExecutionRevertedError" || x.name === "InsufficientFundsError" || /revert|insufficient funds/i.test(x.details ?? "")) return true;
    const d = x.data?.data ?? x.data;
    if (typeof d === "string" && d.length > 2) return true;
  }
  return false;
}

/** importRecord() found a key index that the two records used for different signatures: nothing was merged. */
export class RecordConflict extends Error {
  constructor(indexes) {
    super(`the imported record conflicts with this one at key ${indexes.join(", ")}: the same one-time key signed different things. `
      + "Nothing was imported. Sort out which signature went on chain before going on (a key that signed twice is weakened).");
    this.indexes = indexes;
  }
}

export class Keep {
  /**
   * @param {object} o
   * @param {string} [o.chain] a NETWORKS key (default base-sepolia)
   * @param {string} o.vault the vault address (Keep.create makes one)
   * @param {string} [o.ownerKey] the owner wallet's private key (0x…)
   * @param {string} [o.ownerMnemonic] or the owner wallet's recovery phrase (12-24 words, as MetaMask & co make them)
   * @param {number} [o.ownerIndex] with ownerMnemonic: the account number (m/44'/60'/0'/0/n), default 0
   * @param {boolean} [o.allowSamePhrase] sign even though the vault phrase is the owner wallet's recovery phrase (to change it)
   * @param {string} [o.phrase] the 24 words (needed to sign; not needed to read)
   * @param {string} [o.stateDir] where the signing record lives (default ".keep"); keep it on durable storage
   * @param {string} [o.rpc] an RPC URL instead of the public one
   * @param {boolean} [o.privateNetwork] send this process's requests through the Nym mixnet (needs @nymproject/mix-fetch;
   *   see mixnet.js). Seconds per request.
   * @param {boolean} [o.newDevice] this stateDir has no record yet and you checked that no other device or process holds an
   *   unsent signature for the vault (see SECURITY.md); needed once, for the first signature from a new stateDir
   */
  static async open(o) {
    const net = netOf(o.chain);
    const k = new Keep();
    if (!isAddress(o.vault ?? "")) throw new Error("the vault address isn't valid");   // it also names the record's file
    k.net = net;
    k.chainId = net.chain.id;
    k.vault = o.vault;
    const priv = !!o.privateNetwork;
    if (priv) await usePrivateNetwork();
    k.privateNetwork = priv;
    k.pc = createPublicClient({ chain: net.chain, transport: transportOf(o.rpc ?? net.rpc, priv), ...clientOpts(priv) });
    const owner = ownerOf(o);
    if (owner) {
      k.account = owner;
      k.wc = createWalletClient({ chain: net.chain, transport: transportOf(o.rpc ?? net.rpc, priv), account: k.account });
    }
    if (o.phrase) {
      if (!phraseValid(o.phrase)) throw new Error("the phrase isn't 24 valid BIP-39 words");
      if (k.account && !o.allowSamePhrase && phraseIsWalletSeed(o.phrase, k.account.address)) throw new SamePhrase();
      k.seed = seedOf(o.phrase);
      k.phrase = normalize(o.phrase);
    }
    k.stateDir = o.stateDir ?? ".keep";
    k.markDir = markDirOf(o);
    k.newDevice = !!o.newDevice;
    k.giga = o.giga ?? GIGA[k.chainId] ?? null;                 // GIGA DEX here (o.giga: its addresses, e.g. on a fork)
    k.sender = o.sender ?? null;                                 // async ({ pc, wc, tx }) => receipt: send transactions your own way
    k.deadlineSeconds = BigInt(o.deadlineSeconds ?? 3600);
    k.api = o.api ?? "https://www.wintrvault.com";               // Wintr's API, for the token list
    return k;
  }

  /**
   * Make a new vault owned by `ownerKey`'s wallet, with `phrase` as its second key. Pays the setup fee in the chain's coin.
   * @returns {Promise<{ vault: string, tx: string }>}
   */
  static async create({ chain = "base-sepolia", ownerKey, ownerMnemonic, ownerIndex, phrase, delaySeconds = 2 * 86400, rpc, stateDir = ".keep", markDir, sender, privateNetwork = false }) {
    const net = netOf(chain);
    if (!net.factory) throw new Error("WintrVault isn't deployed on that network yet");
    if (!phraseValid(phrase)) throw new Error("the phrase isn't 24 valid BIP-39 words");
    if (privateNetwork) await usePrivateNetwork();
    const pc = createPublicClient({ chain: net.chain, transport: transportOf(rpc ?? net.rpc, privateNetwork), ...clientOpts(privateNetwork) });
    const account = ownerOf({ ownerKey, ownerMnemonic, ownerIndex });
    if (!account) throw new Error("pass ownerKey or ownerMnemonic");
    if (phraseIsWalletSeed(phrase, account.address)) throw new SamePhrase();     // never make a vault whose two keys are one
    const wc = createWalletClient({ chain: net.chain, transport: transportOf(rpc ?? net.rpc, privateNetwork), account });
    const n = await pc.readContract({ address: net.factory, abi: factoryAbi, functionName: "nextIndex", args: [account.address] });
    const vault = await pc.readContract({ address: net.factory, abi: factoryAbi, functionName: "predict", args: [account.address, n] });
    const prices = await pc.readContract({ address: net.factory, abi: factoryAbi, functionName: "prices" });
    const key0 = keyHash(seedOf(phrase), net.chain.id, vault, 0n);
    const args = [key0, BigInt(delaySeconds), zeroAddress, false];
    const r = sender
      ? await sender({ pc, wc, tx: { to: net.factory, value: prices[1], data: encodeFunctionData({ abi: factoryAbi, functionName: "create", args }) } })
      : await pc.waitForTransactionReceipt({ hash: await wc.writeContract({ address: net.factory, abi: factoryAbi, functionName: "create", args, value: prices[1] }) });
    const tx = r.transactionHash;
    if (r.status !== "success") throw new Error("create failed");
    // the factory makes the wallet's NEXT vault: if another create landed first, this one's first key belongs to `vault`,
    // not to the vault it made. Check the address it really made before recording anything.
    const made = parseEventLogs({ abi: factoryAbi, logs: r.logs }).find((e) => e.eventName === "VaultCreated" || e.eventName === "KeepCreated");
    const at = made?.args?.vault ?? made?.args?.keep;
    if (!at || at.toLowerCase() !== vault.toLowerCase())
      throw new Error(`create made ${at ?? "an unknown address"}, not ${vault} (another vault was made from this wallet at the same time): its phrase can't sign there. Don't use it; recover it with startRecovery from the owner wallet, or ignore it.`);
    const k = new Keep(); k.chainId = net.chain.id; k.vault = vault; k.stateDir = stateDir; k.markDir = markDirOf({ markDir });
    k.#withLock(() => k.#saveHistory(k.#history() ?? { v: 2, high: "-1", entries: [] }));   // this stateDir signs for it
    return { vault, tx };
  }

  /** The vault's state: owner, current key index, delay, frozen until, everyday limits asked for, balances. */
  async state({ tokens = [] } = {}) {
    const r = (f, args = []) => this.pc.readContract({ address: this.vault, abi: keepAbi, functionName: f, args });
    const [owner, key, index, epoch, delay, frozenUntil, block, balance] = await Promise.all([
      r("owner"), r("key"), r("index"), r("epoch"), r("delay"), r("frozenUntil"), this.pc.getBlock(), this.pc.getBalance({ address: this.vault })]);
    const out = { vault: this.vault, chainId: this.chainId, owner, key, index, epoch, delay, frozenUntil, now: block.timestamp,
      frozen: frozenUntil > block.timestamp, balance, limits: {}, tokens: {} };
    const v = await versionOf(this.pc, this.vault);
    out.version = v.version;          // WintrVault's number (1, 2…), or the testnet Keep number for an older vault
    out.frozen = await r("isFrozen").catch(() => out.frozen);  // also during a guardian-approved recovery, which has no end time of its own
    out.testnetVersion = v.testnet;   // true for a vault from the testnet factory (Keep versions 3-12)
    out.safeAddress = v.level >= 8n ? await r("safeAddress") : zeroAddress;
    out.limits.native = await r("dailyLimit", [zeroAddress]);
    for (const t of tokens) {
      out.tokens[t] = await this.pc.readContract({ address: t, abi: erc20Abi, functionName: "balanceOf", args: [this.vault] });
      out.limits[t] = await r("dailyLimit", [t]);
    }
    return out;
  }

  // ---- the one-signature-per-key record, on disk ----
  //
  // One file per vault and network: { v: 2, high, entries } with the last 64 keys signed here (not only the latest), so a
  // reorg or a lagging node showing an older index gets the same signature back, never a new one. Writes go to a temp
  // file that is fsynced, then renamed over the record (and the folder fsynced where the OS allows). A lock file held
  // with O_EXCL keeps two processes on this machine from signing for the vault at the same time.
  recordPath() { return join(this.stateDir, `${this.chainId}-${this.vault.toLowerCase()}.json`); }

  #history() {
    if (!existsSync(this.recordPath())) return null;
    const x = unjson(readFileSync(this.recordPath(), "utf8"));
    if (x?.v === 2) return x;
    return { v: 2, high: String(x.index), entries: [x] };          // the format before 12-13: just the latest record
  }

  #saveHistory(h) {
    mkdirSync(this.stateDir, { recursive: true });
    const tmp = this.recordPath() + ".tmp";
    const fd = openSync(tmp, "w");
    try { writeSync(fd, json(h)); fsyncSync(fd); } finally { closeSync(fd); }
    renameSync(tmp, this.recordPath());                          // atomic: never a half-written record
    try { const d = openSync(this.stateDir, "r"); try { fsyncSync(d); } finally { closeSync(d); } } catch { /* Windows */ }
  }

  // The mark: { high } = the highest key this machine signed for the vault, kept outside stateDir (markDir, default
  // ~/.wintr/marks) and written before each signature, like the record. A record behind its mark was restored from an
  // older copy (RecordRolledBack): restoring stateDir alone can't make a key sign twice. Restoring both together still can,
  // which is why a record moves between places with exportRecord()/importRecord(), never from a backup.
  markPath() { return this.markDir ? join(this.markDir, `${this.chainId}-${this.vault.toLowerCase()}.json`) : null; }

  #mark() {
    const f = this.markPath();
    if (!f || !existsSync(f)) return null;
    const m = unjson(readFileSync(f, "utf8"));                     // unreadable: throws (fail closed)
    return BigInt(m.high);
  }

  #saveMark(high) {
    const f = this.markPath();
    if (!f) return;
    const cur = this.#mark();
    if (cur !== null && cur >= BigInt(high)) return;               // only ever moves up
    mkdirSync(this.markDir, { recursive: true });
    const tmp = f + ".tmp";
    const fd = openSync(tmp, "w");
    try { writeSync(fd, json({ high: String(high), vault: this.vault, chainId: this.chainId, at: Date.now() })); fsyncSync(fd); } finally { closeSync(fd); }
    renameSync(tmp, f);
    try { const d = openSync(this.markDir, "r"); try { fsyncSync(d); } finally { closeSync(d); } } catch { /* Windows */ }
  }

  // The lock: `<record>.lock`, created with O_EXCL and naming its process, machine and a random token.
  //  - Only the process whose token is in the lock removes it (release never deletes someone else's lock).
  //  - Fail closed: a lock is taken over only when it names a process on this machine that has exited; age never frees it,
  //    and a lock from another machine or one that can't be read waits for a person (LockHeld).
  //  - Taking over an abandoned lock happens under a second O_EXCL file, `<record>.lock.recover`, and only if the lock is
  //    still the very one judged abandoned (same token, pid and time). While a lock file exists nobody can create a new
  //    one, and only a recovery (which needs the guard) removes a lock that isn't its own, so two recoveries can't
  //    remove a lock that a third process has just taken.
  #withLock(fn) {
    mkdirSync(this.stateDir, { recursive: true });
    return this.#locked(this.recordPath() + ".lock", fn);
  }

  /** The mark's own lock, always taken inside the record's: two stateDirs on this machine share one mark, so checking it and
   * moving it up must be one step for both. */
  #withMark(fn) {
    if (!this.markPath()) return fn();
    mkdirSync(this.markDir, { recursive: true });
    return this.#locked(this.markPath() + ".lock", fn);
  }

  #locked(lock, fn) {
    const token = randomBytes(16).toString("hex");
    const until = Date.now() + 15_000;
    for (;;) {
      let fd;
      try { fd = openSync(lock, "wx"); } catch (e) {
        if (!busy(e)) throw e;
        if (e.code !== "EEXIST") {                                       // Windows, a lock being deleted: retry shortly
          if (Date.now() > until) throw e;                                 // (still refused after 15 s: a real permission problem)
          sleepSync(5 + Math.floor(Math.random() * 20));
          continue;
        }
        const holder = readLock(lock);
        if (holder?.token && leftBehind.has(holder.token)) { removeOwn(lock, holder.token); continue; }   // our own, from before
        if (abandoned(holder) && recoverLock(lock, holder)) continue;
        if (Date.now() > until) throw new LockHeld(lock, holder);
        sleepSync(10 + Math.floor(Math.random() * 40));                  // jittered, so a waiter isn't starved by busy rivals
        continue;
      }
      try { writeSync(fd, json({ pid: process.pid, host: hostname(), at: Date.now(), token })); fsyncSync(fd); } finally { closeSync(fd); }
      break;
    }
    try { return fn(); } finally { removeOwn(lock, token); }
  }

  /** The latest record this stateDir signed for the vault (highest key index), or null. */
  readRecord() {
    const h = this.#history();
    return h?.entries.length ? h.entries[h.entries.length - 1] : null;
  }

  /** Upsert one key's record into the history. */
  writeRecord(r) {
    const h = this.#history() ?? { v: 2, high: "-1", entries: [] };
    const entries = h.entries.filter((e) => BigInt(e.index) !== BigInt(r.index)).concat(r)
      .sort((a, b) => (BigInt(a.index) < BigInt(b.index) ? -1 : 1)).slice(-KEEP_ENTRIES);
    const high = BigInt(h.high) > BigInt(r.index) ? h.high : String(r.index);
    this.#saveHistory({ v: 2, high, entries });
  }

  /** The record, to carry to another machine with importRecord() (or copy the stateDir file). Send or skip a waiting
   * signature first, and stop signing here afterwards. */
  exportRecord() { return this.#withLock(() => this.#history()); }

  /** Take another machine's exportRecord(): its entries and highest key are merged in; this stateDir then signs for the vault.
   *  Refuses (RecordConflict, nothing merged) if both records used one key for different signatures. */
  importRecord(other) {
    if (other?.v !== 2) throw new Error("not a record from exportRecord()");
    return this.#withLock(() => {
      const h = this.#history() ?? { v: 2, high: "-1", entries: [] };
      const byIndex = new Map(h.entries.map((e) => [String(e.index), e]));
      const conflicts = [];
      for (const e of other.entries) {
        const mine = byIndex.get(String(e.index));
        if (!mine) { byIndex.set(String(e.index), e); continue; }
        // the same key and digest is the same signature (keep whichever has it); anything else is a conflict
        if (mine.key !== e.key || mine.digest !== e.digest) { conflicts.push(String(e.index)); continue; }
        if (!mine.sig && e.sig) byIndex.set(String(e.index), e);
      }
      if (conflicts.length) throw new RecordConflict(conflicts);
      const entries = [...byIndex.values()].sort((a, b) => (BigInt(a.index) < BigInt(b.index) ? -1 : 1)).slice(-KEEP_ENTRIES);
      const high = BigInt(h.high) > BigInt(other.high) ? h.high : String(other.high);
      this.#saveHistory({ v: 2, high, entries });
      if (BigInt(high) >= 0n) this.#withMark(() => this.#saveMark(high));
    });
  }

  /** The other networks this stateDir holds a record of this vault for: [chainId, Keep] (records only, not connected). */
  #siblings() {
    const tail = basename(this.recordPath()).slice(String(this.chainId).length);
    return (existsSync(this.stateDir) ? readdirSync(this.stateDir) : []).filter((f) => f.endsWith(tail) && /^\d+$/.test(f.slice(0, -tail.length)))
      .map((f) => Number(f.slice(0, -tail.length))).filter((id) => id !== this.chainId).map((id) => [id, this.#on(id)]);
  }
  #on(chainId) {
    const k = new Keep(); k.chainId = chainId; k.vault = this.vault; k.stateDir = this.stateDir; k.markDir = this.markDir;
    return k;
  }

  movedPath() { return join(this.stateDir, `${this.chainId}-${this.vault.toLowerCase()}.moved`); }

  /**
   * Hand signing for this vault to wintrvault.com (or another SDK): returns a move link that the site's "Move to another
   * device" import accepts (it asks for `passcode`). Refused while a signed action hasn't gone through: resend() or skip()
   * it first. Afterwards this stateDir refuses to sign (MovedAway) until Keep.moveIn brings signing back.
   */
  async moveOut({ passcode, site = "https://www.wintrvault.com" }) {
    if (!this.phrase) throw new Error("the phrase is needed to move");
    if (!passcode || String(passcode).length < 12) throw new Error("pick a passcode of 12+ characters (the other side types it)");
    if (!this.account) throw new Error("open the vault with its owner key to move it");
    const onChain = await this.pc.readContract({ address: this.vault, abi: keepAbi, functionName: "index" });
    // the same vault on other networks moves along: nothing signed there may be waiting either
    const others = [];
    for (const [id, k] of this.#siblings()) {
      const high = BigInt(k.#history()?.high ?? -1n);
      const net = Object.values(NETWORKS).find((n) => n.chain.id === id);
      if (high >= 0n) {
        if (!net) throw new Error(`this stateDir also signed for the vault on network ${id}, which this SDK can't check`);
        const at = await createPublicClient({ chain: net.chain, transport: transportOf(net.rpc, this.privateNetwork) }).readContract({ address: this.vault, abi: keepAbi, functionName: "index" })
          .catch(() => { throw new Error(`couldn't check for an unsent signature on ${net.chain.name}; try again`); });
        if (high >= at) throw new Error(`a signed action hasn't gone through yet on ${net.chain.name}: resend() or skip() it before moving`);
      }
      others.push([id, k, high]);
    }
    const blob = await lockPhraseWith(this.phrase, passcode);
    return this.#withLock(() => {
      const h = this.#history();
      const high = h ? BigInt(h.high) : -1n;
      if (high >= onChain) throw new Error("a signed action hasn't gone through yet: resend() or skip() it before moving");
      const bundle = { v: 2, chainId: this.chainId, vault: getAddress(this.vault), owner: this.account.address, blob,
        highs: Object.fromEntries([[this.chainId, high], ...others.map(([id, , h]) => [id, h])].filter(([, h]) => h >= 0n).map(([id, h]) => [id, String(h)])) };
      for (const k of [this, ...others.map(([, k]) => k)]) writeFileSync(k.movedPath(), json({ at: Date.now(), to: site }));
      return `${site.replace(/\/$/, "")}/#move=${Buffer.from(JSON.stringify(bundle)).toString("base64url")}`;
    });
  }

  /**
   * Take signing for a vault from wintrvault.com's "Move to another device" link (or an SDK moveOut link): decrypts the
   * phrase with `passcode`, never signs at or below the highest key the other side used on any network, and clears a
   * MovedAway here.
   * The other side stops signing when it makes the link. Pass the owner key (ownerKey or ownerMnemonic) as for Keep.open.
   */
  static async moveIn({ link, passcode, ...o }) {
    const b = readMoveLink(link);
    if (!isAddress(b.vault) || !isAddress(b.owner)) throw new Error("not a Wintr move link");   // it names files here
    const highs = Object.entries(b.highs ?? {});
    if (highs.some(([id, h]) => !/^\d{1,15}$/.test(id) || !/^\d{1,20}$/.test(String(h)))) throw new Error("not a Wintr move link");
    const phrase = await unlockPhraseWith(b.blob, passcode);
    const net = netOf(o.chain ?? Object.keys(NETWORKS).find((k) => NETWORKS[k].chain.id === Number(b.chainId)));
    if (net.chain.id !== Number(b.chainId)) throw new Error("the move link is for another network");
    const k = await Keep.open({ ...o, chain: o.chain ?? net, vault: b.vault, phrase });
    if (k.account && k.account.address.toLowerCase() !== String(b.owner).toLowerCase())
      throw new Error(`the owner key isn't this vault's owner wallet (${b.owner})`);
    // the keys used on every network, not only this one: the phrase signs for the vault on all of them
    for (const id of new Set([k.chainId, ...highs.map(([c]) => Number(c)), ...k.#siblings().map(([c]) => c)])) {
      const on = id === k.chainId ? k : k.#on(id);
      on.importRecord({ v: 2, high: String(b.highs?.[id] ?? "-1"), entries: [] });
      rmSync(on.movedPath(), { force: true });
    }
    return k;
  }

  /** Signs with the current one-time key once: the record is written (and fsynced) BEFORE the signature exists, under the lock. */
  #signOnce(kind, what, digestFor, s) {
    if (!this.seed) throw new Error("the phrase is needed to sign");
    if (existsSync(this.movedPath())) throw new MovedAway(this.stateDir);
    return this.#withLock(() => this.#withMark(() => {
      if (existsSync(this.movedPath())) throw new MovedAway(this.stateDir);   // again under the lock: a moveOut may have just finished
      const h = this.#history();
      if (!h && !this.newDevice) throw new NoRecordHere(this.stateDir);
      const mark = this.#mark();
      const recHigh = h ? BigInt(h.high) : -1n;
      if (mark !== null && recHigh < mark) throw new RecordRolledBack(recHigh, mark, this.markPath());
      const prior = h?.entries.find((e) => BigInt(e.index) === s.index && e.key === s.key) ?? null;
      if (prior) {
        // written down but never signed (the process stopped in between): the signature is saved before it is ever sent, so
        // no one has one, and the key is free to sign anything
        if (prior.sig && !(prior.kind === kind && sameWhat(prior.what, what))) throw new AlreadySigned(prior);
        if (prior.sig) return prior;
      } else if (h && s.index <= BigInt(h.high)) throw new BehindChain(s.index);
      if (keyHash(this.seed, this.chainId, this.vault, s.index) !== s.key) throw new Error("this phrase doesn't match the vault's current key");
      const nextKey = keyHash(this.seed, this.chainId, this.vault, s.index + 1n);
      const deadline = s.now + (kind === "guard" ? DAY : this.deadlineSeconds);
      const digest = digestFor(deadline, nextKey);
      const rec = { kind, what, index: s.index, key: s.key, deadline, nextKey, digest, sig: null };
      this.writeRecord(rec);
      this.#saveMark(s.index);                                       // the mark too, before the signature exists
      rec.sig = sign(this.seed, this.chainId, this.vault, s.index, digest);
      if (verifyKeyHash(this.chainId, this.vault, s.index, digest, rec.sig) !== s.key) throw new Error("signature self-check failed");
      this.writeRecord(rec);
      return rec;
    }));
  }

  async #tx(functionName, args) {
    if (!this.wc) throw new Error("the owner key is needed to send");
    const p = { address: this.vault, abi: keepAbi, functionName, args, account: this.account };
    const est = await this.pc.estimateContractGas(p);
    const r = this.sender
      ? await this.sender({ pc: this.pc, wc: this.wc, tx: { to: this.vault, value: 0n, data: encodeFunctionData({ abi: keepAbi, functionName, args }), gas: headroom(est) } })
      : await this.pc.waitForTransactionReceipt({ hash: await this.wc.writeContract({ ...p, gas: headroom(est) }) });
    const hash = r.transactionHash;
    if (r.status !== "success") throw new Error(`${functionName} failed on chain (${hash})`);
    return { hash, events: parseEventLogs({ abi: keepAbi, logs: r.logs }) };
  }

  /**
   * Submit a batch of calls with both keys. Runs at once if it fits the everyday limit (or only uses trusted apps, or the
   * vault has no delay); otherwise it's queued for the delay. `index`: sign only with this key; if the network says the vault
   * is at another one, nothing is signed.
   * @returns {Promise<{ status: "done" | "queued" | "too-late", hash: string, id?: string, readyAt?: bigint }>}
   */
  async submit(cs, { index } = {}) {
    const s = await this.state();
    if (index !== undefined && s.index !== BigInt(index)) throw new Error(`the vault is at key ${s.index}, not ${index}; nothing was signed`);
    if (s.owner.toLowerCase() !== this.account?.address.toLowerCase()) throw new Error("ownerKey isn't this vault's owner wallet");
    // dry run as the vault, before the key signs (a failing call must not use up a one-time key)
    if (cs.length === 1) await this.pc.call({ account: this.vault, to: cs[0].to, data: cs[0].data, value: cs[0].value, gas: 10_000_000n,
      stateOverride: [{ address: this.vault, balance: s.balance + 10n ** 16n }] }).catch((e) => { throw new Error(`${reverted(e) ? "this would fail" : "it couldn't be tried first (the network didn't answer)"}, so nothing was signed: ${e.shortMessage ?? e.message}`); });
    else await this.#dryRun(cs, s);
    const what = cs.map((c) => ({ to: c.to, value: c.value.toString(), data: c.data }));
    const rec = this.#signOnce("submit", what, (d, nk) => submitDigest(this.chainId, this.vault, s.index, s.key, cs, d, nk), s);
    return this.#sendSubmit(cs, rec);
  }

  /** Several calls: run them in order without sending (eth_simulateV1), each on what the ones before left. A node that
   *  doesn't have it says nothing, and the batch goes on as before. */
  async #dryRun(cs, s) {
    const r = await this.pc.request({ method: "eth_simulateV1", params: [{ validation: false, blockStateCalls: [{
      stateOverrides: { [this.vault]: { balance: `0x${(s.balance + 10n ** 16n).toString(16)}` } },
      calls: cs.map((c) => ({ from: this.vault, to: c.to, value: `0x${BigInt(c.value).toString(16)}`, data: c.data })) }] }, "latest"] }).catch(() => null);
    const out = r?.[0]?.calls;
    if (out?.length !== cs.length) return;
    const i = out.findIndex((c) => BigInt(c.status) !== 1n);
    if (i >= 0) throw new Error(`this would fail, so nothing was signed: call ${i + 1} of ${cs.length}${out[i].error?.message ? ` (${out[i].error.message})` : ""}`);
  }

  async #sendSubmit(cs, rec) {
    const { hash, events } = await this.#tx("submit", [cs, rec.deadline, rec.sig, rec.nextKey]);
    if (events.some((e) => e.eventName === "SignedTooLate")) return { status: "too-late", hash };
    const q = events.find((e) => e.eventName === "Queued");
    return q ? { status: "queued", hash, id: q.args.opHash, readyAt: q.args.readyAt } : { status: "done", hash };
  }

  /** The signed action that didn't go through (after a crash or a failed send), if any. */
  pendingSignature() { return this.readRecord()?.sig ? this.readRecord() : null; }

  /** Send the signed-but-unsent action again (the only safe thing to do with it, besides skip). */
  async resend() {
    const r = this.pendingSignature();
    if (!r) throw new Error("nothing signed is waiting");
    if (r.kind === "guard") return this.#tx("guard", [r.what.action, r.what.arg, r.deadline, r.sig, r.nextKey]);
    const cs = r.what.map((c) => ({ to: c.to, value: BigInt(c.value), data: c.data }));
    return this.#sendSubmit(cs, r);
  }

  /** Use up the current key without running what it signed (the owner wallet sends it). */
  async skip() {
    const r = this.pendingSignature();
    if (!r || r.kind !== "submit") throw new Error("nothing signed is waiting to skip");
    const cs = r.what.map((c) => ({ to: c.to, value: BigInt(c.value), data: c.data }));
    return this.#tx("skip", [cs, r.deadline, r.sig, r.nextKey]);
  }

  // ---- everyday actions ----

  /** Send the chain's coin (amount in whole units, e.g. "0.01") or an ERC-20 (token address; decimals read on chain). */
  async send({ to, amount, token }) {
    if (!token) return this.submit([calls.sendNative(this.vault, to, parseUnits(String(amount), 18))]);
    const dec = await this.pc.readContract({ address: token, abi: erc20Abi, functionName: "decimals" });
    return this.submit([calls.sendToken(this.vault, token, to, parseUnits(String(amount), dec))]);
  }

  // ---- the safe address (vault version 8+) ----

  /** Make `safe` (an address you control) the vault's safe address: sends to it go at once even with a delay.
   *  Setting or changing it waits out the delay; `zeroAddress` removes it, at once. Owner + phrase. */
  async setSafeAddress(safe) { return this.submit([calls.setSafeAddress(this.vault, safe)]); }

  /** The vault's safe address (zero address when unset or before version 8). */
  async safeAddress() {
    const { level } = await versionOf(this.pc, this.vault);
    return level >= 8n ? this.pc.readContract({ address: this.vault, abi: keepAbi, functionName: "safeAddress" }) : zeroAddress;
  }

  /** Send everything that isn't locked (the native coin and the given tokens) to the safe address, in one batch that
   *  goes at once. */
  async exitToSafe({ tokens = [] } = {}) {
    const safe = await this.safeAddress();
    if (safe === zeroAddress) throw new Error("No safe address is set (setSafeAddress first; it waits out the delay).");
    const r = (f, args) => this.pc.readContract({ address: this.vault, abi: keepAbi, functionName: f, args });
    const free = (bal, locked) => (bal > locked ? bal - locked : 0n);
    const cs = [];
    const nat = free(await this.pc.getBalance({ address: this.vault }), await r("lockedAmount", [zeroAddress]));
    if (nat > 0n) cs.push(calls.sendNative(this.vault, safe, nat));
    for (const t of tokens) {
      const bal = await this.pc.readContract({ address: t, abi: erc20Abi, functionName: "balanceOf", args: [this.vault] });
      const amt = free(bal, await r("lockedAmount", [t]));
      if (amt > 0n) cs.push(calls.sendToken(this.vault, t, safe, amt));
    }
    if (!cs.length) throw new Error("Nothing to send: the vault is empty, or everything in it is locked.");
    return this.submit(cs);
  }

  /** Call any contract from the vault (an app): it runs at once only if the app is trusted and within the limit. */
  async callApp({ to, data, value = 0n }) { return this.submit([{ to, value: BigInt(value), data }]); }

  /** The amount that may leave a day without the delay (lowering is instant; raising waits out the delay). */
  async setDailyLimit({ amount, token }) {
    const dec = token ? await this.pc.readContract({ address: token, abi: erc20Abi, functionName: "decimals" }) : 18;
    return this.submit([calls.setDailyLimit(this.vault, token ?? zeroAddress, parseUnits(String(amount), dec))]);
  }

  /** Version 5: a daily budget in dollars across every priced token (0 = off). Lowering is instant; raising waits. */
  async setDailyUsd({ usd }) { return this.submit([calls.setDailyUsd(this.vault, parseUnits(String(usd), 6))]); }

  /** Version 5: the price (in dollars) the budget counts `token` at (omit token = ETH). No oracle: you set it. A higher
   * price is instant; a lower one, or pricing a token for the first time, waits out the delay. */
  async setPrice({ usd, token }) {
    const dec = token ? await this.pc.readContract({ address: token, abi: erc20Abi, functionName: "decimals" }) : 18;
    const rate = (parseUnits(String(usd), 6) * 10n ** 18n) / 10n ** BigInt(dec);
    return this.submit([calls.setUsdRate(this.vault, token ?? zeroAddress, rate)]);
  }

  /** Version 5: let ONE send of `token` go `amount` over the everyday limit, once, within `hours` after the grant has
   * waited out the delay (an agent's single bigger purchase). amount 0 clears it (instant). */
  async setOneTime({ amount, token, hours = 24 }) {
    const dec = token ? await this.pc.readContract({ address: token, abi: erc20Abi, functionName: "decimals" }) : 18;
    const s = await this.state();
    const a = parseUnits(String(amount), dec);
    return this.submit([calls.setOneTime(this.vault, token ?? zeroAddress, a, a === 0n ? 0n : s.now + s.delay + BigInt(Math.round(hours * 3600)))]);
  }

  /** Version 5: the dollar budget, what's spent today, and a token's price (omit token = ETH), all as plain numbers. */
  async budget({ token } = {}) {
    const s = await this.state();
    const r = (fn, args = []) => this.pc.readContract({ address: this.vault, abi: keepAbi, functionName: fn, args });
    const dec = token ? await this.pc.readContract({ address: token, abi: erc20Abi, functionName: "decimals" }) : 18;
    const [daily, spent, rate] = await Promise.all([r("dailyUsd"), r("spentUsdOn", [s.now / 86400n]), r("usdRate", [token ?? zeroAddress])]);
    return { dailyUsd: formatUnits(daily, 6), spentTodayUsd: formatUnits(spent, 6), priceUsd: formatUnits((rate * 10n ** BigInt(dec)) / 10n ** 18n, 6) };
  }

  /** Wintr's fee for this vault now: the owner's plan sets the rate. */
  async _fee(list) {
    // only where there are no plans does the list's rate count, and never above the standard one or to another wallet
    const bps = Math.max(0, Math.min(25, Math.trunc(Number(list?.fee?.bps ?? 25)) || 0));
    return { ...(await swapFeeOf(this.pc, this.vault, bps)), recipient: WINTR_FEE_WALLET };
  }

  /** The owner's Wintr plan on this network ({ tier, name, until, swapFeeBps, marketFeeBps }), or null where there are none. */
  async plan() { return readPlan(this.pc, this.vault); }

  /** Buy or extend a plan for the owner wallet, paid from the owner wallet in the network's dollar token. tier: 1 Basic,
   *  2 Pro, 3 Business; months as sold (Basic 12 or 36, the others 1 or 12). Refused if the price is above `maxUsd`. */
  async buyPlan({ tier, months, maxUsd }) {
    if (!this.wc) throw new Error("no owner key to pay from");
    const r = (functionName, args = []) => this.pc.readContract({ address: PLANS, abi: plansAbi, functionName, args });
    const [token, cost, usd6] = await Promise.all([r("payToken"), r("cost", [tier, months]), r("priceOf", [tier, months])]);
    if (cost === 0n) throw new Error("that plan isn't sold on this network");
    if (maxUsd !== undefined && usd6 > parseUnits(String(maxUsd), 6)) throw new Error(`the plan costs $${formatUnits(usd6, 6)}`);
    const send = async (o) => {
      const hash = await this.wc.writeContract({ ...o, chain: this.wc.chain, account: this.account });
      const got = await this.pc.waitForTransactionReceipt({ hash });
      if (got.status !== "success") throw new Error(`the transaction failed: ${hash}`);
      return hash;
    };
    await send({ address: token, abi: erc20Abi, functionName: "approve", args: [PLANS, cost] });
    const hash = await send({ address: PLANS, abi: plansAbi, functionName: "buy", args: [this.account.address, tier, months, usd6] });
    return { hash, plan: await this.plan() };
  }

  /** Swap on GIGA DEX (Robinhood Chain) from the vault: the best route over its pools, run by the vault's own swap (the
   * approval is for the amount only, the vault enforces the minimum). An everyday action: within the limit / dollar
   * budget it runs at once, otherwise it waits out the delay. tokenIn / tokenOut: address, or omit for ETH. */
  async gigaSwap({ tokenIn, tokenOut, amount, slippageBps = 100 }) {
    if (!this.giga) throw new Error("GIGA DEX isn't on this network");
    const dec = tokenIn ? await this.pc.readContract({ address: tokenIn, abi: erc20Abi, functionName: "decimals" }) : 18;
    const fee = await this._fee(await this.tokens().catch(() => null));
    const r = await gigaRoute({ pc: this.pc, g: this.giga, vault: this.vault, tokenIn: tokenIn ?? null, tokenOut: tokenOut ?? null,
      amountIn: parseUnits(String(amount), dec), slippageBps, fee });
    return this._gigaRun(r);
  }
  async _gigaRun(r) {
    const res = await this.submit([calls.swap(this.vault, r.tokenIn, r.amountIn, r.tokenOut, r.minOut, r.target, r.data)]);
    return { ...res, quotedOut: r.out, minOut: r.minOut, path: r.path, fees: r.fees, via: "giga" };
  }

  /** This vault's encrypted Files (Arweave), as on wintrvault.com: open(), put(), list(), get(), shareLink(), remove(),
   *  heir(), leaveToHeir(ids), inherited(). Uploads need @ardrive/turbo-sdk. Opening needs the phrase. */
  files() {
    if (!this.account) throw new Error("open the vault with its owner key to use Files");
    return (this._files ??= new VaultFiles({ account: this.account, vault: this.vault, chainId: this.chainId, seed: this.seed, api: this.api, pc: this.pc }));
  }

  /** Wintr's token list on this network (rug-checked daily) and its swap/bridge fee: { tokens, fee: { bps, recipient } }. */
  async tokens() { return tokenList(this.chainId, this.api); }

  /**
   * Swap into a token on Wintr's list (tokenOut omitted = the network's coin), run by the vault's own `swap`: it refuses
   * less than minOut, and approvals never outlive the call. On Robinhood Chain through GIGA DEX when it has a route (else,
   * or when GIGA pays over 3% less, the better of KyberSwap and Relay); on every other network the better of those two. Wintr's fee is the owner's plan's.
   */
  async swap({ tokenIn, tokenOut, amount, slippageBps = 100 }) {
    const dec = tokenIn ? await this.pc.readContract({ address: tokenIn, abi: erc20Abi, functionName: "decimals" }) : 18;
    const amountIn = parseUnits(String(amount), dec);
    const list = await this.tokens();
    const g = this.giga, same = (a, b) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
    if (tokenOut && !list.tokens.some((t) => same(t.address, tokenOut)) && ![g?.tUSDG, g?.tGIGA].some((t) => same(t, tokenOut)))
      throw new Error("tokenOut isn't on Wintr's token list");
    const ask = { vault: this.vault, tokenIn: tokenIn ?? null, tokenOut: tokenOut ?? null, amountIn, slippageBps, fee: await this._fee(list) };
    const relay = () => relaySwap({ ...ask, chainId: this.chainId, list, api: this.api });
    let r;
    if (g) {
      const [a, b] = await Promise.all([gigaRoute({ ...ask, pc: this.pc, g }).catch((e) => e), RELAY_SWAPS.has(this.chainId) ? relay().catch(() => null) : null]);
      if (a instanceof Error && !b) throw a;
      if (!(a instanceof Error) && !(b && a.out * 100n < b.out * 97n)) return this._gigaRun(a);
      r = b;
    } else r = await relay();
    const res = await this.submit([calls.swap(this.vault, tokenIn ?? zeroAddress, amountIn, tokenOut ?? zeroAddress, r.minOut, r.router, r.data)]);
    return { ...res, quotedOut: r.out, minOut: r.minOut, via: r.via };
  }

  /**
   * Bridge to this same vault address on another network (`toChain`: a chain id), through Relay. Refused unless the vault
   * exists there (pass `toRpc` for a network not in NETWORKS). Tokens go to the token with the same symbol on Wintr's list
   * there; the coin goes to the coin. It's a move out of the vault: it waits out the delay unless the bridge contract is
   * trusted. Wintr's fee is included.
   */
  async bridge({ toChain, token, amount, slippageBps = 100, toRpc }) {
    const net = Object.values(NETWORKS).find((n) => n.chain.id === Number(toChain));
    const rpc = toRpc ?? net?.rpc;
    if (!rpc) throw new Error("unknown destination network: pass toRpc");
    const code = await createPublicClient({ transport: transportOf(rpc, this.privateNetwork) }).getCode({ address: this.vault });
    if (!code || code === "0x") throw new Error("the vault isn't on that network yet: create it there first (same owner, same vault number)");
    const dec = token ? await this.pc.readContract({ address: token, abi: erc20Abi, functionName: "decimals" }) : 18;
    const amountIn = parseUnits(String(amount), dec);
    const [here, there] = await Promise.all([this.tokens(), token ? tokenList(Number(toChain), this.api) : null]);
    let tokenOut = null;
    if (token) {
      const mine = here.tokens.find((t) => t.address.toLowerCase() === token.toLowerCase());
      if (!mine) throw new Error("only tokens on Wintr's list can be bridged");
      const dest = there.tokens.find((t) => t.symbol === mine.symbol);
      if (!dest) throw new Error(`${mine.symbol} isn't on Wintr's list on that network`);
      tokenOut = dest.address;
    }
    const r = await relayBridge({ fromChain: this.chainId, toChain: Number(toChain), vault: this.vault, tokenIn: token ?? null, tokenOut, amountIn,
      slippageBps, fee: await this._fee(here), api: this.api });
    const res = await this.submit(r.calls);
    return { ...res, quotedOut: r.out, minOut: r.minOut, seconds: r.seconds };
  }

  /** GIGA creator pools that pay their creator fees to this vault. */
  async creatorPools() { return this.giga ? creatorPoolsOf(this.pc, this.giga, this.vault) : []; }

  /** Collect a GIGA creator pool's fees: the creator's share lands in the vault. Anyone may collect; this sends it from
   * the owner wallet (gas only), no phrase needed. */
  async collectCreatorFees(pool) {
    if (!this.giga || !this.wc) throw new Error("GIGA DEX isn't on this network, or no owner key to send from");
    const mine = (await this.creatorPools()).find((p) => p.pool.toLowerCase() === pool.toLowerCase());
    if (!mine) throw new Error("that pool doesn't pay this vault");
    const p = { address: this.giga.controller, abi: gigaControllerAbi, account: this.account, args: [pool],
      functionName: mine.kind === "cl" ? "collectLauncherCLProtocolFees" : "collectLauncherClassicProtocolFees" };
    const est = await this.pc.estimateContractGas(p);
    const hash = await this.wc.writeContract({ ...p, gas: headroom(est) });
    const r = await this.pc.waitForTransactionReceipt({ hash });
    if (r.status !== "success") throw new Error(`collect failed (${hash})`);
    return { hash };
  }

  /** Trust an app (waits out the delay) or stop trusting it (instant). */
  async trust(app, on = true) { return this.submit([calls.setTrusted(this.vault, app, on)]); }

  /** Sign a plain message for apps that check ERC-1271 (sign-in). */
  async signMessage(text, validForSeconds = 86400) { return this.submit([calls.signMessage(this.vault, text, BigInt(validForSeconds))]); }

  /** Actions waiting out the delay, read from the vault's events over the last `blocks` blocks. A network whose public node only
   * keeps the last few hours (BNB Chain): the older ones come from Wintr's index of the same public events. */
  async waiting({ blocks = 50_000n, step = 2_000n } = {}) {
    const s = await this.state();
    const head = await this.pc.getBlockNumber();
    const out = [];
    let from = head > blocks ? head - blocks : 0n, asked = false;
    while (from <= head) {
      const to = from + step - 1n < head ? from + step - 1n : head;
      let logs;
      try { logs = await this.pc.getContractEvents({ address: this.vault, abi: keepAbi, eventName: "Queued", fromBlock: from, toBlock: to }); }
      catch (e) {
        if (!asked && /pruned|archive|personal token|history (is )?unavailable|missing trie node/i.test(`${e?.message} ${e?.details}`)) {
          asked = true;
          const r = await netFetch(`${this.api}/api/explorer/events?chain=${this.chainId}&vault=${this.vault}&event=Queued`);
          if (!r.ok) throw new Error("the node has dropped its older history and Wintr's index didn't answer: try again, or pass an rpc that keeps it");
          const d = await r.json();
          if (BigInt(d.to) < from) throw e;
          for (const { args: a } of d.events) if (BigInt(a.epoch) === s.epoch) out.push({ id: a.opHash, index: BigInt(a.index), readyAt: BigInt(a.readyAt),
            calls: a.calls.map((c) => ({ to: c.to, value: BigInt(c.value), data: c.data })) });
          from = BigInt(d.to) + 1n;
          continue;
        }
        if (step <= 100n) throw e; step = step / 5n > 100n ? step / 5n : 100n; continue;   // a narrow node: smaller steps
      }
      for (const l of logs) if (l.args.epoch === s.epoch) out.push({ id: l.args.opHash, index: l.args.index, readyAt: l.args.readyAt, calls: [...l.args.calls] });
      from = to + 1n;
    }
    const live = await Promise.all(out.map((p) => this.pc.readContract({ address: this.vault, abi: keepAbi, functionName: "readyAt", args: [p.id] })));
    return out.filter((_, i) => live[i] !== 0n).map((p) => ({ ...p, ready: p.readyAt <= s.now }));
  }

  /** Run a waiting action once its delay has passed (owner wallet). */
  async run(p) { return this.#tx("run", [p.calls, p.index]); }

  /** Cancel a waiting action with the owner wallet. */
  async cancel(id) { return this.#tx("cancel", [id]); }

  /** Freeze with the owner wallet (seconds, at most a year). */
  async freeze(seconds = 7 * 86400) { return this.#tx("freeze", [BigInt(seconds)]); }

  /**
   * Phrase only (any wallet can send it): freeze, cancel a waiting action, "still here", or stop a handover. For a human
   * who keeps the phrase and wants to stop an agent.
   */
  async guard(action, arg = padHex("0x0", { size: 32 })) {
    // the phrase's guard() takes only these four; anything else would sign a key that can never be sent (and every later
    // submit would wait on it). The guardian's own actions go through guardian*() from the guardian's wallet.
    if (![ACTION.CANCEL_OP, ACTION.FREEZE, ACTION.PING, ACTION.CANCEL_HANDOVER].includes(Number(action)))
      throw new Error(`guard takes CANCEL_OP, FREEZE, PING or CANCEL_HANDOVER, not ${action}`);
    const s = await this.state();
    const { level } = await versionOf(this.pc, this.vault);
    if (level >= 10n) {
      const [exitAt, , approved] = await this.pc.readContract({ address: this.vault, abi: keepAbi, functionName: "v10State" });
      const recoveryAt = await this.pc.readContract({ address: this.vault, abi: keepAbi, functionName: "recoveryAt" });
      if (exitAt !== 0n) throw new Error("the vault is in its panic exit: the phrase can't sign anything");
      if (level >= 12n && recoveryAt !== 0n && approved) throw new Error("a guardian-approved recovery is running: the old phrase can't sign until it ends or the guardian vetoes it");
    }
    const rec = this.#signOnce("guard", { action, arg }, (d, nk) => guardDigest(this.chainId, this.vault, s.index, s.key, action, arg, d, nk), s);
    return this.#tx("guard", [action, arg, rec.deadline, rec.sig, rec.nextKey]);
  }
  async guardFreeze(seconds = 7 * 86400) { return this.guard(ACTION.FREEZE, padHex(toHex(BigInt(seconds)), { size: 32 })); }
  async guardCancel(id) { return this.guard(ACTION.CANCEL_OP, id); }

  // ---- the guardian (vault version 2+) ----

  /** Make `guardian` the vault's guardian (address(0) removes it). Waits out the delay. Owner + phrase. */
  async setGuardian(guardian) { return this.submit([calls.setGuardian(this.vault, guardian)]); }

  /** The vault's guardian and until when its freeze lasts (zero address / 0 on a testnet Keep version 1 vault). */
  async guardianState() {
    const { level: v } = await versionOf(this.pc, this.vault);
    if (v < 2n) return { guardian: zeroAddress, guardianUntil: 0n };
    const [guardian, guardianUntil] = await Promise.all([
      this.pc.readContract({ address: this.vault, abi: keepAbi, functionName: "guardian" }),
      this.pc.readContract({ address: this.vault, abi: keepAbi, functionName: "guardianUntil" })]);
    return { guardian, guardianUntil };
  }

  /**
   * The guardian's own powers, sent from the guardian's wallet (open the vault with ownerKey = the guardian's key, no
   * phrase): freeze (the owner's keys can't lift it before it ends), lift it, cancel a waiting action, stop a handover.
   */
  async guardianFreeze(seconds = 7 * 86400) { return this.#tx("guardianAct", [ACTION.FREEZE, padHex(toHex(BigInt(seconds)), { size: 32 })]); }
  async guardianUnfreeze() { return this.#tx("guardianAct", [ACTION.UNFREEZE, padHex("0x0", { size: 32 })]); }
  async guardianCancel(id) { return this.#tx("guardianAct", [ACTION.CANCEL_OP, id]); }
  async guardianStopHandover() { return this.#tx("guardianAct", [ACTION.CANCEL_HANDOVER, padHex("0x0", { size: 32 })]); }
  // ---- vault version 10 ----
  /** As the guardian: approve a change of control. `what`: "recovery" (arg = the new phrase's key), "handover" /
   * "guardian" / "upgrade" / "claim" / "safe" (arg = the address: the new owner, the new guardian or 0x0 to remove, the
   * version, the heir, the new safe address). */
  async guardianApprove(what, arg) {
    const a = { recovery: ACTION.APPROVE_RECOVERY, handover: ACTION.APPROVE_HANDOVER, guardian: ACTION.APPROVE_GUARDIAN,
      upgrade: ACTION.APPROVE_UPGRADE, claim: ACTION.APPROVE_CLAIM, safe: ACTION.APPROVE_SAFE }[what];
    if (!a) throw new Error(`guardianApprove: unknown "${what}"`);
    return this.#tx("guardianAct", [a, padHex(arg.toLowerCase(), { size: 32 })]);
  }
  /** As the guardian: stop a running phrase recovery. */
  async guardianVetoRecovery() { return this.#tx("guardianAct", [ACTION.VETO_RECOVERY, padHex("0x0", { size: 32 })]); }
  /** As the guardian: start the panic exit (every send stops; in 3 days everything is swept to the safe address). */
  async guardianExit() { return this.#tx("guardianAct", [ACTION.EXIT, padHex("0x0", { size: 32 })]); }
  // ---- phrase recovery (lost phrase): the owner wallet sets a new one ----
  /** The key a recovery to `phrase` installs (what the guardian approves with guardianApprove("recovery", key)). */
  async recoveryKeyFor(phrase) {
    if (!phraseValid(phrase)) throw new Error("that isn't a valid phrase");
    const index = await this.pc.readContract({ address: this.vault, abi: keepAbi, functionName: "index" });
    return keyHash(seedOf(phrase), this.chainId, this.vault, index + 1n);
  }
  /** The owner wallet: start replacing the phrase with `phrase`. With a guardian it must have approved recoveryKeyFor(phrase)
   * first; then it takes 7 days (version 11+), the old phrase can't sign or stop it, and the vault is frozen until it
   * finishes or the guardian vetoes it. Without a guardian it takes 30 days and any old-phrase signature cancels it. */
  async startRecovery(phrase) {
    if (!phraseValid(phrase)) throw new Error("that isn't a valid phrase");
    const index = await this.pc.readContract({ address: this.vault, abi: keepAbi, functionName: "index" });
    const k = keyHash(seedOf(phrase), this.chainId, this.vault, index + 1n);
    // since the second review's fixes the vault checks the index the key was made for (a signature landing in between
    // would leave the new phrase unable to sign)
    return this.#tx("startRecovery", (await versionOf(this.pc, this.vault)).level >= 14n ? [k, index] : [k]);
  }
  /** The owner wallet, once the recovery's time has passed: the new phrase becomes the vault's key. */
  async finishRecovery() { return this.#tx("finishRecovery", []); }
  /** The owner wallet: start the panic exit. Needs a safe address set at least 7 days ago. Can't be undone. */
  async startExit() { return this.#tx("startExit", []); }
  /** Anyone, from the exit's time on: send the coin, the listed tokens, NFTs and ERC-1155 ids to the safe address. */
  async sweep(o = {}) {
    const nfts = o.nfts ?? [], multis = o.multis ?? [];
    return this.#tx("sweep", [o.tokens ?? [], nfts.map((n) => n.address), nfts.map((n) => BigInt(n.id)), multis.map((n) => n.address), multis.map((n) => BigInt(n.id))]);
  }
  /** Version 10 state: the panic exit (exitAt 0 = none, exitTo) and whether the running recovery is guardian-approved. */
  async v10State() {
    const [exitAt, exitTo, recoveryApproved] = await this.pc.readContract({ address: this.vault, abi: keepAbi, functionName: "v10State" });
    return { exitAt, exitTo, recoveryApproved };
  }

  /** Plain words for a batch (for logs and approvals). */
  describe(cs) {
    return cs.map((c) => {
      if (c.to.toLowerCase() !== this.vault.toLowerCase()) return `use the app ${c.to}${c.value ? ` with ${formatUnits(c.value, 18)}` : ""}`;
      try { const d = decodeFunctionData({ abi: keepAbi, data: c.data }); return `${d.functionName}(${(d.args ?? []).map(String).join(", ")})`; }
      catch { return "unknown call"; }
    });
  }
}
