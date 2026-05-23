/**
 * crypto tests (P7). Asserts the synchronous Node surface: hashes (known
 * vectors), HMAC, randomBytes/UUID/Int, pbkdf2 (sync + async), timingSafeEqual,
 * and that the genuinely-unsupported ops (cipher/sign/scrypt) throw loudly.
 */
import { describe, it, expect } from "vitest";
import crypto from "@/polyfills/crypto";

describe("hashing", () => {
  it("sha256 / sha1 / md5 / sha512 known vectors", () => {
    expect(crypto.createHash("sha256").update("abc").digest("hex")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    expect(crypto.createHash("sha1").update("abc").digest("hex")).toBe("a9993e364706816aba3e25717850c26c9cd0d89d");
    expect(crypto.createHash("md5").update("abc").digest("hex")).toBe("900150983cd24fb0d6963f7d28e17f72");
    expect(crypto.createHash("sha512").update("abc").digest("hex").slice(0, 16)).toBe("ddaf35a193617aba");
  });
  it("chained updates + base64 output", () => {
    expect(crypto.createHash("sha256").update("a").update("bc").digest("hex")).toBe(
      crypto.createHash("sha256").update("abc").digest("hex"),
    );
    expect(crypto.hash("sha256", "abc", "base64")).toBe("ungWv48Bz+pBQUDeXa4iI7ADYaOWF3qctBD/YfIAFa0=");
  });
});

describe("hmac", () => {
  it("hmac-sha256 known vector", () => {
    // RFC 4231 test case 1.
    const mac = crypto.createHmac("sha256", Buffer.alloc(20, 0x0b)).update("Hi There").digest("hex");
    expect(mac).toBe("b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7");
  });
});

describe("random", () => {
  it("randomBytes returns the requested length", () => {
    expect((crypto.randomBytes(16) as unknown as Uint8Array).length).toBe(16);
  });
  it("randomBytes callback form", async () => {
    const buf = await new Promise<Uint8Array>((res) => crypto.randomBytes(8, (_e, b) => res(b)));
    expect(buf.length).toBe(8);
  });
  it("randomUUID is a v4 uuid", () => {
    expect(crypto.randomUUID()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
  it("randomInt stays in range", () => {
    for (let i = 0; i < 50; i++) {
      const n = crypto.randomInt(10, 20);
      expect(n).toBeGreaterThanOrEqual(10);
      expect(n).toBeLessThan(20);
    }
  });
  it("randomFillSync fills the buffer", () => {
    const buf = new Uint8Array(8);
    crypto.randomFillSync(buf);
    expect(buf.some((b) => b !== 0)).toBe(true);
  });
});

describe("pbkdf2", () => {
  it("pbkdf2Sync matches a known vector", () => {
    // RFC 6070-style: "password"/"salt"/1 iter/20 bytes/sha1.
    expect(crypto.pbkdf2Sync("password", "salt", 1, 20, "sha1").toString("hex")).toBe(
      "0c60c80f961f0e71f3a9b524af6012062fe037a6",
    );
  });
  it("pbkdf2 async form", async () => {
    const dk = await new Promise<Uint8Array>((res, rej) => crypto.pbkdf2("pw", "salt", 100, 16, "sha256", (e, k) => (e ? rej(e) : res(k))));
    expect(dk.length).toBe(16);
  });
});

describe("timingSafeEqual", () => {
  it("compares equal/unequal + rejects length mismatch", () => {
    expect(crypto.timingSafeEqual(Buffer.from("abc"), Buffer.from("abc"))).toBe(true);
    expect(crypto.timingSafeEqual(Buffer.from("abc"), Buffer.from("abd"))).toBe(false);
    expect(() => crypto.timingSafeEqual(Buffer.from("ab"), Buffer.from("abc"))).toThrow(/same byte length/);
  });
});

describe("introspection + webcrypto", () => {
  it("getHashes/getCiphers/getCurves + webcrypto present", () => {
    expect(crypto.getHashes()).toContain("sha256");
    expect(crypto.getCiphers()).toContain("aes-256-gcm");
    expect(crypto.getCurves()).toContain("prime256v1");
    expect(typeof crypto.webcrypto.subtle.digest).toBe("function");
  });
});

describe("real symmetric ciphers (AES via @noble) — gap ② fix", () => {
  const key32 = crypto.randomBytes(32) as Uint8Array;
  const iv16 = crypto.randomBytes(16) as Uint8Array;
  const cat = (...parts: Array<string | Uint8Array>) => {
    const bytes = parts.map((p) => (typeof p === "string" ? new TextEncoder().encode(p) : p));
    const total = bytes.reduce((n, b) => n + b.length, 0);
    const o = new Uint8Array(total);
    let off = 0;
    for (const b of bytes) { o.set(b, off); off += b.length; }
    return o;
  };

  it("aes-256-cbc round-trips (update+final)", () => {
    const c = crypto.createCipheriv("aes-256-cbc", key32, iv16);
    const enc = cat(c.update("secret message") as Uint8Array, c.final() as Uint8Array);
    const d = crypto.createDecipheriv("aes-256-cbc", key32, iv16);
    const dec = new TextDecoder().decode(cat(d.update(enc) as Uint8Array, d.final() as Uint8Array));
    expect(dec).toBe("secret message");
  });

  it("aes-256-ctr with hex encoding", () => {
    const c = crypto.createCipheriv("aes-256-ctr", key32, iv16);
    const hex = (c.update("hello", "utf8", "hex") as string) + (c.final("hex") as string);
    const d = crypto.createDecipheriv("aes-256-ctr", key32, iv16);
    const back = (d.update(hex, "hex", "utf8") as string) + (d.final("utf8") as string);
    expect(back).toBe("hello");
  });

  it("aes-256-gcm with auth tag + AAD", () => {
    const iv12 = crypto.randomBytes(12) as Uint8Array;
    const c = crypto.createCipheriv("aes-256-gcm", key32, iv12);
    c.setAAD(new TextEncoder().encode("header"));
    const ct = cat(c.update("classified") as Uint8Array, c.final() as Uint8Array);
    const tag = c.getAuthTag();
    const d = crypto.createDecipheriv("aes-256-gcm", key32, iv12);
    d.setAAD(new TextEncoder().encode("header"));
    d.setAuthTag(tag);
    const pt = new TextDecoder().decode(cat(d.update(ct) as Uint8Array, d.final() as Uint8Array));
    expect(pt).toBe("classified");
  });

  it("rejects an unknown cipher loudly", () => {
    expect(() => crypto.createCipheriv("rot13", key32, iv16)).toThrow(/unsupported cipher/);
  });
});

describe("real ECDH (via @noble) — gap ② fix", () => {
  it("two parties derive the same shared secret (p256)", () => {
    const alice = crypto.createECDH("prime256v1");
    const aPub = alice.generateKeys() as Uint8Array;
    const bob = crypto.createECDH("prime256v1");
    const bPub = bob.generateKeys() as Uint8Array;
    const sa = alice.computeSecret(bPub, undefined, "hex") as string;
    const sb = bob.computeSecret(aPub, undefined, "hex") as string;
    expect(sa).toBe(sb);
    expect(sa.length).toBe(64); // 32-byte x-coordinate
  });
  it("secp256k1 works too; unknown curve throws", () => {
    expect(() => crypto.createECDH("secp256k1").generateKeys()).not.toThrow();
    expect(() => crypto.createECDH("bogus-curve")).toThrow(/unsupported curve/);
  });
});

describe("real scrypt (via @noble/hashes) — gap ② fix", () => {
  it("scryptSync is deterministic + correct length", () => {
    const hex1 = (crypto.scryptSync("password", "NaCl", 32, { N: 1024, r: 8, p: 1 })).toString("hex");
    const hex2 = (crypto.scryptSync("password", "NaCl", 32, { N: 1024, r: 8, p: 1 })).toString("hex");
    expect(hex1).toBe(hex2);
    expect(hex1.length).toBe(64);
  });
  it("scrypt async callback form", async () => {
    const dk = await new Promise<Uint8Array>((res, rej) => crypto.scrypt("pw", "salt", 16, (e, k) => (e ? rej(e) : res(k))));
    expect(dk.length).toBe(16);
  });
});

describe("still-loud ops (RSA / classic-DH / keygen) → webcrypto (CR7)", () => {
  it("createSign / publicEncrypt / generateKeyPairSync / createDiffieHellman throw with a pointer", () => {
    expect(() => crypto.createSign()).toThrow(/webcrypto/);
    expect(() => crypto.publicEncrypt()).toThrow(/webcrypto/);
    expect(() => crypto.generateKeyPairSync()).toThrow(/webcrypto/);
    expect(() => crypto.createDiffieHellman()).toThrow(/createECDH/);
  });
});
