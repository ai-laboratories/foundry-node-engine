/**
 * Buffer tests (P3). Asserts Node parity: factory statics, every encoding
 * round-trip, concat/compare/equals/copy/fill/indexOf, and the fixed-width
 * numeric accessors (LE/BE + 64-bit BigInt).
 */
import { describe, it, expect } from "vitest";
import { Buffer } from "@/polyfills/buffer";

describe("Buffer factories", () => {
  it("alloc zero-fills; allocUnsafe sizes; alloc with fill", () => {
    expect([...Buffer.alloc(3)]).toEqual([0, 0, 0]);
    expect(Buffer.allocUnsafe(4).length).toBe(4);
    expect([...Buffer.alloc(3, 7)]).toEqual([7, 7, 7]);
  });
  it("from string / array / arraybuffer / buffer", () => {
    expect(Buffer.from("abc").length).toBe(3);
    expect([...Buffer.from([1, 2, 3])]).toEqual([1, 2, 3]);
    const ab = new Uint8Array([9, 8]).buffer;
    expect([...Buffer.from(ab)]).toEqual([9, 8]);
    expect([...Buffer.from(Buffer.from([5]))]).toEqual([5]);
  });
  it("isBuffer / byteLength / isEncoding", () => {
    expect(Buffer.isBuffer(Buffer.alloc(1))).toBe(true);
    expect(Buffer.isBuffer(new Uint8Array(1))).toBe(false);
    expect(Buffer.byteLength("héllo")).toBe(6); // é = 2 bytes utf8
    expect(Buffer.isEncoding("utf8")).toBe(true);
    expect(Buffer.isEncoding("nope")).toBe(false);
  });

  it("statics are enumerable so for…in copies survive (safer-buffer/iconv-lite)", () => {
    // safer-buffer rebuilds Buffer via `for (key in Buffer) Safer[key] = Buffer[key]`.
    // for…in only sees enumerable props, so the statics must be enumerable or the
    // copy drops them → "Buffer.isBuffer is not a function" at runtime.
    const copied: Record<string, unknown> = {};
    for (const key in Buffer) copied[key] = (Buffer as unknown as Record<string, unknown>)[key];
    expect(typeof copied.isBuffer).toBe("function");
    expect(typeof copied.from).toBe("function");
    expect(typeof copied.alloc).toBe("function");
    expect(typeof copied.concat).toBe("function");
  });
});

describe("encodings round-trip", () => {
  const text = "Hello, 世界! 🚀";
  it("utf8", () => {
    expect(Buffer.from(text, "utf8").toString("utf8")).toBe(text);
  });
  it("hex", () => {
    const b = Buffer.from([0xde, 0xad, 0xbe, 0xef]);
    expect(b.toString("hex")).toBe("deadbeef");
    expect([...Buffer.from("deadbeef", "hex")]).toEqual([0xde, 0xad, 0xbe, 0xef]);
  });
  it("base64 + base64url", () => {
    const b = Buffer.from("foobar");
    expect(b.toString("base64")).toBe("Zm9vYmFy");
    expect(Buffer.from("Zm9vYmFy", "base64").toString()).toBe("foobar");
    expect(Buffer.from([251, 255]).toString("base64url")).toBe("-_8"); // url-safe, no padding
  });
  it("latin1 + ascii", () => {
    expect(Buffer.from("café", "latin1").toString("latin1")).toBe("café");
    expect(Buffer.from([0x41, 0xc1]).toString("ascii")).toBe("A" + String.fromCharCode(0x41)); // high bit masked
  });
  it("ucs2/utf16le", () => {
    expect(Buffer.from("hi", "ucs2").toString("ucs2")).toBe("hi");
    expect(Buffer.from("hi", "ucs2").length).toBe(4);
  });
});

describe("comparison + manipulation", () => {
  it("concat with and without totalLength", () => {
    const c = Buffer.concat([Buffer.from([1, 2]), Buffer.from([3])]);
    expect([...c]).toEqual([1, 2, 3]);
    expect([...Buffer.concat([Buffer.from([1, 2]), Buffer.from([3, 4])], 3)]).toEqual([1, 2, 3]);
  });
  it("equals + compare", () => {
    expect(Buffer.from("ab").equals(Buffer.from("ab"))).toBe(true);
    expect(Buffer.from("ab").compare(Buffer.from("ac"))).toBe(-1);
    expect(Buffer.compare(Buffer.from([2]), Buffer.from([1]))).toBe(1);
  });
  it("copy + slice (view) + fill", () => {
    const src = Buffer.from([1, 2, 3, 4]);
    const dst = Buffer.alloc(4);
    expect(src.copy(dst, 1, 0, 2)).toBe(2);
    expect([...dst]).toEqual([0, 1, 2, 0]);
    const view = src.slice(1, 3);
    view[0] = 99;
    expect(src[1]).toBe(99); // slice shares memory
    expect([...Buffer.alloc(4).fill("ab")]).toEqual([97, 98, 97, 98]);
  });
  it("indexOf + includes", () => {
    const b = Buffer.from("hello world");
    expect(b.indexOf("world")).toBe(6);
    expect(b.indexOf(0x6f)).toBe(4); // 'o'
    expect(b.includes("zzz")).toBe(false);
  });
  it("write into an allocated buffer", () => {
    const b = Buffer.alloc(5);
    expect(b.write("abc")).toBe(3);
    expect(b.toString("utf8", 0, 3)).toBe("abc");
  });
  it("toJSON shape", () => {
    expect(Buffer.from([1, 2]).toJSON()).toEqual({ type: "Buffer", data: [1, 2] });
  });
});

describe("numeric accessors", () => {
  it("uint/int LE+BE round-trip", () => {
    const b = Buffer.alloc(4);
    b.writeUInt32LE(0x01020304);
    expect(b.readUInt32LE()).toBe(0x01020304);
    expect(b.readUInt32BE()).toBe(0x04030201);
    b.writeInt16BE(-2, 0);
    expect(b.readInt16BE(0)).toBe(-2);
  });
  it("float/double + BigInt 64-bit", () => {
    const b = Buffer.alloc(8);
    b.writeDoubleLE(3.14159);
    expect(b.readDoubleLE()).toBeCloseTo(3.14159);
    // BigInt(...) not the `n` literal — tsconfig targets ES2017.
    b.writeBigUInt64LE(BigInt("123456789012345"));
    expect(b.readBigUInt64LE()).toBe(BigInt("123456789012345"));
  });
  it("is a real Uint8Array subclass", () => {
    expect(Buffer.from([1]) instanceof Uint8Array).toBe(true);
  });
});
