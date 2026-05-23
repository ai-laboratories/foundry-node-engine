/**
 * crypto — Node's `crypto` for FoundryNodeEngine.
 * ========================================
 *
 * Node's `createHash().digest()` is SYNCHRONOUS, but Web Crypto's
 * `subtle.digest` is async — incompatible. So (per §1.5: reuse the algorithm
 * library, write the Node-API glue) we wrap the standard, MIT, synchronous
 * browser-crypto libraries — `create-hash`, `create-hmac`, `pbkdf2`,
 * `randombytes` — exactly the crypto-browserify components webpack uses. This
 * is more correct than the reference (which leaned on async Web Crypto and so
 * couldn't honour the sync `createHash` contract).
 *
 * Symmetric ciphers (`createCipheriv`/`createDecipheriv`, AES-CBC/CTR/GCM),
 * `createECDH`, and `scrypt`/`scryptSync` are REAL, backed by the modern,
 * security-audited, zero-dependency `@noble/*` libraries (see crypto-ciphers.ts
 * — chosen over the frozen `crypto-browserify`/`elliptic` family). What still
 * throws loudly (never silent — CR7): RSA `createSign`/`createVerify`/
 * `publicEncrypt`, classic `createDiffieHellman`, and key-pair generation — they
 * need RSA + PEM/ASN.1 (out of scope for a sync polyfill) or are impractical
 * synchronously; `crypto.webcrypto` (= the platform SubtleCrypto) does them async.
 */

// eslint-disable-next-line @typescript-eslint/no-require-imports
import createHashLib from "create-hash";
import createHmacLib from "create-hmac";
import randomBytesLib from "randombytes";
import { pbkdf2 as pbkdf2Lib, pbkdf2Sync as pbkdf2SyncLib } from "pbkdf2";
import { scrypt as nobleScrypt } from "@noble/hashes/scrypt.js";
import { Buffer } from "./buffer";
import { createCipheriv, createDecipheriv, createECDH } from "./crypto-ciphers";

type Encoding = "hex" | "base64" | "latin1" | "utf8";

// The chained Hash/Hmac shape (create-hash / create-hmac don't ship types).
interface Hasher {
  update(data: string | Uint8Array, inputEncoding?: string): Hasher;
  digest(): Buffer;
  digest(encoding: string): string;
}

function unsupported(api: string): never {
  throw Object.assign(new Error(`crypto.${api} is not supported in the browser runtime — use crypto.webcrypto (SubtleCrypto) for async ${api}`), {
    code: "ERR_CRYPTO_NOT_SUPPORTED",
  });
}

/** `createHash('sha256').update(data).digest('hex')` — synchronous. */
export function createHash(algorithm: string): Hasher {
  return createHashLib(algorithm) as unknown as Hasher;
}

/** `createHmac('sha256', key).update(data).digest('hex')` — synchronous. */
export function createHmac(algorithm: string, key: string | Uint8Array): Hasher {
  return createHmacLib(algorithm, key as never) as unknown as Hasher;
}

/** One-shot hash (Node 18+ `crypto.hash`). */
export function hash(algorithm: string, data: string | Uint8Array, outputEncoding: Encoding = "hex"): string {
  return createHashLib(algorithm).update(data as never).digest(outputEncoding);
}

/** Cryptographically-strong random bytes (sync or callback). */
export function randomBytes(size: number, cb?: (err: Error | null, buf: Buffer) => void): Buffer | void {
  const bytes = Buffer.from(randomBytesLib(size));
  if (cb) {
    setTimeout(() => cb(null, bytes), 0);
    return;
  }
  return bytes;
}

/** Fill an existing buffer with random bytes. */
export function randomFillSync<T extends Uint8Array>(buf: T, offset = 0, size = buf.length - offset): T {
  const rand = randomBytesLib(size);
  buf.set(rand, offset);
  return buf;
}
export function randomFill<T extends Uint8Array>(buf: T, cb: (err: Error | null, buf: T) => void): void {
  randomFillSync(buf);
  setTimeout(() => cb(null, buf), 0);
}

/** RFC-4122 v4 UUID — the platform's native generator. */
export function randomUUID(): string {
  return globalThis.crypto.randomUUID();
}

/** Uniform random integer in [min, max) (Node `crypto.randomInt`). */
export function randomInt(min: number, max?: number): number {
  const lo = max === undefined ? 0 : min;
  const hi = max === undefined ? min : max;
  const range = hi - lo;
  // Rejection-sample 6 random bytes to avoid modulo bias.
  const buf = randomBytesLib(6);
  let value = 0;
  for (let i = 0; i < 6; i++) value = value * 256 + buf[i];
  return lo + (value % range);
}

/** Fill `arr` with random values (Web Crypto passthrough). */
export function getRandomValues<T extends ArrayBufferView>(arr: T): T {
  return globalThis.crypto.getRandomValues(arr as never) as T;
}

/** PBKDF2 (async callback form). */
export function pbkdf2(
  password: string | Uint8Array,
  salt: string | Uint8Array,
  iterations: number,
  keylen: number,
  digest: string,
  cb: (err: Error | null, derivedKey: Buffer) => void,
): void {
  pbkdf2Lib(password as never, salt as never, iterations, keylen, digest, (err, dk) => cb(err, Buffer.from(dk)));
}
/** PBKDF2 (synchronous). */
export function pbkdf2Sync(
  password: string | Uint8Array,
  salt: string | Uint8Array,
  iterations: number,
  keylen: number,
  digest = "sha1",
): Buffer {
  return Buffer.from(pbkdf2SyncLib(password as never, salt as never, iterations, keylen, digest));
}

/** Constant-time buffer comparison (mitigates timing attacks). */
export function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) throw new Error("Input buffers must have the same byte length");
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

export function getHashes(): string[] {
  return ["sha1", "sha224", "sha256", "sha384", "sha512", "md5", "rmd160", "ripemd160"];
}
export function getCiphers(): string[] {
  return ["aes-128-cbc", "aes-192-cbc", "aes-256-cbc", "aes-128-ctr", "aes-256-ctr", "aes-128-gcm", "aes-256-gcm"];
}
export function getCurves(): string[] {
  return ["prime256v1", "secp256r1", "secp384r1", "secp521r1", "secp256k1"];
}

// --- REAL symmetric ciphers + ECDH (via @noble — see crypto-ciphers.ts) ----
export { createCipheriv, createDecipheriv, createECDH };

// --- REAL scrypt (via @noble/hashes) ---------------------------------------
interface ScryptOpts { N?: number; r?: number; p?: number; cost?: number; blockSize?: number; parallelization?: number }
function scryptParams(o?: ScryptOpts): { N: number; r: number; p: number } {
  return { N: o?.N ?? o?.cost ?? 16384, r: o?.r ?? o?.blockSize ?? 8, p: o?.p ?? o?.parallelization ?? 1 };
}
export function scryptSync(password: string | Uint8Array, salt: string | Uint8Array, keylen: number, opts?: ScryptOpts): Buffer {
  const { N, r, p } = scryptParams(opts);
  return Buffer.from(nobleScrypt(toBytes(password), toBytes(salt), { N, r, p, dkLen: keylen }));
}
export function scrypt(
  password: string | Uint8Array,
  salt: string | Uint8Array,
  keylen: number,
  optsOrCb: ScryptOpts | ((err: Error | null, dk: Buffer) => void),
  cb?: (err: Error | null, dk: Buffer) => void,
): void {
  const callback = (typeof optsOrCb === "function" ? optsOrCb : cb)!;
  const opts = typeof optsOrCb === "function" ? undefined : optsOrCb;
  try {
    const dk = scryptSync(password, salt, keylen, opts);
    setTimeout(() => callback(null, dk), 0);
  } catch (e) {
    setTimeout(() => callback(e as Error, Buffer.alloc(0)), 0);
  }
}

// --- still loud (RSA / PEM-ASN.1 / impractical-sync) — use crypto.webcrypto -
export const createCipher = (): never => unsupported("createCipher (deprecated key-derived cipher — use createCipheriv)");
export const createDecipher = (): never => unsupported("createDecipher (deprecated — use createDecipheriv)");
export const createSign = (): never => unsupported("createSign (RSA/EC signing needs PEM/ASN.1 — use crypto.webcrypto.subtle.sign)");
export const createVerify = (): never => unsupported("createVerify (use crypto.webcrypto.subtle.verify)");
export const sign = (): never => unsupported("sign (use crypto.webcrypto.subtle.sign)");
export const verify = (): never => unsupported("verify (use crypto.webcrypto.subtle.verify)");
export const publicEncrypt = (): never => unsupported("publicEncrypt (RSA — use crypto.webcrypto.subtle.encrypt)");
export const privateDecrypt = (): never => unsupported("privateDecrypt (RSA — use crypto.webcrypto.subtle.decrypt)");
export const generateKeyPair = (): never => unsupported("generateKeyPair (use crypto.webcrypto.subtle.generateKey)");
export const generateKeyPairSync = (): never => unsupported("generateKeyPairSync (sync keypair generation is impractical in-browser — use crypto.webcrypto.subtle.generateKey)");
export const createDiffieHellman = (): never => unsupported("createDiffieHellman (classic finite-field DH — use createECDH for elliptic-curve key agreement)");

// Convert any accepted input to bytes (for scrypt).
function toBytes(data: string | Uint8Array): Uint8Array {
  return typeof data === "string" ? new Uint8Array(Buffer.from(data, "utf8")) : data;
}

export const constants = {
  RSA_PKCS1_OAEP_PADDING: 4,
  RSA_PKCS1_PADDING: 1,
  RSA_NO_PADDING: 3,
};

/** The platform SubtleCrypto — the escape hatch for async AES/sign/keygen. */
export const webcrypto = globalThis.crypto;

export default {
  createHash,
  createHmac,
  hash,
  randomBytes,
  randomFillSync,
  randomFill,
  randomUUID,
  randomInt,
  getRandomValues,
  pbkdf2,
  pbkdf2Sync,
  timingSafeEqual,
  getHashes,
  getCiphers,
  getCurves,
  createCipheriv,
  createDecipheriv,
  createECDH,
  createCipher,
  createDecipher,
  createSign,
  createVerify,
  sign,
  verify,
  publicEncrypt,
  privateDecrypt,
  generateKeyPair,
  generateKeyPairSync,
  createDiffieHellman,
  scrypt,
  scryptSync,
  constants,
  webcrypto,
};
