/**
 * buffer — Node's `Buffer` for FoundryNodeEngine, as a `Uint8Array` subclass.
 * ====================================================================
 *
 * Browsers have no `Buffer`; tons of npm packages need it. This is an original
 * implementation of the documented surface over `Uint8Array`: the factory
 * statics (`from`/`alloc`/`concat`/…), every encoding Node supports
 * (utf8/hex/base64/base64url/latin1/ascii/ucs2), the fixed-width integer + float
 * read/write accessors (LE/BE incl. 64-bit BigInt), and the comparison/search
 * helpers (`equals`/`compare`/`indexOf`/`fill`/`copy`).
 *
 * utf8 uses the platform `TextEncoder`/`TextDecoder`; base64 reuses our portable
 * codec; the rest is byte math.
 */

import { bytesToBase64, base64ToBytes } from "../helpers/byte-encoding";

export type Encoding =
  | "utf8"
  | "utf-8"
  | "hex"
  | "base64"
  | "base64url"
  | "latin1"
  | "binary"
  | "ascii"
  | "ucs2"
  | "ucs-2"
  | "utf16le"
  | "utf-16le";

const enc = new TextEncoder();
const dec = new TextDecoder();

function normaliseEncoding(e?: string): Encoding {
  const k = (e ?? "utf8").toLowerCase();
  if (k === "utf-8" || k === "utf8") return "utf8";
  if (k === "ucs-2" || k === "utf16le" || k === "utf-16le" || k === "ucs2") return "ucs2";
  if (k === "binary") return "latin1";
  return k as Encoding;
}

// ---- encoding <-> bytes -------------------------------------------------

function strToBytes(str: string, encoding: Encoding): Uint8Array {
  switch (encoding) {
    case "utf8":
      return enc.encode(str);
    case "hex": {
      const clean = str.replace(/[^0-9a-fA-F]/g, "");
      const out = new Uint8Array(Math.floor(clean.length / 2));
      for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.substr(i * 2, 2), 16);
      return out;
    }
    case "base64":
    case "base64url":
      return base64ToBytes(str.replace(/-/g, "+").replace(/_/g, "/"));
    case "latin1":
    case "ascii": {
      const out = new Uint8Array(str.length);
      for (let i = 0; i < str.length; i++) out[i] = str.charCodeAt(i) & 0xff;
      return out;
    }
    case "ucs2": {
      const out = new Uint8Array(str.length * 2);
      const view = new DataView(out.buffer);
      for (let i = 0; i < str.length; i++) view.setUint16(i * 2, str.charCodeAt(i), true);
      return out;
    }
    default:
      return enc.encode(str);
  }
}

function bytesToStr(bytes: Uint8Array, encoding: Encoding): string {
  switch (encoding) {
    case "utf8":
      return dec.decode(bytes.buffer instanceof SharedArrayBuffer ? new Uint8Array(bytes) : bytes);
    case "hex":
      return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    case "base64":
      return bytesToBase64(bytes);
    case "base64url":
      return bytesToBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    case "latin1":
    case "ascii": {
      let s = "";
      for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(encoding === "ascii" ? bytes[i] & 0x7f : bytes[i]);
      return s;
    }
    case "ucs2": {
      let s = "";
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      for (let i = 0; i + 1 < bytes.length; i += 2) s += String.fromCharCode(view.getUint16(i, true));
      return s;
    }
    default:
      return dec.decode(bytes);
  }
}

// Buffer deliberately overrides Uint8Array's static `from()` with Node's
// encoding-aware signature. TS flags the static-side mismatch (a known
// limitation for Uint8Array subclasses) — the runtime behaviour is correct.
// @ts-expect-error -- intentional static `from` override (see note above)
export class Buffer extends Uint8Array {
  // ---- statics ----------------------------------------------------------

  static alloc(size: number, fill?: string | number | Buffer, encoding?: Encoding): Buffer {
    const buf = new Buffer(size); // zero-filled (Uint8Array default)
    if (fill !== undefined && fill !== 0) buf.fill(fill as never, 0, size, encoding);
    return buf;
  }
  static allocUnsafe(size: number): Buffer {
    return new Buffer(size);
  }
  static allocUnsafeSlow(size: number): Buffer {
    return new Buffer(size);
  }

  static from(value: string, encoding?: Encoding): Buffer;
  static from(value: ArrayBuffer | ArrayLike<number> | Buffer, offset?: number, length?: number): Buffer;
  static from(value: string | ArrayBuffer | ArrayLike<number> | Buffer, encodingOrOffset?: Encoding | number, length?: number): Buffer {
    if (typeof value === "string") {
      return bytesToBuffer(strToBytes(value, normaliseEncoding(encodingOrOffset as string)));
    }
    if (value instanceof ArrayBuffer) {
      const offset = (encodingOrOffset as number) ?? 0;
      const len = length ?? value.byteLength - offset;
      return bytesToBuffer(new Uint8Array(value, offset, len));
    }
    // Buffer/Uint8Array/array-of-numbers — copy the bytes.
    return bytesToBuffer(Uint8Array.from(value as ArrayLike<number>));
  }

  static concat(list: Uint8Array[], totalLength?: number): Buffer {
    const total = totalLength ?? list.reduce((n, b) => n + b.length, 0);
    const out = new Buffer(total);
    let offset = 0;
    for (const b of list) {
      if (offset >= total) break;
      out.set(b.subarray(0, total - offset), offset);
      offset += b.length;
    }
    return out;
  }

  static isBuffer(obj: unknown): obj is Buffer {
    return obj instanceof Buffer;
  }
  static byteLength(str: string, encoding?: Encoding): number {
    return strToBytes(str, normaliseEncoding(encoding)).length;
  }
  static compare(a: Uint8Array, b: Uint8Array): number {
    return compareBytes(a, b);
  }
  static isEncoding(e: string): boolean {
    try {
      normaliseEncoding(e);
      return ["utf8", "hex", "base64", "base64url", "latin1", "ascii", "ucs2"].includes(normaliseEncoding(e));
    } catch {
      return false;
    }
  }

  // ---- instance ---------------------------------------------------------

  toString(encoding?: Encoding, start = 0, end = this.length): string {
    return bytesToStr(this.subarray(start, end), normaliseEncoding(encoding));
  }
  toJSON(): { type: "Buffer"; data: number[] } {
    return { type: "Buffer", data: Array.from(this) };
  }

  write(str: string, offset = 0, length?: number, encoding?: Encoding): number {
    const bytes = strToBytes(str, normaliseEncoding(encoding));
    const len = Math.min(length ?? bytes.length, this.length - offset, bytes.length);
    this.set(bytes.subarray(0, len), offset);
    return len;
  }

  // slice/subarray must return Buffers (Node) — Uint8Array.subarray returns the
  // subclass automatically via Symbol.species, but we override to be explicit.
  slice(start?: number, end?: number): Buffer {
    return this.subarray(start, end) as Buffer;
  }

  equals(other: Uint8Array): boolean {
    return compareBytes(this, other) === 0;
  }
  compare(other: Uint8Array): number {
    return compareBytes(this, other);
  }

  copy(target: Uint8Array, targetStart = 0, sourceStart = 0, sourceEnd = this.length): number {
    const slice = this.subarray(sourceStart, sourceEnd);
    const len = Math.min(slice.length, target.length - targetStart);
    target.set(slice.subarray(0, len), targetStart);
    return len;
  }

  fill(value: string | number | Uint8Array, start = 0, end = this.length, encoding?: Encoding): this {
    const fillBytes =
      typeof value === "number"
        ? new Uint8Array([value & 0xff])
        : typeof value === "string"
          ? strToBytes(value, normaliseEncoding(encoding))
          : value;
    if (fillBytes.length === 0) return this;
    for (let i = start; i < end; i++) this[i] = fillBytes[(i - start) % fillBytes.length];
    return this;
  }

  indexOf(value: string | number | Uint8Array, byteOffset = 0, encoding?: Encoding): number {
    const needle = typeof value === "number" ? new Uint8Array([value & 0xff]) : typeof value === "string" ? strToBytes(value, normaliseEncoding(encoding)) : value;
    if (needle.length === 0) return byteOffset;
    outer: for (let i = Math.max(0, byteOffset); i <= this.length - needle.length; i++) {
      for (let j = 0; j < needle.length; j++) if (this[i + j] !== needle[j]) continue outer;
      return i;
    }
    return -1;
  }
  includes(value: string | number | Uint8Array, byteOffset = 0, encoding?: Encoding): boolean {
    return this.indexOf(value, byteOffset, encoding) !== -1;
  }

  // ---- fixed-width numeric accessors (via DataView) ---------------------

  private dv(): DataView {
    return new DataView(this.buffer, this.byteOffset, this.byteLength);
  }
  readUInt8(o = 0): number { return this[o]; }
  readUInt16LE(o = 0): number { return this.dv().getUint16(o, true); }
  readUInt16BE(o = 0): number { return this.dv().getUint16(o, false); }
  readUInt32LE(o = 0): number { return this.dv().getUint32(o, true); }
  readUInt32BE(o = 0): number { return this.dv().getUint32(o, false); }
  readInt8(o = 0): number { return this.dv().getInt8(o); }
  readInt16LE(o = 0): number { return this.dv().getInt16(o, true); }
  readInt16BE(o = 0): number { return this.dv().getInt16(o, false); }
  readInt32LE(o = 0): number { return this.dv().getInt32(o, true); }
  readInt32BE(o = 0): number { return this.dv().getInt32(o, false); }
  readFloatLE(o = 0): number { return this.dv().getFloat32(o, true); }
  readFloatBE(o = 0): number { return this.dv().getFloat32(o, false); }
  readDoubleLE(o = 0): number { return this.dv().getFloat64(o, true); }
  readDoubleBE(o = 0): number { return this.dv().getFloat64(o, false); }
  readBigUInt64LE(o = 0): bigint { return this.dv().getBigUint64(o, true); }
  readBigUInt64BE(o = 0): bigint { return this.dv().getBigUint64(o, false); }
  readBigInt64LE(o = 0): bigint { return this.dv().getBigInt64(o, true); }
  readBigInt64BE(o = 0): bigint { return this.dv().getBigInt64(o, false); }

  writeUInt8(v: number, o = 0): number { this[o] = v & 0xff; return o + 1; }
  writeUInt16LE(v: number, o = 0): number { this.dv().setUint16(o, v, true); return o + 2; }
  writeUInt16BE(v: number, o = 0): number { this.dv().setUint16(o, v, false); return o + 2; }
  writeUInt32LE(v: number, o = 0): number { this.dv().setUint32(o, v, true); return o + 4; }
  writeUInt32BE(v: number, o = 0): number { this.dv().setUint32(o, v, false); return o + 4; }
  writeInt8(v: number, o = 0): number { this.dv().setInt8(o, v); return o + 1; }
  writeInt16LE(v: number, o = 0): number { this.dv().setInt16(o, v, true); return o + 2; }
  writeInt16BE(v: number, o = 0): number { this.dv().setInt16(o, v, false); return o + 2; }
  writeInt32LE(v: number, o = 0): number { this.dv().setInt32(o, v, true); return o + 4; }
  writeInt32BE(v: number, o = 0): number { this.dv().setInt32(o, v, false); return o + 4; }
  writeFloatLE(v: number, o = 0): number { this.dv().setFloat32(o, v, true); return o + 4; }
  writeFloatBE(v: number, o = 0): number { this.dv().setFloat32(o, v, false); return o + 4; }
  writeDoubleLE(v: number, o = 0): number { this.dv().setFloat64(o, v, true); return o + 8; }
  writeDoubleBE(v: number, o = 0): number { this.dv().setFloat64(o, v, false); return o + 8; }
  writeBigUInt64LE(v: bigint, o = 0): number { this.dv().setBigUint64(o, v, true); return o + 8; }
  writeBigUInt64BE(v: bigint, o = 0): number { this.dv().setBigUint64(o, v, false); return o + 8; }
}

// Node's real `Buffer` is a plain function whose static methods are ENUMERABLE
// own properties. ES6 class statics are non-enumerable, which breaks packages
// that re-export Buffer by copying its statics with `for…in` — notably
// `safer-buffer`/`safe-buffer` (pulled in by iconv-lite → body-parser). Those
// loops silently skip every non-enumerable static, handing the consumer a Buffer
// with no `from`/`alloc`/`isBuffer` (→ "Buffer.isBuffer is not a function" when
// express.json() decodes a request body). Re-flag the statics enumerable so the
// copy picks them up, matching Node's behaviour.
for (const key of Object.getOwnPropertyNames(Buffer)) {
  if (key === "length" || key === "name" || key === "prototype") continue;
  const desc = Object.getOwnPropertyDescriptor(Buffer, key);
  if (desc && desc.enumerable === false) Object.defineProperty(Buffer, key, { ...desc, enumerable: true });
}

// Reinterpret a Uint8Array's bytes as a Buffer without copying.
function bytesToBuffer(bytes: Uint8Array): Buffer {
  return new Buffer(bytes.buffer as ArrayBuffer, bytes.byteOffset, bytes.byteLength);
}

// Lexicographic byte comparison → -1 / 0 / 1 (Node semantics).
function compareBytes(a: Uint8Array, b: Uint8Array): number {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  return a.length === b.length ? 0 : a.length < b.length ? -1 : 1;
}

// `require('buffer')` exposes { Buffer, constants, kMaxLength, ... }.
export const constants = { MAX_LENGTH: 0x7fffffff, MAX_STRING_LENGTH: 0x1fffffe8 };
export const kMaxLength = constants.MAX_LENGTH;
export const INSPECT_MAX_BYTES = 50;
export default { Buffer, constants, kMaxLength, INSPECT_MAX_BYTES };
