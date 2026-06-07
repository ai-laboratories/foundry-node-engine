/**
 * dtb — build a clean-room minimal flattened device tree (FDT) for the boot.
 * ==========================================================================
 *
 * A stock riscv64 kernel reads a DTB (passed in a1) to discover the machine. We
 * emit a *minimal* one describing only what FoundryOS implements — memory, the
 * hart + its ISA, the CLINT, the PLIC (with the S-mode context the kernel uses),
 * the 16550 UART, and `/chosen` (bootargs + the initramfs range) — so the kernel
 * only probes devices we have. Authored from the public Devicetree (FDT v17) spec;
 * the node compatibles/IRQ mappings mirror the standard QEMU `virt` machine.
 */

const FDT_MAGIC = 0xd00dfeed;
const FDT_BEGIN_NODE = 0x1;
const FDT_END_NODE = 0x2;
const FDT_PROP = 0x3;
const FDT_END = 0x9;

const enc = new TextEncoder();

class Writer {
  private buf: number[] = [];
  u32(v: number): void {
    this.buf.push((v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff); // big-endian
  }
  bytes(b: Uint8Array): void {
    for (const x of b) this.buf.push(x);
  }
  align(): void {
    while (this.buf.length % 4 !== 0) this.buf.push(0);
  }
  get length(): number {
    return this.buf.length;
  }
  toBytes(): Uint8Array {
    return Uint8Array.from(this.buf);
  }
}

/** Interned strings block (property names). */
class Strings {
  private parts: string[] = [];
  private offsets = new Map<string, number>();
  private len = 0;
  intern(s: string): number {
    const have = this.offsets.get(s);
    if (have !== undefined) return have;
    const off = this.len;
    this.offsets.set(s, off);
    this.parts.push(s);
    this.len += s.length + 1;
    return off;
  }
  toBytes(): Uint8Array {
    const w = new Writer();
    for (const s of this.parts) {
      w.bytes(enc.encode(s));
      w.bytes(Uint8Array.of(0));
    }
    return w.toBytes();
  }
}

export interface DtbOptions {
  memBase: bigint;
  memSize: bigint;
  bootargs: string;
  initrdStart: bigint;
  initrdEnd: bigint;
  timebaseFreq?: number;
  plicNdev?: number;
  /** Number of harts/CPUs (SMP). Default 1. Emits cpu@0..N-1 + per-hart CLINT/PLIC contexts. */
  nCpus?: number;
  /** Include the virtio-blk node (a persistent disk at 0x10002000, IRQ 2). */
  hasBlock?: boolean;
  /** Include the virtio-9p node (a host filesystem share at 0x10003000, IRQ 3). */
  hasP9?: boolean;
}

// Property value encoders (all big-endian).
function u32be(v: number): Uint8Array {
  return Uint8Array.of((v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff);
}
function cells(values: number[]): Uint8Array {
  const out = new Uint8Array(values.length * 4);
  values.forEach((v, i) => out.set(u32be(v >>> 0), i * 4));
  return out;
}
function reg64(addr: bigint, size: bigint): Uint8Array {
  return cells([Number(addr >> 32n), Number(addr & 0xffffffffn), Number(size >> 32n), Number(size & 0xffffffffn)]);
}
function str(s: string): Uint8Array {
  return enc.encode(s + "\0");
}
function strlist(items: string[]): Uint8Array {
  return enc.encode(items.join("\0") + "\0");
}

/** Build the DTB. Returns the flattened blob. */
export function buildDtb(opts: DtbOptions): Uint8Array {
  const tb = opts.timebaseFreq ?? 10000000;
  const ndev = opts.plicNdev ?? 0x5f;
  const strings = new Strings();
  const s = new Writer();

  // helpers operating on the struct writer
  const begin = (name: string): void => {
    s.u32(FDT_BEGIN_NODE);
    s.bytes(enc.encode(name));
    s.bytes(Uint8Array.of(0));
    s.align();
  };
  const end = (): void => s.u32(FDT_END_NODE);
  const prop = (name: string, data: Uint8Array): void => {
    s.u32(FDT_PROP);
    s.u32(data.length);
    s.u32(strings.intern(name));
    s.bytes(data);
    s.align();
  };

  begin(""); // root
  prop("#address-cells", cells([2]));
  prop("#size-cells", cells([2]));
  prop("compatible", str("riscv-virtio"));
  prop("model", str("riscv-virtio,foundryos"));

  begin("chosen");
  prop("bootargs", str(opts.bootargs));
  prop("stdout-path", str("/soc/serial@10000000"));
  prop("linux,initrd-start", reg64(opts.initrdStart, 0n).subarray(0, 8)); // 2 cells (<#address-cells>=2)
  prop("linux,initrd-end", reg64(opts.initrdEnd, 0n).subarray(0, 8));
  end();

  begin("memory@80000000");
  prop("device_type", str("memory"));
  prop("reg", reg64(opts.memBase, opts.memSize));
  end();

  // SMP: cpu@0..N-1, each with its own cpu-intc. Phandles: cpu = 200+h, cpu-intc = 100+h.
  const nCpus = Math.max(1, opts.nCpus ?? 1);
  const intc = (h: number): number => 100 + h; // referenced by CLINT/PLIC interrupts-extended
  begin("cpus");
  prop("#address-cells", cells([1]));
  prop("#size-cells", cells([0]));
  prop("timebase-frequency", cells([tb]));
  for (let h = 0; h < nCpus; h++) {
    begin(`cpu@${h}`);
    prop("phandle", cells([200 + h]));
    prop("device_type", str("cpu"));
    prop("reg", cells([h])); // hartid
    prop("status", str("okay")); // all online-able; the kernel brings up secondaries via SBI HSM
    prop("compatible", str("riscv"));
    prop("riscv,isa", str("rv64imafdc"));
    prop("mmu-type", str("riscv,sv39"));
    begin("interrupt-controller");
    prop("#interrupt-cells", cells([1]));
    prop("interrupt-controller", new Uint8Array(0));
    prop("compatible", str("riscv,cpu-intc"));
    prop("phandle", cells([intc(h)]));
    end();
    end();
  }
  end();

  begin("soc");
  prop("#address-cells", cells([2]));
  prop("#size-cells", cells([2]));
  prop("compatible", str("simple-bus"));
  prop("ranges", new Uint8Array(0));

  begin("clint@2000000");
  prop("compatible", strlist(["sifive,clint0", "riscv,clint0"]));
  prop("reg", reg64(0x2000000n, 0x10000n));
  // per hart: <&cpuN_intc msip=3 &cpuN_intc mtip=7>
  const clintIe: number[] = [];
  for (let h = 0; h < nCpus; h++) clintIe.push(intc(h), 3, intc(h), 7);
  prop("interrupts-extended", cells(clintIe));
  end();

  begin("plic@c000000");
  prop("phandle", cells([3]));
  prop("riscv,ndev", cells([ndev]));
  prop("reg", reg64(0xc000000n, 0x600000n));
  prop("interrupt-controller", new Uint8Array(0));
  prop("compatible", strlist(["sifive,plic-1.0.0", "riscv,plic0"]));
  prop("#address-cells", cells([0]));
  prop("#interrupt-cells", cells([1]));
  // per hart, in PLIC-context order: <&cpuN_intc M-ext=11 &cpuN_intc S-ext=9>
  const plicIe: number[] = [];
  for (let h = 0; h < nCpus; h++) plicIe.push(intc(h), 11, intc(h), 9);
  prop("interrupts-extended", cells(plicIe));
  end();

  begin("serial@10000000");
  prop("compatible", str("ns16550a"));
  prop("reg", reg64(0x10000000n, 0x100n));
  prop("interrupt-parent", cells([3]));
  prop("interrupts", cells([10]));
  prop("clock-frequency", cells([0x384000]));
  end();

  begin("virtio_mmio@10001000");
  prop("compatible", str("virtio,mmio"));
  prop("reg", reg64(0x10001000n, 0x1000n));
  prop("interrupt-parent", cells([3]));
  prop("interrupts", cells([1]));
  end();

  if (opts.hasBlock) {
    begin("virtio_mmio@10002000");
    prop("compatible", str("virtio,mmio"));
    prop("reg", reg64(0x10002000n, 0x1000n));
    prop("interrupt-parent", cells([3]));
    prop("interrupts", cells([2]));
    end();
  }

  if (opts.hasP9) {
    begin("virtio_mmio@10003000");
    prop("compatible", str("virtio,mmio"));
    prop("reg", reg64(0x10003000n, 0x1000n));
    prop("interrupt-parent", cells([3]));
    prop("interrupts", cells([3]));
    end();
  }

  end(); // soc
  end(); // root
  s.u32(FDT_END);

  // Assemble: header + (8-byte aligned) reservation block + struct + strings.
  const structBytes = s.toBytes();
  const stringsBytes = strings.toBytes();
  const HEADER = 40;
  const rsvmapOff = HEADER;
  const rsvmap = new Uint8Array(16); // single terminating <0,0> entry
  const structOff = rsvmapOff + rsvmap.length;
  const stringsOff = structOff + structBytes.length;
  const total = stringsOff + stringsBytes.length;

  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, FDT_MAGIC);
  dv.setUint32(4, total);
  dv.setUint32(8, structOff);
  dv.setUint32(12, stringsOff);
  dv.setUint32(16, rsvmapOff);
  dv.setUint32(20, 17); // version
  dv.setUint32(24, 16); // last_comp_version
  dv.setUint32(28, 0); // boot_cpuid_phys
  dv.setUint32(32, stringsBytes.length);
  dv.setUint32(36, structBytes.length);
  out.set(rsvmap, rsvmapOff);
  out.set(structBytes, structOff);
  out.set(stringsBytes, stringsOff);
  return out;
}
