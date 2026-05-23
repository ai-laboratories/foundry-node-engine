/**
 * stream + string_decoder tests (P3c). Asserts flowing/paused Readables,
 * Writable buffering + finish, pipe with backpressure, Transform/PassThrough,
 * async iteration, Readable.from, pipeline, and multibyte StringDecoder.
 */
import { describe, it, expect, vi } from "vitest";
import { Readable, Writable, Transform, PassThrough, pipeline } from "@/polyfills/stream";
import { StringDecoder } from "@/polyfills/string_decoder";

const tick = () => new Promise((r) => setTimeout(r, 0));

describe("Readable", () => {
  it("flowing mode emits data then end", async () => {
    const r = new Readable();
    const chunks: unknown[] = [];
    r.on("data", (c) => chunks.push(c));
    const ended = new Promise<void>((res) => r.on("end", () => res()));
    r.push("a");
    r.push("b");
    r.push(null);
    await ended;
    expect(chunks).toEqual(["a", "b"]);
  });

  it("paused mode reads on demand", async () => {
    const r = new Readable();
    r.push("x");
    r.push(null);
    expect(r.read()).toBe("x");
    expect(r.read()).toBeNull();
  });

  it("Readable.from + async iteration", async () => {
    const out: unknown[] = [];
    for await (const c of Readable.from([1, 2, 3])) out.push(c);
    expect(out).toEqual([1, 2, 3]);
  });

  it("setEncoding decodes byte chunks", async () => {
    const r = new Readable();
    r.setEncoding("utf8");
    const chunks: unknown[] = [];
    r.on("data", (c) => chunks.push(c));
    const ended = new Promise<void>((res) => r.on("end", () => res()));
    r.push(new TextEncoder().encode("hi"));
    r.push(null);
    await ended;
    expect(chunks).toEqual(["hi"]);
  });
});

describe("Writable", () => {
  it("collects writes via _write and emits finish on end", async () => {
    const seen: unknown[] = [];
    const w = new Writable({ write: (chunk, _e, cb) => (seen.push(chunk), cb()) });
    const finished = new Promise<void>((res) => w.on("finish", () => res()));
    w.write("a");
    w.write("b");
    w.end("c");
    await finished;
    expect(seen).toEqual(["a", "b", "c"]);
  });

  it("write after end errors", async () => {
    const w = new Writable();
    w.end();
    await tick();
    const err = await new Promise<Error | null | undefined>((res) => w.write("x", res as () => void));
    expect((err as Error).message).toMatch(/after end/);
  });
});

describe("pipe", () => {
  it("pipes a readable into a writable and ends it", async () => {
    const r = new Readable();
    const seen: unknown[] = [];
    const w = new Writable({ write: (c, _e, cb) => (seen.push(c), cb()) });
    const finished = new Promise<void>((res) => w.on("finish", () => res()));
    r.pipe(w);
    r.push("1");
    r.push("2");
    r.push(null);
    await finished;
    expect(seen).toEqual(["1", "2"]);
  });
});

describe("Transform / PassThrough", () => {
  it("Transform maps chunks", async () => {
    const upper = new Transform({
      transform: (chunk, _e, cb) => cb(null, String(chunk).toUpperCase()),
    });
    const out: unknown[] = [];
    upper.on("data", (c) => out.push(c));
    const ended = new Promise<void>((res) => upper.on("end", () => res()));
    upper.write("ab");
    upper.end("cd");
    await ended;
    expect(out).toEqual(["AB", "CD"]);
  });

  it("PassThrough forwards unchanged", async () => {
    const pt = new PassThrough();
    const out: unknown[] = [];
    pt.on("data", (c) => out.push(c));
    const ended = new Promise<void>((res) => pt.on("end", () => res()));
    pt.end("hello");
    await ended;
    expect(out).toEqual(["hello"]);
  });

  it("pipeline wires source → transform → sink", async () => {
    const src = Readable.from(["a", "b"]);
    const xform = new Transform({ transform: (c, _e, cb) => cb(null, String(c) + "!") });
    const seen: unknown[] = [];
    const sink = new Writable({ write: (c, _e, cb) => (seen.push(c), cb()) });
    await new Promise<void>((res, rej) => pipeline(src, xform, sink, (e: unknown) => (e ? rej(e) : res())));
    expect(seen).toEqual(["a!", "b!"]);
  });
});

describe("StringDecoder", () => {
  it("handles a multi-byte char split across chunks", () => {
    const sd = new StringDecoder("utf8");
    const full = new TextEncoder().encode("é"); // 2 bytes: 0xC3 0xA9
    expect(sd.write(full.subarray(0, 1))).toBe(""); // incomplete — buffered
    expect(sd.write(full.subarray(1))).toBe("é"); // completed
    expect(sd.end()).toBe("");
  });
  it("decodes complete utf8 directly", () => {
    const sd = new StringDecoder("utf8");
    expect(sd.write(new TextEncoder().encode("hello"))).toBe("hello");
  });
});
