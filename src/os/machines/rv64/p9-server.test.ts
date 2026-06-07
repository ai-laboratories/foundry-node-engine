/**
 * P9Server — deterministic 9P2000.L protocol tests against a MemoryVolume (no kernel).
 * Drives the server with hand-built T-messages and checks the R-messages.
 */
import { describe, it, expect } from "vitest";
import { MemoryVolume } from "@/memory-volume";
import { P9Server } from "@/os/machines/rv64/p9-server";

class W {
  p: number[] = [];
  u8(v: number) { this.p.push(v & 0xff); }
  u16(v: number) { this.u8(v); this.u8(v >> 8); }
  u32(v: number) { this.u16(v); this.u16(v >> 16); }
  u64(v: bigint) { this.u32(Number(v & 0xffffffffn)); this.u32(Number((v >> 32n) & 0xffffffffn)); }
  str(s: string) { const b = new TextEncoder().encode(s); this.u16(b.length); for (const x of b) this.p.push(x); }
  raw(b: Uint8Array) { for (const x of b) this.p.push(x); }
  bytes() { return Uint8Array.from(this.p); }
}
function msg(type: number, tag: number, build: (w: W) => void): Uint8Array {
  const w = new W();
  build(w);
  const body = w.bytes();
  const out = new Uint8Array(7 + body.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, out.length, true);
  out[4] = type;
  dv.setUint16(5, tag, true);
  out.set(body, 7);
  return out;
}
class R {
  pos = 7;
  private dv: DataView;
  constructor(public buf: Uint8Array) { this.dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength); }
  type() { return this.buf[4]; }
  u8() { return this.dv.getUint8(this.pos++); }
  u16() { const v = this.dv.getUint16(this.pos, true); this.pos += 2; return v; }
  u32() { const v = this.dv.getUint32(this.pos, true); this.pos += 4; return v; }
  u64() { const v = this.dv.getBigUint64(this.pos, true); this.pos += 8; return v; }
  str() { const n = this.u16(); const s = new TextDecoder().decode(this.buf.subarray(this.pos, this.pos + n)); this.pos += n; return s; }
  qid() { const t = this.u8(); this.u32(); this.u64(); return t; }
  take(n: number) { const b = this.buf.subarray(this.pos, this.pos + n); this.pos += n; return b; }
}
const attach = (w: W) => { w.u32(0); w.u32(0xffffffff); w.str(""); w.str(""); w.u32(0); };

function server() {
  const vol = new MemoryVolume();
  vol.writeFileSync("/hello.txt", "hi there");
  vol.mkdirSync("/dir");
  return { vol, p9: new P9Server(vol) };
}

describe("P9Server (9P2000.L)", () => {
  it("Tversion negotiates 9P2000.L and caps msize", () => {
    const r = new R(server().p9.handle(msg(100, 0, (w) => { w.u32(8192); w.str("9P2000.L"); })));
    expect(r.type()).toBe(101);
    expect(r.u32()).toBe(4096);
    expect(r.str()).toBe("9P2000.L");
  });

  it("attach → walk → open → read a host file", () => {
    const { p9 } = server();
    p9.handle(msg(100, 0, (w) => { w.u32(8192); w.str("9P2000.L"); }));
    expect(new R(p9.handle(msg(104, 0, attach))).qid()).toBe(0x80); // Rattach: root is a dir
    let r = new R(p9.handle(msg(110, 0, (w) => { w.u32(0); w.u32(1); w.u16(1); w.str("hello.txt"); })));
    expect(r.type()).toBe(111);
    expect(r.u16()).toBe(1); // walked 1 component
    r = new R(p9.handle(msg(12, 0, (w) => { w.u32(1); w.u32(0); }))); // Tlopen
    expect(r.type()).toBe(13);
    r = new R(p9.handle(msg(116, 0, (w) => { w.u32(1); w.u64(0n); w.u32(100); }))); // Tread
    expect(r.type()).toBe(117);
    const n = r.u32();
    expect(new TextDecoder().decode(r.take(n))).toBe("hi there");
  });

  it("create + write puts a new file into the volume (bidirectional)", () => {
    const { vol, p9 } = server();
    p9.handle(msg(100, 0, (w) => { w.u32(8192); w.str("9P2000.L"); }));
    p9.handle(msg(104, 0, attach));
    p9.handle(msg(110, 0, (w) => { w.u32(0); w.u32(1); w.u16(0); })); // walk clone root → fid 1
    expect(new R(p9.handle(msg(14, 0, (w) => { w.u32(1); w.str("new.txt"); w.u32(0); w.u32(0o644); w.u32(0); }))).type()).toBe(15);
    const data = new TextEncoder().encode("written via 9p");
    const r = new R(p9.handle(msg(118, 0, (w) => { w.u32(1); w.u64(0n); w.u32(data.length); w.raw(data); })));
    expect(r.type()).toBe(119);
    expect(r.u32()).toBe(data.length);
    expect(vol.readFileSync("/new.txt", "utf8")).toBe("written via 9p");
  });

  it("readdir lists directory entries", () => {
    const { p9 } = server();
    p9.handle(msg(100, 0, (w) => { w.u32(8192); w.str("9P2000.L"); }));
    p9.handle(msg(104, 0, attach));
    p9.handle(msg(12, 0, (w) => { w.u32(0); w.u32(0); })); // open the root dir
    const r = new R(p9.handle(msg(40, 0, (w) => { w.u32(0); w.u64(0n); w.u32(4096); })));
    expect(r.type()).toBe(41);
    const count = r.u32();
    const end = r.pos + count;
    const names: string[] = [];
    while (r.pos < end) { r.qid(); r.u64(); r.u8(); names.push(r.str()); }
    expect(names).toContain("hello.txt");
    expect(names).toContain("dir");
  });

  it("getattr reports the file size + type", () => {
    const { p9 } = server();
    p9.handle(msg(104, 0, attach));
    p9.handle(msg(110, 0, (w) => { w.u32(0); w.u32(1); w.u16(1); w.str("hello.txt"); }));
    const r = new R(p9.handle(msg(24, 0, (w) => { w.u32(1); w.u64(0x7ffn); })));
    expect(r.type()).toBe(25);
    r.u64(); // valid
    expect(r.qid()).toBe(0x00); // a regular file
    const mode = r.u32();
    expect(mode & 0o170000).toBe(0o100000); // S_IFREG
    r.u32(); r.u32(); r.u64(); r.u64(); // uid, gid, nlink, rdev
    expect(Number(r.u64())).toBe(8); // size of "hi there"
  });

  it("walking a missing name returns Rwalk with 0 qids", () => {
    const { p9 } = server();
    p9.handle(msg(104, 0, attach));
    const r = new R(p9.handle(msg(110, 0, (w) => { w.u32(0); w.u32(2); w.u16(1); w.str("nope.txt"); })));
    expect(r.type()).toBe(111);
    expect(r.u16()).toBe(0);
  });
});
