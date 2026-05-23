/**
 * Tests for the portable base64 codec. Asserts binary-safety (all 256 byte
 * values), known RFC-4648 vectors, padding cases, and round-trips — the
 * snapshot format (CR9) depends on this being exact.
 */
import { describe, it, expect } from "vitest";
import { bytesToBase64, base64ToBytes } from "@/helpers/byte-encoding";

const enc = new TextEncoder();

describe("byte-encoding base64", () => {
  it("matches known RFC-4648 vectors", () => {
    expect(bytesToBase64(enc.encode(""))).toBe("");
    expect(bytesToBase64(enc.encode("f"))).toBe("Zg==");
    expect(bytesToBase64(enc.encode("fo"))).toBe("Zm8=");
    expect(bytesToBase64(enc.encode("foo"))).toBe("Zm9v");
    expect(bytesToBase64(enc.encode("foob"))).toBe("Zm9vYg==");
    expect(bytesToBase64(enc.encode("fooba"))).toBe("Zm9vYmE=");
    expect(bytesToBase64(enc.encode("foobar"))).toBe("Zm9vYmFy");
  });

  it("decodes known vectors back to bytes", () => {
    const dec = new TextDecoder();
    expect(dec.decode(base64ToBytes("Zm9vYmFy"))).toBe("foobar");
    expect(dec.decode(base64ToBytes("Zg=="))).toBe("f");
    expect(base64ToBytes("").length).toBe(0);
  });

  it("is binary-safe across all 256 byte values", () => {
    const all = new Uint8Array(256);
    for (let i = 0; i < 256; i++) all[i] = i;
    const round = base64ToBytes(bytesToBase64(all));
    expect(round.length).toBe(256);
    expect([...round]).toEqual([...all]);
  });

  it("round-trips random buffers of every length mod 3", () => {
    for (const len of [1, 2, 3, 4, 5, 100, 1023, 4096]) {
      const buf = new Uint8Array(len);
      for (let i = 0; i < len; i++) buf[i] = (i * 37 + 11) & 0xff;
      const round = base64ToBytes(bytesToBase64(buf));
      expect([...round]).toEqual([...buf]);
    }
  });

  it("ignores embedded whitespace/newlines when decoding", () => {
    const dec = new TextDecoder();
    expect(dec.decode(base64ToBytes("Zm9v\nYmFy"))).toBe("foobar");
    expect(dec.decode(base64ToBytes("Zm9v YmFy"))).toBe("foobar");
  });
});
