/**
 * fs tests (P4). Drives the fs adapter against a real MemoryVolume: the three
 * call styles (sync/callback/promises), relative-path resolution against cwd,
 * readdir withFileTypes (Dirent), the fd table (open/write/read/close), cp
 * recursive, streams (createReadStream/createWriteStream), and watch.
 */
import { describe, it, expect, vi } from "vitest";
import { MemoryVolume } from "@/memory-volume";
import { createFs } from "@/polyfills/fs";

function fsWith(cwd = "/app") {
  const vol = new MemoryVolume();
  return { vol, fs: createFs(vol, () => cwd) };
}

describe("fs sync", () => {
  it("write/read/exists/stat with absolute + relative paths", () => {
    const { fs } = fsWith("/app");
    fs.writeFileSync("/app/a.txt", "hello");
    expect(fs.readFileSync("/app/a.txt", "utf8")).toBe("hello");
    expect(fs.existsSync("a.txt")).toBe(true); // relative resolves against cwd
    expect(fs.statSync("a.txt")!.isFile()).toBe(true);
    expect(fs.statSync("a.txt")!.size).toBe(5);
  });

  it("statSync/lstatSync honor { throwIfNoEntry: false } (return undefined, no throw)", () => {
    const { fs } = fsWith("/app");
    fs.writeFileSync("/app/here.txt", "x");
    // Missing path: undefined instead of ENOENT — how c12/Nuxt + Vite probe files.
    expect(fs.statSync("/app/missing.txt", { throwIfNoEntry: false })).toBeUndefined();
    expect(fs.lstatSync("/app/missing.txt", { throwIfNoEntry: false })).toBeUndefined();
    // Existing path still returns the stat; default still throws.
    expect(fs.statSync("/app/here.txt", { throwIfNoEntry: false })?.isFile()).toBe(true);
    expect(() => fs.statSync("/app/missing.txt")).toThrow(/ENOENT/);
  });

  it("mkdir recursive + readdir + readdir withFileTypes", () => {
    const { fs } = fsWith();
    fs.mkdirSync("/app/d", { recursive: true });
    fs.writeFileSync("/app/d/x.js", "1");
    fs.mkdirSync("/app/d/sub");
    expect(fs.readdirSync("/app/d").sort()).toEqual(["sub", "x.js"]);
    const entries = fs.readdirSync("/app/d", { withFileTypes: true }) as Array<{ name: string; isDirectory(): boolean }>;
    expect(entries.find((e) => e.name === "sub")!.isDirectory()).toBe(true);
    expect(entries.find((e) => e.name === "x.js")!.isDirectory()).toBe(false);
  });

  it("rm recursive, rename, copyFile, cp recursive", () => {
    const { fs } = fsWith();
    fs.mkdirSync("/app/src/sub", { recursive: true });
    fs.writeFileSync("/app/src/sub/f.txt", "data");
    fs.cpSync("/app/src", "/app/dst", { recursive: true });
    expect(fs.readFileSync("/app/dst/sub/f.txt", "utf8")).toBe("data");
    fs.renameSync("/app/dst/sub/f.txt", "/app/dst/sub/g.txt");
    expect(fs.existsSync("/app/dst/sub/g.txt")).toBe(true);
    fs.rmSync("/app/src", { recursive: true });
    expect(fs.existsSync("/app/src")).toBe(false);
  });

  it("returns a Buffer without encoding, string with encoding", () => {
    const { fs } = fsWith();
    fs.writeFileSync("/app/b", new Uint8Array([1, 2, 3]));
    expect(fs.readFileSync("/app/b") instanceof Uint8Array).toBe(true);
    expect(typeof fs.readFileSync("/app/b", "hex")).toBe("string");
  });
});

describe("fs fd table", () => {
  it("open/write/read/close round-trip", () => {
    const { fs } = fsWith();
    const fd = fs.openSync("/app/file.bin", "w");
    fs.writeSync(fd, new Uint8Array([10, 20, 30]));
    fs.closeSync(fd);
    const rfd = fs.openSync("/app/file.bin", "r");
    const buf = new Uint8Array(3);
    expect(fs.readSync(rfd, buf, 0, 3, 0)).toBe(3);
    expect([...buf]).toEqual([10, 20, 30]);
    fs.closeSync(rfd);
  });

  it("promises.open returns a FileHandle with stat/read/close (mlly path probe)", async () => {
    const { fs } = fsWith();
    fs.writeFileSync("/app/h.bin", new Uint8Array([1, 2, 3, 4]));
    const handle = await fs.promises.open("/app/h.bin", "r");
    expect(typeof handle.fd).toBe("number");
    expect((await handle.stat()).isFile()).toBe(true);
    const buf = new Uint8Array(4);
    const { bytesRead } = await handle.read(buf, 0, 4, 0);
    expect(bytesRead).toBe(4);
    expect([...buf]).toEqual([1, 2, 3, 4]);
    expect([...(await handle.readFile() as Uint8Array)]).toEqual([1, 2, 3, 4]);
    await handle.close();
  });
});

describe("fs callbacks", () => {
  it("readFile/writeFile/stat callbacks", async () => {
    const { fs } = fsWith();
    await new Promise<void>((res) => fs.writeFile("/app/c.txt", "cb", () => res()));
    const data = await new Promise<string>((res, rej) => fs.readFile("/app/c.txt", "utf8", (e, d) => (e ? rej(e) : res(d as string))));
    expect(data).toBe("cb");
    const err = await new Promise<Error | null>((res) => fs.stat("/app/missing", (e) => res(e)));
    expect((err as unknown as { code: string }).code).toBe("ENOENT");
  });
});

describe("fs.promises", () => {
  it("readFile/writeFile/readdir/mkdir", async () => {
    const { fs } = fsWith();
    await fs.promises.mkdir("/app/p", { recursive: true });
    await fs.promises.writeFile("/app/p/f", "promise");
    expect(await fs.promises.readFile("/app/p/f", "utf8")).toBe("promise");
    expect(await fs.promises.readdir("/app/p")).toEqual(["f"]);
  });
});

describe("fs streams", () => {
  it("createReadStream emits the file then ends", async () => {
    const { fs } = fsWith();
    fs.writeFileSync("/app/r.txt", "stream me");
    const chunks: unknown[] = [];
    const rs = fs.createReadStream("/app/r.txt");
    rs.on("data", (c) => chunks.push(c));
    await new Promise<void>((res) => rs.on("end", () => res()));
    expect(Buffer.from(chunks[0] as Uint8Array).toString()).toBe("stream me");
  });

  it("createWriteStream flushes on end", async () => {
    const { vol, fs } = fsWith();
    const ws = fs.createWriteStream("/app/w.txt");
    ws.write("part1 ");
    ws.end("part2");
    await new Promise<void>((res) => ws.on("finish", () => res()));
    expect(new TextDecoder().decode(vol.readFileSync("/app/w.txt"))).toBe("part1 part2");
  });
});

describe("fs.watch", () => {
  it("fires on changes under a watched dir", () => {
    const { fs } = fsWith();
    fs.mkdirSync("/app/w", { recursive: true });
    const cb = vi.fn();
    fs.watch("/app/w", cb);
    fs.writeFileSync("/app/w/new.txt", "x");
    expect(cb).toHaveBeenCalledWith("rename", "new.txt");
  });
});
