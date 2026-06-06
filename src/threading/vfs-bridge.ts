/**
 * vfs-bridge — give a worker synchronous access to the main thread's VFS.
 * =======================================================================
 *
 * A spawned process runs the ScriptEngine in a worker, but the files live in
 * the MAIN thread's MemoryVolume. So the worker's engine needs *synchronous*
 * file ops against that remote volume. We do it over the P2 sync-channel:
 *
 *   - `VfsServer` (main thread): serves VFS operations against the real volume,
 *     using the ASYNC channel server (`Atomics.waitAsync`) since the main
 *     thread can't block.
 *   - `VfsClient` (worker): a MemoryVolume-shaped object whose every sync method
 *     sends an op over the channel and blocks (legal in a worker) for the
 *     result. The engine + fs polyfill treat it exactly like a local volume.
 *
 * Stats carry methods, so they're serialised to plain fields on the wire and
 * rebuilt into a `FileStat` on the client. VFS errors are returned in-band with
 * their `code` preserved (so `err.code === 'ENOENT'` branches still work) —
 * not flattened to a bare message.
 */

import type { MemoryVolume, FileStat, SystemError } from "../memory-volume";
import { makeSystemError } from "../memory-volume";
import { SyncChannelController, serveSyncChannelAsync, encodeText, decodeText, type SyncChannelHandle } from "./sync-channel";
import { bytesToBase64, base64ToBytes } from "../helpers/byte-encoding";
import { EventEmitter } from "../polyfills/events";

/** The kind a change feed delivers (matches MemoryVolume's global feed). */
export type VfsChangeEvent = "add" | "change" | "unlink";

// Wire form of a stat (no methods — rebuilt on the client).
interface WireStat {
  kind: "file" | "directory" | "symlink";
  size: number;
  mode: number;
  mtimeMs: number;
  ino: number;
}
function toWireStat(st: FileStat): WireStat {
  return {
    kind: st.isDirectory() ? "directory" : st.isSymbolicLink() ? "symlink" : "file",
    size: st.size,
    mode: st.mode,
    mtimeMs: st.mtimeMs,
    ino: st.ino,
  };
}
function fromWireStat(w: WireStat): FileStat {
  const d = new Date(w.mtimeMs);
  return {
    isFile: () => w.kind === "file",
    isDirectory: () => w.kind === "directory",
    isSymbolicLink: () => w.kind === "symlink",
    isBlockDevice: () => false,
    isCharacterDevice: () => false,
    isFIFO: () => false,
    isSocket: () => false,
    size: w.size,
    mode: w.mode,
    mtime: d,
    atime: d,
    ctime: d,
    birthtime: d,
    mtimeMs: w.mtimeMs,
    atimeMs: w.mtimeMs,
    ctimeMs: w.mtimeMs,
    birthtimeMs: w.mtimeMs,
    nlink: 1,
    uid: 0,
    gid: 0,
    dev: 1,
    ino: w.ino,
    rdev: 0,
    blksize: 4096,
    blocks: Math.ceil(w.size / 512),
  };
}

// ---- main-thread server -------------------------------------------------

/**
 * Serve VFS operations from the real volume to a worker. Returns a stop fn.
 * Each request is `{ op, args }`; the response is `{ v }` (value) or
 * `{ e: { message, code } }` for a VFS error (code preserved).
 */
export function startVfsServer(vol: MemoryVolume, handle: SyncChannelHandle): () => void {
  return serveSyncChannelAsync(handle, (reqBytes) => {
    const { op, args } = JSON.parse(decodeText(reqBytes)) as { op: string; args: unknown[] };
    let value: unknown;
    try {
      value = dispatch(vol, op, args);
    } catch (err) {
      const e = err as SystemError;
      return encodeText(JSON.stringify({ e: { message: e.message, code: e.code ?? "EUNKNOWN" } }));
    }
    return encodeText(JSON.stringify({ v: value }));
  });
}

// Apply one op to the real volume, returning a JSON-safe value. Binary
// content (read/write) is base64; stats are wire-serialised.
function dispatch(vol: MemoryVolume, op: string, args: unknown[]): unknown {
  const p = args[0] as string;
  switch (op) {
    case "readFile":
      return { b: bytesToBase64(vol.readFileSync(p)) };
    case "writeFile":
      return vol.writeFileSync(p, base64ToBytes(args[1] as string)), null;
    case "appendFile":
      return vol.appendFileSync(p, base64ToBytes(args[1] as string)), null;
    case "exists":
      return vol.existsSync(p);
    case "stat":
      return toWireStat(vol.statSync(p));
    case "lstat":
      return toWireStat(vol.lstatSync(p));
    case "readdir":
      return vol.readdirSync(p);
    case "mkdir":
      return vol.mkdirSync(p, args[1] as { recursive?: boolean }), null;
    case "unlink":
      return vol.unlinkSync(p), null;
    case "rmdir":
      return vol.rmdirSync(p), null;
    case "rm":
      return vol.rmSync(p, args[1] as { recursive?: boolean; force?: boolean }), null;
    case "rename":
      return vol.renameSync(p, args[1] as string), null;
    case "copyFile":
      return vol.copyFileSync(p, args[1] as string), null;
    case "realpath":
      return vol.realpathSync(p);
    case "readlink":
      return vol.readlinkSync(p);
    case "symlink":
      return vol.symlinkSync(p, args[1] as string), null;
    case "chmod":
      return vol.chmodSync(p, args[1] as number), null;
    case "truncate":
      return vol.truncateSync(p, args[1] as number), null;
    case "access":
      return vol.accessSync(p), null;
    default:
      throw new Error(`VfsServer: unknown op '${op}'`);
  }
}

// ---- worker-side client -------------------------------------------------

/**
 * A MemoryVolume-compatible object that proxies sync ops to the main thread.
 * Cast to `MemoryVolume` where the engine/fs expect one (it implements every
 * sync method they call). Watch/events/snapshot aren't proxiable across the
 * boundary and throw a clear error if a spawned process uses them.
 */
export class VfsClient {
  private ctrl: SyncChannelController;
  // Optional trace sink (worker FULL-VISIBILITY mode). When set, every op is logged
  // BEFORE the blocking sync read (`→`) and AFTER it returns (`←`), so a stall on
  // the channel shows the exact op/path with a `→` and no matching `←`.
  private trace?: (msg: string) => void;
  constructor(handle: SyncChannelHandle, trace?: (msg: string) => void) {
    this.ctrl = new SyncChannelController(handle);
    this.trace = trace;
  }

  // Idempotent read ops — safe to retry on a transient bridge error.
  private static READ_OPS = new Set(["exists", "stat", "lstat", "readFile", "readdir", "realpath", "readlink", "access"]);

  // Send one op and return its decoded value, or throw the preserved error.
  private call(op: string, args: unknown[]): unknown {
    this.trace?.(`vfs ${op} ${args[0] ?? ""} →`);
    const retryable = VfsClient.READ_OPS.has(op);
    const reqBytes = encodeText(JSON.stringify({ op, args }));
    let res: { v?: unknown; e?: { message: string; code: string } };
    for (let attempt = 0; ; attempt++) {
      try {
        res = JSON.parse(decodeText(this.ctrl.request(reqBytes))) as typeof res;
      } catch (e) {
        // A transient channel fault (a torn transfer / desync caught by the
        // sync-channel integrity checks) — retry idempotent reads rather than let
        // a one-off corrupt the build (a wrong ENOENT breaks module resolution).
        if (retryable && attempt < 3) continue;
        throw e;
      }
      // EUNKNOWN is the bridge's code for an UNEXPECTED (code-less) server error —
      // intermittent in practice; a wrong `false`/ENOENT from it breaks resolvers.
      if (res.e && res.e.code === "EUNKNOWN" && retryable && attempt < 3) continue;
      break;
    }
    this.trace?.(`vfs ${op} ${args[0] ?? ""} ←${res.e ? " ERR " + res.e.code : ""}`);
    if (res.e) throw makeSystemError(res.e.code as never, op, String(args[0]));
    return res.v;
  }

  // `normalize` is pure — done locally to avoid a round-trip on every resolve.
  normalize(p: string): string {
    if (typeof p !== "string" || p.length === 0) return "/";
    const out: string[] = [];
    for (const seg of p.split("/")) {
      if (seg === "" || seg === ".") continue;
      if (seg === "..") out.pop();
      else out.push(seg);
    }
    return "/" + out.join("/");
  }

  existsSync(p: string): boolean {
    // `existsSync` MUST NOT throw (Node contract) — even if the bridge itself
    // errors, "couldn't determine" means "treat as absent". A throw here crashes
    // module resolvers (Nuxt/Nitro's `resolve`) that assume a plain boolean.
    try {
      return this.call("exists", [p]) as boolean;
    } catch {
      return false;
    }
  }
  readFileSync(p: string, encoding?: "utf8" | "utf-8"): Uint8Array | string {
    const { b } = this.call("readFile", [p]) as { b: string };
    const bytes = base64ToBytes(b);
    return encoding ? new TextDecoder().decode(bytes) : bytes;
  }
  writeFileSync(p: string, data: string | Uint8Array): void {
    const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
    this.call("writeFile", [p, bytesToBase64(bytes)]);
  }
  appendFileSync(p: string, data: string | Uint8Array): void {
    const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
    this.call("appendFile", [p, bytesToBase64(bytes)]);
  }
  statSync(p: string): FileStat {
    return fromWireStat(this.expectStat(this.call("stat", [p]), "stat", p));
  }
  lstatSync(p: string): FileStat {
    return fromWireStat(this.expectStat(this.call("lstat", [p]), "lstat", p));
  }
  // A successful stat always returns a wire-stat object; a null/undefined here
  // means something went wrong upstream — surface a proper ENOENT rather than
  // crashing in fromWireStat with "can't access mtimeMs".
  private expectStat(v: unknown, op: string, p: string): WireStat {
    if (v == null || typeof v !== "object") throw makeSystemError("ENOENT", op, p);
    return v as WireStat;
  }
  readdirSync(p: string): string[] {
    return this.call("readdir", [p]) as string[];
  }
  mkdirSync(p: string, opts?: { recursive?: boolean }): void {
    this.call("mkdir", [p, opts]);
  }
  unlinkSync(p: string): void {
    this.call("unlink", [p]);
  }
  rmdirSync(p: string): void {
    this.call("rmdir", [p]);
  }
  rmSync(p: string, opts?: { recursive?: boolean; force?: boolean }): void {
    this.call("rm", [p, opts]);
  }
  renameSync(from: string, to: string): void {
    this.call("rename", [from, to]);
  }
  copyFileSync(src: string, dst: string): void {
    this.call("copyFile", [src, dst]);
  }
  realpathSync(p: string): string {
    return this.call("realpath", [p]) as string;
  }
  readlinkSync(p: string): string {
    return this.call("readlink", [p]) as string;
  }
  symlinkSync(target: string, path: string): void {
    this.call("symlink", [target, path]);
  }
  linkSync(existing: string, path: string): void {
    this.call("copyFile", [existing, path]); // hardlink ≈ copy across the worker boundary
  }
  chmodSync(p: string, mode: number): void {
    this.call("chmod", [p, mode]);
  }
  chownSync(): void {
    /* no-op (VFS has no real ownership) */
  }
  truncateSync(p: string, len?: number): void {
    this.call("truncate", [p, len]);
  }
  accessSync(p: string): void {
    this.call("access", [p]);
  }

  // ---- change feed (P14e) ----------------------------------------------
  // A spawned worker can't hold the real volume's event emitters, so the host
  // forwards every main-thread change here over postMessage; `_deliverChange`
  // (called by engine-worker) fans it out to the subscribers registered below.
  // This is what makes a worker-hosted dev server's file watching (Vite HMR) work.
  private globalCbs = new Set<(path: string, event: VfsChangeEvent) => void>();
  private pathWatchers: Array<{ path: string; recursive: boolean; emitter: EventEmitter }> = [];

  /** Node-style `fs.watch` over the forwarded feed — returns an FSWatcher. */
  watch(
    p: string,
    optsOrListener?: { recursive?: boolean } | ((event: string, filename: string | null) => void),
    listener?: (event: string, filename: string | null) => void,
  ): EventEmitter & { close(): void } {
    const opts = typeof optsOrListener === "object" && optsOrListener ? optsOrListener : {};
    const cb = typeof optsOrListener === "function" ? optsOrListener : listener;
    const emitter = new EventEmitter() as EventEmitter & { close(): void };
    emitter.close = () => {
      this.pathWatchers = this.pathWatchers.filter((w) => w.emitter !== emitter);
    };
    if (cb) emitter.on("change", cb as (...a: unknown[]) => void);
    this.pathWatchers.push({ path: this.normalize(p), recursive: !!opts.recursive, emitter });
    return emitter;
  }

  /** Subscribe to the whole forwarded feed (the chokidar/fsevents shim path). */
  onGlobalChange(listener: (path: string, event: VfsChangeEvent) => void): () => void {
    this.globalCbs.add(listener);
    return () => this.globalCbs.delete(listener);
  }

  /** Called by engine-worker for each `vfs-change` the host forwards. */
  _deliverChange(path: string, event: VfsChangeEvent): void {
    for (const cb of [...this.globalCbs]) cb(path, event);
    const norm = this.normalize(path);
    const wsEvent = event === "change" ? "change" : "rename"; // Node fs.watch event kinds
    for (const w of this.pathWatchers) {
      const isExact = norm === w.path;
      const isDescendant = norm.startsWith(w.path === "/" ? "/" : w.path + "/");
      const isDirectChild = norm.slice(0, norm.lastIndexOf("/") || 1) === w.path;
      if (isExact || (w.recursive ? isDescendant : isDirectChild)) {
        w.emitter.emit("change", wsEvent, basename(norm));
      }
    }
  }
}

function basename(p: string): string {
  const i = p.lastIndexOf("/");
  return i < 0 ? p : p.slice(i + 1);
}
