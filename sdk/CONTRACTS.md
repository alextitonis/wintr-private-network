# Using a Wintr vault directly with the contracts

Everything a Wintr vault does is on chain. The website (https://www.wintrvault.com) and this SDK are conveniences: if both
disappeared, you could still create, use, freeze and recover a vault with any Ethereum tool (cast, ethers, viem, a
script in another language). This page is everything you need for that.

Independently reviewed (version 9, within the review's scope); the reviewer's production hold is still open. Try the
test networks first, and on a mainnet keep to amounts you could afford to lose until that hold is lifted.

## Addresses (the same on every network)

| Contract | Address |
|---|---|
| Factory, WintrVault version 1 (new vaults on the test networks) | `0xF79dA570e948e4323DbAE83edE29CB06a936e327` |
| Vault core, WintrVault version 1 (what new vaults run on every test network, with the third review's fixes, 12-24) | `0x11934F628bdf6216C71b9642100FD34a305997c1` |
| Plans: who has which plan, its price and fees | `0xea5ad3BE70d743FF6355Abdd1e8a0ab1604c8E72` |
| NFT market on the test networks (version 4; the seller's plan sets the fee, which can't rise under a listing; new code needs 1 hour's notice there, 7 days on real networks) | `0xc09cB2c04936ADe74eFC3E8B81655D5E9bfc406F` |
| NFT market, version 3 (12-23): take listings and offers back there | `0xbf6738dB9E8ac03148C58169BF6645C7B1605762` |
| Vault core, WintrVault version 1, the second review's fixes and plans (12-23); a locked NFT could still be approved to someone | `0x829073C50C50B2eB9a031E1d6ec1E5A74b686B15` |
| Vault core, WintrVault version 1, the second review's fixes without plans (12-23) | `0x77ed45d63A0588C87f46D5D14A3C2B6fD952f5b8` |
| Vault core, WintrVault version 1, the build of 12-21. **Move vaults off it:** a contract that receives a payment or an NFT from the vault could empty it. Retired on 25 December 2026: no vault can move to it any more | `0xf71aA96A65196FA30585cd11534038dfc44D3101` |
| Vault core, WintrVault version 1, an earlier build of the review fixes (12-21) | `0x634F933eC3A8D31466e172B10A231c0ceEB1Cd22` |
| Vault core, WintrVault version 1 before the review fixes (the code of testnet version 12, renamed) | `0x9FE8D525D67B30b47474E0c5d572972424E8B7a1` |
| Testnet factory (Keep versions 3-12, and Base's version 9): its vaults keep working; it answers `isKeep()` and `keepVersion()` | `0x04C69631C81544AB3DDe3da9582550782C4f74Bb` |
| Vault core, version 9 (what new vaults run on Base): the safe address, bound to the owner | `0x8A381811992052C8E3f610b36B6480e9286c7BD5` |
| Vault core, testnet version 12: during a guardian-approved recovery the old phrase can't sign and sends to the safe address wait too | `0x45A8EA6b94842C159AbCA0C3Bc55c8BAD5E44997` |
| Vault core, version 11: a guardian-approved phrase recovery takes 7 days and freezes every outgoing move until it finishes or the guardian vetoes it | `0x6f77847F9FE0A1e6272deD376188D59c688A3039` |
| Vault core, version 10: guardian approval for every change of control, the panic exit | `0xB0f5F883aa2155193046dCEcB4B3550C5060409a` |
| Vault core, version 8 | `0x2fA152f26434Ae6C161B7966A09e450Db5CdA689` |
| Vault core, version 7 | `0x083E493BA04102BEf0039Faf015E7f72faF7cEBc` |
| Vault core, version 6 | `0xD718bD7DEF6e4BdF72cee2242C8d0A99CcF9FE24` |
| Vault core, version 5 | `0xac8696b8F97DC51748D21939f4cbAC137EAFA1fE` |
| Vault core, version 4 | `0x6a267335c3EAc4fAC898eBB9E1559377e88be59b` |
| Vault core, version 3 (the factory's first version) | `0x2Ef95d62B6b33bF478A4B052F9CF6B025462f988` |

Networks: Base Sepolia (84532), Ethereum Sepolia (11155111), Arbitrum Sepolia (421614), BNB Smart Chain Testnet (97),
Robinhood Chain Testnet (46630), and Base (8453). Source code is verified on each network's explorer. The vault's ABI
is in this package (`wintr-vault/abi.js`, `keepAbi` and `factoryAbi`) and on the explorers.

A vault is a small proxy. Its own address is what you send funds to and call. On explorers version 1's contracts show WintrVaultFactory, WintrVault, WintrVaultRules, WintrVaultAssets and
WintrVaultLife (the testnet factory's: KeepFactory, Keep, KeepRules, KeepAssets, KeepLife);
"Keep v1" and "Keep.submit" below are fixed labels inside the key derivation and the digests, not the product name.

## The two keys

- **Key A, the owner wallet.** Any normal wallet. It sends every transaction that moves value (`msg.sender` must be
  the vault's `owner()`).
- **Key B, the phrase.** 24 words (BIP-39 English). They are never a wallet key: they seed a chain of one-time
  Winternitz keys (ERC-8553). Each key signs exactly one action and names the next key. The vault stores only the
  hash of the current key (`key()`) and its position (`index()`).

Every send needs both: the owner wallet sends the transaction, and the current one-time key signs that exact action.

## Deriving the one-time keys from the phrase

All hashes are keccak256; `||` is byte concatenation.

```
seed      = keccak256("Keep v1|" + the 24 words in lowercase, joined by single spaces)     (UTF-8 bytes)
ctx_i     = keccak256(abi.encode(uint256 chainId, address vault, address vault, uint64 i))  = vault.keyContext(i)
sk[i][j]  = keccak256(seed || ctx_i || uint8(j))                    for j = 0..66   (32 + 32 + 1 bytes)
step(x)   = keccak256(ctx_i || uint8(j) || uint8(s) || x)            s = step number (32 + 1 + 1 + 32 bytes)
pk[i][j]  = sk[i][j] stepped 15 times (s = 0..14)
keyHash_i = keccak256(pk[i][0] || ... || pk[i][66])                 (67 × 32 bytes)
```

The key for position `i` exists only on one network and one vault (the context binds chain id and vault address), so
the same phrase gives every network its own key chain.

## Signing a digest with key i

```
digits(digest): the 64 nibbles of the 32-byte digest, high nibble first, then a checksum
                csum = Σ (15 − nibble) over those 64 nibbles, appended as 3 nibbles: (csum>>8)&15, (csum>>4)&15, csum&15
sig[j]        = sk[i][j] stepped digits[j] times (s = 0 .. digits[j]−1)          → 67 × bytes32
```

The contract checks it by stepping each `sig[j]` from `digits[j]` up to 15 and comparing the hash of the 67 ends with
`key()`. In JavaScript you can use this package's implementation directly:

```js
import { seedOf, keyHash, sign } from "wintr-vault/wots.js";
const seed = seedOf(phrase);
const key0 = keyHash(seed, chainId, vault, 0n);
const sig  = sign(seed, chainId, vault, index, digest);   // never twice with one index: see below
```

## The digests

The vault exposes both as views, so you can read the exact digest instead of computing it:

```
vault.submitDigest(Call[] calls, uint64 deadline, bytes32 nextKey)
  = keccak256(abi.encode(keccak256("Keep.submit"), chainId, vault, index(), key(), keccak256(abi.encode(calls)), deadline, nextKey))

vault.guardDigest(uint8 action, bytes32 arg, uint64 deadline, bytes32 nextKey)
  = keccak256(abi.encode(keccak256("Keep.guard"), chainId, vault, index(), key(), action, arg, deadline, nextKey))
```

`Call` is `(address to, uint256 value, bytes data)`. `nextKey` is `keyHash` for `index() + 1`. `deadline` is a unix time;
past it, the key is used up and nothing happens, so a late signature never leaves a key half-spent.

## Create a vault

```sh
F=0xF79dA570e948e4323DbAE83edE29CB06a936e327   # WintrVault version 1
N=$(cast call $F "nextIndex(address)(uint256)" $OWNER --rpc-url $RPC)
VAULT=$(cast call $F "predict(address,uint256)(address)" $OWNER $N --rpc-url $RPC)
# key0 = keyHash(seed, chainId, VAULT, 0)
FEE=$(cast call $F "prices()(uint128,uint128,uint128,uint128,uint128,uint128)" --rpc-url $RPC | sed -n 2p)   # setup fee in wei (0 on testnets)
cast send $F "create(bytes32,uint64,address,bool)" $KEY0 172800 0x0000000000000000000000000000000000000000 false \
  --value $FEE --private-key $OWNER_KEY --rpc-url $RPC
```

Arguments: first key hash, delay in seconds (at most 30 days; 0 = none), a delegate.xyz delegate (or zero), and whether
to pay the fee in USDC instead of the native coin. The vault lands at the predicted address, which is the same on every
network for the same owner and vault number: run `create` on another network (with that network's `key0`) to set the
same vault up there.

## Moving anything: `submit`, then maybe `run`

Everything that moves value or changes a setting is a list of calls, most of them calls from the vault to itself:

| Self-call | What it does |
|---|---|
| `sendEth(address to, uint256 amount)` | send the native coin |
| `sendToken(address token, address to, uint256 amount)` | send an ERC-20 |
| `sendNft(address token, address to, uint256 id)` / `send1155(address,address,uint256,uint256,bytes)` | send NFTs |
| `swap(address tokenIn, uint256 amountIn, address tokenOut, uint256 minOut, address router, bytes data)` | swap through any router; the approval is removed in the same call. From the plans version on, Wintr's fee (0.25% to 0.05% by the owner's plan, 1% at most) comes out of what it returns, and `minOut` is what the vault keeps |
| `setDelay(uint64)`, `setDailyLimit(address token, uint128)`, `setTrusted(address app, bool)` | settings |
| `setDailyUsd(uint128 usd6)`, `setUsdRate(address token, uint256 rate)` | version 5: a daily budget in dollars; `rate` = USD (6 decimals) per base unit × 1e18, e.g. ETH at $3,000 = `3000e6` |
| `setOneTime(address token, uint128 amount, uint64 until)` | version 5: one send over the everyday limit, once, before `until` |
| `lockToken(address,uint128,uint64)`, `lockNft(address,uint256,uint64)`, `lock1155(address,uint256,uint128,uint64)` | locks (only grow). While one runs, no direct call to that contract but `approve`, and no ERC-1271 signature for it |
| `signMessage(bytes,uint64)`, `signTypedData(bytes32,uint64)`, `unsign(bytes32)` | ERC-1271 signatures |
| `setGuardian(address)`, `setSuccessor(address,uint64)`, `setDelegate(address)`, `startHandover(address)` | people |
| `unfreeze()` | clear the owner's freeze timer (both keys; not the guardian's, and not the freeze of a guardian-approved recovery) |
| `upgradeToAndCall(address impl, bytes)` | move to a version the factory published |

A call to another contract (an app) is a `Call` with `to` = that contract. Moving assets around the send functions
(`transfer`, `transferFrom`, `setApprovalForAll`, `permit`, …) is refused; a plain `approve` is allowed and reset to
zero when the batch ends. While one of the owner's locks on a contract runs, any other direct call to it is refused.
`setSafeAddress` needs an address that takes plain payments; `setGuardian` clears the safe address unless it is the new
guardian itself.

```sh
# 1. calls, deadline, next key
CALLS="[($VAULT,0,$(cast calldata 'sendEth(address,uint256)' $TO 10000000000000000))]"
DL=$(( $(date +%s) + 3600 ))
# NEXT = keyHash(seed, chainId, VAULT, index + 1)
# 2. the digest, signed by the current one-time key (index = vault.index())
DIGEST=$(cast call $VAULT "submitDigest((address,uint256,bytes)[],uint64,bytes32)(bytes32)" "$CALLS" $DL $NEXT --rpc-url $RPC)
# SIG = sign(seed, chainId, VAULT, index, DIGEST)  → 67 bytes32, as [0x…,0x…,…]
# 3. the owner wallet sends it
cast send $VAULT "submit((address,uint256,bytes)[],uint64,bytes32[],bytes32)" "$CALLS" $DL "$SIG" $NEXT \
  --private-key $OWNER_KEY --rpc-url $RPC
```

It runs at once when the vault has no delay, when every call only adds protection (locks, a longer delay, a lower
limit or budget, a higher price, clearing a one-time allowance, untrusting, `unfreeze`, `signMessage`), or when it fits
the everyday limit (plus a live one-time allowance) or the dollar budget (every everyday send counts against both, so they never add up), or only uses trusted apps. Otherwise it
is **queued**: the `Queued(opHash, epoch, index, readyAt, calls)` event says when. After `readyAt` and within 30 days,
the owner wallet runs it with the same calls and that index:

```sh
cast send $VAULT "run((address,uint256,bytes)[],uint64)" "$CALLS" $INDEX --private-key $OWNER_KEY --rpc-url $RPC
```

## Stopping things

| Who | Call | Effect |
|---|---|---|
| Owner wallet | `cancel(bytes32 opHash)` | cancel a waiting batch |
| Owner wallet | `freeze(uint64 seconds)` | freeze (up to a year; only extends) |
| Owner wallet | `ping()` | "still here": resets the heir's clock |
| Phrase alone, sent by **any** wallet | `guard(uint8 action, bytes32 arg, uint64 deadline, bytes32[] sig, bytes32 nextKey)` | 1 cancel (`arg` = opHash), 2 freeze (`arg` = seconds), 3 "still here", 4 stop a handover. Any of them also cancels a phrase reset and an heir's claim |
| Guardian wallet | `guardianAct(uint8 action, bytes32 arg)` | 1 cancel, 2 freeze (the owner's keys can't lift it early), 4 stop a handover, 5 clear every freeze timer (owner's and guardian's; a guardian-approved phrase recovery keeps the vault frozen until it finishes or 11 stops it), 6 approve a recovery's new key, 7 a handover's recipient, 8 a new guardian, 9 a version, 10 an heir's claim, 11 stop a recovery (VETO_RECOVERY), 12 start the panic exit, 13 approve a new safe address (fixed version 1 core) |

`guard` is signed over `guardDigest` and can be sent from any wallet, so a stolen owner wallet can't stop you from
freezing your own vault.

## Recovery and inheritance

- **Lost phrase:** the owner wallet calls `startRecovery(bytes32 newKey, uint64 index)`, where `index` is the vault's index now
  and `newKey` is key `index + 1` of a NEW phrase (builds before 12-23: `startRecovery(bytes32 newKey)`), waits and calls `finishRecovery()`. How long depends on the guardian:
  - **No guardian: 30 days.** Any use of the old phrase in between cancels it.
  - **With a guardian (version 10 and later):** the guardian first approves `newKey` (`APPROVE_RECOVERY`), or
    `startRecovery` reverts. From version 11 the wait is **7 days**, and the vault is frozen until it finishes: no
    outgoing move, and from version 12 the old phrase can't sign at all (so it can't cancel the recovery or shift the
    key index). Only the guardian can stop it (`VETO_RECOVERY`).
- **A signature that can't run** (frozen token, refused transfer, passed deadline): `skip(calls, deadline, sig, nextKey)`
  uses the key up without running anything. Never sign something else with that key instead.
- **Heir:** after `setSuccessor(heir, inactivity)` (≥ 90 days), the heir calls `startClaim(newKey)` once the owner has
  been inactive that long, waits 30 days, then `finishClaim()`. Any owner activity cancels it.
- **Handover:** `startHandover(to)` (both keys), then after the delay (at least 2 days) the new owner calls
  `completeHandover(newKey, index)` with their own first key.

## Reading a vault

`owner()`, `index()`, `key()`, `epoch()`, `delay()`, `frozenUntil()`, `isFrozen()`, `readyAt(bytes32)`,
`dailyLimit(address)`, `trusted(address)`, `lockedAmount(address)`, `guardian()`, `successor()`, `recoveryAt()`,
`handoverTo()`, `vaultVersion()` (`keepVersion()` on a testnet-factory vault), `implementation()`. Waiting batches are the `Queued` events whose `readyAt(opHash)` is
still non-zero.

## Rules that keep the phrase safe

1. **Never sign two different digests with one index.** Two signatures from one one-time key can let an attacker forge
   a third. Write down (index, digest) BEFORE you release a signature; if it doesn't go through, send that same
   signature again or `skip` it, never sign anything else at that index.
2. **One signer at a time.** Two devices signing from the same phrase can each use the same index.
3. **Fresh phrase for recovery.** A recovery must use a phrase never used before by that vault.
4. Keep the phrase offline. It is the whole second key.

This package does all of this for you (it keeps the signing record on disk); the website keeps it in the browser.
