/**
 * sdk/archive — workspace export encodings (P14d, WebContainer `export` parity).
 * =============================================================================
 *
 * `FoundryNodeEngine.export({ format })` serialises the workspace three ways:
 *   - `json`   — the portable CR9 snapshot as a JSON string (human-diffable).
 *   - `binary` — that JSON `pako.deflate`d (compact; `pako.inflate`+`JSON.parse`
 *                round-trips it — no bespoke binary format to maintain).
 *   - `zip`    — a REAL `.zip` (this module), so the export drops straight into
 *                any unzip tool / `git`-able tree, matching WebContainer's `zip`.
 *
 * The zip is written **stored** (method 0 — no compression): always-correct, no
 * dependency on a deflate path, and dev workspaces are small. CRC-32 + the
 * local-file-header / central-directory / end-of-central-directory records are
 * the standard PKZIP layout (little-endian).
 */

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const enc = new TextEncoder();

/** A single file to pack. `name` is the in-zip path (forward slashes, no leading `/`). */
export interface ZipEntry {
  name: string;
  bytes: Uint8Array;
}

/** Build a valid `.zip` (stored, uncompressed) from `entries`. */
export function zipSync(entries: ZipEntry[]): Uint8Array {
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;

  for (const { name, bytes } of entries) {
    const nameBytes = enc.encode(name.replace(/^\/+/, ""));
    const crc = crc32(bytes);

    // Local file header (30 bytes + name) + data.
    const local = new Uint8Array(30 + nameBytes.length + bytes.length);
    const ld = new DataView(local.buffer);
    ld.setUint32(0, 0x04034b50, true); // signature
    ld.setUint16(4, 20, true); // version needed
    ld.setUint16(6, 0, true); // flags
    ld.setUint16(8, 0, true); // method = stored
    ld.setUint16(10, 0, true); // mod time
    ld.setUint16(12, 0, true); // mod date
    ld.setUint32(14, crc, true);
    ld.setUint32(18, bytes.length, true); // compressed size
    ld.setUint32(22, bytes.length, true); // uncompressed size
    ld.setUint16(26, nameBytes.length, true);
    ld.setUint16(28, 0, true); // extra len
    local.set(nameBytes, 30);
    local.set(bytes, 30 + nameBytes.length);
    locals.push(local);

    // Central directory record (46 bytes + name).
    const central = new Uint8Array(46 + nameBytes.length);
    const cd = new DataView(central.buffer);
    cd.setUint32(0, 0x02014b50, true); // signature
    cd.setUint16(4, 20, true); // version made by
    cd.setUint16(6, 20, true); // version needed
    cd.setUint16(8, 0, true); // flags
    cd.setUint16(10, 0, true); // method
    cd.setUint16(12, 0, true); // mod time
    cd.setUint16(14, 0, true); // mod date
    cd.setUint32(16, crc, true);
    cd.setUint32(20, bytes.length, true);
    cd.setUint32(24, bytes.length, true);
    cd.setUint16(28, nameBytes.length, true);
    cd.setUint16(30, 0, true); // extra
    cd.setUint16(32, 0, true); // comment
    cd.setUint16(34, 0, true); // disk #
    cd.setUint16(36, 0, true); // internal attrs
    cd.setUint32(38, 0, true); // external attrs
    cd.setUint32(42, offset, true); // local header offset
    central.set(nameBytes, 46);
    centrals.push(central);

    offset += local.length;
  }

  const centralSize = centrals.reduce((n, c) => n + c.length, 0);
  const eocd = new Uint8Array(22);
  const ed = new DataView(eocd.buffer);
  ed.setUint32(0, 0x06054b50, true); // EOCD signature
  ed.setUint16(8, entries.length, true); // entries on this disk
  ed.setUint16(10, entries.length, true); // total entries
  ed.setUint32(12, centralSize, true); // central dir size
  ed.setUint32(16, offset, true); // central dir offset

  // Concatenate: [local files…][central dir…][EOCD].
  const total = offset + centralSize + eocd.length;
  const out = new Uint8Array(total);
  let p = 0;
  for (const l of locals) (out.set(l, p), (p += l.length));
  for (const c of centrals) (out.set(c, p), (p += c.length));
  out.set(eocd, p);
  return out;
}
