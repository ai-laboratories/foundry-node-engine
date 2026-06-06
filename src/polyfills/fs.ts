/**
 * fs — Node's `fs` for FoundryNodeEngine, an adapter over the MemoryVolume.
 * ==================================================================
 *
 * `fs` is volume-specific (each engine has its own MemoryVolume + cwd), so it's
 * a factory: `createFs(vol, getCwd)` returns the full module bound to that
 * volume. Almost everything delegates to the VFS (P1); this layer adds what
 * the VFS doesn't: relative-path resolution against cwd, the three call styles
 * (sync / Node-callback / `fs.promises`), the fd table (`open`/`read`/`write`/
 * `close`), the `Dirent`/`Stats` shapes, the read/write streams (on P3's
 * Readable/Writable), and `watch`/`watchFile`.
 *
 * Straight-cut: one resolution path (relative → resolve against cwd; `file://`
 * → fileURLToPath). No silent fallbacks — bad input throws the VFS's
 * Node-shaped SystemError.
 */

import type { MemoryVolume, FileStat } from "../memory-volume";
import * as posixPath from "./path";
import { Readable, Writable } from "./stream";
import constants from "./constants";
import { Buffer } from "./buffer";

type PathArg = string | URL | Uint8Array;
type Cb<T = void> = (err: Error | null, result?: T) => void;

// A directory entry (`fs.Dirent`) — what readdir({withFileTypes:true}) yields.
class Dirent {
  constructor(
    public name: string,
    private kind: "file" | "directory" | "symlink",
  ) {}
  isFile(): boolean {
    return this.kind === "file";
  }
  isDirectory(): boolean {
    return this.kind === "directory";
  }
  isSymbolicLink(): boolean {
    return this.kind === "symlink";
  }
  isBlockDevice(): boolean {
    return false;
  }
  isCharacterDevice(): boolean {
    return false;
  }
  isFIFO(): boolean {
    return false;
  }
  isSocket(): boolean {
    return false;
  }
}

interface FsOptions {
  encoding?: string | null;
  withFileTypes?: boolean;
  recursive?: boolean;
  flag?: string;
}

export function createFs(vol: MemoryVolume, getCwd: () => string) {
  // Normalise any path-ish input to an absolute VFS path. Relative paths
  // resolve against the live cwd; `file://` URLs convert to a path.
  const resolve = (p: PathArg): string => {
    let str: string;
    if (p instanceof URL) str = decodeURIComponent(p.pathname);
    else if (p instanceof Uint8Array) str = new TextDecoder().decode(p);
    else str = String(p);
    if (str.startsWith("file://")) str = decodeURIComponent(new URL(str).pathname);
    return posixPath.isAbsolute(str) ? str : posixPath.resolve(getCwd(), str);
  };

  // Wrap a synchronous op as a Node-style callback (deferred to a macrotask).
  const asCallback = <T>(syncFn: () => T, cb?: Cb<T>): void => {
    try {
      const result = syncFn();
      if (cb) setTimeout(() => cb(null, result), 0);
    } catch (err) {
      if (cb) setTimeout(() => cb(err as Error), 0);
    }
  };

  // readdir with optional Dirent entries.
  const readdirImpl = (p: PathArg, opts?: FsOptions | string): string[] | Dirent[] => {
    const dir = resolve(p);
    const names = vol.readdirSync(dir);
    if (typeof opts === "object" && opts?.withFileTypes) {
      return names.map((name) => {
        const st = vol.lstatSync(posixPath.join(dir, name));
        return new Dirent(name, st.isDirectory() ? "directory" : st.isSymbolicLink() ? "symlink" : "file");
      });
    }
    return names;
  };

  // readFile honouring an encoding option (string vs Buffer result).
  const readFileImpl = (p: PathArg, opts?: FsOptions | string): Uint8Array | string => {
    const encoding = typeof opts === "string" ? opts : opts?.encoding;
    const bytes = vol.readFileSync(resolve(p));
    return encoding ? Buffer.from(bytes).toString(encoding as never) : Buffer.from(bytes);
  };

  // ---- fd table (open/read/write/close) ---------------------------------
  // Minimal descriptor table. Each open() returns an integer fd mapping to a
  // path + cursor; read/write move the cursor. Enough for packages that use
  // the low-level fd API instead of readFile/writeFile.
  interface OpenFile {
    path: string;
    flags: string;
    position: number;
  }
  const fds = new Map<number, OpenFile>();
  let nextFd = 3; // 0/1/2 reserved for stdin/stdout/stderr

  const openSync = (p: PathArg, flags = "r"): number => {
    const path = resolve(p);
    if (flags.startsWith("r") && !vol.existsSync(path)) throw vol.statSync(path); // throws ENOENT
    if (flags.startsWith("w") || flags.startsWith("a")) {
      if (!vol.existsSync(path)) vol.writeFileSync(path, new Uint8Array(0));
      else if (flags.startsWith("w")) vol.writeFileSync(path, new Uint8Array(0)); // truncate
    }
    const fd = nextFd++;
    fds.set(fd, { path, flags, position: flags.startsWith("a") ? vol.statSync(path).size : 0 });
    return fd;
  };

  // ---- sync surface ------------------------------------------------------
  const sync = {
    existsSync: (p: PathArg): boolean => vol.existsSync(resolve(p)),
    readFileSync: readFileImpl,
    writeFileSync: (p: PathArg, data: string | Uint8Array): void => vol.writeFileSync(resolve(p), data),
    appendFileSync: (p: PathArg, data: string | Uint8Array): void => vol.appendFileSync(resolve(p), data),
    unlinkSync: (p: PathArg): void => vol.unlinkSync(resolve(p)),
    // `{ throwIfNoEntry: false }` makes a missing path return `undefined` instead
    // of throwing ENOENT (Node ≥15.3) — modern tools (c12/Nuxt, Vite) probe files
    // this way instead of try/catch, so ignoring the option crashed their boot.
    statSync: (p: PathArg, opts?: { throwIfNoEntry?: boolean }): FileStat | undefined => {
      if (opts && opts.throwIfNoEntry === false) {
        try { return vol.statSync(resolve(p)); } catch (e) { if ((e as { code?: string }).code === "ENOENT") return undefined; throw e; }
      }
      return vol.statSync(resolve(p));
    },
    lstatSync: (p: PathArg, opts?: { throwIfNoEntry?: boolean }): FileStat | undefined => {
      if (opts && opts.throwIfNoEntry === false) {
        try { return vol.lstatSync(resolve(p)); } catch (e) { if ((e as { code?: string }).code === "ENOENT") return undefined; throw e; }
      }
      return vol.lstatSync(resolve(p));
    },
    readdirSync: readdirImpl,
    mkdirSync: (p: PathArg, opts?: { recursive?: boolean }): void => vol.mkdirSync(resolve(p), opts),
    rmdirSync: (p: PathArg): void => vol.rmdirSync(resolve(p)),
    rmSync: (p: PathArg, opts?: { recursive?: boolean; force?: boolean }): void => vol.rmSync(resolve(p), opts),
    renameSync: (from: PathArg, to: PathArg): void => vol.renameSync(resolve(from), resolve(to)),
    copyFileSync: (src: PathArg, dst: PathArg): void => vol.copyFileSync(resolve(src), resolve(dst)),
    // `realpathSync.native` is Node's faster libuv variant; tools alias it
    // (Vite: `safeRealpathSync = fs.realpathSync.native`). Same behaviour here.
    realpathSync: Object.assign((p: PathArg): string => vol.realpathSync(resolve(p)), {
      native: (p: PathArg): string => vol.realpathSync(resolve(p)),
    }),
    readlinkSync: (p: PathArg): string => vol.readlinkSync(resolve(p)),
    symlinkSync: (target: PathArg, path: PathArg): void => vol.symlinkSync(String(target), resolve(path)),
    linkSync: (existing: PathArg, p: PathArg): void => vol.linkSync(resolve(existing), resolve(p)),
    chmodSync: (p: PathArg, mode: number): void => vol.chmodSync(resolve(p), mode),
    chownSync: (p: PathArg, uid: number, gid: number): void => vol.chownSync(resolve(p), uid, gid),
    truncateSync: (p: PathArg, len?: number): void => vol.truncateSync(resolve(p), len),
    accessSync: (p: PathArg): void => vol.accessSync(resolve(p)),
    utimesSync: (): void => {}, // VFS has no atime/mtime override; no-op (existence already implied)
    mkdtempSync: (prefix: string): string => {
      const dir = prefix + Math.random().toString(36).slice(2, 8);
      vol.mkdirSync(dir, { recursive: true });
      return dir;
    },
    cpSync: (src: PathArg, dst: PathArg, opts?: { recursive?: boolean }): void => copyRecursive(resolve(src), resolve(dst), opts?.recursive),
    openSync,
    closeSync: (fd: number): void => void fds.delete(fd),
    fstatSync: (fd: number): FileStat => vol.statSync(file(fd).path),
    ftruncateSync: (fd: number, len?: number): void => vol.truncateSync(file(fd).path, len),
    readSync: (fd: number, buffer: Uint8Array, offset: number, length: number, position: number | null): number => {
      const f = file(fd);
      const data = vol.readFileSync(f.path);
      const start = position ?? f.position;
      const slice = data.subarray(start, start + length);
      buffer.set(slice, offset);
      if (position === null) f.position += slice.length;
      return slice.length;
    },
    writeSync: (fd: number, buffer: Uint8Array | string, offset?: number, length?: number): number => {
      const f = file(fd);
      const bytes = typeof buffer === "string" ? new TextEncoder().encode(buffer) : buffer.subarray(offset ?? 0, (offset ?? 0) + (length ?? buffer.length));
      const existing = vol.existsSync(f.path) ? vol.readFileSync(f.path) : new Uint8Array(0);
      const combined = new Uint8Array(Math.max(existing.length, f.position + bytes.length));
      combined.set(existing);
      combined.set(bytes, f.position);
      vol.writeFileSync(f.path, combined);
      f.position += bytes.length;
      return bytes.length;
    },
  };

  const file = (fd: number): OpenFile => {
    const f = fds.get(fd);
    if (!f) throw Object.assign(new Error(`EBADF: bad file descriptor`), { code: "EBADF" });
    return f;
  };

  // Recursive copy used by cpSync.
  const copyRecursive = (src: string, dst: string, recursive?: boolean): void => {
    const st = vol.statSync(src);
    if (st.isDirectory()) {
      if (!recursive) throw Object.assign(new Error("EISDIR: cp requires recursive for directories"), { code: "EISDIR" });
      vol.mkdirSync(dst, { recursive: true });
      for (const name of vol.readdirSync(src)) copyRecursive(posixPath.join(src, name), posixPath.join(dst, name), true);
    } else {
      vol.copyFileSync(src, dst);
    }
  };

  // ---- callback surface (wrap each sync op) -----------------------------
  const callbacks = {
    readFile: (p: PathArg, optsOrCb: FsOptions | string | Cb<Uint8Array | string>, cb?: Cb<Uint8Array | string>) => {
      const callback = (typeof optsOrCb === "function" ? optsOrCb : cb) as Cb<Uint8Array | string>;
      const opts = typeof optsOrCb === "function" ? undefined : optsOrCb;
      asCallback(() => readFileImpl(p, opts), callback);
    },
    writeFile: (p: PathArg, data: string | Uint8Array, optsOrCb: FsOptions | Cb | string, cb?: Cb) =>
      asCallback(() => vol.writeFileSync(resolve(p), data), (typeof optsOrCb === "function" ? optsOrCb : cb) as Cb),
    appendFile: (p: PathArg, data: string | Uint8Array, cb: Cb) => asCallback(() => vol.appendFileSync(resolve(p), data), cb),
    unlink: (p: PathArg, cb: Cb) => asCallback(() => vol.unlinkSync(resolve(p)), cb),
    stat: (p: PathArg, cb: Cb<FileStat>) => asCallback(() => vol.statSync(resolve(p)), cb),
    lstat: (p: PathArg, cb: Cb<FileStat>) => asCallback(() => vol.lstatSync(resolve(p)), cb),
    readdir: (p: PathArg, optsOrCb: FsOptions | Cb<string[] | Dirent[]>, cb?: Cb<string[] | Dirent[]>) => {
      const callback = (typeof optsOrCb === "function" ? optsOrCb : cb) as Cb<string[] | Dirent[]>;
      const opts = typeof optsOrCb === "function" ? undefined : optsOrCb;
      asCallback(() => readdirImpl(p, opts), callback);
    },
    mkdir: (p: PathArg, optsOrCb: { recursive?: boolean } | Cb, cb?: Cb) =>
      asCallback(() => vol.mkdirSync(resolve(p), typeof optsOrCb === "object" ? optsOrCb : undefined), (typeof optsOrCb === "function" ? optsOrCb : cb) as Cb),
    rm: (p: PathArg, optsOrCb: { recursive?: boolean; force?: boolean } | Cb, cb?: Cb) =>
      asCallback(() => vol.rmSync(resolve(p), typeof optsOrCb === "object" ? optsOrCb : undefined), (typeof optsOrCb === "function" ? optsOrCb : cb) as Cb),
    rename: (from: PathArg, to: PathArg, cb: Cb) => asCallback(() => vol.renameSync(resolve(from), resolve(to)), cb),
    copyFile: (src: PathArg, dst: PathArg, cb: Cb) => asCallback(() => vol.copyFileSync(resolve(src), resolve(dst)), cb),
    realpath: (p: PathArg, cb: Cb<string>) => asCallback(() => vol.realpathSync(resolve(p)), cb),
    access: (p: PathArg, modeOrCb: number | Cb, cb?: Cb) => asCallback(() => vol.accessSync(resolve(p)), (typeof modeOrCb === "function" ? modeOrCb : cb) as Cb),
    exists: (p: PathArg, cb: (exists: boolean) => void) => setTimeout(() => cb(vol.existsSync(resolve(p))), 0),
  };

  // ---- promises surface --------------------------------------------------
  // A `fs.promises` FileHandle (returned by `promises.open`) — wraps an fd from
  // the sync table over async methods. mlly/pkg-types (used by Nuxt/Vite) do
  // `await fsp.open(p)` then `.stat()`/`.close()` to probe a path's type; tools
  // also read/write through handles.
  class FileHandle {
    constructor(readonly fd: number) {}
    stat = () => Promise.resolve().then(() => sync.fstatSync(this.fd));
    close = () => Promise.resolve().then(() => sync.closeSync(this.fd));
    truncate = (len?: number) => Promise.resolve().then(() => sync.ftruncateSync(this.fd, len));
    chmod = (mode: number) => Promise.resolve().then(() => vol.chmodSync(file(this.fd).path, mode));
    read = (buffer: Uint8Array, offset: number, length: number, position: number | null) =>
      Promise.resolve().then(() => ({ bytesRead: sync.readSync(this.fd, buffer, offset, length, position), buffer }));
    write = (buffer: Uint8Array | string, offset?: number, length?: number) =>
      Promise.resolve().then(() => ({ bytesWritten: sync.writeSync(this.fd, buffer, offset, length), buffer }));
    readFile = (opts?: FsOptions | string) => Promise.resolve().then(() => readFileImpl(file(this.fd).path, opts));
    writeFile = (data: string | Uint8Array) => Promise.resolve().then(() => vol.writeFileSync(file(this.fd).path, data));
    [Symbol.asyncDispose] = () => this.close();
  }

  const promises = {
    open: (p: PathArg, flags: string | number = "r") =>
      Promise.resolve().then(() => new FileHandle(openSync(p, typeof flags === "string" ? flags : "r"))),
    readFile: (p: PathArg, opts?: FsOptions | string) => Promise.resolve().then(() => readFileImpl(p, opts)),
    writeFile: (p: PathArg, data: string | Uint8Array) => Promise.resolve().then(() => vol.writeFileSync(resolve(p), data)),
    appendFile: (p: PathArg, data: string | Uint8Array) => Promise.resolve().then(() => vol.appendFileSync(resolve(p), data)),
    unlink: (p: PathArg) => Promise.resolve().then(() => vol.unlinkSync(resolve(p))),
    stat: (p: PathArg) => Promise.resolve().then(() => vol.statSync(resolve(p))),
    lstat: (p: PathArg) => Promise.resolve().then(() => vol.lstatSync(resolve(p))),
    readdir: (p: PathArg, opts?: FsOptions) => Promise.resolve().then(() => readdirImpl(p, opts)),
    mkdir: (p: PathArg, opts?: { recursive?: boolean }) => Promise.resolve().then(() => vol.mkdirSync(resolve(p), opts)),
    rmdir: (p: PathArg) => Promise.resolve().then(() => vol.rmdirSync(resolve(p))),
    rm: (p: PathArg, opts?: { recursive?: boolean; force?: boolean }) => Promise.resolve().then(() => vol.rmSync(resolve(p), opts)),
    rename: (from: PathArg, to: PathArg) => Promise.resolve().then(() => vol.renameSync(resolve(from), resolve(to))),
    copyFile: (src: PathArg, dst: PathArg) => Promise.resolve().then(() => vol.copyFileSync(resolve(src), resolve(dst))),
    cp: (src: PathArg, dst: PathArg, opts?: { recursive?: boolean }) => Promise.resolve().then(() => copyRecursive(resolve(src), resolve(dst), opts?.recursive)),
    realpath: (p: PathArg) => Promise.resolve().then(() => vol.realpathSync(resolve(p))),
    readlink: (p: PathArg) => Promise.resolve().then(() => vol.readlinkSync(resolve(p))),
    symlink: (target: PathArg, path: PathArg) => Promise.resolve().then(() => vol.symlinkSync(String(target), resolve(path))),
    chmod: (p: PathArg, mode: number) => Promise.resolve().then(() => vol.chmodSync(resolve(p), mode)),
    access: (p: PathArg) => Promise.resolve().then(() => vol.accessSync(resolve(p))),
    mkdtemp: (prefix: string) => Promise.resolve().then(() => sync.mkdtempSync(prefix)),
  };

  // ---- streams -----------------------------------------------------------
  // createReadStream reads the file once and pushes it (chunked); createWrite
  // Stream buffers writes and flushes to the VFS on finish. Both ride P3.
  const createReadStream = (p: PathArg): Readable => {
    const stream = new Readable();
    queueMicrotask(() => {
      try {
        stream.push(Buffer.from(vol.readFileSync(resolve(p))));
        stream.push(null);
      } catch (err) {
        stream.destroy(err as Error);
      }
    });
    return stream;
  };
  const createWriteStream = (p: PathArg): Writable => {
    const path = resolve(p);
    const parts: Uint8Array[] = [];
    const stream = new Writable({
      write: (chunk, _enc, cb) => {
        parts.push(typeof chunk === "string" ? new TextEncoder().encode(chunk) : (chunk as Uint8Array));
        cb();
      },
      final: (cb) => {
        vol.writeFileSync(path, Buffer.concat(parts));
        cb();
      },
    });
    return stream;
  };

  // ---- watch -------------------------------------------------------------
  const watch = (p: PathArg, optsOrListener?: { recursive?: boolean } | ((e: string, f: string | null) => void), listener?: (e: string, f: string | null) => void) =>
    vol.watch(resolve(p), optsOrListener as never, listener);

  // watchFile polls stat — we wire it to the global feed for the exact path.
  const watchFile = (p: PathArg, listener: (cur: FileStat, prev: FileStat) => void): void => {
    const target = resolve(p);
    let prev = vol.existsSync(target) ? vol.statSync(target) : ({ size: 0 } as FileStat);
    vol.onGlobalChange((changed) => {
      if (changed === target && vol.existsSync(target)) {
        const cur = vol.statSync(target);
        listener(cur, prev);
        prev = cur;
      }
    });
  };

  // Assemble the module object: sync + callbacks + namespaces + classes.
  return {
    ...sync,
    ...callbacks,
    promises,
    createReadStream,
    createWriteStream,
    watch,
    watchFile,
    unwatchFile: () => {},
    constants,
    Dirent,
    ReadStream: Readable,
    WriteStream: Writable,
    // `fs.Stats` is the shape the VFS already returns; expose the constructor
    // name for `instanceof`-free duck typing (packages check `.isFile()`).
    Stats: class Stats {},
  };
}

export type FoundryFs = ReturnType<typeof createFs>;
