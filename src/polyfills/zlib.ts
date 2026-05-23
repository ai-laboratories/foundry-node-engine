/**
 * zlib — Node's `zlib` for FoundryNodeEngine.
 * ====================================
 *
 * gzip/deflate (raw + zlib-wrapped) are sync + complete via `pako` (§1.5 reuse).
 * brotli rides the pure-JS `brotli` package. All three come in the three Node
 * shapes: `*Sync`, the async callback form, and the `create*` Transform streams
 * (built on P3's Transform).
 *
 * Brotli caveat (CR7 — loud, documented): the pure-JS `brotli` encoder returns
 * null for tiny/incompressible inputs (a library limitation Node doesn't have),
 * so `brotliCompressSync` throws a clear error for those rather than emit a
 * fake stream. Decompression + normal-sized compression work fully.
 */

import pako from "pako";
import * as brotli from "brotli";
import { Transform } from "./stream";
import { Buffer } from "./buffer";

type Input = string | Uint8Array | ArrayBuffer;
type Cb = (err: Error | null, result: Buffer) => void;

function toBytes(data: Input): Uint8Array {
  if (typeof data === "string") return new TextEncoder().encode(data);
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  return data;
}

// ---- synchronous codecs (pako + brotli) --------------------------------
export const gzipSync = (data: Input): Buffer => Buffer.from(pako.gzip(toBytes(data)));
export const gunzipSync = (data: Input): Buffer => Buffer.from(pako.ungzip(toBytes(data)));
export const deflateSync = (data: Input): Buffer => Buffer.from(pako.deflate(toBytes(data)));
export const inflateSync = (data: Input): Buffer => Buffer.from(pako.inflate(toBytes(data)));
export const deflateRawSync = (data: Input): Buffer => Buffer.from(pako.deflateRaw(toBytes(data)));
export const inflateRawSync = (data: Input): Buffer => Buffer.from(pako.inflateRaw(toBytes(data)));
// `unzip` auto-detects gzip vs zlib by the header magic (0x1f8b = gzip).
export const unzipSync = (data: Input): Buffer => {
  const b = toBytes(data);
  return Buffer.from(b[0] === 0x1f && b[1] === 0x8b ? pako.ungzip(b) : pako.inflate(b));
};

export function brotliCompressSync(data: Input): Buffer {
  const out = brotli.compress(toBytes(data), { quality: 11 });
  if (!out) {
    throw Object.assign(new Error("brotliCompressSync: the pure-JS brotli encoder cannot compress this input (too small/incompressible) — use gzip"), {
      code: "ERR_BROTLI_ENCODE",
    });
  }
  return Buffer.from(out);
}
export const brotliDecompressSync = (data: Input): Buffer => Buffer.from(brotli.decompress(toBytes(data)));

// ---- async callback wrappers -------------------------------------------
const asAsync =
  (syncFn: (d: Input) => Buffer) =>
  (data: Input, optsOrCb: unknown, cb?: Cb): void => {
    const callback = (typeof optsOrCb === "function" ? optsOrCb : cb) as Cb;
    try {
      const r = syncFn(data);
      setTimeout(() => callback(null, r), 0);
    } catch (e) {
      setTimeout(() => callback(e as Error, Buffer.alloc(0)), 0);
    }
  };
export const gzip = asAsync(gzipSync);
export const gunzip = asAsync(gunzipSync);
export const deflate = asAsync(deflateSync);
export const inflate = asAsync(inflateSync);
export const deflateRaw = asAsync(deflateRawSync);
export const inflateRaw = asAsync(inflateRawSync);
export const unzip = asAsync(unzipSync);
export const brotliCompress = asAsync(brotliCompressSync);
export const brotliDecompress = asAsync(brotliDecompressSync);

// ---- Transform streams --------------------------------------------------
// Buffer all input, transform on flush (correct for in-memory use; chunked
// streaming compression isn't needed at our scale).
function codecStream(syncFn: (d: Input) => Buffer): Transform {
  const parts: Uint8Array[] = [];
  return new Transform({
    transform(chunk, _enc, callback) {
      parts.push(typeof chunk === "string" ? new TextEncoder().encode(chunk) : (chunk as Uint8Array));
      callback();
    },
    flush(callback) {
      try {
        callback(null, syncFn(Buffer.concat(parts)));
      } catch (e) {
        callback(e as Error);
      }
    },
  });
}
export const createGzip = (): Transform => codecStream(gzipSync);
export const createGunzip = (): Transform => codecStream(gunzipSync);
export const createDeflate = (): Transform => codecStream(deflateSync);
export const createInflate = (): Transform => codecStream(inflateSync);
export const createDeflateRaw = (): Transform => codecStream(deflateRawSync);
export const createInflateRaw = (): Transform => codecStream(inflateRawSync);
export const createUnzip = (): Transform => codecStream(unzipSync);
export const createBrotliCompress = (): Transform => codecStream(brotliCompressSync);
export const createBrotliDecompress = (): Transform => codecStream(brotliDecompressSync);

export const constants = {
  Z_NO_FLUSH: 0, Z_SYNC_FLUSH: 2, Z_FULL_FLUSH: 3, Z_FINISH: 4,
  Z_OK: 0, Z_STREAM_END: 1, Z_BEST_SPEED: 1, Z_BEST_COMPRESSION: 9, Z_DEFAULT_COMPRESSION: -1,
  BROTLI_OPERATION_PROCESS: 0, BROTLI_OPERATION_FINISH: 2,
};

export default {
  gzipSync, gunzipSync, deflateSync, inflateSync, deflateRawSync, inflateRawSync, unzipSync,
  brotliCompressSync, brotliDecompressSync,
  gzip, gunzip, deflate, inflate, deflateRaw, inflateRaw, unzip, brotliCompress, brotliDecompress,
  createGzip, createGunzip, createDeflate, createInflate, createDeflateRaw, createInflateRaw, createUnzip,
  createBrotliCompress, createBrotliDecompress,
  constants,
};
