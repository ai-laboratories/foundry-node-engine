/**
 * wasi — Node's `wasi` (WASI preview1) for FoundryNodeEngine, backed by the VFS.
 * =======================================================================
 *
 * Implements the `wasi_snapshot_preview1` host functions a WASI WebAssembly
 * module imports, mapping them onto the engine's MemoryVolume (via `preopens`)
 * + the process stdio. This is what lets a `wasm32-wasi` module read/write
 * files + print, entirely in-browser. Engine-specific (binds the VFS), so it's
 * a factory: `createWasi(vol, stdout, stderr)` → the `WASI` class.
 *
 * Covered syscalls: args/environ, clock, random, proc_exit, fd_write/read/
 * close/seek/fdstat/prestat, path_open/filestat/create_directory/unlink/readdir,
 * sched_yield, poll_oneoff. The host reads/writes the instance's exported
 * `memory` directly (iovecs, little-endian).
 */

import type { MemoryVolume } from "../memory-volume";
import * as posixPath from "./path";

// WASI errno (subset we return).
const E = { SUCCESS: 0, BADF: 8, EXIST: 20, INVAL: 28, ISDIR: 31, NOENT: 44, NOTDIR: 54, NOTEMPTY: 55, NOTCAPABLE: 76 } as const;
// filetype
const FT = { UNKNOWN: 0, DIRECTORY: 3, REGULAR_FILE: 4 } as const;
// oflags
const OFLAG = { CREAT: 1, DIRECTORY: 2, EXCL: 4, TRUNC: 8 } as const;
// whence
const WHENCE = { SET: 0, CUR: 1, END: 2 } as const;

interface WasiOptions {
  version?: "preview1" | "unstable";
  args?: string[];
  env?: Record<string, string>;
  // Maps a guest path (e.g. "/") to a VFS directory (e.g. "/sandbox").
  preopens?: Record<string, string>;
  returnOnExit?: boolean;
}

// An open file descriptor: a preopened dir, or a file with a read/write cursor.
interface Fd {
  guestPath: string; // path as the guest sees it
  vfsPath: string; // path in the MemoryVolume
  type: "dir" | "file";
  offset: number;
  preopen: boolean;
}

export function createWasi(vol: MemoryVolume, stdout: (s: string) => void, stderr: (s: string) => void) {
  const enc = new TextEncoder();
  const dec = new TextDecoder();

  class WASI {
    fds = new Map<number, Fd>();
    nextFd = 3;
    args: string[];
    env: string[];
    mem!: DataView;
    memBytes!: Uint8Array;
    exitCode = 0;
    readonly wasiImport: Record<string, (...a: number[]) => number>;

    constructor(opts: WasiOptions = {}) {
      this.args = opts.args ?? ["main.wasm"];
      this.env = Object.entries(opts.env ?? {}).map(([k, v]) => `${k}=${v}`);
      // fd 0/1/2 are stdio (no VFS path); preopens become dir fds from 3.
      for (const [guest, vfs] of Object.entries(opts.preopens ?? {})) {
        this.fds.set(this.nextFd++, { guestPath: guest, vfsPath: vol.normalize(vfs), type: "dir", offset: 0, preopen: true });
      }
      this.wasiImport = this.buildImports();
    }

    /** The import object to pass to WebAssembly.instantiate. */
    getImportObject(): { wasi_snapshot_preview1: Record<string, unknown> } {
      return { wasi_snapshot_preview1: this.wasiImport };
    }

    // Bind the instance's memory, then run `_start` (command) — returns exit code.
    start(instance: WebAssembly.Instance): number {
      this.setMemory(instance);
      (instance.exports._start as () => void)?.();
      return this.exitCode;
    }
    // Reactor modules: bind memory + run `_initialize`.
    initialize(instance: WebAssembly.Instance): void {
      this.setMemory(instance);
      (instance.exports._initialize as () => void)?.();
    }
    setMemory(instance: WebAssembly.Instance): void {
      const memory = instance.exports.memory as WebAssembly.Memory;
      this.refreshMemory(memory);
      this._memory = memory;
    }
    _memory!: WebAssembly.Memory;
    // Memory can grow → re-derive views before each access.
    refreshMemory(memory = this._memory): void {
      this.mem = new DataView(memory.buffer);
      this.memBytes = new Uint8Array(memory.buffer);
    }

    readString(ptr: number, len: number): string {
      this.refreshMemory();
      return dec.decode(this.memBytes.subarray(ptr, ptr + len));
    }
    // Gather an iovec array [(ptr,len), …] into a flat byte view list.
    readIovs(iovsPtr: number, iovsLen: number): Array<{ ptr: number; len: number }> {
      this.refreshMemory();
      const out: Array<{ ptr: number; len: number }> = [];
      for (let i = 0; i < iovsLen; i++) {
        const base = iovsPtr + i * 8;
        out.push({ ptr: this.mem.getUint32(base, true), len: this.mem.getUint32(base + 4, true) });
      }
      return out;
    }

    fileBytes(fd: Fd): Uint8Array {
      return vol.existsSync(fd.vfsPath) ? vol.readFileSync(fd.vfsPath) : new Uint8Array(0);
    }

    buildImports(): Record<string, (...a: number[]) => number> {
      const ok = E.SUCCESS;
      const imports: Record<string, (...a: number[]) => number> = {
        args_sizes_get: (argcPtr, bufSizePtr) => {
          this.refreshMemory();
          this.mem.setUint32(argcPtr, this.args.length, true);
          this.mem.setUint32(bufSizePtr, this.args.reduce((n, a) => n + enc.encode(a).length + 1, 0), true);
          return ok;
        },
        args_get: (argvPtr, argvBufPtr) => {
          this.refreshMemory();
          let buf = argvBufPtr;
          for (let i = 0; i < this.args.length; i++) {
            this.mem.setUint32(argvPtr + i * 4, buf, true);
            const bytes = enc.encode(this.args[i] + "\0");
            this.memBytes.set(bytes, buf);
            buf += bytes.length;
          }
          return ok;
        },
        environ_sizes_get: (countPtr, bufSizePtr) => {
          this.refreshMemory();
          this.mem.setUint32(countPtr, this.env.length, true);
          this.mem.setUint32(bufSizePtr, this.env.reduce((n, e) => n + enc.encode(e).length + 1, 0), true);
          return ok;
        },
        environ_get: (environPtr, environBufPtr) => {
          this.refreshMemory();
          let buf = environBufPtr;
          for (let i = 0; i < this.env.length; i++) {
            this.mem.setUint32(environPtr + i * 4, buf, true);
            const bytes = enc.encode(this.env[i] + "\0");
            this.memBytes.set(bytes, buf);
            buf += bytes.length;
          }
          return ok;
        },
        // NOTE on the `i64` ABI: WebAssembly passes every `i64` PARAMETER to a JS
        // import as a single BigInt (the standard BigInt-integration ABI — without
        // it, instantiating a module with i64 imports would throw). So a WASI
        // function's i64 args are ONE param each, NOT two i32 halves. Functions
        // below that take i64 params (clock_time_get's precision, fd_seek's offset,
        // fd_readdir's cookie, path_open's two rights masks) declare them as a
        // single arg so the trailing pointer args land at the right index. (Getting
        // this wrong silently shifts e.g. path_open's `fdOutPtr` off the end → the
        // opened fd is never written back → callers read fd 0 → every dir read fails.)
        clock_time_get: (_id, _precision, timePtr) => {
          this.refreshMemory();
          const ns = BigInt(Math.floor((globalThis.performance?.now?.() ?? Date.now()) * 1e6));
          this.mem.setBigUint64(timePtr, ns, true);
          return ok;
        },
        clock_res_get: (_id, resPtr) => {
          this.refreshMemory();
          this.mem.setBigUint64(resPtr, BigInt(1000), true);
          return ok;
        },
        random_get: (bufPtr, bufLen) => {
          this.refreshMemory();
          // `crypto.getRandomValues` rejects a SharedArrayBuffer-backed view (both
          // in the lib types and at runtime in browsers), and WASM memory may be
          // shared — so fill a plain buffer, then copy it into the WASM memory.
          const rnd = new Uint8Array(bufLen);
          globalThis.crypto.getRandomValues(rnd);
          this.memBytes.set(rnd, bufPtr);
          return ok;
        },
        proc_exit: (code) => {
          this.exitCode = code;
          throw new WasiExit(code);
        },
        sched_yield: () => ok,
        poll_oneoff: (_in, _out, _nsubs, neventsPtr) => {
          this.refreshMemory();
          this.mem.setUint32(neventsPtr, 0, true);
          return ok;
        },
        fd_close: (fd) => (this.fds.delete(fd) ? ok : E.BADF),
        fd_fdstat_get: (fd, statPtr) => {
          this.refreshMemory();
          const filetype = fd <= 2 ? FT.UNKNOWN : this.fds.get(fd)?.type === "dir" ? FT.DIRECTORY : FT.REGULAR_FILE;
          this.mem.setUint8(statPtr, filetype);
          this.mem.setUint16(statPtr + 2, 0, true); // fs_flags
          this.mem.setBigUint64(statPtr + 8, BigInt(0xffffffff), true); // rights_base (all)
          this.mem.setBigUint64(statPtr + 16, BigInt(0xffffffff), true);
          return ok;
        },
        fd_fdstat_set_flags: () => ok,
        fd_prestat_get: (fd, prestatPtr) => {
          const f = this.fds.get(fd);
          if (!f?.preopen) return E.BADF;
          this.refreshMemory();
          this.mem.setUint8(prestatPtr, 0); // tag = dir
          this.mem.setUint32(prestatPtr + 4, enc.encode(f.guestPath).length, true);
          return ok;
        },
        fd_prestat_dir_name: (fd, pathPtr, pathLen) => {
          const f = this.fds.get(fd);
          if (!f?.preopen) return E.BADF;
          this.refreshMemory();
          this.memBytes.set(enc.encode(f.guestPath).subarray(0, pathLen), pathPtr);
          return ok;
        },
        fd_write: (fd, iovsPtr, iovsLen, nwrittenPtr) => {
          const iovs = this.readIovs(iovsPtr, iovsLen);
          let written = 0;
          const chunks: Uint8Array[] = [];
          for (const { ptr, len } of iovs) {
            chunks.push(this.memBytes.slice(ptr, ptr + len));
            written += len;
          }
          const data = concat(chunks);
          if (fd === 1) stdout(dec.decode(data));
          else if (fd === 2) stderr(dec.decode(data));
          else {
            const f = this.fds.get(fd);
            if (!f || f.type !== "file") return E.BADF;
            const existing = this.fileBytes(f);
            const merged = new Uint8Array(Math.max(existing.length, f.offset + data.length));
            merged.set(existing);
            merged.set(data, f.offset);
            vol.writeFileSync(f.vfsPath, merged);
            f.offset += data.length;
          }
          this.refreshMemory();
          this.mem.setUint32(nwrittenPtr, written, true);
          return ok;
        },
        fd_read: (fd, iovsPtr, iovsLen, nreadPtr) => {
          const f = this.fds.get(fd);
          if (!f || f.type !== "file") return fd === 0 ? (this.setU32(nreadPtr, 0), ok) : E.BADF;
          const bytes = this.fileBytes(f);
          const iovs = this.readIovs(iovsPtr, iovsLen);
          let read = 0;
          this.refreshMemory();
          for (const { ptr, len } of iovs) {
            const slice = bytes.subarray(f.offset, f.offset + len);
            this.memBytes.set(slice, ptr);
            f.offset += slice.length;
            read += slice.length;
            if (slice.length < len) break;
          }
          this.mem.setUint32(nreadPtr, read, true);
          return ok;
        },
        fd_seek: (fd, offset, whence, newOffsetPtr) => {
          const f = this.fds.get(fd);
          if (!f) return E.BADF;
          const off = Number(offset); // i64 → BigInt; coerce for arithmetic
          const size = this.fileBytes(f).length;
          f.offset = whence === WHENCE.SET ? off : whence === WHENCE.CUR ? f.offset + off : size + off;
          this.refreshMemory();
          this.mem.setBigUint64(newOffsetPtr, BigInt(f.offset), true);
          return ok;
        },
        fd_filestat_get: (fd, statPtr) => {
          const f = this.fds.get(fd);
          if (!f) return E.BADF;
          return this.writeFilestat(statPtr, f.vfsPath);
        },
        path_filestat_get: (dirFd, _flags, pathPtr, pathLen, statPtr) => {
          const dir = this.fds.get(dirFd);
          if (!dir) return E.BADF;
          const vfsPath = this.resolveGuest(dir, this.readString(pathPtr, pathLen));
          if (!vol.existsSync(vfsPath)) return E.NOENT;
          return this.writeFilestat(statPtr, vfsPath);
        },
        // The MemoryVolume has no symlinks, so a readlink is always either a
        // missing path (NOENT) or a real, non-symlink entry (INVAL — POSIX's
        // "not a symbolic link"). Directory walkers like Tailwind's Oxide scanner
        // import this and probe entries with it; both errnos tell them "treat as
        // a regular file and keep going". (Without this import the wasm fails to
        // instantiate at all — `LinkError: path_readlink requires a callable`.)
        path_readlink: (dirFd, pathPtr, pathLen, _bufPtr, _bufLen, bufUsedPtr) => {
          const dir = this.fds.get(dirFd);
          if (!dir) return E.BADF;
          const vfsPath = this.resolveGuest(dir, this.readString(pathPtr, pathLen));
          this.setU32(bufUsedPtr, 0);
          return vol.existsSync(vfsPath) ? E.INVAL : E.NOENT;
        },
        path_open: (dirFd, _dirflags, pathPtr, pathLen, oflags, _rightsBase, _rightsInh, _fdflags, fdOutPtr) => {
          const dir = this.fds.get(dirFd);
          if (!dir || dir.type !== "dir") return E.BADF;
          const guestRel = this.readString(pathPtr, pathLen);
          const vfsPath = this.resolveGuest(dir, guestRel);
          const exists = vol.existsSync(vfsPath);
          const wantDir = (oflags & OFLAG.DIRECTORY) !== 0;
          if (oflags & OFLAG.EXCL && exists) return E.EXIST;
          if (!exists) {
            if (!(oflags & OFLAG.CREAT) && !wantDir) return E.NOENT;
            if (wantDir) vol.mkdirSync(vfsPath, { recursive: true });
            else vol.writeFileSync(vfsPath, new Uint8Array(0));
          } else if (oflags & OFLAG.TRUNC) {
            vol.writeFileSync(vfsPath, new Uint8Array(0));
          }
          const isDir = vol.statSync(vfsPath).isDirectory();
          const fd = this.nextFd++;
          this.fds.set(fd, { guestPath: posixPath.join(dir.guestPath, guestRel), vfsPath, type: isDir ? "dir" : "file", offset: 0, preopen: false });
          this.setU32(fdOutPtr, fd);
          return ok;
        },
        path_create_directory: (dirFd, pathPtr, pathLen) => {
          const dir = this.fds.get(dirFd);
          if (!dir) return E.BADF;
          vol.mkdirSync(this.resolveGuest(dir, this.readString(pathPtr, pathLen)), { recursive: true });
          return ok;
        },
        path_unlink_file: (dirFd, pathPtr, pathLen) => {
          const dir = this.fds.get(dirFd);
          if (!dir) return E.BADF;
          const p = this.resolveGuest(dir, this.readString(pathPtr, pathLen));
          if (!vol.existsSync(p)) return E.NOENT;
          vol.unlinkSync(p);
          return ok;
        },
        path_remove_directory: (dirFd, pathPtr, pathLen) => {
          const dir = this.fds.get(dirFd);
          if (!dir) return E.BADF;
          vol.rmSync(this.resolveGuest(dir, this.readString(pathPtr, pathLen)), { recursive: true });
          return ok;
        },
        fd_readdir: (fd, bufPtr, bufLen, cookie, bufUsedPtr) => {
          const f = this.fds.get(fd);
          if (!f || f.type !== "dir") return E.BADF;
          const names = vol.readdirSync(f.vfsPath);
          // The cookie is opaque resume state: each dirent's `d_next` is the cookie
          // to pass back to read entries AFTER it. We use the entry INDEX as the
          // cookie, so a paginated read (a dir whose entries overflow one buffer)
          // resumes from `start` instead of re-reading page one forever. Ignoring
          // it (returning page one every call) makes Rust's `read_dir` spin — the
          // infinite loop that hung Tailwind's Oxide scan over large directories.
          const start = Number(cookie);
          this.refreshMemory();
          let off = 0;
          for (let i = start; i < names.length; i++) {
            const name = names[i];
            const nameBytes = enc.encode(name);
            const entSize = 24 + nameBytes.length;
            if (off + entSize > bufLen) break;
            // dirent: d_next(8) d_ino(8) d_namlen(4) d_type(1)
            this.mem.setBigUint64(bufPtr + off, BigInt(i + 1), true); // cookie to resume AFTER this entry
            this.mem.setBigUint64(bufPtr + off + 8, BigInt(0), true);
            this.mem.setUint32(bufPtr + off + 16, nameBytes.length, true);
            this.mem.setUint8(bufPtr + off + 20, vol.statSync(posixPath.join(f.vfsPath, name)).isDirectory() ? FT.DIRECTORY : FT.REGULAR_FILE);
            this.memBytes.set(nameBytes, bufPtr + off + 24);
            off += entSize;
          }
          this.mem.setUint32(bufUsedPtr, off, true);
          return ok;
        },
      };
      return imports;
    }

    setU32(ptr: number, value: number): void {
      this.refreshMemory();
      this.mem.setUint32(ptr, value, true);
    }
    resolveGuest(dir: Fd, rel: string): string {
      return vol.normalize(posixPath.join(dir.vfsPath, rel));
    }
    writeFilestat(statPtr: number, vfsPath: string): number {
      if (!vol.existsSync(vfsPath)) return E.NOENT;
      const st = vol.statSync(vfsPath);
      this.refreshMemory();
      this.mem.setBigUint64(statPtr + 16, BigInt(st.isDirectory() ? FT.DIRECTORY : FT.REGULAR_FILE), true); // filetype at offset 16 area
      this.mem.setUint8(statPtr + 16, st.isDirectory() ? FT.DIRECTORY : FT.REGULAR_FILE);
      this.mem.setBigUint64(statPtr + 32, BigInt(st.size), true); // size
      return E.SUCCESS;
    }
  }

  return { WASI };
}

/** Thrown by `proc_exit` to unwind out of `_start` with the exit code. */
export class WasiExit extends Error {
  constructor(public readonly code: number) {
    super(`WASI proc_exit(${code})`);
  }
}

function concat(chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return out;
}

export type FoundryWasi = ReturnType<typeof createWasi>;
