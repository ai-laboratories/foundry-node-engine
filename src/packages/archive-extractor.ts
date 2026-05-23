/**
 * archive-extractor — npm tarball (.tgz) reader/writer over the VFS.
 * ==================================================================
 *
 * An npm tarball is a gzip-compressed tar. This module gunzips (via `zlib`/pako)
 * and parses the **ustar** tar format (512-byte header blocks + padded data),
 * handling the two extensions real npm tarballs use: GNU long names (`L`) and
 * pax extended headers (`x`, the `path=`/`size=` records). `extractTarball`
 * writes the entries into the VFS, stripping the leading `package/` directory
 * npm wraps everything in. `packTar` is the inverse (used by tests + tooling).
 *
 * Original implementation; reuses `pako` for the gzip layer only.
 */

import { gunzipSync, gzipSync } from "../polyfills/zlib";
import type { MemoryVolume } from "../memory-volume";

export interface TarEntry {
  path: string;
  type: "file" | "directory";
  mode: number;
  bytes: Uint8Array;
}

const enc = new TextEncoder();
const dec = new TextDecoder();
const BLOCK = 512;

// Read a NUL/space-terminated string from a header field.
function readStr(buf: Uint8Array, off: number, len: number): string {
  let end = off;
  while (end < off + len && buf[end] !== 0) end++;
  return dec.decode(buf.slice(off, end));
}

// Read an octal numeric header field (size/mode/mtime).
function readOctal(buf: Uint8Array, off: number, len: number): number {
  const s = readStr(buf, off, len).trim();
  return s === "" ? 0 : parseInt(s, 8);
}

/** Gunzip a `.tgz` to the raw `.tar` bytes. */
export function gunzip(tgz: Uint8Array): Uint8Array {
  return new Uint8Array(gunzipSync(tgz));
}

/** Parse raw tar bytes into entries (resolves GNU `L` + pax `x` overrides). */
export function untar(tar: Uint8Array): TarEntry[] {
  const entries: TarEntry[] = [];
  let offset = 0;
  let nameOverride: string | null = null; // from a preceding `L` or pax `path=`
  let sizeOverride: number | null = null; // from a preceding pax `size=`

  while (offset + BLOCK <= tar.length) {
    const header = tar.subarray(offset, offset + BLOCK);
    // Two consecutive zero blocks (or a single all-zero header) end the archive.
    if (header.every((b) => b === 0)) break;

    const typeflag = String.fromCharCode(header[156]);
    let size = readOctal(header, 124, 12);
    const prefix = readStr(header, 345, 155);
    let name = readStr(header, 0, 100);
    if (prefix) name = `${prefix}/${name}`;
    const mode = readOctal(header, 100, 8);
    offset += BLOCK;
    const dataLen = sizeOverride ?? size;
    const data = tar.subarray(offset, offset + dataLen);
    offset += Math.ceil(dataLen / BLOCK) * BLOCK;

    if (typeflag === "L") {
      // GNU long-name: this block's data is the real name of the NEXT entry.
      nameOverride = dec.decode(data).replace(/\0+$/, "");
      continue;
    }
    if (typeflag === "x") {
      // pax extended header: "<len> key=value\n" records for the NEXT entry.
      const records = dec.decode(data);
      const re = /^\d+ ([^=]+)=([^\n]*)\n/gm;
      let m: RegExpExecArray | null;
      while ((m = re.exec(records))) {
        if (m[1] === "path") nameOverride = m[2];
        if (m[1] === "size") sizeOverride = Number(m[2]);
      }
      continue;
    }
    if (typeflag === "g") continue; // global pax header — ignore

    if (nameOverride) {
      name = nameOverride;
      nameOverride = null;
    }
    size = sizeOverride ?? size;
    sizeOverride = null;

    if (typeflag === "5" || name.endsWith("/")) {
      entries.push({ path: name.replace(/\/$/, ""), type: "directory", mode, bytes: new Uint8Array(0) });
    } else if (typeflag === "0" || typeflag === "\0" || typeflag === "") {
      entries.push({ path: name, type: "file", mode, bytes: data.slice(0) });
    }
    // other typeflags (symlinks/hardlinks/devices) aren't used by npm packages
  }
  return entries;
}

/** Strip `count` leading path segments (npm wraps content in `package/`). */
function stripPrefix(path: string, count: number): string {
  const segs = path.split("/");
  return segs.slice(count).join("/");
}

/**
 * Extract a `.tgz` into `destDir` on the VFS. `strip` drops leading path
 * segments (default 1 = the `package/` wrapper). Returns the written file paths.
 */
export function extractTarball(tgz: Uint8Array, destDir: string, vol: MemoryVolume, strip = 1): string[] {
  const entries = untar(gunzip(tgz));
  const written: string[] = [];
  const base = destDir.replace(/\/$/, "");
  for (const e of entries) {
    if (e.type === "directory") continue; // dirs are created implicitly by writes
    const rel = stripPrefix(e.path, strip);
    if (!rel) continue;
    const abs = `${base}/${rel}`;
    vol.writeFileSync(abs, e.bytes);
    if (e.mode & 0o111) vol.chmodSync(abs, 0o100000 | e.mode); // preserve the exec bit
    written.push(abs);
  }
  return written;
}

// --- packing (inverse — used by tests + tooling) ----------------------------

function writeOctal(buf: Uint8Array, off: number, len: number, value: number): void {
  // `len-1` octal digits, NUL-terminated (the ustar convention).
  const s = value.toString(8).padStart(len - 1, "0") + "\0";
  buf.set(enc.encode(s).subarray(0, len), off);
}

/** Build a ustar archive from entries (names must be ≤100 bytes). */
export function packTar(entries: Array<{ path: string; bytes?: Uint8Array; mode?: number; type?: "file" | "directory" }>): Uint8Array {
  const blocks: Uint8Array[] = [];
  for (const e of entries) {
    const isDir = e.type === "directory";
    const data = isDir ? new Uint8Array(0) : (e.bytes ?? new Uint8Array(0));
    const header = new Uint8Array(BLOCK);
    const name = isDir && !e.path.endsWith("/") ? e.path + "/" : e.path;
    header.set(enc.encode(name).subarray(0, 100), 0);
    writeOctal(header, 100, 8, e.mode ?? (isDir ? 0o755 : 0o644));
    writeOctal(header, 108, 8, 0); // uid
    writeOctal(header, 116, 8, 0); // gid
    writeOctal(header, 124, 12, data.length);
    writeOctal(header, 136, 12, 0); // mtime
    header[156] = isDir ? 0x35 /* '5' */ : 0x30 /* '0' */;
    header.set(enc.encode("ustar\0"), 257);
    header.set(enc.encode("00"), 263);
    // Checksum: sum of all header bytes with the chksum field as spaces.
    header.set(enc.encode("        "), 148);
    let sum = 0;
    for (const b of header) sum += b;
    header.set(enc.encode(sum.toString(8).padStart(6, "0") + "\0 "), 148);

    blocks.push(header);
    if (data.length) {
      const padded = new Uint8Array(Math.ceil(data.length / BLOCK) * BLOCK);
      padded.set(data);
      blocks.push(padded);
    }
  }
  blocks.push(new Uint8Array(BLOCK * 2)); // two zero blocks = end of archive
  const total = blocks.reduce((n, b) => n + b.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const b of blocks) {
    out.set(b, o);
    o += b.length;
  }
  return out;
}

/** Convenience: pack + gzip into a `.tgz` (tests build fixtures with this). */
export function packTarball(entries: Array<{ path: string; bytes?: Uint8Array; mode?: number; type?: "file" | "directory" }>): Uint8Array {
  return new Uint8Array(gzipSync(packTar(entries)));
}
