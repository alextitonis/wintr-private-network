import type { Address, Chain, Hex } from "viem";

export type Network = { chain: Chain; factory: Address | null; rpc: string };
export type NetworkName = "base-sepolia" | "sepolia" | "arbitrum-sepolia" | "bsc-testnet" | "robinhood-testnet" | "ink-sepolia" | "berachain-bepolia" | "base" | "bsc" | "ethereum";
export declare const NETWORKS: Record<NetworkName, Network>;
/** The WintrVault version 1 factory (new vaults), the same address on every network it's on. */
export declare const FACTORY_V1: Address;
/** The testnet factory of the Keep versions 3-12: its vaults keep working (open them by address). */
export declare const TESTNET_FACTORY: Address;
/** A vault's version: as it's called (WintrVault 1, 2…; or the testnet Keep number), whether it's a testnet-factory
 *  vault, and its feature level in the testnet numbering (WintrVault 1 = 12). */
export declare function versionOf(pc: import("viem").PublicClient, vault: Address): Promise<{ version: bigint; testnet: boolean; level: bigint }>;
/** guard() (the phrase) takes 1-4; the rest are the guardian's (guardianAct from its wallet). */
export declare const ACTION: { CANCEL_OP: 1; FREEZE: 2; PING: 3; CANCEL_HANDOVER: 4; UNFREEZE: 5; APPROVE_RECOVERY: 6;
  APPROVE_HANDOVER: 7; APPROVE_GUARDIAN: 8; APPROVE_UPGRADE: 9; APPROVE_CLAIM: 10; VETO_RECOVERY: 11; EXIT: 12; APPROVE_SAFE: 13 };
export type Call = { to: Address; value: bigint; data: Hex };
export type SubmitResult = { status: "done" | "queued" | "too-late"; hash: Hex; id?: Hex; readyAt?: bigint };
export type Waiting = { id: Hex; index: bigint; readyAt: bigint; calls: Call[]; ready: boolean };

export declare function newPhrase(): string;
export declare function phraseValid(phrase: string): boolean;
/** A BIP-39 English recovery phrase of 12-24 words with a correct checksum. */
export declare function mnemonicValid(words: string): boolean;
/** The owner wallet at m/44'/60'/0'/0/<index> of a recovery phrase, as MetaMask & co derive it. */
export declare function ownerFromMnemonic(words: string, index?: number): import("viem/accounts").HDAccount;
/** True when `phrase`, used as a wallet's recovery phrase, gives `owner` among its first 5 accounts. */
export declare function phraseIsWalletSeed(phrase: string, owner: Address): boolean;
/** The vault phrase is also its owner wallet's recovery phrase: one secret would hold both keys. */
export type TokenList = { chainId: number; tokens: { address: Address; symbol: string; decimals: number; check?: string }[]; fee: { bps: number; recipient: Address } };
/** Wintr's token list for a network, from wintrvault.com/api/tokens. */
export declare function tokenList(chainId: number, api?: string): Promise<TokenList>;
export type FileMeta = { name: string; type: string; size: number };
export type FileRow = { id: number; arweaveId: string; size: number; createdAt: string; removedAt: string | null; meta: FileMeta | null };
export declare class VaultFiles {
  open(): Promise<{ files: FileRow[]; allowance: { limit: number; used: number; plan: boolean } }>;
  list(): Promise<{ files: FileRow[]; allowance: { limit: number; used: number; plan: boolean } }>;
  put(o: { name: string; type?: string; bytes: Uint8Array }): Promise<FileRow & { shareLink: string }>;
  get(id: number | string): Promise<{ name: string; type: string; bytes: Uint8Array }>;
  shareLink(id: number | string): Promise<string>;
  remove(id: number, removed?: boolean): Promise<void>;
  heir(): Promise<{ heir: Address | null; accepted?: { mlkemPk: string; x25519Pk: string } | null; shared?: number[] }>;
  leaveToHeir(ids: number[]): Promise<{ shared: number[] }>;
  inherited(): Promise<(FileMeta & { file: { name: string; type: string; bytes: Uint8Array } })[]>;
  shareWith(toVault: Address, id: number | string): Promise<unknown>;
  unshare(shareId: number): Promise<unknown>;
  shares(): Promise<{ byMe: { id: number; toVault: string; fileId: number; at: string }[]; withMe: unknown[]; myKey: boolean }>;
  sharedWithMe(): Promise<(FileMeta & { from: string; file: { name: string; type: string; bytes: Uint8Array } })[]>;
}
/** The heir accepts for a vault with their own wallet (a viem account that signs deterministically). */
export declare function acceptAsHeir(o: { account: { signMessage(o: { message: string }): Promise<Hex> }; vault: Address; chainId: number; api?: string }): Promise<{ ok: true; heir: Address }>;
/** Signing moved away from this stateDir (moveOut); moveIn brings it back. */
export declare class MovedAway extends Error {}
/** The bundle in a move link (https://…/#move=…). */
export declare function readMoveLink(link: string | object): { v: number; chainId: number; vault: Address; owner: Address; blob: string; highs?: Record<string, string> };
export declare class SamePhrase extends Error {}
export declare function submitDigest(chainId: number, vault: Address, index: bigint, key: Hex, calls: Call[], deadline: bigint, nextKey: Hex): Hex;
export declare function guardDigest(chainId: number, vault: Address, index: bigint, key: Hex, action: number, arg: Hex, deadline: bigint, nextKey: Hex): Hex;
export declare function opId(calls: Call[], epoch: bigint, index: bigint): Hex;
export declare const calls: Record<string, (...args: any[]) => Call>;

export declare class AlreadySigned extends Error { record: unknown }

export type SigningRecord = { v: 2; high: string; entries: unknown[] };
/** This stateDir never signed for the vault: pass newDevice: true once (after checking other devices), or importRecord(). */
export declare class NoRecordHere extends Error {}
/** The node shows a key already used and not recorded here: nothing was signed. */
export declare class BehindChain extends Error {}
/** Another process holds the signing lock; it is never taken over by age, only when its process on this machine exited. */
export declare class LockHeld extends Error { lock: string; holder: unknown }
/** importRecord() found one key used for different signatures in the two records; nothing was merged. */
export declare class RecordConflict extends Error { indexes: string[] }

export declare class Keep {
  vault: Address;
  chainId: number;
  static open(o: { chain?: NetworkName | Network; vault: Address; privateNetwork?: boolean; ownerKey?: Hex; ownerMnemonic?: string; ownerIndex?: number; allowSamePhrase?: boolean; api?: string; phrase?: string; stateDir?: string; rpc?: string;
    /** GIGA DEX addresses (default: GIGA's on this chain, if any; pass them for a fork) */ giga?: Record<string, unknown>;
    /** where this machine's marks of the highest key signed live, outside stateDir (default ~/.wintr/marks; false: none) */ markDir?: string | false;
    /** first signature from a stateDir with no record: you checked no other device holds an unsent signature (SECURITY.md) */ newDevice?: boolean;
    /** send transactions your own way (your nonces, fees and retries); resolves to the receipt */ sender?: (o: { pc: any; wc: any; tx: { to: Address; value: bigint; data?: Hex; gas?: bigint } }) => Promise<any>;
    /** how long a submit's signature stays valid (default 3600; longer for a multisig or DAO owner) */ deadlineSeconds?: number }): Promise<Keep>;
  static create(o: { chain?: NetworkName | Network; privateNetwork?: boolean; ownerKey?: Hex; ownerMnemonic?: string; ownerIndex?: number; phrase: string; delaySeconds?: number; rpc?: string;
    /** where this machine's signing record for the new vault lives (default ".keep") */ stateDir?: string;
    /** where this machine's marks live (default ~/.wintr/marks; false: none) */ markDir?: string | false;
    /** send the transaction your own way (see open) */ sender?: (o: { pc: any; wc: any; tx: { to: Address; value: bigint; data?: Hex; gas?: bigint } }) => Promise<any> }): Promise<{ vault: Address; tx: Hex }>;
  state(o?: { tokens?: Address[] }): Promise<{ vault: Address; chainId: number; owner: Address; key: Hex; index: bigint; epoch: bigint; delay: bigint;
    frozenUntil: bigint; now: bigint; frozen: boolean; balance: bigint; limits: Record<string, bigint>; tokens: Record<string, bigint>;
    /** WintrVault's number (1, 2…), or the testnet Keep number for an older vault */ version: bigint;
    /** true for a vault from the testnet factory (Keep versions 3-12) */ testnetVersion: boolean;
    /** where set: sends to it go at once */ safeAddress: Address }>;
  submit(calls: Call[], opts?: { /** sign with this key index only */ index?: bigint }): Promise<SubmitResult>;
  send(o: { to: Address; amount: string | number; token?: Address }): Promise<SubmitResult>;
  callApp(o: { to: Address; data: Hex; value?: bigint | string }): Promise<SubmitResult>;
  setDailyLimit(o: { amount: string | number; token?: Address }): Promise<SubmitResult>;
  /** Version 8+: an address you control; sends to it go at once. Setting waits out the delay; zeroAddress removes it at once. */
  setSafeAddress(safe: Address): Promise<SubmitResult>;
  safeAddress(): Promise<Address>;
  /** Send all unlocked native coin and the given tokens to the safe address, at once. */
  exitToSafe(o?: { tokens?: Address[] }): Promise<SubmitResult>;
  /** Version 5: daily budget in dollars across priced tokens (0 = off). */
  setDailyUsd(o: { usd: string | number }): Promise<SubmitResult>;
  /** Version 5: the dollar price the budget counts a token at (omit token = ETH). */
  setPrice(o: { usd: string | number; token?: Address }): Promise<SubmitResult>;
  /** Version 5: one send over the everyday limit, once, within `hours` (amount 0 clears). */
  setOneTime(o: { amount: string | number; token?: Address; hours?: number }): Promise<SubmitResult>;
  /** Version 5: the budget, today's spending and a token's price, in dollars. */
  budget(o?: { token?: Address }): Promise<{ dailyUsd: string; spentTodayUsd: string; priceUsd: string }>;
  /** Swap on GIGA DEX (Robinhood Chain) from the vault (best route; omit a token for ETH); Wintr's fee included. */
  gigaSwap(o: { tokenIn?: Address; tokenOut?: Address; amount: string | number; slippageBps?: number }):
    Promise<SubmitResult & { quotedOut: bigint; minOut: bigint; path: Address[]; fees: number[] }>;
  /** GIGA creator pools that pay their creator fees to this vault. */
  /** This vault's encrypted Files (as on wintrvault.com). Uploads need @ardrive/turbo-sdk; opening needs the phrase. */
  files(): VaultFiles;
  /** Hand signing to wintrvault.com (its "Move to another device" import) or another SDK: a move link; this stateDir then
   *  refuses to sign (MovedAway) until moveIn. Refused while a signed action hasn't gone through. */
  moveOut(o: { passcode: string; site?: string }): Promise<string>;
  /** Take signing from a site or SDK move link; never signs at or below the key the other side used. */
  static moveIn(o: { link: string | object; passcode: string; chain?: NetworkName | Network; ownerKey?: Hex; ownerMnemonic?: string;
    ownerIndex?: number; stateDir?: string; markDir?: string | false; rpc?: string }): Promise<Keep>;
  /** Wintr's token list on this network (rug-checked daily) and its swap/bridge fee. */
  tokens(): Promise<TokenList>;
  /** The owner's Wintr plan on this network (null where there are none). */
  plan(): Promise<{ owner: Address; tier: 0 | 1 | 2 | 3; name: string; until: number; swapFeeBps: number; marketFeeBps: number } | null>;
  /** Buy or extend a plan from the owner wallet, in the network's dollar token. tier: 1 Basic (12 or 36 months), 2 Pro, 3 Business (1 or 12). */
  buyPlan(o: { tier: 1 | 2 | 3; months: number; maxUsd?: string | number }): Promise<{ hash: Hex; plan: Awaited<ReturnType<Keep["plan"]>> }>;
  /** Swap into a token on Wintr's list (tokenOut omitted = the network's coin): GIGA DEX first on Robinhood Chain, the
   *  better of KyberSwap and Relay otherwise. Wintr's fee is the owner's plan's rate; quotedOut and minOut are after it. */
  swap(o: { tokenIn?: Address; tokenOut?: Address; amount: string | number; slippageBps?: number }):
    Promise<{ quotedOut: bigint; minOut: bigint } & Record<string, unknown>>;
  /** Bridge to this same vault address on another network (chain id), through Relay; refused unless the vault exists there. */
  bridge(o: { toChain: number; token?: Address; amount: string | number; slippageBps?: number; toRpc?: string }):
    Promise<{ quotedOut: bigint; minOut: bigint; seconds: number | null } & Record<string, unknown>>;
  creatorPools(): Promise<{ pool: Address; kind: "cl" | "classic"; feeBps: number }[]>;
  /** Collect a GIGA creator pool's fees into the vault (sent from the owner wallet). */
  collectCreatorFees(pool: Address): Promise<{ hash: Hex }>;
  trust(app: Address, on?: boolean): Promise<SubmitResult>;
  signMessage(text: string, validForSeconds?: number): Promise<SubmitResult>;
  waiting(o?: { blocks?: bigint; step?: bigint }): Promise<Waiting[]>;
  run(p: Waiting): Promise<{ hash: Hex }>;
  cancel(id: Hex): Promise<{ hash: Hex }>;
  freeze(seconds?: number): Promise<{ hash: Hex }>;
  guard(action: number, arg?: Hex): Promise<{ hash: Hex }>;
  guardFreeze(seconds?: number): Promise<{ hash: Hex }>;
  guardCancel(id: Hex): Promise<{ hash: Hex }>;
  pendingSignature(): unknown | null;
  /** The signing record, to move this vault's signing to another machine (send or skip a waiting signature first). */
  exportRecord(): SigningRecord | null;
  /** Merge another machine's exportRecord(); this stateDir then signs for the vault. */
  importRecord(r: SigningRecord): void;
  resend(): Promise<unknown>;
  skip(): Promise<{ hash: Hex }>;
  setGuardian(guardian: Address): Promise<SubmitResult>;
  guardianState(): Promise<{ guardian: Address; guardianUntil: bigint }>;
  guardianFreeze(seconds?: number): Promise<{ hash: Hex }>;
  guardianUnfreeze(): Promise<{ hash: Hex }>;
  guardianCancel(id: Hex): Promise<{ hash: Hex }>;
  guardianStopHandover(): Promise<{ hash: Hex }>;
  /** Vault version 10: as the guardian, approve a change of control (arg: the new phrase's key for "recovery", else the address). */
  guardianApprove(what: "recovery" | "handover" | "guardian" | "upgrade" | "claim" | "safe", arg: Hex | Address): Promise<{ hash: Hex }>;
  guardianVetoRecovery(): Promise<{ hash: Hex }>;
  guardianExit(): Promise<{ hash: Hex }>;
  /** The key a recovery to `phrase` installs (what a guardian approves with guardianApprove("recovery", key)). */
  recoveryKeyFor(phrase: string): Promise<Hex>;
  /** The owner wallet starts replacing the phrase. With a guardian (approval first): 7 days, the vault frozen, the old phrase can't sign (version 11+/12+). Without: 30 days. */
  startRecovery(phrase: string): Promise<{ hash: Hex }>;
  /** The owner wallet, once the recovery's time has passed: the new phrase becomes the vault's key. */
  finishRecovery(): Promise<{ hash: Hex }>;
  /** Vault version 10: the owner wallet starts the panic exit (a safe address at least 7 days old; can't be undone). */
  startExit(): Promise<{ hash: Hex }>;
  sweep(o?: { tokens?: Address[]; nfts?: { address: Address; id: bigint | number }[]; multis?: { address: Address; id: bigint | number }[] }): Promise<{ hash: Hex }>;
  v10State(): Promise<{ exitAt: bigint; exitTo: Address; recoveryApproved: boolean }>;
  describe(calls: Call[]): string[];
}
/** stateDir's record is behind this machine's mark (restored from an older copy): nothing is signed. */
export declare class RecordRolledBack extends Error {
  recordHigh: bigint; markHigh: bigint; markFile: string;
}


/** Private network (mixnet.js): the SDK's requests through the Nym mixnet. Needs @nymproject/mix-fetch and Node 22+. */
export type Leak = { at: number; kind: "fetch" | "http" | "blocked"; host: string; what: string };
export declare function usePrivateNetwork(opts?: { tunnel?: Record<string, unknown>; warm?: string }): Promise<typeof fetch>;
export declare function startMixnet(opts?: { tunnel?: Record<string, unknown>; warm?: string }): Promise<typeof fetch>;
export declare function stopMixnet(): Promise<void>;
export declare const mixnetFetch: typeof fetch;
/** Hosts that must only be reached through the mixnet. */
export declare function route(...hosts: (string | string[])[]): void;
export declare function routed(): string[];
/** Detects (and with failClosed, refuses) requests to routed hosts that skip the mixnet. Returns a reader of the leaks. */
export declare function guardBypass(o?: { failClosed?: boolean; onLeak?: (l: Leak) => void }): () => Leak[];
export declare function leaksSeen(): Leak[];
