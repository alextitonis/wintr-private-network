/**
 * Wintr Files and heir release from the SDK: the same encryption as wintrvault.com (files made here open there and back).
 *  - files key Kf: random, kept on Wintr's server only wrapped by HKDF(phrase seed, salt = vault, "Wintr files v1");
 *  - each file: its own AES-256-GCM key, the name inside; the bytes go to Arweave (Turbo), encrypted;
 *  - heir: the heir's wallet signature makes an ML-KEM-768 + X25519 key pair; the owner wraps chosen file keys to it; the
 *    server releases them once the heir owns the vault (after their claim).
 * Uploads need the optional package @ardrive/turbo-sdk (npm i @ardrive/turbo-sdk).
 */
import { ml_kem768 } from "@noble/post-quantum/ml-kem.js";
import { x25519 } from "@noble/curves/ed25519.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { bytesToHex, hexToBytes } from "viem";
import { netFetch, privateNetworkOn } from "./mixnet.js";

const enc = new TextEncoder(), dec = new TextDecoder();
const subtle = () => globalThis.crypto.subtle;
const rand = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n));
const b64 = (u) => Buffer.from(u).toString("base64");
const unb64 = (s) => new Uint8Array(Buffer.from(s, "base64"));
const b64url = (u) => Buffer.from(u).toString("base64url");
const unb64url = (s) => new Uint8Array(Buffer.from(s, "base64url"));
const hex = (u) => Buffer.from(u).toString("hex");
const GATEWAYS = ["https://turbo-gateway.com", "https://arweave.net"];

const aes = (raw) => subtle().importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
async function seal(key, data) {
  const iv = rand(12);
  const ct = new Uint8Array(await subtle().encrypt({ name: "AES-GCM", iv }, key, data));
  const out = new Uint8Array(12 + ct.length); out.set(iv); out.set(ct, 12); return out;
}
const open = async (key, box) => new Uint8Array(await subtle().decrypt({ name: "AES-GCM", iv: box.slice(0, 12) }, key, box.slice(12)));

async function wrapKeyOf(seed, vault) {
  const base = await subtle().importKey("raw", seed, "HKDF", false, ["deriveKey"]);
  return subtle().deriveKey({ name: "HKDF", hash: "SHA-256", salt: enc.encode(vault.toLowerCase()), info: enc.encode("Wintr files v1") },
    base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

export const filesAuthMessage = (vault, chainId, at) =>
  `Wintr Files\nVault: ${vault.toLowerCase()}\nNetwork: ${chainId}\nSigned at: ${at}\n\nLets this browser list and change this vault's files for 30 minutes. Moves no funds.`;
export const heirKeyMessage = (vault, chainId) =>
  `Wintr heir key\nVault: ${vault.toLowerCase()}\nNetwork: ${chainId}\n\nSigning this makes your key for files left to you in this vault. The signature stays in this browser. Moves no funds.`;
/** SHA-256 of the ML-KEM-768 public key then the X25519 one (base64 in, hex out): what the messages below sign. */
export const keysFingerprint = (pub) => {
  const a = unb64(pub.mlkemPk), b = unb64(pub.x25519Pk);
  const u = new Uint8Array(a.length + b.length); u.set(a); u.set(b, a.length);
  return bytesToHex(sha256(u));
};
export const heirAcceptMessage = (vault, chainId, at, fingerprint) =>
  `Wintr heir: I accept\nVault: ${vault.toLowerCase()}\nNetwork: ${chainId}\nSigned at: ${at}\nKeys: ${fingerprint}\n\nRegisters my heir key for this vault's files. Moves no funds.`;
export const shareKeyBindMessage = (vault, fingerprint) =>
  `Wintr share key: these are mine\nVault: ${vault.toLowerCase()}\nKeys: ${fingerprint}\n\nLets other vaults lock files they share with this vault to these keys. Moves no funds.`;
const ownerAbi = [{ type: "function", name: "owner", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "successor", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] }];

export const shareKeyMessage = (vault) =>
  `Wintr share key\nVault: ${vault.toLowerCase()}\n\nSigning this makes the key that opens files other vaults share with this vault. The signature stays in this browser. Moves no funds.`;

function heirKeys(signature, vault, label = "Wintr heir key v1") {
  const okm = hkdf(sha256, hexToBytes(signature), enc.encode(vault.toLowerCase()), enc.encode(label), 96);
  const k = ml_kem768.keygen(okm.slice(0, 64));
  const xSk = okm.slice(64, 96);
  return { mlkemPk: k.publicKey, mlkemSk: k.secretKey, xPk: x25519.getPublicKey(xSk), xSk };
}
async function heirWrapKey(ss1, ss2, vault, label = "Wintr heir wrap v1") {
  const ikm = new Uint8Array(ss1.length + ss2.length); ikm.set(ss1); ikm.set(ss2, ss1.length);
  return aes(hkdf(sha256, ikm, enc.encode(vault.toLowerCase()), enc.encode(label), 32));
}

/** Files of one vault, for its owner (or, after a claim, its heir). Made by Keep#files(). */
export class VaultFiles {
  constructor({ account, vault, chainId, seed, api, pc }) { Object.assign(this, { account, vault, chainId, seed, api, pc }); this.auth = null; this.kf = null; }

  async #call(action, body = {}, auth = true) {
    if (auth && (!this.auth || Date.now() / 1000 - this.auth.at > 25 * 60)) {
      const at = Math.floor(Date.now() / 1000);
      this.auth = { vault: this.vault, chainId: this.chainId, at, signature: await this.account.signMessage({ message: filesAuthMessage(this.vault, this.chainId, at) }) };
    }
    const r = await netFetch(`${this.api}/api/files`, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ action, ...(auth ? { auth: this.auth } : {}), ...body }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || `Files: ${r.status}`);
    return d;
  }

  /** Opens the files key (made on first use); needs the phrase. Returns the list and the allowance. */
  async open() {
    if (!this.seed) throw new Error("the phrase is needed to open Files");
    const l = await this.#call("list");
    if (l.key) {
      try { this.kf = await open(await wrapKeyOf(this.seed, this.vault), unb64(l.key)); }
      catch { throw new Error("this phrase doesn't open this vault's files"); }
    } else {
      const kf = rand(32);
      const wrapped = b64(await seal(await wrapKeyOf(this.seed, this.vault), kf));
      const saved = await this.#call("key", { wrapped });
      this.kf = saved.key === wrapped ? kf : await open(await wrapKeyOf(this.seed, this.vault), unb64(saved.key));
    }
    await this.#ensureShareKey().catch(() => {});
    return this.list(l);
  }

  /** Registers this vault's share key (public halves) once, so other vaults can share files with it. */
  async #ensureShareKey() {
    const s = await this.#call("shares");
    if (s.myKey) return;
    const k = heirKeys(await this.account.signMessage({ message: shareKeyMessage(this.vault) }), this.vault, "Wintr share key v1");
    const pub = { mlkemPk: b64(k.mlkemPk), x25519Pk: b64(k.xPk) };
    // vouch for it: senders check this signature against the vault's owner on chain
    await this.#call("share-key", { ...pub, signature: await this.account.signMessage({ message: shareKeyBindMessage(this.vault, keysFingerprint(pub)) }) });
  }

  /** Shares one file (by id) with another vault, locked to that vault's share key (its owner opens Files there once). */
  async shareWith(toVault, id) {
    if (!this.kf) await this.open();
    const { key } = await this.#call("share-pub", { to: toVault });
    if (!key) throw new Error("that vault hasn't turned on sharing yet: its owner opens Files there once");
    // the key must be signed by that vault's owner (read on chain): the server can't swap in a key of its own
    const toOwner = await this.pc.readContract({ address: toVault, abi: ownerAbi, functionName: "owner" });
    if (!(await this.pc.verifyMessage({ address: toOwner, message: shareKeyBindMessage(toVault, keysFingerprint(key)), signature: key.signature }).catch(() => false)))
      throw new Error("that vault's share key isn't signed by its owner on this network; nothing was shared");
    const { files } = await this.list();
    const f = files.find((x) => x.id === id || x.arweaveId === id);
    if (!f || f.removedAt) throw new Error("no such file");
    const k = await open(await aes(this.kf), unb64(f.wrappedKey));
    const { cipherText, sharedSecret } = ml_kem768.encapsulate(unb64(key.mlkemPk));
    const eph = rand(32);
    const K = await heirWrapKey(sharedSecret, x25519.getSharedSecret(eph, unb64(key.x25519Pk)), toVault, "Wintr share wrap v1");
    return this.#call("share", { to: toVault, fileId: f.id, kemCt: b64(cipherText), ephPub: b64(x25519.getPublicKey(eph)),
      wrappedKey: b64(await seal(K, k)), encMeta: b64(await seal(K, enc.encode(JSON.stringify(f.meta)))) });
  }

  /** Stops one share (ids from shares().byMe). */
  async unshare(shareId) { return this.#call("unshare", { id: shareId }); }

  /** What this vault shared, and what was shared with it: { byMe, withMe }. */
  async shares() { return this.#call("shares"); }

  /** Files other vaults shared with this one, decrypted. */
  async sharedWithMe() {
    const s = await this.#call("shares");
    if (!s.withMe.length) return [];
    const keys = heirKeys(await this.account.signMessage({ message: shareKeyMessage(this.vault) }), this.vault, "Wintr share key v1");
    return Promise.all(s.withMe.map(async (x) => {
      const K = await heirWrapKey(ml_kem768.decapsulate(unb64(x.kemCt), keys.mlkemSk), x25519.getSharedSecret(keys.xSk, unb64(x.ephPub)), this.vault, "Wintr share wrap v1");
      const meta = JSON.parse(dec.decode(await open(K, unb64(x.encMeta))));
      return { ...meta, from: x.fromVault, file: await VaultFiles.decrypt(await open(K, unb64(x.wrappedKey)), await this.#fetch(x.arweaveId)) };
    }));
  }

  async list(l) {
    if (!this.kf) return this.open();
    l ??= await this.#call("list");
    const kfKey = await aes(this.kf);
    const files = await Promise.all(l.files.map(async (f) => ({ ...f, meta: JSON.parse(dec.decode(await open(kfKey, unb64(f.encMeta)).catch(() => enc.encode("null")))) })));
    return { files, allowance: l.allowance };
  }

  /** Encrypts and stores a file (bytes: Uint8Array or Buffer). Returns the list entry and a share link. */
  async put({ name, type = "application/octet-stream", bytes }) {
    if (!this.kf) await this.open();
    const k = rand(32), header = enc.encode(JSON.stringify({ name, type }));
    const plain = new Uint8Array(4 + header.length + bytes.length);
    new DataView(plain.buffer).setUint32(0, header.length); plain.set(header, 4); plain.set(bytes, 4 + header.length);
    const blob = await seal(await aes(k), plain);
    const kfKey = await aes(this.kf);
    const rec = { size: blob.length, sha256: hex(new Uint8Array(await subtle().digest("SHA-256", blob))),
      wrappedKey: b64(await seal(kfKey, k)), encMeta: b64(await seal(kfKey, enc.encode(JSON.stringify({ name, type, size: bytes.length })))) };
    const pk = generatePrivateKey();
    const t = await this.#call("ticket", { size: blob.length, uploader: privateKeyToAccount(pk).address });
    let TurboFactory;
    if (privateNetworkOn()) throw new Error("uploads don't go through the private network: the uploader makes its own connections, which would show your IP. Upload from a process without it.");
    try { ({ TurboFactory } = await import("@ardrive/turbo-sdk")); } catch { throw new Error("uploads need @ardrive/turbo-sdk: npm i @ardrive/turbo-sdk"); }
    const up = await TurboFactory.authenticated({ privateKey: pk, token: "ethereum" }).upload({ data: blob,
      dataItemOpts: { tags: [{ name: "Content-Type", value: "application/octet-stream" }], ...(t.paidBy ? { paidBy: t.paidBy } : {}) } });
    let l;
    for (let i = 0; ; i++) {
      try { l = await this.#call("add", { arweaveId: up.id, ...rec, paid: !!t.paidBy }); break; }
      catch (e) { if (!/isn't on Arweave yet/.test(e.message) || i >= 8) throw e; await new Promise((r) => setTimeout(r, 5000)); }
    }
    const row = l.files.find((f) => f.arweaveId === up.id);
    return { ...row, shareLink: `${this.api}/f/${up.id}#${b64url(k)}` };
  }

  async #fetch(id) {
    for (const g of GATEWAYS) { const r = await netFetch(`${g}/${id}`).catch(() => null); if (r?.ok) return new Uint8Array(await r.arrayBuffer()); }
    throw new Error("couldn't fetch the file from Arweave right now");
  }
  static async decrypt(k, blob) {
    const plain = await open(await aes(k), blob);
    const n = new DataView(plain.buffer, plain.byteOffset).getUint32(0);
    return { ...JSON.parse(dec.decode(plain.slice(4, 4 + n))), bytes: plain.slice(4 + n) };
  }

  /** Downloads and decrypts a file by its list id: { name, type, bytes }. */
  async get(id) {
    const { files } = await this.list();
    const f = files.find((x) => x.id === id || x.arweaveId === id);
    if (!f) throw new Error("no such file");
    return VaultFiles.decrypt(await open(await aes(this.kf), unb64(f.wrappedKey)), await this.#fetch(f.arweaveId));
  }

  /** A link that opens one file for anyone who has it (the key is after the #). */
  async shareLink(id) {
    const { files } = await this.list();
    const f = files.find((x) => x.id === id || x.arweaveId === id);
    if (!f) throw new Error("no such file");
    return `${this.api}/f/${f.arweaveId}#${b64url(await open(await aes(this.kf), unb64(f.wrappedKey)))}`;
  }

  /** Moves a file to the 30-day trash (removed = false restores it). Removing also removes it for the heir. */
  async remove(id, removed = true) { await this.#call("remove", { id, removed }); }

  /** The vault's heir on this network, whether they accepted, and which file ids they'd get. */
  async heir() { return this.#call("heir"); }

  /** Leaves exactly these files (ids) to the heir, locked to their accepted key. [] leaves none. */
  async leaveToHeir(ids) {
    if (!this.kf) await this.open();
    const h = await this.heir();
    if (!h.heir || !h.accepted) throw new Error("the vault's heir hasn't accepted yet (send them wintrvault.com/heir/accept?vault=…&chain=…)");
    // the heir's keys must carry the signature of the heir the vault names on chain
    const successor = await this.pc.readContract({ address: this.vault, abi: ownerAbi, functionName: "successor" });
    if (!h.accepted.signature || h.accepted.at == null || !(await this.pc.verifyMessage({ address: successor,
      message: heirAcceptMessage(this.vault, this.chainId, h.accepted.at, keysFingerprint(h.accepted)), signature: h.accepted.signature }).catch(() => false)))
      throw new Error("the heir's keys aren't signed by the heir's wallet (they accepted before keys were signed?): ask them to accept again");
    const { files } = await this.list();
    const kfKey = await aes(this.kf);
    const chosen = files.filter((f) => ids.includes(f.id) && !f.removedAt && f.meta);
    const { cipherText, sharedSecret } = ml_kem768.encapsulate(unb64(h.accepted.mlkemPk));
    const eph = rand(32);
    const K = await heirWrapKey(sharedSecret, x25519.getSharedSecret(eph, unb64(h.accepted.x25519Pk)), this.vault);
    const wrapped = await Promise.all(chosen.map(async (f) => ({ id: f.id, wrappedKey: b64(await seal(K, await open(kfKey, unb64(f.wrappedKey)))),
      encMeta: b64(await seal(K, enc.encode(JSON.stringify(f.meta)))) })));
    return this.#call("heir-wrap", { kemCt: b64(cipherText), ephPub: b64(x25519.getPublicKey(eph)), files: wrapped });
  }

  /** As the heir, once the vault is yours: the files left to you, decrypted. */
  async inherited() {
    const r = await this.#call("inherited");
    if (!r.left?.files?.length) return [];
    const keys = heirKeys(await this.account.signMessage({ message: heirKeyMessage(this.vault, this.chainId) }), this.vault);
    const K = await heirWrapKey(ml_kem768.decapsulate(unb64(r.left.kemCt), keys.mlkemSk), x25519.getSharedSecret(keys.xSk, unb64(r.left.ephPub)), this.vault);
    return Promise.all(r.left.files.map(async (f) => {
      const meta = JSON.parse(dec.decode(await open(K, unb64(f.encMeta))));
      return { ...meta, file: await VaultFiles.decrypt(await open(K, unb64(f.wrappedKey)), await this.#fetch(f.arweaveId)) };
    }));
  }
}

/** The heir accepts for a vault with their own wallet (a viem account): only the public keys reach Wintr. */
export async function acceptAsHeir({ account, vault, chainId, api = "https://www.wintrvault.com" }) {
  const s1 = await account.signMessage({ message: heirKeyMessage(vault, chainId) });
  if (s1 !== await account.signMessage({ message: heirKeyMessage(vault, chainId) })) throw new Error("this signer doesn't sign deterministically");
  const k = heirKeys(s1, vault);
  const at = Math.floor(Date.now() / 1000);
  const r = await netFetch(`${api}/api/files`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "heir-accept",
    vault, chainId, at, mlkemPk: b64(k.mlkemPk), x25519Pk: b64(k.xPk),
    signature: await account.signMessage({ message: heirAcceptMessage(vault, chainId, at, keysFingerprint({ mlkemPk: b64(k.mlkemPk), x25519Pk: b64(k.xPk) })) }) }) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || `heir accept: ${r.status}`);
  return d;
}
