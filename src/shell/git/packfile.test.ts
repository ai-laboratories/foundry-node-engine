/**
 * git/packfile tests (P10d) — encode→decode round-trip, pkt-line framing, and
 * a hand-built ref-delta to prove delta resolution (what real remotes send).
 */
import { describe, it, expect } from "vitest";
import { MemoryVolume } from "@/memory-volume";
import { GitObjectStore } from "@/shell/git/objects";
import { encodePack, decodePack, pktLine, parsePktLines, PKT_FLUSH } from "@/shell/git/packfile";
import { hexToBytes } from "@/shell/git/objects";
import { deflateSync } from "@/polyfills/zlib";

const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b: Uint8Array) => new TextDecoder().decode(b);

describe("pkt-line", () => {
  it("encodes a 4-hex length prefix incl. itself", () => {
    expect(dec(pktLine("a\n")).slice(0, 4)).toBe("0006"); // 4 (prefix) + 2 ("a\n")
  });
  it("parses a stream incl. flush packets", () => {
    const buf = new Uint8Array([...pktLine("hi\n"), ...PKT_FLUSH, ...pktLine("bye\n")]);
    const parsed = parsePktLines(buf);
    expect(parsed.map((p) => (p ? dec(p) : null))).toEqual(["hi\n", null, "bye\n"]);
  });
});

describe("encode → decode round-trip", () => {
  it("writes all objects into a fresh store with identical shas", () => {
    const src = new GitObjectStore(new MemoryVolume(), "/a/.git");
    const shas = [
      src.write("blob", enc("hello\n")),
      src.write("blob", enc("a much longer blob ".repeat(50))),
      src.write("tree", enc("")),
    ];
    const pack = encodePack(shas, src);

    const dest = new GitObjectStore(new MemoryVolume(), "/b/.git");
    const written = decodePack(pack, dest);
    expect(new Set(written)).toEqual(new Set(shas));
    for (const sha of shas) {
      expect(dest.has(sha)).toBe(true);
      expect(dec(dest.read(sha).content)).toBe(dec(src.read(sha).content));
    }
  });

  it("rejects a bad signature", () => {
    expect(() => decodePack(enc("NOPE...."), new GitObjectStore(new MemoryVolume(), "/x/.git"))).toThrow(/signature/);
  });
});

describe("ref-delta resolution", () => {
  it("applies a copy+insert delta against a base already in the store", () => {
    const store = new GitObjectStore(new MemoryVolume(), "/d/.git");
    const baseSha = store.write("blob", enc("AAAA"));

    // delta program: src size 4, dest size 6, copy[off0,len4], insert "BB"
    const delta = new Uint8Array([0x04, 0x06, 0x90, 0x04, 0x02, 0x42, 0x42]);

    // Build a 1-object pack with a single ref-delta (type 7).
    const objHeader = (type: number, size: number) => {
      const bytes: number[] = [];
      let b = (type << 4) | (size & 0x0f);
      size >>= 4;
      while (size > 0) { bytes.push(b | 0x80); b = size & 0x7f; size >>= 7; }
      bytes.push(b);
      return Uint8Array.from(bytes);
    };
    const head = new Uint8Array(12);
    head.set(enc("PACK"));
    new DataView(head.buffer).setUint32(4, 2);
    new DataView(head.buffer).setUint32(8, 1);
    const body = new Uint8Array([
      ...head,
      ...objHeader(7, delta.length),
      ...hexToBytes(baseSha),
      ...deflateSync(delta),
    ]);
    // trailer (sha1 of body) — decoder doesn't verify it, any 20 bytes suffice.
    const pack = new Uint8Array([...body, ...new Uint8Array(20)]);

    const written = decodePack(pack, store);
    expect(written.length).toBe(1);
    const result = store.read(written[0]);
    expect(result.type).toBe("blob");
    expect(dec(result.content)).toBe("AAAABB");
  });
});
