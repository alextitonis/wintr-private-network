# wintr-vault

Wintr vaults from Node, for AI agents and scripts: create a vault, send, call apps, set the everyday limit, trust apps,
run or cancel waiting actions, freeze (with the owner wallet or with the phrase alone), and sign messages (ERC-1271).

- App: https://www.wintrvault.com
- Whitepaper (how it works): https://www.wintrvault.com/how
- Agent skill: [SKILL.md](SKILL.md) (also at https://www.wintrvault.com/skill.md)
- Without the website or this SDK: [CONTRACTS.md](CONTRACTS.md), the contracts directly with any tool (also at https://www.wintrvault.com/contracts.md)

```sh
npm install wintr-vault
```

```js
import { Keep, newPhrase } from "wintr-vault";

const phrase = newPhrase();                                   // the second key: write it down
const { vault } = await Keep.create({ chain: "base-sepolia", ownerKey, phrase, delaySeconds: 172800 });
const keep = await Keep.open({ chain: "base-sepolia", vault, ownerKey, phrase });
// or the owner wallet from its recovery phrase (MetaMask & co, 12-24 words): ownerMnemonic, ownerIndex (0 = first account)
await keep.send({ to: "0x…", amount: "0.01" });               // "done" within the everyday limit, else "queued"
```

**Getting out fast (vault version 8+).** Name a safe address of your own (a hardware wallet, your exchange account): sends
to it go at once even with a delay, while everything else still waits, so a thief holding both keys could only move funds
there. Setting it waits out the delay; removing it is instant.

```js
await keep.setSafeAddress("0x…");                             // waits out the delay once
await keep.exitToSafe({ tokens: ["0x…"] });                   // everything unlocked, at once
```

The phrase signs with one-time keys (ERC-8553): each key signs once and commits to the next. The package writes what a
key signed to `stateDir` (default `.keep`, on a local disk: not a network drive or a synced folder) **before** the signature exists, so after a crash the only options are to send
that same action again (`resend()`) or use the key up (`skip()`), never to sign something different with it.
The record keeps the last 64 keys used, and a lock file stops two processes on one machine from signing at once.

A `stateDir` that never signed for a vault refuses to sign: the phrase may have signed elsewhere (the website, another
machine) without sending it. Send or skip any waiting signature there, then pass `newDevice: true` to `Keep.open` once,
or carry the record over with `importRecord(other.exportRecord())`. Each machine also keeps a mark of the highest key it
signed, outside `stateDir` (`markDir`, default `~/.wintr/marks`): a record restored from an older backup is refused
(`RecordRolledBack`) instead of signing a one-time key twice. Never restore `stateDir` from a backup; import the newest record. A vault made with `Keep.create` (same `stateDir`)
needs neither. What this protects against, and what it doesn't: [SECURITY.md](SECURITY.md).

**Lost the phrase (recovery).** The owner wallet sets a new vault phrase: `await keep.startRecovery(newPhrase)`, then after the wait `await keep.finishRecovery()`. With a guardian, the guardian approves first: `guardian.guardianApprove("recovery", await keep.recoveryKeyFor(newPhrase))`. From vault version 11 a guarded recovery takes 7 days and freezes the vault until it finishes or the guardian vetoes it (`guardianVetoRecovery()`); from version 12 the old phrase can't sign anything meanwhile and sends to the safe address wait too. Without a guardian it takes 30 days and any old-phrase signature cancels it.

**Owner wallet from a recovery phrase.** `ownerMnemonic` (12-24 words) and `ownerIndex` give the same account as MetaMask (m/44'/60'/0'/0/n), so a wallet made there opens the same vault here and on wintrvault.com (Import). The vault phrase must be a different secret: `create` and `open` raise `SamePhrase` when the vault phrase is also the owner wallet's recovery phrase (`allowSamePhrase: true` only to sign the change of phrase).

**Swaps and bridges.** `keep.swap({ tokenIn, tokenOut, amount })` swaps into a token on Wintr's list (`keep.tokens()`, rug-checked daily; `tokenOut` omitted = the network's coin), run by the vault's own `swap`, which refuses less than the minimum. `keep.bridge({ toChain, token, amount })` moves coins or listed tokens to this same vault address on another network, only if the vault exists there; it's a move out of the vault, so it waits out the delay unless the bridge contract is trusted. On Robinhood Chain swaps go through GIGA DEX first; when it has no route or pays far less, and on every other network, through the better of KyberSwap and Relay. Bridges use Relay. Quotes come through wintrvault.com (`/api/quote`, up to 15 a minute), so you need no Relay key; the SDK checks every route before signing.

**Plans and fees.** Swaps and bridges carry Wintr's fee: 0.25% on Free, 0.20% on Basic, 0.10% on Pro, 0.05% on Business. The plan belongs to the owner wallet and is read on chain: `await keep.plan()`. Buy one with `await keep.buyPlan({ tier: 2, months: 1, maxUsd: 29 })` (1 Basic, 2 Pro, 3 Business), paid by the owner wallet in the network's dollar token. Vaults made since plans take the fee inside their own `swap`; `quotedOut` and `minOut` are always after it. Scam checks for your own app have their own HTTP API: https://www.wintrvault.com/build/api.

**Files and heir release.** `const f = keep.files(); await f.open()` (needs the phrase), then `f.put({ name, bytes })`, `f.list()`, `f.get(id)`, `f.shareLink(id)`, `f.remove(id)`: encrypted here, stored on Arweave, the same format as wintrvault.com. Uploads need `npm i @ardrive/turbo-sdk`. Leave files to the vault's heir with `f.leaveToHeir([ids])` once the heir has accepted (`acceptAsHeir({ account, vault, chainId })` from their wallet); after their claim they read them with `keep.files().inherited()`. Share a file with another vault with `f.shareWith(vaultAddress, id)` (locked to that vault's key; `f.unshare(shareId)` stops it), and read what others shared with `f.sharedWithMe()`.

**Moving signing between an agent and the website.** One place signs at a time. `await keep.moveOut({ passcode })` returns a wintrvault.com move link (open it there and type the passcode); this stateDir then refuses to sign (`MovedAway`). To bring it back, make a move link on the site (Security, Move to another device) and run `await Keep.moveIn({ link, passcode, ownerKey })`: it never signs a key the site already used. Send or skip any waiting signature before moving.

CLI: `npx wintr-vault` (settings from `KEEP_CHAIN`, `KEEP_VAULT`, `KEEP_OWNER_KEY` or `KEEP_OWNER_MNEMONIC` + `KEEP_OWNER_INDEX`, `KEEP_PHRASE`, `KEEP_STATE_DIR`, `KEEP_MARK_DIR`,
and `KEEP_NEW_DEVICE=1` for the first signature from a new state dir).
Networks: `base-sepolia`, `sepolia` (Ethereum), `arbitrum-sepolia`, `bsc-testnet`, `robinhood-testnet`, `ink-sepolia` and `berachain-bepolia` (the WintrVault version 1 factory `0xF79dA570e948e4323DbAE83edE29CB06a936e327` on
each; new vaults start on the latest version); or pass
`{ chain, factory, rpc }` for your own.

For agents, see [SKILL.md](SKILL.md): how to give an agent a wallet it can use day to day without being able to lose
everything at once, and what that does and doesn't protect against.

Embed a vault on your site (read-only widget: balance, status, Deposit, Open in Wintr):

```html
<div data-wintr-vault="0xYourVault" data-wintr-chain="84532"></div>
<script src="https://www.wintrvault.com/embed.js" async></script>
```

Options: `data-wintr-theme="dark"`, `data-wintr-width`; leave the vault empty for a "Create a vault" card; or
`Wintr.mount(element, { vault, chain })` from code. Demo: https://www.wintrvault.com/embed-demo.html

Tests: `npm test` against a local fork of a network Wintr is on, e.g. Ethereum Sepolia
(`anvil --fork-url https://ethereum-sepolia-rpc.publicnode.com --chain-id 31337 --port 8547`).

Free on testnet (no setup fee, gas only). Not audited: testnet only until an independent review.
