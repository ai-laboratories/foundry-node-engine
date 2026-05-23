/**
 * git/packfile — real git packfile encode/decode + pkt-line framing.
 * ==================================================================
 *
 * The wire format for clone/fetch/push. A pack is `"PACK"` + version(2) +
 * count, then `count` objects (a varint type+size header + a zlib stream), then
 * a 20-byte SHA-1 trailer. Objects may be deltas: `ref-delta` (base by sha) or
 * `ofs-delta` (base by negative offset). We DECODE all four base types + both
 * delta forms (full copy/insert delta application + transitive resolution);
 * we ENCODE non-delta only (always a valid pack — the server re-deltifies).
 *
 * pkt-line: a 4-hex length prefix (incl. itself) + payload; `0000` = flush.
 * Original implementation; reuses `pako` (the same lib `zlib` uses) + sha1.
 */

import pako, { Inflate } from "pako";
import { createHash } from "../../polyfills/crypto";
import { GitObjectStore, bytesToHex, type GitObjectType } from "./objects";

const TYPE_BY_CODE: Record<number, GitObjectType> = { 1: "commit", 2: "tree", 3: "blob", 4: "tag" };
const CODE_BY_TYPE: Record<GitObjectType, number> = { commit: 1, tree: 2, blob: 3, tag: 4 };

function concat(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

// ---- pkt-line --------------------------------------------------------------

const enc = new TextEncoder();
const dec = new TextDecoder();

/** Encode a payload as a pkt-line (string or bytes). */
export function pktLine(payload: string | Uint8Array): Uint8Array {
  const body = typeof payload === "string" ? enc.encode(payload) : payload;
  const len = body.length + 4;
  return concat([enc.encode(len.toString(16).padStart(4, "0")), body]);
}
export const PKT_FLUSH = enc.encode("0000");

/** Parse a pkt-line stream into payloads (flush packets become `null`). */
export function parsePktLines(buf: Uint8Array): Array<Uint8Array | null> {
  const out: Array<Uint8Array | null> = [];
  let i = 0;
  while (i + 4 <= buf.length) {
    const len = parseInt(dec.decode(buf.slice(i, i + 4)), 16);
    if (len === 0) {
      out.push(null);
      i += 4;
      continue;
    }
    out.push(buf.slice(i + 4, i + len));
    i += len;
  }
  return out;
}

// ---- encode ----------------------------------------------------------------

// Variable-length type+size header (little-endian-ish, 7 bits per byte).
function objHeader(type: number, size: number): Uint8Array {
  const bytes: number[] = [];
  let b = (type << 4) | (size & 0x0f);
  size >>= 4;
  while (size > 0) {
    bytes.push(b | 0x80);
    b = size & 0x7f;
    size >>= 7;
  }
  bytes.push(b);
  return Uint8Array.from(bytes);
}

/** Build a packfile of the given objects (read from `store`). */
export function encodePack(shas: string[], store: GitObjectStore): Uint8Array {
  const head = new Uint8Array(12);
  head.set(enc.encode("PACK"));
  const dv = new DataView(head.buffer);
  dv.setUint32(4, 2); // version
  dv.setUint32(8, shas.length);

  const parts: Uint8Array[] = [head];
  for (const sha of shas) {
    const { type, content } = store.read(sha);
    parts.push(objHeader(CODE_BY_TYPE[type], content.length));
    parts.push(pako.deflate(content));
  }
  const body = concat(parts);
  const trailer = createHash("sha1").update(body as never).digest() as unknown as Uint8Array;
  return concat([body, trailer]);
}

// ---- decode ----------------------------------------------------------------

interface RawEntry {
  offset: number;
  code: number; // 1-4 base, 6 ofs-delta, 7 ref-delta
  content: Uint8Array; // inflated payload (delta program for 6/7)
  baseRef?: string; // ref-delta base sha
  baseOffset?: number; // ofs-delta base absolute offset
}

// Read ONE zlib stream from a concatenated buffer (the next object follows it),
// returning the inflated bytes + how many input bytes the stream consumed.
//
// pako's streaming Inflate is greedy: if a single `push` runs past `Z_STREAM_END`
// into the next object's bytes, it tries to start a new member, fails the header
// check, and corrupts `strm.total_in`. So we consume in fast bulk chunks while
// the stream is still open, and the moment a chunk overshoots the end (errors),
// we redo only that final stretch byte-by-byte — where a 1-byte `push` can't
// overshoot, so `onEnd` captures the exact consumed count before any restart.
const BULK = 1024;

function concatChunks(chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return out;
}

function inflateOne(buf: Uint8Array, off: number): { data: Uint8Array; consumed: number } {
  const input = buf.slice(off);

  // Fast path: bulk chunks until the stream ends cleanly on a boundary, or a
  // chunk overshoots (err) — recording how far we got cleanly (`safePos`).
  let inf = new Inflate();
  const bulkChunks: Uint8Array[] = [];
  inf.onData = (c: Uint8Array) => bulkChunks.push(c);
  let pos = 0;
  let safePos = 0;
  while (pos < input.length) {
    const chunk = input.slice(pos, pos + BULK);
    inf.push(chunk, false);
    if (inf.err === 0 && !inf.ended) {
      pos += chunk.length;
      safePos = pos; // consumed cleanly, stream still open
      continue;
    }
    if (inf.err === 0 && inf.ended) {
      return { data: concatChunks(bulkChunks), consumed: inf.strm.total_in };
    }
    break; // this chunk contained the stream end + overshoot — refine below
  }

  // Refine: fresh inflate, bulk-push the end-free prefix, then byte-by-byte.
  inf = new Inflate();
  const chunks: Uint8Array[] = [];
  inf.onData = (c: Uint8Array) => chunks.push(c);
  let consumed = -1;
  const origEnd = inf.onEnd.bind(inf);
  inf.onEnd = function (status: number) {
    if (consumed < 0) consumed = this.strm.total_in;
    origEnd(status);
  };
  if (safePos > 0) inf.push(input.slice(0, safePos), false);
  for (let p = safePos; p < input.length && consumed < 0; p++) {
    inf.push(input.slice(p, p + 1), false);
  }
  if (consumed < 0) throw new Error("packfile inflate error: stream did not terminate");
  return { data: concatChunks(chunks), consumed };
}

/** Decode a packfile into objects and write them all into `store`. Returns the
 *  list of written shas. Resolves ref + ofs deltas transitively. */
export function decodePack(pack: Uint8Array, store: GitObjectStore): string[] {
  if (dec.decode(pack.slice(0, 4)) !== "PACK") throw new Error("bad packfile signature");
  const dv = new DataView(pack.buffer, pack.byteOffset);
  const count = dv.getUint32(8);
  let i = 12;
  const entries: RawEntry[] = [];

  for (let n = 0; n < count; n++) {
    const offset = i;
    let b = pack[i++];
    const code = (b >> 4) & 0x7;
    let size = b & 0x0f;
    let shift = 4;
    while (b & 0x80) {
      b = pack[i++];
      size |= (b & 0x7f) << shift;
      shift += 7;
    }
    let baseRef: string | undefined;
    let baseOffset: number | undefined;
    if (code === 7) {
      baseRef = bytesToHex(pack.slice(i, i + 20));
      i += 20;
    } else if (code === 6) {
      // Negative offset to the base object's start (big-endian varint).
      let c = pack[i++];
      let value = c & 0x7f;
      while (c & 0x80) {
        c = pack[i++];
        value = ((value + 1) << 7) | (c & 0x7f);
      }
      baseOffset = offset - value;
    }
    const { data, consumed } = inflateOne(pack, i);
    i += consumed;
    entries.push({ offset, code, content: data, baseRef, baseOffset });
    void size; // size is the inflated length; we trust the stream end
  }

  // Resolve. Non-deltas first; deltas when their base is available.
  const byOffset = new Map<number, RawEntry>();
  for (const e of entries) byOffset.set(e.offset, e);
  const resolved = new Map<number, { type: GitObjectType; content: Uint8Array; sha: string }>();
  const written: string[] = [];

  const resolveEntry = (e: RawEntry): { type: GitObjectType; content: Uint8Array; sha: string } => {
    if (resolved.has(e.offset)) return resolved.get(e.offset)!;
    let result: { type: GitObjectType; content: Uint8Array };
    if (e.code <= 4) {
      result = { type: TYPE_BY_CODE[e.code], content: e.content };
    } else {
      // delta — get the base's (type, content)
      let base: { type: GitObjectType; content: Uint8Array };
      if (e.code === 6) {
        base = resolveEntry(byOffset.get(e.baseOffset!)!);
      } else {
        const fromPack = entries.find((x) => resolved.get(x.offset)?.sha === e.baseRef);
        if (fromPack) base = resolveEntry(fromPack);
        else base = store.read(e.baseRef!); // base already in the store (thin pack)
      }
      result = { type: base.type, content: applyDelta(base.content, e.content) };
    }
    const sha = store.write(result.type, result.content);
    const full = { ...result, sha };
    resolved.set(e.offset, full);
    written.push(sha);
    return full;
  };

  for (const e of entries) resolveEntry(e);
  return written;
}

// Apply a git delta program to a base buffer.
function applyDelta(base: Uint8Array, delta: Uint8Array): Uint8Array {
  let i = 0;
  const readVarint = (): number => {
    let value = 0;
    let shift = 0;
    let b: number;
    do {
      b = delta[i++];
      value |= (b & 0x7f) << shift;
      shift += 7;
    } while (b & 0x80);
    return value;
  };
  readVarint(); // base size (unused — we have the base)
  const outSize = readVarint();
  const out = new Uint8Array(outSize);
  let pos = 0;
  while (i < delta.length) {
    const op = delta[i++];
    if (op & 0x80) {
      // copy from base: offset + size encoded by the low bits of op
      let offset = 0;
      let size = 0;
      if (op & 0x01) offset |= delta[i++];
      if (op & 0x02) offset |= delta[i++] << 8;
      if (op & 0x04) offset |= delta[i++] << 16;
      if (op & 0x08) offset |= delta[i++] << 24;
      if (op & 0x10) size |= delta[i++];
      if (op & 0x20) size |= delta[i++] << 8;
      if (op & 0x40) size |= delta[i++] << 16;
      if (size === 0) size = 0x10000;
      out.set(base.slice(offset, offset + size), pos);
      pos += size;
    } else if (op) {
      // insert `op` literal bytes
      out.set(delta.slice(i, i + op), pos);
      pos += op;
      i += op;
    } else {
      throw new Error("invalid delta opcode 0");
    }
  }
  return out;
}
