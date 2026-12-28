#!/usr/bin/env node
// wintr-vault CLI (also installed as keep-vault). Settings from the environment (never pass keys as arguments: they end up in shell history):
//   KEEP_CHAIN (default base-sepolia), KEEP_VAULT, KEEP_OWNER_KEY (or KEEP_OWNER_MNEMONIC + KEEP_OWNER_INDEX), KEEP_PHRASE, KEEP_STATE_DIR (default .keep), KEEP_MARK_DIR (default ~/.wintr/marks), KEEP_RPC, KEEP_NEW_DEVICE=1 (first signature from a new stateDir)
import { Keep, newPhrase } from "./index.js";

const [cmd, ...args] = process.argv.slice(2);
const env = process.env;
const opt = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
const big = (_k, v) => (typeof v === "bigint" ? v.toString() : v);
const out = (v) => console.log(JSON.stringify(v, big, 2));
const open = () => Keep.open({ chain: env.KEEP_CHAIN, vault: env.KEEP_VAULT, ownerKey: env.KEEP_OWNER_KEY, ownerMnemonic: env.KEEP_OWNER_MNEMONIC, ownerIndex: env.KEEP_OWNER_INDEX, phrase: env.KEEP_PHRASE,
  stateDir: env.KEEP_STATE_DIR, markDir: env.KEEP_MARK_DIR || undefined, rpc: env.KEEP_RPC, newDevice: env.KEEP_NEW_DEVICE === "1" });

const HELP = `wintr-vault <command>
  new-phrase                          print a fresh 24-word phrase (write it down; keep a copy with a human)
  create [--delay 172800]             create a vault (KEEP_OWNER_KEY + KEEP_PHRASE); prints its address
  status [--token 0x…]                owner, key index, delay, frozen, balance, everyday limits
  send --to 0x… --amount 0.01 [--token 0x…]
  limit --amount 0.1 [--token 0x…]    everyday limit (lowering is instant, raising waits out the delay)
  trust --app 0x… [--off]             trust an app (waits out the delay) or stop trusting it (instant)
  call --to 0x… --data 0x… [--value 0]   (value in wei)
  waiting                             actions waiting out the delay
  run --id 0x…                        run a waiting action whose delay has passed
  cancel --id 0x…                     cancel a waiting action (owner wallet)
  freeze [--seconds 604800]           freeze (owner wallet)
  guard-freeze [--seconds 604800]     freeze with the phrase alone, from any wallet
  guard-cancel --id 0x…               cancel a waiting action with the phrase alone
  resend | skip                       finish a signature that didn't go through (send it, or use the key up)
  move-out --passcode P               hand signing to wintrvault.com: prints a move link (this stateDir stops signing)
  move-in --link L --passcode P       take signing back from a site move link (KEEP_VAULT not needed)
  set-guardian --address 0x…          make 0x… the guardian (address 0x0…0 removes it); waits out the delay
  guardian-freeze [--seconds 604800]  as the guardian (KEEP_OWNER_KEY = the guardian's key): freeze; the owner's keys can't lift it
  guardian-unfreeze | guardian-cancel --id 0x… | guardian-stop-handover`;

try {
  switch (cmd) {
    case "new-phrase": console.log(newPhrase()); break;
    case "create": out(await Keep.create({ chain: env.KEEP_CHAIN, ownerKey: env.KEEP_OWNER_KEY, ownerMnemonic: env.KEEP_OWNER_MNEMONIC, ownerIndex: env.KEEP_OWNER_INDEX, phrase: env.KEEP_PHRASE,
      delaySeconds: Number(opt("delay") ?? 172800), rpc: env.KEEP_RPC, stateDir: env.KEEP_STATE_DIR || undefined, markDir: env.KEEP_MARK_DIR || undefined })); break;
    case "status": out(await (await open()).state({ tokens: opt("token") ? [opt("token")] : [] })); break;
    case "send": out(await (await open()).send({ to: opt("to"), amount: opt("amount"), token: opt("token") })); break;
    case "limit": out(await (await open()).setDailyLimit({ amount: opt("amount"), token: opt("token") })); break;
    case "trust": out(await (await open()).trust(opt("app"), !args.includes("--off"))); break;
    case "call": out(await (await open()).callApp({ to: opt("to"), data: opt("data"), value: opt("value") ?? "0" })); break;
    case "waiting": out(await (await open()).waiting()); break;
    case "run": { const k = await open(); const p = (await k.waiting()).find((x) => x.id === opt("id")); if (!p) throw new Error("not waiting"); out(await k.run(p)); break; }
    case "cancel": out(await (await open()).cancel(opt("id"))); break;
    case "freeze": out(await (await open()).freeze(Number(opt("seconds") ?? 604800))); break;
    case "guard-freeze": out(await (await open()).guardFreeze(Number(opt("seconds") ?? 604800))); break;
    case "guard-cancel": out(await (await open()).guardCancel(opt("id"))); break;
    case "resend": out(await (await open()).resend()); break;
    case "skip": out(await (await open()).skip()); break;
    case "move-out": console.log(await (await open()).moveOut({ passcode: opt("passcode") })); break;
    case "move-in": { const k = await Keep.moveIn({ link: opt("link"), passcode: opt("passcode"), chain: env.KEEP_CHAIN, ownerKey: env.KEEP_OWNER_KEY,
      ownerMnemonic: env.KEEP_OWNER_MNEMONIC, ownerIndex: env.KEEP_OWNER_INDEX, stateDir: env.KEEP_STATE_DIR, markDir: env.KEEP_MARK_DIR, rpc: env.KEEP_RPC });
      console.log(`signing for ${k.vault} is here now`); break; }
    case "set-guardian": out(await (await open()).setGuardian(opt("address"))); break;
    case "guardian-freeze": out(await (await open()).guardianFreeze(Number(opt("seconds") ?? 604800))); break;
    case "guardian-unfreeze": out(await (await open()).guardianUnfreeze()); break;
    case "guardian-cancel": out(await (await open()).guardianCancel(opt("id"))); break;
    case "guardian-stop-handover": out(await (await open()).guardianStopHandover()); break;
    default: console.log(HELP);
  }
} catch (e) {
  console.error(e.shortMessage ?? e.message);
  process.exit(1);
}
