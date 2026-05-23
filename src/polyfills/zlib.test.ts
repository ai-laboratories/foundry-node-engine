/**
 * zlib tests (P7). gzip/deflate/raw round-trips (sync + async + streams),
 * unzip auto-detect, and brotli compress/decompress (compressible input).
 */
import { describe, it, expect } from "vitest";
import zlib from "@/polyfills/zlib";

const text = "the quick brown fox ".repeat(50);

describe("gzip / deflate sync round-trips", () => {
  it("gzip → gunzip", () => {
    const c = zlib.gzipSync(text);
    expect(c[0]).toBe(0x1f); // gzip magic
    expect(zlib.gunzipSync(c).toString("utf8")).toBe(text);
  });
  it("deflate → inflate + raw variants", () => {
    expect(zlib.inflateSync(zlib.deflateSync(text)).toString("utf8")).toBe(text);
    expect(zlib.inflateRawSync(zlib.deflateRawSync(text)).toString("utf8")).toBe(text);
  });
  it("unzipSync auto-detects gzip vs zlib", () => {
    expect(zlib.unzipSync(zlib.gzipSync(text)).toString("utf8")).toBe(text);
    expect(zlib.unzipSync(zlib.deflateSync(text)).toString("utf8")).toBe(text);
  });
  it("compression actually shrinks repetitive data", () => {
    expect(zlib.gzipSync(text).length).toBeLessThan(text.length);
  });
});

describe("async callback form", () => {
  it("gzip/gunzip via callbacks", async () => {
    const c = await new Promise<Uint8Array>((res) => zlib.gzip(text, (_e: Error | null, r: Uint8Array) => res(r)));
    const back = await new Promise<Uint8Array>((res) => zlib.gunzip(c, (_e: Error | null, r: Uint8Array) => res(r)));
    expect(new TextDecoder().decode(back)).toBe(text);
  });
});

describe("Transform streams", () => {
  it("createGzip → createGunzip pipeline", async () => {
    const collect = (stream: ReturnType<typeof zlib.createGzip>, input: Uint8Array) =>
      new Promise<Uint8Array>((resolve) => {
        const parts: Uint8Array[] = [];
        stream.on("data", (c) => parts.push(c as Uint8Array));
        stream.on("end", () => {
          const total = parts.reduce((n, p) => n + p.length, 0);
          const out = new Uint8Array(total);
          let o = 0;
          for (const p of parts) (out.set(p, o), (o += p.length));
          resolve(out);
        });
        stream.end(input);
      });
    const compressed = await collect(zlib.createGzip(), new TextEncoder().encode(text));
    const back = await collect(zlib.createGunzip(), compressed);
    expect(new TextDecoder().decode(back)).toBe(text);
  });
});

describe("brotli", () => {
  it("compress → decompress round-trip (compressible input)", () => {
    const c = zlib.brotliCompressSync(text);
    expect(c.length).toBeLessThan(text.length);
    expect(zlib.brotliDecompressSync(c).toString("utf8")).toBe(text);
  });
  it("throws loudly when the pure-JS encoder can't compress tiny input (CR7)", () => {
    expect(() => zlib.brotliCompressSync("a")).toThrow(/brotli/i);
  });
});
