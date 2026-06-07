/**
 * p9-server — a clean-room 9P2000.L server bridging the Linux guest's `mount -t 9p`
 * to an FNE `MemoryVolume`. The virtio-9p device hands us each T-message; we execute
 * it against the volume and return the R-message. This is how FNE's in-tab filesystem
 * appears *inside* the Linux VM (and the guest's writes appear back in JS) — the
 * "bonus capability CheerpOS never had". Authored from the public 9P2000.L spec.
 *
 * Implements the working set: version, attach, walk, lopen, lcreate, read, write,
 * readdir, getattr, setattr, mkdir, remove, clunk, statfs. fids map to absolute
 * paths; no host fds are held (reads/writes go by path against the volume).
 */
import type { MemoryVolume } from "../../../memory-volume";

// 9P2000.L message types
const Tlerror = 6, Rlerror = 7;
const Tstatfs = 8, Rstatfs = 9;
const Tlopen = 12, Rlopen = 13;
const Tlcreate = 14, Rlcreate = 15;
const Tgetattr = 24, Rgetattr = 25;
const Tsetattr = 26, Rsetattr = 27;
const Treaddir = 40, Rreaddir = 41;
const Tmkdir = 72, Rmkdir = 73;
const Tversion = 100, Rversion = 101;
const Tattach = 104, Rattach = 105;
const Twalk = 110, Rwalk = 111;
const Tread = 116, Rread = 117;
const Twrite = 118, Rwrite = 119;
const Tclunk = 120, Rclunk = 121;
const Tremove = 122, Rremove = 123;

// qid.type + dirent type
const QTDIR = 0x80, QTSYMLINK = 0x02, QTFILE = 0x00;
const DT_DIR = 4, DT_REG = 8, DT_LNK = 10;
// st_mode bits
const S_IFDIR = 0o040000, S_IFREG = 0o100000, S_IFLNK = 0o120000;

const ERRNO: Record<string, number> = { ENOENT: 2, EIO: 5, EBADF: 9, EACCES: 13, EEXIST: 17, ENOTDIR: 20, EISDIR: 21, EINVAL: 22, ENOSPC: 28, ENOSYS: 38, ENOTEMPTY: 39 };

class Reader {
  pos = 0;
  private dv: DataView;
  constructor(public buf: Uint8Array) {
    this.dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  u8() { return this.dv.getUint8(this.pos++); }
  u16() { const v = this.dv.getUint16(this.pos, true); this.pos += 2; return v; }
  u32() { const v = this.dv.getUint32(this.pos, true); this.pos += 4; return v; }
  u64() { const v = this.dv.getBigUint64(this.pos, true); this.pos += 8; return v; }
  str() { const n = this.u16(); const s = new TextDecoder().decode(this.buf.subarray(this.pos, this.pos + n)); this.pos += n; return s; }
  bytes(n: number) { const b = this.buf.subarray(this.pos, this.pos + n); this.pos += n; return b; }
}
class Writer {
  private parts: number[] = [];
  u8(v: number) { this.parts.push(v & 0xff); }
  u16(v: number) { this.u8(v); this.u8(v >> 8); }
  u32(v: number) { this.u16(v); this.u16(v >> 16); }
  u64(v: bigint) { this.u32(Number(v & 0xffffffffn)); this.u32(Number((v >> 32n) & 0xffffffffn)); }
  str(s: string) { const b = new TextEncoder().encode(s); this.u16(b.length); for (const x of b) this.parts.push(x); }
  raw(b: Uint8Array) { for (const x of b) this.parts.push(x); }
  qid(type: number, version: number, path: bigint) { this.u8(type); this.u32(version); this.u64(path); }
  get bytes() { return Uint8Array.from(this.parts); }
}

export class P9Server {
  private fids = new Map<number, string>(); // fid → absolute path
  private qids = new Map<string, bigint>(); // path → stable qid.path
  private nextQid = 1n;
  private msize = 8192;

  constructor(private vol: MemoryVolume, private root = "/") {}

  private qidPath(path: string): bigint {
    let q = this.qids.get(path);
    if (q === undefined) { q = this.nextQid++; this.qids.set(path, q); }
    return q;
  }
  private resolve(base: string, name: string): string {
    if (name === "." || name === "") return base;
    if (name === "..") { const i = base.lastIndexOf("/"); return i <= 0 ? "/" : base.slice(0, i); }
    return base === "/" ? "/" + name : base + "/" + name;
  }
  private qidFor(path: string) {
    const st = this.vol.lstatSync(path);
    const type = st.isDirectory() ? QTDIR : st.isSymbolicLink() ? QTSYMLINK : QTFILE;
    return { type, version: 0, path: this.qidPath(path) };
  }

  /** Process one 9P T-message → its R-message. Never throws (errors → Rlerror). */
  handle(req: Uint8Array): Uint8Array {
    const r = new Reader(req);
    r.u32(); // size
    const type = r.u8();
    const tag = r.u16();
    try {
      const body = this.dispatch(type, r);
      return frame(type + 1, tag, body);
    } catch (e) {
      const code = ERRNO[(e as { code?: string })?.code ?? ""] ?? 22; // EINVAL default
      const w = new Writer();
      w.u32(code);
      return frame(Rlerror, tag, w.bytes);
    }
  }

  private dispatch(type: number, r: Reader): Uint8Array {
    const w = new Writer();
    switch (type) {
      case Tversion: {
        const ms = r.u32();
        r.str(); // version
        this.msize = Math.min(ms, 4096); // ≤ the device's 8000-byte gather buffer
        w.u32(this.msize);
        w.str("9P2000.L");
        return w.bytes;
      }
      case Tattach: {
        const fid = r.u32();
        this.fids.set(fid, this.root);
        const q = this.qidFor(this.root);
        w.qid(q.type, q.version, q.path);
        return w.bytes;
      }
      case Twalk: {
        const fid = r.u32(), newfid = r.u32(), nw = r.u16();
        let path = this.fids.get(fid)!;
        const qids: Array<{ type: number; version: number; path: bigint }> = [];
        for (let i = 0; i < nw; i++) {
          const name = r.str();
          const next = this.resolve(path, name);
          if (!this.vol.existsSync(next)) break;
          path = next;
          qids.push(this.qidFor(path));
        }
        this.fids.set(newfid, path);
        w.u16(qids.length);
        for (const q of qids) w.qid(q.type, q.version, q.path);
        return w.bytes;
      }
      case Tlopen: {
        const fid = r.u32();
        r.u32(); // flags
        const q = this.qidFor(this.fids.get(fid)!);
        w.qid(q.type, q.version, q.path);
        w.u32(0); // iounit (0 = use msize)
        return w.bytes;
      }
      case Tlcreate: {
        const dfid = r.u32(), name = r.str();
        r.u32(); r.u32(); r.u32(); // flags, mode, gid
        const path = this.resolve(this.fids.get(dfid)!, name);
        this.vol.writeFileSync(path, new Uint8Array(0));
        this.fids.set(dfid, path); // the fid now refers to the created file
        const q = this.qidFor(path);
        w.qid(q.type, q.version, q.path);
        w.u32(0);
        return w.bytes;
      }
      case Tmkdir: {
        const dfid = r.u32(), name = r.str();
        r.u32(); r.u32(); // mode, gid
        const path = this.resolve(this.fids.get(dfid)!, name);
        this.vol.mkdirSync(path);
        const q = this.qidFor(path);
        w.qid(q.type, q.version, q.path);
        return w.bytes;
      }
      case Tread: {
        const fid = r.u32(), offset = Number(r.u64()), count = r.u32();
        const data = this.vol.readFileSync(this.fids.get(fid)!);
        const slice = data.subarray(offset, offset + count);
        w.u32(slice.length);
        w.raw(slice);
        return w.bytes;
      }
      case Twrite: {
        const fid = r.u32(), offset = Number(r.u64()), count = r.u32();
        const data = r.bytes(count);
        const path = this.fids.get(fid)!;
        const cur = this.vol.existsSync(path) ? this.vol.readFileSync(path) : new Uint8Array(0);
        const end = Math.max(cur.length, offset + count);
        const next = new Uint8Array(end);
        next.set(cur, 0);
        next.set(data, offset);
        this.vol.writeFileSync(path, next);
        w.u32(count);
        return w.bytes;
      }
      case Treaddir: {
        const fid = r.u32(), offset = Number(r.u64()), count = r.u32();
        const dir = this.fids.get(fid)!;
        const names = [".", "..", ...this.vol.readdirSync(dir)];
        let i = offset; // resume index
        const start = w.bytes.length;
        const out = new Writer();
        for (; i < names.length; i++) {
          const name = names[i];
          const full = name === "." ? dir : name === ".." ? this.resolve(dir, "..") : this.resolve(dir, name);
          let q, dt;
          try {
            q = this.qidFor(full);
            dt = q.type === QTDIR ? DT_DIR : q.type === QTSYMLINK ? DT_LNK : DT_REG;
          } catch { continue; }
          const entry = new Writer();
          entry.qid(q.type, q.version, q.path);
          entry.u64(BigInt(i + 1)); // offset of the NEXT entry
          entry.u8(dt);
          entry.str(name);
          if (out.bytes.length + entry.bytes.length > count) break;
          out.raw(entry.bytes);
        }
        void start;
        w.u32(out.bytes.length);
        w.raw(out.bytes);
        return w.bytes;
      }
      case Tgetattr: {
        const fid = r.u32();
        r.u64(); // request_mask
        const path = this.fids.get(fid)!;
        const st = this.vol.lstatSync(path);
        const modeBits = st.isDirectory() ? S_IFDIR : st.isSymbolicLink() ? S_IFLNK : S_IFREG;
        const mode = modeBits | (st.mode & 0o7777 || (st.isDirectory() ? 0o755 : 0o644));
        const q = this.qidFor(path);
        w.u64(0x000007ffn); // valid: all basic fields
        w.qid(q.type, q.version, q.path);
        w.u32(mode);
        w.u32(0); w.u32(0); // uid, gid
        w.u64(1n); // nlink
        w.u64(0n); // rdev
        w.u64(BigInt(st.size)); // size
        w.u64(512n); // blksize
        w.u64(BigInt(Math.ceil(st.size / 512))); // blocks
        const sec = BigInt(Math.floor(st.mtimeMs / 1000));
        for (let k = 0; k < 3; k++) { w.u64(sec); w.u64(0n); } // atime, mtime, ctime
        w.u64(0n); w.u64(0n); // btime
        w.u64(0n); w.u64(0n); // gen, data_version
        return w.bytes;
      }
      case Tsetattr: {
        // honour truncate (size); ignore mode/uid/gid/times (best-effort)
        const fid = r.u32();
        const valid = r.u32();
        r.u32(); r.u32(); r.u32(); // mode, uid, gid
        const size = r.u64();
        if (valid & 0x08) { // ATTR_SIZE
          const path = this.fids.get(fid)!;
          const cur = this.vol.existsSync(path) ? this.vol.readFileSync(path) : new Uint8Array(0);
          this.vol.writeFileSync(path, cur.subarray(0, Number(size)));
        }
        return w.bytes;
      }
      case Tremove: {
        const fid = r.u32();
        const path = this.fids.get(fid)!;
        const st = this.vol.lstatSync(path);
        if (st.isDirectory()) this.vol.rmdirSync(path);
        else this.vol.unlinkSync(path);
        this.fids.delete(fid);
        return w.bytes;
      }
      case Tclunk: {
        this.fids.delete(r.u32());
        return w.bytes;
      }
      case Tstatfs: {
        r.u32();
        w.u32(0x01021997); // type (V9FS_MAGIC)
        w.u32(512); // bsize
        w.u64(1n << 20n); w.u64(1n << 19n); w.u64(1n << 19n); // blocks/bfree/bavail
        w.u64(1n << 16n); w.u64(1n << 15n); // files/ffree
        w.u64(0n); // fsid
        w.u32(255); // namelen
        return w.bytes;
      }
      default:
        throw Object.assign(new Error("9P: unsupported message " + type), { code: "ENOSYS" });
    }
  }
}

function frame(type: number, tag: number, body: Uint8Array): Uint8Array {
  const size = 7 + body.length;
  const out = new Uint8Array(size);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, size, true);
  out[4] = type;
  dv.setUint16(5, tag, true);
  out.set(body, 7);
  return out;
}
