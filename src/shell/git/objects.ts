/**
 * git/objects — the git object model + loose-object store.
 * ========================================================
 *
 * Real git objects (so they interoperate with remotes over packfiles): an
 * object is `"<type> <size>\0<content>"`, its id is the SHA-1 of that, and a
 * loose object is the zlib-deflate of it at `.git/objects/ab/cdef…`.
 *
 *   - blob   = file content
 *   - tree   = sorted `"<mode> <name>\0<20-byte-sha>"` entries
 *   - commit = `tree`/`parent`/`author`/`committer` headers + blank line + msg
 *
 * Hashing uses the runtime's `crypto` (create-hash, sha1); compression uses
 * `zlib` (pako). No git binary, no isomorphic-git — original encode/decode.
 */

import { createHash } from "../../polyfills/crypto";
import { deflateSync, inflateSync } from "../../polyfills/zlib";
import type { MemoryVolume } from "../../memory-volume";

export type GitObjectType = "blob" | "tree" | "commit" | "tag";

export interface TreeEntry {
  mode: string; // "100644" file, "100755" exec, "40000" dir, "120000" symlink
  name: string;
  sha: string; // hex
}

export interface CommitObject {
  tree: string;
  parents: string[];
  author: string; // "Name <email> <epoch> <tz>"
  committer: string;
  message: string;
}

const enc = new TextEncoder();
const dec = new TextDecoder();

export function bytesToHex(b: Uint8Array): string {
  let s = "";
  for (const x of b) s += x.toString(16).padStart(2, "0");
  return s;
}
export function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

/** SHA-1 (hex) of the loose-object framing of `type`+`content`. */
export function hashObject(type: GitObjectType, content: Uint8Array): string {
  const framed = frame(type, content);
  return bytesToHex(createHash("sha1").update(framed as never).digest() as unknown as Uint8Array);
}

function frame(type: GitObjectType, content: Uint8Array): Uint8Array {
  return concat([enc.encode(`${type} ${content.length}\0`), content]);
}

// ---- tree encode/decode ----------------------------------------------------

/** Encode tree entries (git sorts by name, with dirs treated as `name/`). */
export function encodeTree(entries: TreeEntry[]): Uint8Array {
  const sorted = [...entries].sort((a, b) => {
    const an = a.mode === "40000" ? a.name + "/" : a.name;
    const bn = b.mode === "40000" ? b.name + "/" : b.name;
    return an < bn ? -1 : an > bn ? 1 : 0;
  });
  return concat(sorted.map((e) => concat([enc.encode(`${e.mode} ${e.name}\0`), hexToBytes(e.sha)])));
}

export function decodeTree(content: Uint8Array): TreeEntry[] {
  const entries: TreeEntry[] = [];
  let i = 0;
  while (i < content.length) {
    let sp = i;
    while (content[sp] !== 0x20) sp++;
    const mode = dec.decode(content.slice(i, sp));
    let nul = sp + 1;
    while (content[nul] !== 0) nul++;
    const name = dec.decode(content.slice(sp + 1, nul));
    const sha = bytesToHex(content.slice(nul + 1, nul + 21));
    entries.push({ mode, name, sha });
    i = nul + 21;
  }
  return entries;
}

// ---- commit encode/decode --------------------------------------------------

export function encodeCommit(c: CommitObject): Uint8Array {
  let s = `tree ${c.tree}\n`;
  for (const p of c.parents) s += `parent ${p}\n`;
  s += `author ${c.author}\n`;
  s += `committer ${c.committer}\n\n`;
  s += c.message;
  if (!s.endsWith("\n")) s += "\n";
  return enc.encode(s);
}

export function decodeCommit(content: Uint8Array): CommitObject {
  const text = dec.decode(content);
  const sep = text.indexOf("\n\n");
  const header = text.slice(0, sep);
  const message = text.slice(sep + 2);
  const parents: string[] = [];
  let tree = "";
  let author = "";
  let committer = "";
  for (const line of header.split("\n")) {
    const sp = line.indexOf(" ");
    const key = line.slice(0, sp);
    const val = line.slice(sp + 1);
    if (key === "tree") tree = val;
    else if (key === "parent") parents.push(val);
    else if (key === "author") author = val;
    else if (key === "committer") committer = val;
  }
  return { tree, parents, author, committer, message };
}

// ---- the loose-object store ------------------------------------------------

/** Reads/writes loose objects under `<gitDir>/objects`. */
export class GitObjectStore {
  constructor(
    private vol: MemoryVolume,
    private gitDir: string,
  ) {}

  private pathFor(sha: string): string {
    return `${this.gitDir}/objects/${sha.slice(0, 2)}/${sha.slice(2)}`;
  }

  has(sha: string): boolean {
    return this.vol.existsSync(this.pathFor(sha));
  }

  /** Write `type`+`content`, return its sha (idempotent — content-addressed). */
  write(type: GitObjectType, content: Uint8Array): string {
    const sha = hashObject(type, content);
    const path = this.pathFor(sha);
    if (!this.vol.existsSync(path)) {
      this.vol.mkdirSync(`${this.gitDir}/objects/${sha.slice(0, 2)}`, { recursive: true });
      this.vol.writeFileSync(path, deflateSync(frame(type, content)));
    }
    return sha;
  }

  /** Write a raw (already-typed) object straight from a packfile. */
  writeRaw(type: GitObjectType, content: Uint8Array): string {
    return this.write(type, content);
  }

  read(sha: string): { type: GitObjectType; content: Uint8Array } {
    const path = this.pathFor(sha);
    if (!this.vol.existsSync(path)) throw new Error(`object ${sha} not found`);
    const raw = inflateSync(this.vol.readFileSync(path));
    let i = 0;
    while (raw[i] !== 0x20) i++;
    const type = dec.decode(raw.slice(0, i)) as GitObjectType;
    let nul = i + 1;
    while (raw[nul] !== 0) nul++;
    return { type, content: raw.slice(nul + 1) };
  }
}
