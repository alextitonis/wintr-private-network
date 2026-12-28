# Wintr vault: security model

What the vault guarantees, what it assumes, and what is still open. Covers the contracts (version 7), the web app and
the `wintr-vault` SDK. Status: **beta, testnet**. An independent review of version 7 returned *ITERATE*: it is not a
production security approval.

## The two keys

| Key | What it is | Algorithm |
|---|---|---|
| A | the owner wallet | ECDSA (classical) |
| B | a chain of one-time keys from a 24-word phrase (ERC-8553): key #i signs once and names key #i+1 | WOTS, hash-based (post-quantum) |

Key #i of a vault on a network is `keyHash(seed, chainId, vault, i)`, with `seed = keccak256("Keep v1|" + phrase)`.

## What the contracts guarantee

- **Moving anything needs both keys.** `submit` is sent by key A and carries key B's signature over a digest that binds the
  chain id, the vault, the key index and key hash, the calls, a deadline and the next key.
- **Moves wait out the delay** (0–30 days), unless they only add protection, or fit the everyday limits or the dollar
  budget, or only call trusted apps within them. Either key alone can cancel a waiting move or freeze the vault.
- **A safe address goes at once** (version 8). The owner may name one address of their own; sends of coins, tokens and
  NFTs to it skip the delay (a batch runs at once only if every call in it is such a send or another instant call).
  Setting or changing it waits out the delay, so someone holding both keys can't point it at themselves quickly;
  clearing it is instant. Both keys are still needed for every send to it. The trade-off: whoever holds both keys can
  empty the vault into the safe address without waiting, so it must be an address the owner alone controls.
  Like other instant calls, sends to it also go through while the owner's own freeze is on (only there; anything else
  is refused). Since version 9 it counts only in the ownership epoch it was set in (a handover, recovery or heir claim
  turns it off), sends to it wait while a guardian freeze is on (the guardian's freeze contains everything), and a
  batch that clears it can't use it in the calls after the clear. Whether a batch runs at once is decided when it is
  submitted (admission time), call by call in order; a queued batch is never re-judged.
- **Everyday spending is measured, not trusted.** What leaves is the real balance drop after the calls run. It counts
  against both the per-token limit and the dollar budget, which never add up.
- **One-time keys are enforced on chain.** Each signature consumes key #i and installs the next. A signature past its
  deadline still consumes the key but does nothing.
- **Upgrades are opt-in.** A vault moves to a new version only with both of its owner's keys, and only to a version the
  factory published. The factory owner can publish versions and set setup prices. It can't touch a vault.

## Authorities that are classical (not post-quantum)

Key B makes moving funds need a post-quantum signature, but these paths don't need key B. Anyone who breaks or steals
the keys behind them gets what they allow:

| Path | Who | Needs key B? | Limit |
|---|---|---|---|
| `startRecovery` / `finishRecovery` (lost phrase) | key A | no | 30 days; any key-B signature in between cancels it |
| heir: `startClaim` / `finishClaim` | the successor's wallet | no | only after the set inactivity, then 30 more days; the owner's activity resets it |
| guardian: `guardianAct` | the guardian's wallet | no | can only freeze, unfreeze, cancel a waiting move or a handover; never moves funds |
| handover: `completeHandover` | the new owner's wallet | no (it was started with both keys) | after the delay (at least 2 days); either current key cancels it |
| `cancel`, `freeze` | key A | no | protective only |
| factory publication | the factory owner | n/a | can't move a vault |

So the vault is **post-quantum for moving funds while key A and these classical paths stay safe**, not post-quantum
end to end. A quantum attacker who can forge key A can start a recovery. The owner sees it, and any key-B signature
during the 30 days stops it (alerts email you).

## The one-time key rule, and how the app and SDK keep it

A WOTS key must never sign two different digests. Two signatures from key #i can let someone forge a third one for
key #i, with a next key of their choosing. That would take over key B from that index on. Over the guard path, which
needs only key B, that is enough to freeze, cancel, or claim the key chain.

The contract can't stop a second signature that is never sent, so both the app and the SDK keep a **signing record**:

- **Write before signing.** What key #i will sign is recorded before the signature exists. In the SDK the write is
  fsynced and atomically renamed. Key #i then only ever re-produces that same signature (resend) or gets skipped
  (`Keep.skip`).
- **History, not just the latest.** The record keeps the last 64 keys used and the highest index ever used. If a node
  lags or a reorg shows an older index, the same signature comes back. A key at or below the highest used index with no
  entry is refused (`BehindChain`).
- **One signer at a time on a machine.** The SDK takes an exclusive lock file (`O_EXCL`, naming its process and machine).
  It fails closed: a lock is taken over only when it names a process on this machine that has exited. Age never frees
  it, and a lock from another machine or one that can't be read stays until a person deletes it (`LockHeld` says how).
  Each lock carries a random token and only its owner removes it. Taking over an abandoned lock happens under a
  second O_EXCL file (`.lock.recover`) and only if the lock is still the very one judged abandoned, so two recoveries
  can't remove a lock a third process has just taken (`npm run test:lock`: 8 processes contending while abandoned
  locks keep being planted). On Windows a lock file another process is deleting stays "delete pending" while anyone
  still has it open, and creating, reading or deleting it meanwhile fails with EPERM/EACCES/EBUSY: the SDK treats that
  as the lock being busy and retries (a create only takes the lock when it succeeds, so retrying never lets two in).
  Its own lock or recovery guard that Windows won't let it delete is retried for 2 s, then removed by its next
  acquisition. The app takes a Web Lock across the browser's tabs.
- **Keep `stateDir` on a local disk.** The lock relies on the local filesystem's exclusive create and on seeing the
  holder's process on this machine. A network drive (SMB, NFS) or a synced folder (OneDrive, Dropbox, iCloud Drive) can
  delay, duplicate or roll back the lock and the signing record between machines, so it isn't covered: use one local
  `stateDir` per machine, and move a vault between machines with `exportRecord()` / `importRecord()`. Tested on Linux
  (WSL) and Windows 11 (NTFS, Node 22 and 26).
- **A restored record can't sign again (rollback).** The record alone can't tell it was restored from an older copy:
  if a key signed something that never went out and the folder is then restored from a backup that predates it, the
  vault still waits on that key and the record has forgotten the signature, so it could sign something else with the
  same one-time key. Since 0.6.3 each machine also keeps a mark of the highest key it signed for the vault, outside
  `stateDir` (`markDir`, default `~/.wintr/marks`), written before every signature like the record. A record behind its
  mark is refused (`RecordRolledBack`); a damaged mark fails closed. The way back is importing the newest record
  (`importRecord`), then `resend()` or `skip()`. Not covered: restoring the folder and the mark together (a full-disk or
  home-folder backup); records move between places with `exportRecord()` / `importRecord()`, never from a backup.
  `npm run test:rollback` (a local fork) shows the gap without the mark and the refusal with it.
- **New devices must confirm.** A browser or `stateDir` that never signed for the vault refuses to sign until the owner
  confirms that no other device holds an unsent signature: the app asks once; the SDK needs `newDevice: true` or an
  imported record. A device that created or set up the vault, or received it by a move, already knows.
- **Moving devices.** The app's *Move to another device* refuses while a signature is unsent. It carries the highest
  key used on every network, and the old device stops signing for the vault. The SDK has `exportRecord()` /
  `importRecord()`; an import that used one key for a different signature than the local record is refused whole
  (`RecordConflict`), never merged quietly.

## What is still open

- **Two devices used at once without the move flow.** If the same phrase is typed on two devices and the owner wrongly
  confirms the new-device check, both could sign key #i. The record is local; there is no shared reservation yet.
- **Restoring an old backup of the record**, or clearing browser storage, loses history. The highest-index check
  protects against the chain going back, not against the record going back.
- **Rollback and reorg** are handled by resending the recorded signature, but no adversarial reorg test exists yet.
- **The classical paths above.**
- **No production audit.** Version 7 had one independent private review (verdict ITERATE) and internal reviews.

## Reporting

Report vulnerabilities privately to @alextitonis on X. Please don't post them publicly before they're fixed.
