/**
 * crypto-ciphers — the Node cipher/ECDH surface over modern audited libs.
 * =======================================================================
 *
 * Backs `crypto.createCipheriv`/`createDecipheriv` (AES-CBC/CTR/GCM) and
 * `crypto.createECDH` with `@noble/ciphers` + `@noble/curves` — zero-dependency,
 * security-audited, actively maintained, and (unlike the `crypto-browserify`
 * family) free of the frozen `elliptic` dep. Per §1.5 we reuse the algorithm
 * libraries and write only the Node-API glue: Node's streaming `Cipher`
 * (`update`/`final`/`getAuthTag`) is adapted onto noble's one-shot AES by
 * buffering `update` chunks and doing the transform in `final` — so the common
 * `Buffer.concat([c.update(x), c.final()])` is byte-identical to Node.
 */

import { cbc, ctr, gcm, ecb } from "@noble/ciphers/aes.js";
import { p256, p384, p521 } from "@noble/curves/nist.js";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { Buffer } from "./buffer";

type Mode = "cbc" | "ctr" | "gcm" | "ecb";
type BufEnc = "hex" | "base64" | "latin1" | "utf8" | "binary" | undefined;

const u8 = (data: string | Uint8Array, enc?: BufEnc): Uint8Array =>
  typeof data === "string" ? new Uint8Array(Buffer.from(data, (enc ?? "utf8") as never)) : data;
const out = (bytes: Uint8Array, enc?: BufEnc): Buffer | string => (enc ? Buffer.from(bytes).toString(enc as never) : Buffer.from(bytes));
const concat = (parts: Uint8Array[]): Uint8Array => {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const o = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    o.set(p, off);
    off += p.length;
  }
  return o;
};

// "aes-256-cbc" → { mode, keyBytes }. Throws on an unknown/ unsupported alg.
function parseAlg(algorithm: string): { mode: Mode } {
  const m = /^aes-(128|192|256)-(cbc|ctr|gcm|ecb)$/.exec(algorithm.toLowerCase());
  if (!m) throw Object.assign(new Error(`crypto: unsupported cipher '${algorithm}' (supported: aes-{128,192,256}-{cbc,ctr,gcm,ecb})`), { code: "ERR_CRYPTO_UNKNOWN_CIPHER" });
  return { mode: m[2] as Mode };
}

const GCM_TAG_LEN = 16;

/** Node-shaped streaming Cipher/Decipher over noble's one-shot AES. */
class CipherAdapter {
  private parts: Uint8Array[] = [];
  private aad?: Uint8Array;
  private authTag?: Uint8Array; // GCM: set by getAuthTag (encrypt) / setAuthTag (decrypt)
  private autoPad = true;

  constructor(
    private mode: Mode,
    private key: Uint8Array,
    private iv: Uint8Array,
    private decrypt: boolean,
  ) {}

  setAutoPadding(on = true): this {
    this.autoPad = on;
    return this;
  }
  setAAD(buf: Uint8Array | string): this {
    this.aad = u8(buf);
    return this;
  }
  setAuthTag(tag: Uint8Array | string): this {
    this.authTag = u8(tag);
    return this;
  }
  getAuthTag(): Buffer {
    if (!this.authTag) throw new Error("crypto: getAuthTag() called before final() / not a GCM cipher");
    return Buffer.from(this.authTag);
  }

  // Buffer the input; the transform happens in final() (noble is one-shot).
  update(data: string | Uint8Array, inputEnc?: BufEnc, outputEnc?: BufEnc): Buffer | string {
    this.parts.push(u8(data, inputEnc));
    return outputEnc ? "" : Buffer.alloc(0);
  }

  final(outputEnc?: BufEnc): Buffer | string {
    const input = concat(this.parts);
    let result: Uint8Array;
    switch (this.mode) {
      case "cbc":
        result = this.run(cbc(this.key, this.iv, { disablePadding: !this.autoPad }), input);
        break;
      case "ctr":
        result = this.run(ctr(this.key, this.iv), input);
        break;
      case "ecb":
        result = this.run(ecb(this.key, { disablePadding: !this.autoPad }), input);
        break;
      case "gcm": {
        const c = gcm(this.key, this.iv, this.aad);
        if (this.decrypt) {
          if (!this.authTag) throw new Error("crypto: GCM decrypt requires setAuthTag(tag) before final()");
          result = c.decrypt(concat([input, this.authTag]));
        } else {
          const full = c.encrypt(input); // ciphertext || 16-byte tag
          result = full.slice(0, full.length - GCM_TAG_LEN);
          this.authTag = full.slice(full.length - GCM_TAG_LEN);
        }
        break;
      }
    }
    return out(result, outputEnc);
  }

  private run(cipher: { encrypt(d: Uint8Array): Uint8Array; decrypt(d: Uint8Array): Uint8Array }, input: Uint8Array): Uint8Array {
    return this.decrypt ? cipher.decrypt(input) : cipher.encrypt(input);
  }
}

export function createCipheriv(algorithm: string, key: Uint8Array | string, iv: Uint8Array | string | null): CipherAdapter {
  const { mode } = parseAlg(algorithm);
  return new CipherAdapter(mode, u8(key), iv ? u8(iv) : new Uint8Array(0), false);
}
export function createDecipheriv(algorithm: string, key: Uint8Array | string, iv: Uint8Array | string | null): CipherAdapter {
  const { mode } = parseAlg(algorithm);
  return new CipherAdapter(mode, u8(key), iv ? u8(iv) : new Uint8Array(0), true);
}

// ---- ECDH ------------------------------------------------------------------

type NobleCurve = {
  utils: { randomSecretKey(): Uint8Array };
  getPublicKey(priv: Uint8Array, isCompressed?: boolean): Uint8Array;
  getSharedSecret(priv: Uint8Array, pub: Uint8Array, isCompressed?: boolean): Uint8Array;
};
const CURVES: Record<string, NobleCurve> = {
  prime256v1: p256 as unknown as NobleCurve,
  secp256r1: p256 as unknown as NobleCurve,
  p256: p256 as unknown as NobleCurve,
  secp384r1: p384 as unknown as NobleCurve,
  p384: p384 as unknown as NobleCurve,
  secp521r1: p521 as unknown as NobleCurve,
  p521: p521 as unknown as NobleCurve,
  secp256k1: secp256k1 as unknown as NobleCurve,
};

/** Node's `crypto.createECDH(curve)` over `@noble/curves`. `computeSecret`
 *  returns the x-coordinate of the shared point (Node's contract). */
export function createECDH(curveName: string): {
  generateKeys(enc?: BufEnc, fmt?: string): Buffer | string;
  computeSecret(other: Uint8Array | string, inEnc?: BufEnc, outEnc?: BufEnc): Buffer | string;
  getPublicKey(enc?: BufEnc, fmt?: string): Buffer | string;
  getPrivateKey(enc?: BufEnc): Buffer | string;
  setPrivateKey(key: Uint8Array | string, enc?: BufEnc): void;
} {
  const curve = CURVES[curveName.toLowerCase()];
  if (!curve) throw Object.assign(new Error(`crypto.createECDH: unsupported curve '${curveName}'`), { code: "ERR_CRYPTO_UNKNOWN_CURVE" });
  let priv: Uint8Array | null = null;

  // noble's shared secret is a compressed point (1-byte prefix + x); Node wants
  // just the x-coordinate, so strip the prefix.
  const sharedX = (full: Uint8Array): Uint8Array => (full.length % 2 === 1 ? full.slice(1) : full);

  return {
    generateKeys(enc, fmt) {
      priv = curve.utils.randomSecretKey();
      return out(curve.getPublicKey(priv, fmt === "compressed"), enc);
    },
    computeSecret(other, inEnc, outEnc) {
      if (!priv) throw new Error("crypto.ECDH: generateKeys()/setPrivateKey() must be called first");
      return out(sharedX(curve.getSharedSecret(priv, u8(other, inEnc), true)), outEnc);
    },
    getPublicKey(enc, fmt) {
      if (!priv) throw new Error("crypto.ECDH: no key set");
      return out(curve.getPublicKey(priv, fmt === "compressed"), enc);
    },
    getPrivateKey(enc) {
      if (!priv) throw new Error("crypto.ECDH: no key set");
      return out(priv, enc);
    },
    setPrivateKey(key, enc) {
      priv = u8(key, enc);
    },
  };
}

export type { CipherAdapter };
