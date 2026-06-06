/**
 * MemoryVolume — FoundryNodeEngine's in-memory virtual filesystem.
 * =========================================================
 *
 * A POSIX-flavoured filesystem held entirely in memory as a tree of nodes.
 * It is the storage substrate the whole runtime sits on: the `fs` polyfill
 * (P4) is a thin adapter over this, the shell reads/writes through it, npm
 * installs land here, and the snapshot format (CR9) persists it.
 *
 * Design (clean-room, original — see CLEAN-ROOM-LOG.md):
 *   - The tree is `Map`-of-children directory nodes; files hold `Uint8Array`
 *     content; symlinks hold a target path string.
 *   - Paths are always normalised to absolute POSIX form before use.
 *   - Errors mirror Node's `SystemError` shape (`code`/`errno`/`syscall`/
 *     `path`) so polyfills and user code that branch on `err.code` work.
 *   - `stat()` returns the full Node `Stats` surface (the `is*()` predicates
 *     plus every time field) so packages that destructure stats don't break.
 *   - Two notification channels: high-level `on('change'|'delete')` for the
 *     IDE file-tree sync, and `watch()` / `onGlobalChange()` for Node-style
 *     `fs.watch` + the chokidar shim.
 *
 * Unlike the reference we DO honour `chmod` (we store a mode override) — a
 * small fidelity improvement so `chmod +x` on a script is observable.
 */

// ---------------------------------------------------------------------------
// Node tree + public types
// ---------------------------------------------------------------------------

/** A single filesystem node. Directories carry `children`; files `content`;
 *  symlinks `target`. `mode` is an optional permission override (else derived
 *  from `kind`). `modified` is epoch-ms of the last content/metadata change. */
export interface VolumeNode {
  kind: "file" | "directory" | "symlink";
  content?: Uint8Array;
  children?: Map<string, VolumeNode>;
  target?: string;
  mode?: number;
  modified: number;
}

/** The Node `fs.Stats` surface we reproduce. */
export interface FileStat {
  isFile(): boolean;
  isDirectory(): boolean;
  isSymbolicLink(): boolean;
  isBlockDevice(): boolean;
  isCharacterDevice(): boolean;
  isFIFO(): boolean;
  isSocket(): boolean;
  size: number;
  mode: number;
  mtime: Date;
  atime: Date;
  ctime: Date;
  birthtime: Date;
  mtimeMs: number;
  atimeMs: number;
  ctimeMs: number;
  birthtimeMs: number;
  nlink: number;
  uid: number;
  gid: number;
  dev: number;
  ino: number;
  rdev: number;
  blksize: number;
  blocks: number;
}

export type WatchEventKind = "change" | "rename";
export type WatchCallback = (event: WatchEventKind, name: string | null) => void;

/** A Node-compatible `SystemError` (what `fs` throws). */
export interface SystemError extends Error {
  code: string;
  errno: number;
  syscall: string;
  path?: string;
}

// errno values + human messages for the codes the VFS raises. Matches libuv.
const ERRNO: Record<string, number> = {
  ENOENT: -2,
  EEXIST: -17,
  ENOTDIR: -20,
  EISDIR: -21,
  EINVAL: -22,
  ELOOP: -40,
  ENOTEMPTY: -39,
};
const ERR_MSG: Record<string, string> = {
  ENOENT: "no such file or directory",
  EEXIST: "file already exists",
  ENOTDIR: "not a directory",
  EISDIR: "illegal operation on a directory",
  EINVAL: "invalid argument",
  ELOOP: "too many symbolic links encountered",
  ENOTEMPTY: "directory not empty",
};

/** Build a Node-shaped `SystemError`. Exported so polyfills raise the same. */
export function makeSystemError(
  code: keyof typeof ERRNO,
  syscall: string,
  targetPath: string,
): SystemError {
  const err = new Error(
    `${code}: ${ERR_MSG[code]}, ${syscall} '${targetPath}'`,
  ) as SystemError;
  err.code = code;
  err.errno = ERRNO[code];
  err.syscall = syscall;
  err.path = targetPath;
  return err;
}

// ---------------------------------------------------------------------------
// Snapshot format (CR9 — our own, versioned)
// ---------------------------------------------------------------------------

import { bytesToBase64, base64ToBytes } from "./helpers/byte-encoding";

/** One serialised filesystem entry. File content is base64 (JSON-safe). */
export interface VolumeSnapshotEntry {
  path: string;
  kind: "file" | "directory" | "symlink";
  data?: string;
  target?: string;
  mode?: number;
  modified: number;
}

/** A complete, portable snapshot of a volume. Persisted to R2 as
 *  `studio_snapshot_ref` (CR9). The `format`/`version` tag lets `restore`
 *  reject foreign or future blobs loudly instead of mis-reading them. */
export interface VolumeSnapshot {
  format: "foundry-node-engine-vfs";
  version: 1;
  entries: VolumeSnapshotEntry[];
}

const SNAPSHOT_FORMAT = "foundry-node-engine-vfs" as const;
const SNAPSHOT_VERSION = 1 as const;

// ---------------------------------------------------------------------------
// FSWatcher — the handle returned by watch() (Node's FSWatcher contract)
// ---------------------------------------------------------------------------

/** Minimal EventEmitter implementing Node's `fs.FSWatcher`. Emits `change`
 *  (with `(eventType, filename)`) and `close`. `ref`/`unref` are no-ops in
 *  the browser (there's no libuv handle to keep the loop alive). */
export class FSWatcher {
  private listeners = new Map<string, Array<(...a: unknown[]) => void>>();
  private closeFn: (() => void) | null;
  private closed = false;

  constructor(closeFn: () => void) {
    this.closeFn = closeFn;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.closeFn?.();
    this.closeFn = null;
    this.emit("close");
    this.listeners.clear();
  }
  ref(): this {
    return this;
  }
  unref(): this {
    return this;
  }
  on(event: string, fn: (...a: unknown[]) => void): this {
    (this.listeners.get(event) ?? this.listeners.set(event, []).get(event)!).push(fn);
    return this;
  }
  addListener(event: string, fn: (...a: unknown[]) => void): this {
    return this.on(event, fn);
  }
  once(event: string, fn: (...a: unknown[]) => void): this {
    const wrap = (...a: unknown[]) => {
      this.removeListener(event, wrap);
      fn(...a);
    };
    return this.on(event, wrap);
  }
  off(event: string, fn: (...a: unknown[]) => void): this {
    return this.removeListener(event, fn);
  }
  removeListener(event: string, fn: (...a: unknown[]) => void): this {
    const list = this.listeners.get(event);
    if (list) {
      const i = list.indexOf(fn);
      if (i >= 0) list.splice(i, 1);
    }
    return this;
  }
  removeAllListeners(event?: string): this {
    if (event) this.listeners.delete(event);
    else this.listeners.clear();
    return this;
  }
  emit(event: string, ...args: unknown[]): boolean {
    const list = this.listeners.get(event);
    if (!list || list.length === 0) return false;
    for (const fn of [...list]) {
      try {
        fn(...args);
      } catch (e) {
        console.error("[FSWatcher] listener error:", e);
      }
    }
    return true;
  }
}

interface ActiveWatcher {
  callback: WatchCallback;
  recursive: boolean;
}

type ChangeHandler = (filePath: string, content: string) => void;
type DeleteHandler = (filePath: string) => void;
type GlobalListener = (path: string, event: "add" | "change" | "unlink") => void;

// Default permission bits per kind (octal), used when no chmod override set.
const MODE_DIR = 0o040755;
const MODE_FILE = 0o100644;
const MODE_SYMLINK = 0o120777;

// ---------------------------------------------------------------------------
// MemoryVolume
// ---------------------------------------------------------------------------

export class MemoryVolume {
  private root: VolumeNode;
  private readonly enc = new TextEncoder();
  private readonly dec = new TextDecoder();

  // Stable, unique inode numbers per path (some tools — e.g. recursive
  // walkers that dedupe by (dev,ino) — break if every node reports ino 0).
  private inos = new Map<string, number>();
  private nextIno = 1;

  // fs.watch() registrations, keyed by the watched path.
  private watchers = new Map<string, Set<ActiveWatcher>>();
  // Global change feed (the chokidar shim + IDE tree sync subscribe here).
  private globalListeners = new Set<GlobalListener>();
  // High-level semantic events for the IDE.
  private subscribers = new Map<string, Set<ChangeHandler | DeleteHandler>>();

  constructor() {
    this.root = { kind: "directory", children: new Map(), modified: Date.now() };
  }

  // ===== Path utilities ====================================================

  /** Normalise to an absolute POSIX path with `.`/`..` collapsed, no trailing
   *  slash (except root). Relative inputs resolve against `/`. */
  normalize(p: string): string {
    if (typeof p !== "string" || p.length === 0) return "/";
    const segs = p.split("/");
    const out: string[] = [];
    for (const seg of segs) {
      if (seg === "" || seg === ".") continue;
      if (seg === "..") {
        out.pop();
        continue;
      }
      out.push(seg);
    }
    return "/" + out.join("/");
  }

  private parentOf(norm: string): string {
    const i = norm.lastIndexOf("/");
    return i <= 0 ? "/" : norm.slice(0, i);
  }
  private nameOf(norm: string): string {
    return norm.slice(norm.lastIndexOf("/") + 1);
  }
  private inoFor(path: string): number {
    let n = this.inos.get(path);
    if (n === undefined) {
      n = this.nextIno++;
      this.inos.set(path, n);
    }
    return n;
  }

  /** Locate a node WITHOUT following a terminal symlink (used by lstat). */
  private locateRaw(norm: string, depth = 0): VolumeNode | null {
    if (norm === "/") return this.root;
    let cur: VolumeNode = this.root;
    const segs = norm.slice(1).split("/");
    for (let i = 0; i < segs.length; i++) {
      if (cur.kind !== "directory" || !cur.children) return null;
      const next = cur.children.get(segs[i]);
      if (!next) return null;
      // Intermediate symlinks are resolved so paths through links work.
      if (next.kind === "symlink" && i < segs.length - 1) {
        const tgt = this.locate(this.normalize(next.target!), depth + 1);
        if (!tgt) return null;
        cur = tgt;
      } else {
        cur = next;
      }
    }
    return cur;
  }

  /** Locate a node, following a terminal symlink to its target. `depth` bounds
   *  symlink resolution so a CYCLE raises ELOOP instead of blowing the stack
   *  (which would surface as an uncatchable EUNKNOWN over the VFS bridge). */
  private locate(norm: string, depth = 0): VolumeNode | null {
    if (depth > 40) throw makeSystemError("ELOOP", "stat", norm);
    const node = this.locateRaw(norm, depth);
    if (node && node.kind === "symlink") return this.locate(this.normalize(node.target!), depth + 1);
    return node;
  }

  /** Ensure every directory along `norm` exists, creating as needed. Returns
   *  the deepest directory node. Throws ENOTDIR if a path element is a file. */
  private ensureDir(norm: string): VolumeNode {
    if (norm === "/") return this.root;
    let cur = this.root;
    for (const seg of norm.slice(1).split("/")) {
      if (cur.kind !== "directory") throw makeSystemError("ENOTDIR", "mkdir", norm);
      let next = cur.children!.get(seg);
      if (!next) {
        next = { kind: "directory", children: new Map(), modified: Date.now() };
        cur.children!.set(seg, next);
      }
      cur = next;
    }
    return cur;
  }

  // ===== Stat ==============================================================

  private buildStat(norm: string, node: VolumeNode): FileStat {
    const size = node.kind === "file" ? (node.content?.length ?? 0) : 0;
    const mode = node.mode ?? (node.kind === "directory" ? MODE_DIR : node.kind === "symlink" ? MODE_SYMLINK : MODE_FILE);
    const ms = node.modified;
    const d = new Date(ms);
    return {
      isFile: () => node.kind === "file",
      isDirectory: () => node.kind === "directory",
      isSymbolicLink: () => node.kind === "symlink",
      isBlockDevice: () => false,
      isCharacterDevice: () => false,
      isFIFO: () => false,
      isSocket: () => false,
      size,
      mode,
      mtime: d,
      atime: d,
      ctime: d,
      birthtime: d,
      mtimeMs: ms,
      atimeMs: ms,
      ctimeMs: ms,
      birthtimeMs: ms,
      nlink: 1,
      uid: 0,
      gid: 0,
      dev: 1,
      ino: this.inoFor(norm),
      rdev: 0,
      blksize: 4096,
      blocks: Math.ceil(size / 512),
    };
  }

  statSync(p: string): FileStat {
    const norm = this.normalize(p);
    const node = this.locate(norm);
    if (!node) throw makeSystemError("ENOENT", "stat", p);
    return this.buildStat(norm, node);
  }

  lstatSync(p: string): FileStat {
    const norm = this.normalize(p);
    const node = this.locateRaw(norm);
    if (!node) throw makeSystemError("ENOENT", "lstat", p);
    return this.buildStat(norm, node);
  }

  existsSync(p: string): boolean {
    // Node's `fs.existsSync` NEVER throws — ANY error (a symlink cycle/ELOOP, a
    // path component that isn't a directory, …) just means "does not exist". A
    // throw here would propagate over the VFS bridge as an EUNKNOWN that crashes
    // module resolvers (Nuxt/Nitro's `resolve`), which expect a plain boolean.
    try {
      return this.locate(this.normalize(p)) !== null;
    } catch {
      return false;
    }
  }

  // ===== Read / write ======================================================

  // Coerce any of Node's accepted write inputs into a Uint8Array.
  private toBytes(data: unknown): Uint8Array {
    if (typeof data === "string") return this.enc.encode(data);
    if (data == null) return new Uint8Array(0);
    if (data instanceof Uint8Array) return data;
    if (data instanceof ArrayBuffer) return new Uint8Array(data);
    if (ArrayBuffer.isView(data)) {
      const v = data as ArrayBufferView;
      return new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
    }
    if (Array.isArray(data)) return Uint8Array.from(data as number[]);
    return this.enc.encode(String(data));
  }

  // Decode bytes to text, copying SharedArrayBuffer-backed views first
  // (TextDecoder refuses to read directly from a SAB).
  private decodeText(bytes: Uint8Array): string {
    if (typeof SharedArrayBuffer !== "undefined" && bytes.buffer instanceof SharedArrayBuffer) {
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      return this.dec.decode(copy);
    }
    return this.dec.decode(bytes);
  }

  readFileSync(p: string): Uint8Array;
  readFileSync(p: string, encoding: "utf8" | "utf-8"): string;
  readFileSync(p: string, encoding?: "utf8" | "utf-8"): Uint8Array | string {
    const norm = this.normalize(p);
    const node = this.locate(norm);
    if (!node) throw makeSystemError("ENOENT", "open", p);
    if (node.kind === "directory") throw makeSystemError("EISDIR", "read", p);
    const bytes = node.content ?? new Uint8Array(0);
    return encoding ? this.decodeText(bytes) : bytes;
  }

  writeFileSync(p: string, data: string | Uint8Array | ArrayBuffer | ArrayBufferView): void {
    this.writeInternal(this.normalize(p), this.toBytes(data));
  }

  // Core write path: validates the parent, replaces/creates the file node,
  // and fires both notification channels. `append` only affects the event
  // kind reported to subscribers (the bytes are already combined upstream).
  private writeInternal(norm: string, bytes: Uint8Array): void {
    const parentPath = this.parentOf(norm);
    const name = this.nameOf(norm);
    if (!name) throw makeSystemError("EISDIR", "open", norm);
    const parent = this.ensureDir(parentPath);
    const existing = parent.children!.get(name);
    if (existing && existing.kind === "directory") throw makeSystemError("EISDIR", "open", norm);
    const isNew = !existing;
    parent.children!.set(name, {
      kind: "file",
      content: bytes,
      mode: existing?.mode,
      modified: Date.now(),
    });
    // Node's fs.watch reports file creation as 'rename' and content edits as
    // 'change' — distinguish them so chokidar's add/change split is correct.
    this.triggerWatchers(norm, isNew ? "rename" : "change");
    this.notifyGlobal(norm, isNew ? "add" : "change");
    this.broadcast("change", norm, this.decodeText(bytes));
  }

  appendFileSync(p: string, data: string | Uint8Array): void {
    const norm = this.normalize(p);
    const node = this.locate(norm);
    const prev = node && node.kind === "file" ? (node.content ?? new Uint8Array(0)) : new Uint8Array(0);
    const add = this.toBytes(data);
    const combined = new Uint8Array(prev.length + add.length);
    combined.set(prev);
    combined.set(add, prev.length);
    this.writeInternal(norm, combined);
  }

  truncateSync(p: string, len = 0): void {
    const norm = this.normalize(p);
    const node = this.locate(norm);
    if (!node) throw makeSystemError("ENOENT", "open", p);
    if (node.kind !== "file") throw makeSystemError("EISDIR", "truncate", p);
    const content = node.content ?? new Uint8Array(0);
    if (len < content.length) node.content = content.slice(0, len);
    else if (len > content.length) {
      const bigger = new Uint8Array(len);
      bigger.set(content);
      node.content = bigger;
    }
    node.modified = Date.now();
    this.triggerWatchers(norm, "change");
    this.notifyGlobal(norm, "change");
  }

  copyFileSync(src: string, dest: string): void {
    this.writeFileSync(dest, this.readFileSync(src));
  }

  // ===== Directories =======================================================

  mkdirSync(p: string, options?: { recursive?: boolean }): void {
    const norm = this.normalize(p);
    if (norm === "/") return;
    const parentPath = this.parentOf(norm);
    const name = this.nameOf(norm);
    if (options?.recursive) {
      this.ensureDir(norm);
      this.notifyGlobal(norm, "add");
      return;
    }
    const parent = this.locate(parentPath);
    if (!parent) throw makeSystemError("ENOENT", "mkdir", p);
    if (parent.kind !== "directory") throw makeSystemError("ENOTDIR", "mkdir", p);
    if (parent.children!.has(name)) throw makeSystemError("EEXIST", "mkdir", p);
    parent.children!.set(name, { kind: "directory", children: new Map(), modified: Date.now() });
    this.triggerWatchers(norm, "rename");
    this.notifyGlobal(norm, "add");
  }

  readdirSync(p: string): string[] {
    const norm = this.normalize(p);
    const node = this.locate(norm);
    if (!node) throw makeSystemError("ENOENT", "scandir", p);
    if (node.kind !== "directory") throw makeSystemError("ENOTDIR", "scandir", p);
    return [...node.children!.keys()];
  }

  unlinkSync(p: string): void {
    const norm = this.normalize(p);
    const parent = this.locate(this.parentOf(norm));
    const name = this.nameOf(norm);
    const node = parent?.children?.get(name);
    if (!node) throw makeSystemError("ENOENT", "unlink", p);
    if (node.kind === "directory") throw makeSystemError("EISDIR", "unlink", p);
    parent!.children!.delete(name);
    this.inos.delete(norm);
    this.triggerWatchers(norm, "rename");
    this.notifyGlobal(norm, "unlink");
    this.broadcast("delete", norm);
  }

  rmdirSync(p: string): void {
    const norm = this.normalize(p);
    const parent = this.locate(this.parentOf(norm));
    const name = this.nameOf(norm);
    const node = parent?.children?.get(name);
    if (!node) throw makeSystemError("ENOENT", "rmdir", p);
    if (node.kind !== "directory") throw makeSystemError("ENOTDIR", "rmdir", p);
    if (node.children!.size > 0) throw makeSystemError("ENOTEMPTY", "rmdir", p);
    parent!.children!.delete(name);
    this.inos.delete(norm);
    this.triggerWatchers(norm, "rename");
    this.notifyGlobal(norm, "unlink");
  }

  /** Node's `fs.rmSync`. With `recursive`, removes a subtree (files + dirs).
   *  With `force`, a missing target is not an error. */
  rmSync(p: string, options?: { recursive?: boolean; force?: boolean }): void {
    const norm = this.normalize(p);
    const node = this.locateRaw(norm);
    if (!node) {
      if (options?.force) return;
      throw makeSystemError("ENOENT", "rm", p);
    }
    if (node.kind === "directory" && node.children!.size > 0 && !options?.recursive) {
      throw makeSystemError("ENOTEMPTY", "rm", p);
    }
    const parent = this.locate(this.parentOf(norm));
    parent?.children?.delete(this.nameOf(norm));
    // Forget inodes for the whole removed subtree.
    for (const sub of [...this.inos.keys()]) {
      if (sub === norm || sub.startsWith(norm + "/")) this.inos.delete(sub);
    }
    this.triggerWatchers(norm, "rename");
    this.notifyGlobal(norm, "unlink");
    if (node.kind !== "directory") this.broadcast("delete", norm);
  }

  // ===== Rename ============================================================

  renameSync(from: string, to: string): void {
    const normFrom = this.normalize(from);
    const normTo = this.normalize(to);
    const srcParent = this.locate(this.parentOf(normFrom));
    const srcName = this.nameOf(normFrom);
    const node = srcParent?.children?.get(srcName);
    if (!node) throw makeSystemError("ENOENT", "rename", from);
    const dstParent = this.ensureDir(this.parentOf(normTo));
    dstParent.children!.set(this.nameOf(normTo), node);
    srcParent!.children!.delete(srcName);
    // Re-key inodes for the moved subtree so paths keep stable identities.
    for (const sub of [...this.inos.keys()]) {
      if (sub === normFrom || sub.startsWith(normFrom + "/")) {
        const moved = normTo + sub.slice(normFrom.length);
        this.inos.set(moved, this.inos.get(sub)!);
        this.inos.delete(sub);
      }
    }
    this.triggerWatchers(normFrom, "rename");
    this.triggerWatchers(normTo, "rename");
    this.notifyGlobal(normFrom, "unlink");
    this.notifyGlobal(normTo, "add");
  }

  // ===== Symlinks / links / perms =========================================

  symlinkSync(target: string, linkPath: string): void {
    const norm = this.normalize(linkPath);
    const parent = this.ensureDir(this.parentOf(norm));
    parent.children!.set(this.nameOf(norm), {
      kind: "symlink",
      target: this.normalize(target),
      modified: Date.now(),
    });
    this.triggerWatchers(norm, "rename");
    this.notifyGlobal(norm, "add");
  }

  readlinkSync(p: string): string {
    const node = this.locateRaw(this.normalize(p));
    if (!node) throw makeSystemError("ENOENT", "readlink", p);
    if (node.kind !== "symlink") throw makeSystemError("EINVAL", "readlink", p);
    return node.target!;
  }

  realpathSync(p: string): string {
    const norm = this.normalize(p);
    const node = this.locateRaw(norm);
    if (!node) throw makeSystemError("ENOENT", "realpath", p);
    if (node.kind === "symlink") return this.realpathSync(node.target!);
    return norm;
  }

  /** Hardlink: the new path points at the same content as the existing file. */
  linkSync(existingPath: string, newPath: string): void {
    const existing = this.locate(this.normalize(existingPath));
    if (!existing) throw makeSystemError("ENOENT", "link", existingPath);
    if (existing.kind !== "file") throw makeSystemError("EISDIR", "link", existingPath);
    const norm = this.normalize(newPath);
    const parent = this.ensureDir(this.parentOf(norm));
    parent.children!.set(this.nameOf(norm), {
      kind: "file",
      content: existing.content,
      mode: existing.mode,
      modified: existing.modified,
    });
    this.triggerWatchers(norm, "rename");
    this.notifyGlobal(norm, "add");
  }

  accessSync(p: string): void {
    if (!this.existsSync(p)) throw makeSystemError("ENOENT", "access", p);
  }

  /** Store a permission override. Unlike the reference no-op, FoundryNodeEngine
   *  honours this in `stat().mode` so executable bits are observable. */
  chmodSync(p: string, mode: number): void {
    const node = this.locate(this.normalize(p));
    if (!node) throw makeSystemError("ENOENT", "chmod", p);
    node.mode = mode;
    node.modified = Date.now();
  }

  chownSync(p: string, _uid: number, _gid: number): void {
    // The VFS has no real ownership; we only validate existence (uid/gid are
    // always reported as 0 by stat). Kept for API completeness.
    if (!this.existsSync(p)) throw makeSystemError("ENOENT", "chown", p);
  }

  // ===== Async (Node callback-style) wrappers ==============================
  // These defer the callback to a macrotask so callers observe true async
  // ordering, exactly like libuv-backed fs.

  readFile(
    p: string,
    optionsOrCb?: { encoding?: string } | ((err: Error | null, data?: Uint8Array | string) => void),
    cb?: (err: Error | null, data?: Uint8Array | string) => void,
  ): void {
    const callback = typeof optionsOrCb === "function" ? optionsOrCb : cb;
    const opts = typeof optionsOrCb === "object" ? optionsOrCb : undefined;
    try {
      const data = opts?.encoding ? this.readFileSync(p, opts.encoding as "utf8") : this.readFileSync(p);
      if (callback) setTimeout(() => callback(null, data), 0);
    } catch (err) {
      if (callback) setTimeout(() => callback(err as Error), 0);
    }
  }

  writeFile(p: string, data: string | Uint8Array, cb?: (err: Error | null) => void): void {
    try {
      this.writeFileSync(p, data);
      if (cb) setTimeout(() => cb(null), 0);
    } catch (err) {
      if (cb) setTimeout(() => cb(err as Error), 0);
    }
  }

  stat(p: string, cb?: (err: Error | null, stats?: FileStat) => void): void {
    try {
      const s = this.statSync(p);
      if (cb) setTimeout(() => cb(null, s), 0);
    } catch (err) {
      if (cb) setTimeout(() => cb(err as Error), 0);
    }
  }

  lstat(p: string, cb?: (err: Error | null, stats?: FileStat) => void): void {
    try {
      const s = this.lstatSync(p);
      if (cb) setTimeout(() => cb(null, s), 0);
    } catch (err) {
      if (cb) setTimeout(() => cb(err as Error), 0);
    }
  }

  readdir(p: string, cb?: (err: Error | null, files?: string[]) => void): void {
    try {
      const list = this.readdirSync(p);
      if (cb) setTimeout(() => cb(null, list), 0);
    } catch (err) {
      if (cb) setTimeout(() => cb(err as Error), 0);
    }
  }

  realpath(p: string, cb?: (err: Error | null, resolved?: string) => void): void {
    try {
      const r = this.realpathSync(p);
      if (cb) setTimeout(() => cb(null, r), 0);
    } catch (err) {
      if (cb) setTimeout(() => cb(err as Error), 0);
    }
  }

  access(p: string, cb?: (err: Error | null) => void): void {
    try {
      this.accessSync(p);
      if (cb) setTimeout(() => cb(null), 0);
    } catch (err) {
      if (cb) setTimeout(() => cb(err as Error), 0);
    }
  }

  // ===== Watch =============================================================

  /** Node's `fs.watch`. Returns an `FSWatcher` that emits `change` events as
   *  `(eventType, filename)`. `recursive: true` watches the whole subtree. */
  watch(
    p: string,
    optionsOrListener?: { recursive?: boolean } | WatchCallback,
    listener?: WatchCallback,
  ): FSWatcher {
    const norm = this.normalize(p);
    const opts = typeof optionsOrListener === "object" ? optionsOrListener : undefined;
    const cb = typeof optionsOrListener === "function" ? optionsOrListener : listener;
    const entry: ActiveWatcher = {
      recursive: opts?.recursive ?? false,
      callback: (event, name) => cb?.(event, name),
    };
    if (!this.watchers.has(norm)) this.watchers.set(norm, new Set());
    this.watchers.get(norm)!.add(entry);

    const watcher = new FSWatcher(() => {
      this.watchers.get(norm)?.delete(entry);
      if (this.watchers.get(norm)?.size === 0) this.watchers.delete(norm);
    });
    // Bridge VFS callbacks into the FSWatcher event surface too.
    entry.callback = (event, name) => {
      cb?.(event, name);
      watcher.emit("change", event, name);
    };
    return watcher;
  }

  // Fire fs.watch registrations affected by a change at `changedPath`. A
  // watcher fires when it watches the exact path, the file's directory, or
  // (recursive) any ancestor. `filename` is relative to the watched dir.
  private triggerWatchers(changedPath: string, event: WatchEventKind): void {
    if (this.watchers.size === 0) return;
    for (const [watchPath, set] of this.watchers) {
      const isExact = watchPath === changedPath;
      const isDirect = this.parentOf(changedPath) === watchPath;
      const isDescendant = changedPath.startsWith(watchPath === "/" ? "/" : watchPath + "/");
      for (const w of set) {
        if (isExact) w.callback(event, this.nameOf(changedPath));
        else if (w.recursive && isDescendant) {
          const rel = changedPath.slice(watchPath === "/" ? 1 : watchPath.length + 1);
          w.callback(event, rel);
        } else if (isDirect) w.callback(event, this.nameOf(changedPath));
      }
    }
  }

  /** Subscribe to every filesystem mutation (add/change/unlink). Returns an
   *  unsubscribe fn. The chokidar shim (P4) and IDE tree-sync use this. */
  onGlobalChange(listener: GlobalListener): () => void {
    this.globalListeners.add(listener);
    return () => this.globalListeners.delete(listener);
  }
  private notifyGlobal(path: string, event: "add" | "change" | "unlink"): void {
    for (const l of this.globalListeners) {
      try {
        l(path, event);
      } catch (e) {
        console.error("[MemoryVolume] global listener error:", e);
      }
    }
  }

  // ===== High-level semantic events (IDE) ==================================

  on(event: "change", handler: ChangeHandler): this;
  on(event: "delete", handler: DeleteHandler): this;
  on(event: string, handler: ChangeHandler | DeleteHandler): this {
    if (!this.subscribers.has(event)) this.subscribers.set(event, new Set());
    this.subscribers.get(event)!.add(handler);
    return this;
  }
  off(event: "change", handler: ChangeHandler): this;
  off(event: "delete", handler: DeleteHandler): this;
  off(event: string, handler: ChangeHandler | DeleteHandler): this {
    this.subscribers.get(event)?.delete(handler);
    return this;
  }
  private broadcast(event: "change", path: string, content: string): void;
  private broadcast(event: "delete", path: string): void;
  private broadcast(event: string, ...args: unknown[]): void {
    const set = this.subscribers.get(event);
    if (!set) return;
    for (const h of set) {
      try {
        (h as (...a: unknown[]) => void)(...args);
      } catch (e) {
        console.error("[MemoryVolume] event handler error:", e);
      }
    }
  }

  // ===== Stats / lifecycle =================================================

  getStats(): { fileCount: number; dirCount: number; totalBytes: number; watcherCount: number } {
    let fileCount = 0;
    let dirCount = 0;
    let totalBytes = 0;
    const walk = (node: VolumeNode) => {
      if (node.kind === "file") {
        fileCount++;
        totalBytes += node.content?.length ?? 0;
      } else if (node.kind === "directory") {
        dirCount++;
        for (const child of node.children!.values()) walk(child);
      }
    };
    walk(this.root);
    let watcherCount = 0;
    for (const set of this.watchers.values()) watcherCount += set.size;
    return { fileCount, dirCount: dirCount - 1, totalBytes, watcherCount }; // -1: don't count root
  }

  /** Release everything: watchers, listeners, and the tree. */
  dispose(): void {
    this.watchers.clear();
    this.globalListeners.clear();
    this.subscribers.clear();
    this.inos.clear();
    this.root = { kind: "directory", children: new Map(), modified: Date.now() };
  }

  // ===== Snapshot (CR9) ====================================================

  /** Serialise the whole volume to a portable, versioned snapshot.
   *  `excludePrefixes` skips subtrees (e.g. `["/node_modules"]`) so snapshots
   *  of an in-progress app stay small. */
  toSnapshot(excludePrefixes: string[] = []): VolumeSnapshot {
    const entries: VolumeSnapshotEntry[] = [];
    const walk = (node: VolumeNode, path: string) => {
      if (excludePrefixes.some((pre) => path === pre || path.startsWith(pre + "/"))) return;
      if (path !== "/") {
        entries.push({
          path,
          kind: node.kind,
          data: node.kind === "file" ? bytesToBase64(node.content ?? new Uint8Array(0)) : undefined,
          target: node.target,
          mode: node.mode,
          modified: node.modified,
        });
      }
      if (node.kind === "directory") {
        for (const [name, child] of node.children!) {
          walk(child, path === "/" ? "/" + name : path + "/" + name);
        }
      }
    };
    walk(this.root, "/");
    return { format: SNAPSHOT_FORMAT, version: SNAPSHOT_VERSION, entries };
  }

  /** Replace the volume's contents with a snapshot. Rejects foreign/older
   *  formats loudly (no silent fallback — CR7). */
  fromSnapshot(snapshot: VolumeSnapshot): void {
    if (snapshot?.format !== SNAPSHOT_FORMAT || snapshot.version !== SNAPSHOT_VERSION) {
      throw new Error(
        `FoundryNodeEngine snapshot format mismatch: expected ${SNAPSHOT_FORMAT} v${SNAPSHOT_VERSION}, got ${snapshot?.format} v${snapshot?.version}`,
      );
    }
    this.dispose();
    // Directories first (sorted by depth) so children always have a parent.
    const sorted = [...snapshot.entries].sort((a, b) => a.path.split("/").length - b.path.split("/").length);
    for (const e of sorted) {
      const parent = this.ensureDir(this.parentOf(e.path));
      if (e.kind === "directory") {
        if (!parent.children!.has(this.nameOf(e.path))) {
          parent.children!.set(this.nameOf(e.path), { kind: "directory", children: new Map(), mode: e.mode, modified: e.modified });
        }
      } else if (e.kind === "symlink") {
        parent.children!.set(this.nameOf(e.path), { kind: "symlink", target: e.target, mode: e.mode, modified: e.modified });
      } else {
        parent.children!.set(this.nameOf(e.path), { kind: "file", content: base64ToBytes(e.data ?? ""), mode: e.mode, modified: e.modified });
      }
    }
  }

  /** Construct a volume directly from a snapshot. */
  static fromSnapshot(snapshot: VolumeSnapshot): MemoryVolume {
    const vol = new MemoryVolume();
    vol.fromSnapshot(snapshot);
    return vol;
  }
}
