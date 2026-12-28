/**
 * Keep's one-time key signer (ERC-8553 Winternitz over keccak256), the same maths as the app (app/src/lib/wots.ts) and
 * contracts/src/Wots.sol.
 *
 *   seed         keccak256("Keep v1|" + the 24 words joined by single spaces)
 *   ctx_i        Keep.keyContext(i) = keccak256(abi.encode(chainId, vault, vault, i))
 *   chain start  sk[i][j] = keccak256(seed || ctx_i || uint8(j))
 *   chain step   keccak256(ctx || uint8(j) || uint8(s) || x)
 *   key hash     keccak256(pk[0] || ... || pk[66]), pk[j] = steps 0..14 from sk[j]
 */
import { encodeAbiParameters, keccak256, sha256, toBytes, bytesToHex, hexToBytes } from "viem";
import { english, generateMnemonic } from "viem/accounts";

export const LEN = 67;
const W1 = 15;
const k = (b) => keccak256(b, "bytes");

export function digits(m) {
  const b = hexToBytes(m);
  const d = [];
  let csum = 0;
  for (let i = 0; i < 32; i++) {
    d.push(b[i] >> 4, b[i] & 0xf);
    csum += W1 - (b[i] >> 4) + W1 - (b[i] & 0xf);
  }
  d.push((csum >> 8) & 0xf, (csum >> 4) & 0xf, csum & 0xf);
  return d;
}

export const keyContext = (chainId, vault, index) => keccak256(encodeAbiParameters(
  [{ type: "uint256" }, { type: "address" }, { type: "address" }, { type: "uint64" }], [BigInt(chainId), vault, vault, BigInt(index)]));

export const normalize = (phrase) => phrase.trim().toLowerCase().split(/\s+/).join(" ");
export const seedOf = (phrase) => k(toBytes("Keep v1|" + normalize(phrase)));
export const newPhrase = () => generateMnemonic(english, 256);

function chainStart(seed, ctx, j) {
  const buf = new Uint8Array(65);
  buf.set(seed, 0);
  buf.set(ctx, 32);
  buf[64] = j;
  return k(buf);
}

function walk(ctx, j, x, from, to) {
  const buf = new Uint8Array(66);
  buf.set(ctx, 0);
  buf[32] = j;
  for (let s = from; s < to; s++) {
    buf[33] = s;
    buf.set(x, 34);
    x = k(buf);
  }
  return x;
}

export function keyHash(seed, chainId, vault, index) {
  const c = hexToBytes(keyContext(chainId, vault, index));
  const ends = new Uint8Array(LEN * 32);
  for (let j = 0; j < LEN; j++) ends.set(walk(c, j, chainStart(seed, c, j), 0, W1), j * 32);
  return bytesToHex(k(ends));
}

/** Sign `digest` with key #index. A key must sign ONE message: use Keep.submit, which keeps the record. */
export function sign(seed, chainId, vault, index, digest) {
  const c = hexToBytes(keyContext(chainId, vault, index));
  return digits(digest).map((d, j) => bytesToHex(walk(c, j, chainStart(seed, c, j), 0, d)));
}

export function verifyKeyHash(chainId, vault, index, digest, sig) {
  if (sig.length !== LEN) throw new Error("bad signature length");
  const c = hexToBytes(keyContext(chainId, vault, index));
  const d = digits(digest);
  const ends = new Uint8Array(LEN * 32);
  for (let j = 0; j < LEN; j++) ends.set(walk(c, j, hexToBytes(sig[j]), d[j], W1), j * 32);
  return bytesToHex(k(ends));
}

/** 24 BIP-39 English words with a correct checksum. */
export function phraseValid(phrase) {
  const words = normalize(phrase).split(" ");
  if (words.length !== 24) return false;
  let bits = "";
  for (const w of words) {
    const i = english.indexOf(w);
    if (i < 0) return false;
    bits += i.toString(2).padStart(11, "0");
  }
  const entropy = new Uint8Array(32);
  for (let i = 0; i < 32; i++) entropy[i] = parseInt(bits.slice(i * 8, i * 8 + 8), 2);
  return bits.slice(256) === hexToBytes(sha256(entropy))[0].toString(2).padStart(8, "0");
}

// ---- the OWNER wallet from a recovery phrase (BIP-39, 12-24 words), as MetaMask & co make them ----

/** A BIP-39 English mnemonic of 12, 15, 18, 21 or 24 words with a correct checksum. */
export function mnemonicValid(s) {
  const words = normalize(s).split(" ");
  if (![12, 15, 18, 21, 24].includes(words.length)) return false;
  let bits = "";
  for (const w of words) {
    const i = english.indexOf(w);
    if (i < 0) return false;
    bits += i.toString(2).padStart(11, "0");
  }
  const ent = (words.length * 11 * 32) / 33;
  const entropy = new Uint8Array(ent / 8);
  for (let i = 0; i < entropy.length; i++) entropy[i] = parseInt(bits.slice(i * 8, i * 8 + 8), 2);
  return bits.slice(ent) === hexToBytes(sha256(entropy))[0].toString(2).padStart(8, "0").slice(0, ent / 32);
}
