/**
 * WASI tests (P8d). Exercises the wasi_snapshot_preview1 host functions
 * directly against a real WebAssembly.Memory + the VFS: args/environ, random,
 * clock, fd_write to stdout, a path_open → fd_write → fd_seek → fd_read file
 * round-trip (landing in the VFS), fd_readdir, prestat, and proc_exit.
 */
import { describe, it, expect, vi } from "vitest";
import { MemoryVolume } from "@/memory-volume";
import { createWasi, WasiExit } from "@/polyfills/wasi";

const enc = new TextEncoder();
const dec = new TextDecoder();

// Build a WASI bound to a volume + a fake instance exporting a real memory.
function setup(opts: { args?: string[]; env?: Record<string, string>; preopens?: Record<string, string> } = {}) {
  const vol = new MemoryVolume();
  const out: string[] = [];
  const err: string[] = [];
  const { WASI } = createWasi(vol, (s) => out.push(s), (s) => err.push(s));
  const wasi = new WASI(opts);
  const memory = new WebAssembly.Memory({ initial: 4 }); // 256 KiB
  wasi.start({ exports: { memory, _start: () => {} } } as unknown as WebAssembly.Instance);
  const view = new DataView(memory.buffer);
  const bytes = new Uint8Array(memory.buffer);
  // `i64` WASI params arrive from real WASM as a single BigInt (the standard
  // BigInt-integration ABI), so calls below pass `0n` etc. where the spec lists
  // an i64 (path_open rights, fd_seek offset, fd_readdir cookie, clock precision).
  const imp = wasi.getImportObject().wasi_snapshot_preview1 as Record<string, (...a: Array<number | bigint>) => number>;
  return { vol, out, err, imp, view, bytes };
}

describe("WASI args / environ / random / clock", () => {
  it("args_sizes_get + args_get", () => {
    const { imp, view, bytes } = setup({ args: ["main", "hello"] });
    expect(imp.args_sizes_get(0, 8)).toBe(0);
    expect(view.getUint32(0, true)).toBe(2); // argc
    imp.args_get(100, 200);
    const firstPtr = view.getUint32(100, true);
    expect(dec.decode(bytes.subarray(firstPtr, firstPtr + 4))).toBe("main");
  });

  it("environ round-trips KEY=VALUE", () => {
    const { imp, view, bytes } = setup({ env: { FOO: "bar" } });
    imp.environ_sizes_get(0, 8);
    expect(view.getUint32(0, true)).toBe(1);
    imp.environ_get(100, 200);
    const ptr = view.getUint32(100, true);
    expect(dec.decode(bytes.subarray(ptr, ptr + 7))).toBe("FOO=bar");
  });

  it("random_get fills memory; clock_time_get writes a time", () => {
    const { imp, bytes, view } = setup();
    imp.random_get(500, 16);
    expect(bytes.subarray(500, 516).some((b) => b !== 0)).toBe(true);
    imp.clock_time_get(0, 0n, 600); // (id, precision:i64, timePtr)
    expect(view.getBigUint64(600, true) > BigInt(0)).toBe(true);
  });
});

describe("WASI fd_write to stdout", () => {
  it("writes an iovec to the stdout sink", () => {
    const { imp, out, view, bytes } = setup();
    bytes.set(enc.encode("hi wasi"), 200); // data
    view.setUint32(100, 200, true); // iov.buf
    view.setUint32(104, 7, true); // iov.len
    expect(imp.fd_write(1, 100, 1, 300)).toBe(0);
    expect(out.join("")).toBe("hi wasi");
    expect(view.getUint32(300, true)).toBe(7); // nwritten
  });
});

describe("WASI file I/O over the VFS", () => {
  it("path_open(CREAT) → fd_write → fd_seek → fd_read round-trip lands in the VFS", () => {
    const { imp, vol, view, bytes } = setup({ preopens: { "/": "/sandbox" } });
    // path_open dir fd = 3 (first preopen). Create "out.txt".
    bytes.set(enc.encode("out.txt"), 50);
    // (dirFd, dirflags, pathPtr, pathLen, oflags, rightsBase:i64, rightsInh:i64, fdflags, fdOutPtr)
    const r = imp.path_open(3, 0, 50, 7, /*CREAT*/ 1, 0n, 0n, 0, 400);
    expect(r).toBe(0);
    const fd = view.getUint32(400, true);
    expect(fd).toBeGreaterThanOrEqual(3);

    // Write "payload" to the file.
    bytes.set(enc.encode("payload"), 600);
    view.setUint32(500, 600, true);
    view.setUint32(504, 7, true);
    imp.fd_write(fd, 500, 1, 700);
    expect(dec.decode(vol.readFileSync("/sandbox/out.txt"))).toBe("payload");

    // Seek to 0 and read it back.
    imp.fd_seek(fd, 0n, /*SET*/ 0, 710); // (fd, offset:i64, whence, newOffsetPtr)
    view.setUint32(800, 900, true); // read iov.buf
    view.setUint32(804, 16, true); // read iov.len
    imp.fd_read(fd, 800, 1, 820);
    const nread = view.getUint32(820, true);
    expect(dec.decode(bytes.subarray(900, 900 + nread))).toBe("payload");

    expect(imp.fd_close(fd)).toBe(0);
  });

  it("fd_readdir lists a preopened directory", () => {
    const { imp, vol, view, bytes } = setup({ preopens: { "/": "/sandbox" } });
    vol.mkdirSync("/sandbox", { recursive: true });
    vol.writeFileSync("/sandbox/a.txt", "1");
    vol.writeFileSync("/sandbox/b.txt", "2");
    imp.fd_readdir(3, 1000, 4096, 0n, 1990); // (fd, bufPtr, bufLen, cookie:i64, bufUsedPtr)
    const used = view.getUint32(1990, true);
    expect(used).toBeGreaterThan(0);
    // First dirent: namlen at +16, name at +24.
    const namlen = view.getUint32(1000 + 16, true);
    const name = dec.decode(bytes.subarray(1000 + 24, 1000 + 24 + namlen));
    expect(["a.txt", "b.txt"]).toContain(name);
  });

  it("fd_prestat_get reports the preopen dir", () => {
    const { imp, view } = setup({ preopens: { "/": "/sandbox" } });
    expect(imp.fd_prestat_get(3, 100)).toBe(0);
    expect(view.getUint8(100)).toBe(0); // tag = dir
    expect(view.getUint32(104, true)).toBe(1); // "/" length
  });
});

describe("WASI proc_exit", () => {
  it("throws WasiExit with the code", () => {
    const { imp } = setup();
    try {
      imp.proc_exit(3);
      expect.unreachable("proc_exit should throw");
    } catch (e) {
      expect(e).toBeInstanceOf(WasiExit);
      expect((e as WasiExit).code).toBe(3);
    }
  });
});
