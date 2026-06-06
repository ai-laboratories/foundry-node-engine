/**
 * MemoryVolume — complete behaviour suite (P1).
 * ==============================================
 *
 * Asserts Node-`fs` parity: path normalisation, file CRUD, directories,
 * stat/lstat (predicates + inode stability), the full SystemError code set,
 * rename of files + subtrees, symlink/readlink/realpath, hardlinks, chmod,
 * append/truncate, the async callback API, fs.watch (exact/dir/recursive),
 * the global change feed, high-level change/delete events, getStats/dispose,
 * and snapshot round-trips (CR9). Tests assert behaviour, never source shape.
 */
import { describe, it, expect, vi } from "vitest";
import { MemoryVolume, type SystemError } from "@/memory-volume";

const dec = new TextDecoder();

function vol() {
  return new MemoryVolume();
}
function codeOf(fn: () => void): string {
  try {
    fn();
  } catch (e) {
    return (e as SystemError).code;
  }
  throw new Error("expected throw, got none");
}

describe("path normalisation", () => {
  it("normalises absolute/relative/dot segments", () => {
    const v = vol();
    expect(v.normalize("/a/b/../c")).toBe("/a/c");
    expect(v.normalize("a/./b")).toBe("/a/b");
    expect(v.normalize("/a//b/")).toBe("/a/b");
    expect(v.normalize("/")).toBe("/");
    expect(v.normalize("")).toBe("/");
    expect(v.normalize("/a/b/../../..")).toBe("/");
  });
});

describe("file read/write", () => {
  it("writes and reads back bytes and utf8", () => {
    const v = vol();
    v.writeFileSync("/hello.txt", "hi there");
    expect(v.readFileSync("/hello.txt", "utf8")).toBe("hi there");
    expect(v.readFileSync("/hello.txt")).toBeInstanceOf(Uint8Array);
    expect(dec.decode(v.readFileSync("/hello.txt"))).toBe("hi there");
  });

  it("auto-creates parent directories on write", () => {
    const v = vol();
    v.writeFileSync("/deep/nested/file.js", "x");
    expect(v.existsSync("/deep/nested")).toBe(true);
    expect(v.statSync("/deep/nested").isDirectory()).toBe(true);
  });

  it("preserves arbitrary binary content", () => {
    const v = vol();
    const bytes = new Uint8Array([0, 1, 2, 255, 128, 0]);
    v.writeFileSync("/bin", bytes);
    expect([...v.readFileSync("/bin")]).toEqual([...bytes]);
  });

  it("throws ENOENT reading a missing file, EISDIR reading a dir", () => {
    const v = vol();
    expect(codeOf(() => v.readFileSync("/nope"))).toBe("ENOENT");
    v.mkdirSync("/d");
    expect(codeOf(() => v.readFileSync("/d"))).toBe("EISDIR");
  });

  it("appendFileSync concatenates, truncateSync grows/shrinks", () => {
    const v = vol();
    v.writeFileSync("/a", "ab");
    v.appendFileSync("/a", "cd");
    expect(v.readFileSync("/a", "utf8")).toBe("abcd");
    v.truncateSync("/a", 2);
    expect(v.readFileSync("/a", "utf8")).toBe("ab");
    v.truncateSync("/a", 4);
    expect(v.readFileSync("/a").length).toBe(4);
  });

  it("copyFileSync duplicates content", () => {
    const v = vol();
    v.writeFileSync("/src", "data");
    v.copyFileSync("/src", "/dst");
    expect(v.readFileSync("/dst", "utf8")).toBe("data");
  });
});

describe("directories", () => {
  it("mkdir non-recursive requires existing parent and rejects EEXIST", () => {
    const v = vol();
    expect(codeOf(() => v.mkdirSync("/a/b"))).toBe("ENOENT");
    v.mkdirSync("/a");
    expect(codeOf(() => v.mkdirSync("/a"))).toBe("EEXIST");
  });

  it("mkdir recursive creates the whole chain", () => {
    const v = vol();
    v.mkdirSync("/x/y/z", { recursive: true });
    expect(v.existsSync("/x/y/z")).toBe(true);
  });

  it("readdir lists entries; ENOTDIR on a file; ENOENT on missing", () => {
    const v = vol();
    v.mkdirSync("/d");
    v.writeFileSync("/d/a", "1");
    v.writeFileSync("/d/b", "2");
    expect(v.readdirSync("/d").sort()).toEqual(["a", "b"]);
    expect(codeOf(() => v.readdirSync("/d/a"))).toBe("ENOTDIR");
    expect(codeOf(() => v.readdirSync("/nope"))).toBe("ENOENT");
  });

  it("rmdir only removes empty dirs", () => {
    const v = vol();
    v.mkdirSync("/d");
    v.writeFileSync("/d/f", "x");
    expect(codeOf(() => v.rmdirSync("/d"))).toBe("ENOTEMPTY");
    v.unlinkSync("/d/f");
    v.rmdirSync("/d");
    expect(v.existsSync("/d")).toBe(false);
  });

  it("unlink removes files but refuses directories", () => {
    const v = vol();
    v.mkdirSync("/d");
    expect(codeOf(() => v.unlinkSync("/d"))).toBe("EISDIR");
    v.writeFileSync("/f", "x");
    v.unlinkSync("/f");
    expect(v.existsSync("/f")).toBe(false);
  });

  it("rmSync recursive removes a populated subtree; force ignores missing", () => {
    const v = vol();
    v.mkdirSync("/p/q", { recursive: true });
    v.writeFileSync("/p/q/a", "1");
    v.writeFileSync("/p/b", "2");
    expect(codeOf(() => v.rmSync("/p"))).toBe("ENOTEMPTY");
    v.rmSync("/p", { recursive: true });
    expect(v.existsSync("/p")).toBe(false);
    expect(codeOf(() => v.rmSync("/gone"))).toBe("ENOENT");
    expect(() => v.rmSync("/gone", { force: true })).not.toThrow();
  });
});

describe("stat / lstat", () => {
  it("reports correct predicates and size", () => {
    const v = vol();
    v.writeFileSync("/f", "12345");
    v.mkdirSync("/d");
    const f = v.statSync("/f");
    expect(f.isFile()).toBe(true);
    expect(f.isDirectory()).toBe(false);
    expect(f.size).toBe(5);
    expect(v.statSync("/d").isDirectory()).toBe(true);
    expect(f.mtime).toBeInstanceOf(Date);
    expect(f.mtimeMs).toBeTypeOf("number");
  });

  it("assigns stable, unique inodes per path", () => {
    const v = vol();
    v.writeFileSync("/a", "1");
    v.writeFileSync("/b", "2");
    const inoA = v.statSync("/a").ino;
    expect(v.statSync("/a").ino).toBe(inoA); // stable
    expect(v.statSync("/b").ino).not.toBe(inoA); // unique
  });

  it("lstat does not follow a terminal symlink; stat does", () => {
    const v = vol();
    v.writeFileSync("/target", "data");
    v.symlinkSync("/target", "/link");
    expect(v.lstatSync("/link").isSymbolicLink()).toBe(true);
    expect(v.statSync("/link").isFile()).toBe(true);
  });
});

describe("rename", () => {
  it("renames a file", () => {
    const v = vol();
    v.writeFileSync("/a", "x");
    v.renameSync("/a", "/b");
    expect(v.existsSync("/a")).toBe(false);
    expect(v.readFileSync("/b", "utf8")).toBe("x");
  });

  it("renames a directory subtree and re-keys inodes", () => {
    const v = vol();
    v.mkdirSync("/src/sub", { recursive: true });
    v.writeFileSync("/src/sub/f", "deep");
    const oldIno = v.statSync("/src/sub/f").ino;
    v.renameSync("/src", "/dst");
    expect(v.readFileSync("/dst/sub/f", "utf8")).toBe("deep");
    expect(v.existsSync("/src")).toBe(false);
    expect(v.statSync("/dst/sub/f").ino).toBe(oldIno); // identity preserved
  });

  it("ENOENT renaming a missing source", () => {
    const v = vol();
    expect(codeOf(() => v.renameSync("/no", "/x"))).toBe("ENOENT");
  });
});

describe("symlinks / hardlinks / perms", () => {
  it("symlink + readlink + realpath", () => {
    const v = vol();
    v.mkdirSync("/dir");
    v.writeFileSync("/dir/real", "R");
    v.symlinkSync("/dir/real", "/alias");
    expect(v.readlinkSync("/alias")).toBe("/dir/real");
    expect(v.realpathSync("/alias")).toBe("/dir/real");
    expect(codeOf(() => v.readlinkSync("/dir/real"))).toBe("EINVAL");
  });

  it("a symlink CYCLE is ELOOP for stat, and existsSync returns false (never throws)", () => {
    const v = vol();
    v.symlinkSync("/b", "/a"); // a → b → a
    v.symlinkSync("/a", "/b");
    expect(v.existsSync("/a")).toBe(false);             // Node contract: no throw
    expect(codeOf(() => v.statSync("/a"))).toBe("ELOOP"); // proper ELOOP, not a stack overflow
  });

  it("hardlink shares content at creation", () => {
    const v = vol();
    v.writeFileSync("/orig", "shared");
    v.linkSync("/orig", "/hard");
    expect(v.readFileSync("/hard", "utf8")).toBe("shared");
    expect(codeOf(() => v.linkSync("/missing", "/x"))).toBe("ENOENT");
  });

  it("chmod is observable in stat().mode (improvement over reference)", () => {
    const v = vol();
    v.writeFileSync("/script.sh", "#!/bin/sh");
    v.chmodSync("/script.sh", 0o100755);
    expect(v.statSync("/script.sh").mode).toBe(0o100755);
    expect(codeOf(() => v.chmodSync("/nope", 0o755))).toBe("ENOENT");
  });

  it("accessSync throws ENOENT on a missing path", () => {
    const v = vol();
    expect(codeOf(() => v.accessSync("/nope"))).toBe("ENOENT");
  });
});

describe("async callback API", () => {
  it("readFile/stat/readdir resolve asynchronously", async () => {
    const v = vol();
    v.writeFileSync("/a", "hello");
    const data = await new Promise<string>((res, rej) =>
      v.readFile("/a", { encoding: "utf8" }, (e, d) => (e ? rej(e) : res(d as string))),
    );
    expect(data).toBe("hello");
    const st = await new Promise((res, rej) => v.stat("/a", (e, s) => (e ? rej(e) : res(s))));
    expect((st as { size: number }).size).toBe(5);
  });

  it("propagates errors to the callback", async () => {
    const v = vol();
    const err = await new Promise<Error | null>((res) => v.readFile("/missing", (e) => res(e)));
    expect((err as SystemError).code).toBe("ENOENT");
  });
});

describe("fs.watch", () => {
  it("fires for the exact watched file", () => {
    const v = vol();
    v.writeFileSync("/f", "1");
    const cb = vi.fn();
    const w = v.watch("/f", cb);
    v.writeFileSync("/f", "2");
    expect(cb).toHaveBeenCalledWith("change", "f");
    w.close();
    v.writeFileSync("/f", "3");
    expect(cb).toHaveBeenCalledTimes(1); // no events after close
  });

  it("fires for direct children of a watched directory", () => {
    const v = vol();
    v.mkdirSync("/d");
    const cb = vi.fn();
    v.watch("/d", cb);
    v.writeFileSync("/d/new.txt", "x");
    expect(cb).toHaveBeenCalledWith("rename", "new.txt");
  });

  it("recursive watch reports descendant paths relative to the root", () => {
    const v = vol();
    v.mkdirSync("/r/sub", { recursive: true });
    const cb = vi.fn();
    v.watch("/r", { recursive: true }, cb);
    v.writeFileSync("/r/sub/deep.js", "x");
    expect(cb).toHaveBeenCalledWith("rename", "sub/deep.js");
  });

  it("FSWatcher emits change events too", () => {
    const v = vol();
    v.writeFileSync("/f", "1");
    const onChange = vi.fn();
    const w = v.watch("/f");
    w.on("change", onChange);
    v.writeFileSync("/f", "2");
    expect(onChange).toHaveBeenCalledWith("change", "f");
  });
});

describe("global feed + semantic events", () => {
  it("onGlobalChange reports add/change/unlink", () => {
    const v = vol();
    const events: Array<[string, string]> = [];
    const stop = v.onGlobalChange((p, e) => events.push([p, e]));
    v.writeFileSync("/a", "1");
    v.writeFileSync("/a", "2");
    v.unlinkSync("/a");
    expect(events).toEqual([
      ["/a", "add"],
      ["/a", "change"],
      ["/a", "unlink"],
    ]);
    stop();
    v.writeFileSync("/b", "x");
    expect(events.length).toBe(3); // unsubscribed
  });

  it("on('change')/on('delete') deliver high-level events", () => {
    const v = vol();
    const changed = vi.fn();
    const deleted = vi.fn();
    v.on("change", changed);
    v.on("delete", deleted);
    v.writeFileSync("/x", "hello");
    expect(changed).toHaveBeenCalledWith("/x", "hello");
    v.unlinkSync("/x");
    expect(deleted).toHaveBeenCalledWith("/x");
  });
});

describe("stats + lifecycle", () => {
  it("getStats counts files, dirs, bytes, watchers", () => {
    const v = vol();
    v.mkdirSync("/d");
    v.writeFileSync("/d/a", "12345");
    v.writeFileSync("/b", "12");
    v.watch("/b");
    const s = v.getStats();
    expect(s.fileCount).toBe(2);
    expect(s.dirCount).toBe(1);
    expect(s.totalBytes).toBe(7);
    expect(s.watcherCount).toBe(1);
  });

  it("dispose clears everything", () => {
    const v = vol();
    v.writeFileSync("/a", "x");
    v.dispose();
    expect(v.existsSync("/a")).toBe(false);
    expect(v.getStats().fileCount).toBe(0);
  });
});

describe("snapshot (CR9)", () => {
  it("round-trips files, dirs, symlinks, modes", () => {
    const v = vol();
    v.mkdirSync("/app/src", { recursive: true });
    v.writeFileSync("/app/src/index.js", "console.log(1)");
    v.writeFileSync("/app/bin", new Uint8Array([0, 1, 2, 255]));
    v.chmodSync("/app/bin", 0o100755);
    v.symlinkSync("/app/src/index.js", "/app/link");

    const snap = v.toSnapshot();
    expect(snap.format).toBe("foundry-node-engine-vfs");
    expect(snap.version).toBe(1);

    const restored = MemoryVolume.fromSnapshot(snap);
    expect(restored.readFileSync("/app/src/index.js", "utf8")).toBe("console.log(1)");
    expect([...restored.readFileSync("/app/bin")]).toEqual([0, 1, 2, 255]);
    expect(restored.statSync("/app/bin").mode).toBe(0o100755);
    expect(restored.readlinkSync("/app/link")).toBe("/app/src/index.js");
  });

  it("honours excludePrefixes", () => {
    const v = vol();
    v.mkdirSync("/node_modules/x", { recursive: true });
    v.writeFileSync("/node_modules/x/big.js", "huge");
    v.writeFileSync("/app.js", "small");
    const snap = v.toSnapshot(["/node_modules"]);
    expect(snap.entries.some((e) => e.path.startsWith("/node_modules"))).toBe(false);
    expect(snap.entries.some((e) => e.path === "/app.js")).toBe(true);
  });

  it("rejects a foreign/older snapshot format loudly (no fallback, CR7)", () => {
    const v = vol();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(() => v.fromSnapshot({ format: "webcontainer", version: 9, entries: [] } as any)).toThrow(
      /format mismatch/,
    );
  });
});
