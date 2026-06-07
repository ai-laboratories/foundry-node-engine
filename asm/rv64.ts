// rv64.ts — FoundryOS clean-room RV64GC machine in AssemblyScript → WASM.
// =======================================================================
// A native-i64 port of the (proven) TypeScript engine: CPU (RV64IMAFDC) + M/S/U
// modes + Sv39 MMU + FPU + CSRs + traps/delegation + a minimal SBI + the timer +
// the UART/PLIC/test devices. Guest RAM is WASM linear memory; only console output
// crosses to JS (an import). AssemblyScript has no exceptions, so the TS `CpuTrap`
// throw/catch becomes a `trapped` flag checked after each faulting op.
//
// Authored from the public RISC-V ISA/privileged/virtio/PLIC specs (clean-room).

// ---- imports (JS) ----
// @ts-ignore: external decorator
@external("env", "consoleOut")
declare function consoleOut(byte: i32): void;
// @ts-ignore: external decorator
@external("env", "netOut")
declare function netOut(ptr: i32, len: i32): void; // a guest TX Ethernet frame → the JS NAT
// @ts-ignore: external decorator
@external("env", "blkRead")
declare function blkRead(memOff: i32, sector: i32, count: i32): void; // disk → linear memory
// @ts-ignore: external decorator
@external("env", "blkWrite")
declare function blkWrite(memOff: i32, sector: i32, count: i32): void; // linear memory → disk
// @ts-ignore: external decorator
@external("env", "p9Request")
declare function p9Request(reqLen: i32): i32; // 9P T-message (P9_REQ_BUF) → R-message (P9_RESP_BUF), returns its length

// ---- memory layout ----
const RAM_BASE: usize = 0x100000;          // guest DRAM begins here in linear memory
const DRAM_BASE: u64 = 0x80000000;
let RAM_BYTES: usize = 0;
let DRAM_END: u64 = 0;

@inline function ramOff(pa: u64): usize { return RAM_BASE + <usize>(pa - DRAM_BASE); }
@inline function inDram(pa: u64): bool { return pa >= DRAM_BASE && pa < DRAM_END; }

// ---- architectural state ----
// M5c.1: the integer/FP registers + the Sv39 TLB live in a PER-HART region of the shared
// memory (they'd be heap StaticArrays = same address across instances → harts would share
// them). Keyed by a per-instance `hartId`; the region sits below RAM_BASE, after the device
// control block. Up to ~4 harts fit before RAM_BASE (0x100000). CSRs/pc/priv are scalar
// `let` globals → per-instance for free. See docs/os-engine-M5.md §2.1.
const PERHART_BASE: usize = 0xb0000;
const PERHART_STRIDE: usize = 0x11000; // X(0x100)+F(0x100)+tlbKey(0x8000)+tlbVal(0x8000)
let hartId: i32 = 0;
let xBase: usize = 0, fBase: usize = 0, tlbKeyBase: usize = 0, tlbValBase: usize = 0;
function setHartBases(hid: i32): void {
  hartId = hid;
  let b = PERHART_BASE + <usize>hid * PERHART_STRIDE;
  xBase = b; fBase = b + 0x100; tlbKeyBase = b + 0x200; tlbValBase = b + 0x8200;
}
// M5c.2: SBI HSM (Hart State Management) — a SHARED per-hart block so hart 0 can start a
// secondary hart. A secondary hart's worker parks (Atomics.wait on its status word) until
// hart 0 sets START_PENDING + atomic.notify here. SBI status values: STARTED=0, STOPPED=1,
// START_PENDING=2. Block @HSM_BASE: status u32@+0, startAddr u64@+8, opaque u64@+16.
const HSM_BASE: usize = 0xf8000;
const HSM_STRIDE: usize = 32;
const HSM_STARTED = 0, HSM_STOPPED = 1, HSM_START_PENDING = 2;
@inline function hsmStatus(h: i32): i32 { return <i32>atomic.load<u32>(HSM_BASE + <usize>h * HSM_STRIDE); }
@inline function hsmSetStatus(h: i32, v: i32): void {
  atomic.store<u32>(HSM_BASE + <usize>h * HSM_STRIDE, <u32>v);
  atomic.notify(HSM_BASE + <usize>h * HSM_STRIDE, 1); // wake the parked worker (no-op if none)
}
// M5c.3: shared CLINT clock + IPIs. `mtime` stays a per-hart GLOBAL (touched every
// instruction) but run() syncs it with MTIME_ADDR at each chunk boundary, so all harts
// agree on the clock. IPIs: a shared per-hart pending word; the sender sets the target's,
// each hart consumes ITS OWN at chunk start → a local `softSsip` (the per-instruction
// mip.SSIP source). One-chunk latency, which the §2.3 wall-clock model tightens in M5d.
const MTIME_ADDR: usize = 0xf8100; // shared u64 (per-chunk synced)
const IPI_BASE: usize = 0xf8200;   // per-hart u32 pending word
@inline function sendIpi(h: i32): void { atomic.store<u32>(IPI_BASE + <usize>h * 4, 1); atomic.notify(IPI_BASE + <usize>h * 4, 1); }
// M5d: a coarse spinlock serialising ALL device (MMIO) access across harts. DRAM stays
// lock-free (the guest synchronises it with the A-extension atomics); only the shared device
// control block needs mutual exclusion. Critical sections are brief, so a plain spin is fine.
const MMIO_LOCK: usize = 0xf8300;
@inline function mmioLock(): void { while (atomic.cmpxchg<u32>(MMIO_LOCK, 0, 1) != 0) {} }
@inline function mmioUnlock(): void { atomic.store<u32>(MMIO_LOCK, 0); }
// M5d: publish the shared clock as an atomic MAX so it stays MONOTONIC under true
// parallelism — a hart that loaded a stale `mtime` must not drag the shared value backwards
// (which would break guest timer deadlines). Single-hart: identical to a plain store.
function mtimePublish(v: u64): void {
  let cur = atomic.load<u64>(MTIME_ADDR);
  while (v > cur) { let old = atomic.cmpxchg<u64>(MTIME_ADDR, cur, v); if (old == cur) break; cur = old; }
}
// M5d: the COHERENT clock all harts must agree on (rdtime / CLINT mtime). Publishes this
// hart's local mtime then returns the shared MAX — so CPUs never see a clock that differs
// or goes backwards across harts (Linux sched_clock/timekeeping require one global clock).
@inline function mtimeNow(): u64 { mtimePublish(mtime); return atomic.load<u64>(MTIME_ADDR); }
let pc: u64 = 0;
let nextPc: u64 = 0;
let priv: i32 = 3;           // M=3, S=1, U=0
let instretLo: u64 = 0;

// CSRs
let mstatus: u64 = 0, medeleg: u64 = 0, mideleg: u64 = 0, mie: u64 = 0;
let mtvec: u64 = 0, mscratch: u64 = 0, mepc: u64 = 0, mcause: u64 = 0, mtval: u64 = 0, mcounteren: u64 = 0;
let stvec: u64 = 0, sscratch: u64 = 0, sepc: u64 = 0, scause: u64 = 0, stval: u64 = 0, satp: u64 = 0, scounteren: u64 = 0;
let fflags: u64 = 0, frm: u64 = 0;

let reservation: u64 = 0, reservationVal: u64 = 0; let reservationValid: bool = false; // per-hart LR/SC

// timer / soft interrupts
let mtime: u64 = 0, sbiTimecmp: u64 = 0xffffffffffffffff;
let timerArmed: bool = false, softStip: bool = false, softSsip: bool = false;

let halted: bool = false; let haltCode: i32 = 0;
let wfiIdle: bool = false; // M5d: WFI executed → run() yields (code 2) so the worker can park instead of spinning
// M5d: SMP costs (atomic coherent clock, MMIO lock, real FENCE) only matter once a 2nd hart
// runs. Until then (single-hart, and every VM before SMP bring-up) skip them — byte-identical
// + as fast as before. Set true when a hart is started (hart_start / wakeHart).
let smpActive: bool = false;

// trap signalling (exception-free)
let trapped: bool = false; let trapCause: i32 = 0; let trapTval: u64 = 0;

// ---- bit constants ----
const MASK32: u64 = 0xffffffff;
const MSTATUS_SIE: u64 = 1 << 1, MSTATUS_MIE: u64 = 1 << 3, MSTATUS_SPIE: u64 = 1 << 5, MSTATUS_MPIE: u64 = 1 << 7;
const MSTATUS_SPP: u64 = 1 << 8, MSTATUS_MPP: u64 = 3 << 11, MSTATUS_FS: u64 = 3 << 13, MSTATUS_MPRV: u64 = 1 << 17;
const MSTATUS_SUM: u64 = 1 << 18, MSTATUS_MXR: u64 = 1 << 19;
const SSTATUS_MASK: u64 = MSTATUS_SIE | MSTATUS_SPIE | MSTATUS_SPP | MSTATUS_FS | MSTATUS_SUM | MSTATUS_MXR;
const MIE_SSIE: u64 = 1 << 1, MIE_MSIE: u64 = 1 << 3, MIE_STIE: u64 = 1 << 5, MIE_MTIE: u64 = 1 << 7, MIE_SEIE: u64 = 1 << 9, MIE_MEIE: u64 = 1 << 11;
const MIP_SSIP: u64 = 1 << 1, MIP_MSIP: u64 = 1 << 3, MIP_STIP: u64 = 1 << 5, MIP_MTIP: u64 = 1 << 7, MIP_SEIP: u64 = 1 << 9, MIP_MEIP: u64 = 1 << 11;
const CAUSE_INT: u64 = <u64>1 << 63;

// causes
const C_INSN_MISALIGNED = 0, C_INSN_ACCESS = 1, C_ILLEGAL = 2, C_BREAK = 3, C_LOAD_MISALIGNED = 4, C_LOAD_ACCESS = 5;
const C_STORE_MISALIGNED = 6, C_STORE_ACCESS = 7, C_ECALL_U = 8, C_ECALL_S = 9, C_ECALL_M = 11, C_INSN_PF = 12, C_LOAD_PF = 13, C_STORE_PF = 15;
const I_S_SOFT = 1, I_M_SOFT = 3, I_S_TIMER = 5, I_M_TIMER = 7, I_S_EXT = 9, I_M_EXT = 11;

const ACC_R = 0, ACC_W = 1, ACC_X = 2;

// ---- register helpers ----
@inline function getX(i: i32): u64 { return i == 0 ? 0 : load<u64>(xBase + (<usize>i << 3)); }
@inline function setX(i: i32, v: u64): void { if (i != 0) store<u64>(xBase + (<usize>i << 3), v); }
@inline function getF(i: i32): u64 { return load<u64>(fBase + (<usize>i << 3)); }
@inline function setF(i: i32, v: u64): void { store<u64>(fBase + (<usize>i << 3), v); }
@inline function sext(val: u64, bits: u32): u64 { let m: u64 = <u64>1 << (bits - 1); return ((val & ((<u64>1 << bits) - 1)) ^ m) - m; }
@inline function trap(cause: i32, tval: u64): void { trapped = true; trapCause = cause; trapTval = tval; }
@inline function markFp(): void { mstatus |= MSTATUS_FS; }

// ===================================================================
// MMU (Sv39) + a direct-mapped TLB
// ===================================================================
const TLB_BITS = 12; const TLB_SIZE = 1 << TLB_BITS; const TLB_MASK = TLB_SIZE - 1;
// per-hart TLB in the shared region (tlbKeyBase/tlbValBase set by setHartBases)
@inline function tlbKeyAt(i: i32): u64 { return load<u64>(tlbKeyBase + (<usize>i << 3)); }
@inline function setTlbKey(i: i32, v: u64): void { store<u64>(tlbKeyBase + (<usize>i << 3), v); }
@inline function tlbValAt(i: i32): u64 { return load<u64>(tlbValBase + (<usize>i << 3)); }
@inline function setTlbVal(i: i32, v: u64): void { store<u64>(tlbValBase + (<usize>i << 3), v); }
const TLB_EMPTY: u64 = 0xffffffffffffffff;
function flushTlb(): void { for (let i = 0; i < TLB_SIZE; i++) setTlbKey(i, TLB_EMPTY); }
// M5d.2: flush ANOTHER hart's TLB region (for cross-hart SBI RFENCE / sfence.vma shootdown).
// The target re-walks the page table (sees the up-to-date entries) on the resulting misses.
function flushHartTlb(h: i32): void {
  let base = PERHART_BASE + <usize>h * PERHART_STRIDE + 0x200; // hart h's tlbKey region
  for (let i = 0; i < TLB_SIZE; i++) store<u64>(base + (<usize>i << 3), TLB_EMPTY);
}

@inline function effPriv(forData: bool): i32 {
  if (forData && (mstatus & MSTATUS_MPRV) != 0) return <i32>((mstatus & MSTATUS_MPP) >> 11);
  return priv;
}
function pfCause(acc: i32): i32 { return acc == ACC_X ? C_INSN_PF : acc == ACC_W ? C_STORE_PF : C_LOAD_PF; }

// physical read/write of a PTE (always DRAM in practice)
@inline function pteLoad(pa: u64): u64 { return inDram(pa) ? load<u64>(ramOff(pa)) : 0; }
@inline function pteStore(pa: u64, v: u64): void { if (inDram(pa)) store<u64>(ramOff(pa), v); }

function walkSv39(vaddr: u64, acc: i32, ep: i32): u64 {
  let top = vaddr >> 39;
  if (top != 0 && top != ((<u64>1 << 25) - 1)) { trap(pfCause(acc), vaddr); return 0; }
  let sum = (mstatus & MSTATUS_SUM) != 0;
  let mxr = (mstatus & MSTATUS_MXR) != 0;
  let a = (satp & ((<u64>1 << 44) - 1)) << 12;
  for (let level = 2; level >= 0; level--) {
    let vpn = (vaddr >> (12 + level * 9)) & 0x1ff;
    let pteAddr = a + vpn * 8;
    let pte = pteLoad(pteAddr);
    if ((pte & 1) == 0 || ((pte & 2) == 0 && (pte & 4) != 0)) { trap(pfCause(acc), vaddr); return 0; }
    let isLeaf = (pte & (2 | 8)) != 0; // R|X
    if (!isLeaf) { a = ((pte >> 10) & ((<u64>1 << 44) - 1)) << 12; continue; }
    let r = (pte & 2) != 0, w = (pte & 4) != 0, x = (pte & 8) != 0, u = (pte & 16) != 0;
    if (acc == ACC_R && !(r || (mxr && x))) { trap(pfCause(acc), vaddr); return 0; }
    if (acc == ACC_W && !w) { trap(pfCause(acc), vaddr); return 0; }
    if (acc == ACC_X && !x) { trap(pfCause(acc), vaddr); return 0; }
    if (ep == 0 && !u) { trap(pfCause(acc), vaddr); return 0; }
    if (ep == 1 && u && (acc == ACC_X || !sum)) { trap(pfCause(acc), vaddr); return 0; }
    let ppn = (pte >> 10) & ((<u64>1 << 44) - 1);
    for (let l = 0; l < level; l++) if (((ppn >> (l * 9)) & 0x1ff) != 0) { trap(pfCause(acc), vaddr); return 0; }
    let newPte = pte | 64; if (acc == ACC_W) newPte |= 128;
    if (newPte != pte) pteStore(pteAddr, newPte);
    // compose PA
    let phys = (vaddr & 0xfff) | (((ppn >> (level * 9)) << (level * 9 + 12)) & ~<u64>0xfff & ((<u64>1 << 56) - 1));
    for (let l = 0; l < level; l++) phys |= ((vaddr >> (12 + l * 9)) & 0x1ff) << (12 + l * 9);
    return phys & ((<u64>1 << 56) - 1);
  }
  trap(pfCause(acc), vaddr); return 0;
}

function translate(vaddr: u64, acc: i32): u64 {
  let ep = effPriv(acc != ACC_X);
  if (ep == 3) return vaddr;
  if (((satp >> 60) & 0xf) == 0) return vaddr;
  let sum: u64 = (mstatus & MSTATUS_SUM) != 0 ? 1 : 0;
  let mxr: u64 = (mstatus & MSTATUS_MXR) != 0 ? 1 : 0;
  let key = ((vaddr >> 12) << 6) | (<u64>acc << 4) | (<u64>ep << 2) | (sum << 1) | mxr;
  let idx = <i32>(key & TLB_MASK);
  if (tlbKeyAt(idx) == key) return tlbValAt(idx) | (vaddr & 0xfff);
  let phys = walkSv39(vaddr, acc, ep);
  if (trapped) return 0;
  setTlbKey(idx, key); setTlbVal(idx, phys & ~<u64>0xfff);
  return phys;
}

// ===================================================================
// Bus: DRAM (linear memory) + MMIO devices
// ===================================================================
const UART_BASE: u64 = 0x10000000, UART_END: u64 = 0x10000100;
const PLIC_BASE: u64 = 0x0c000000, PLIC_END: u64 = 0x0c600000;
const CLINT_BASE: u64 = 0x02000000, CLINT_END: u64 = 0x02010000;
const TEST_BASE: u64 = 0x00100000, TEST_END: u64 = 0x00101000;
const VIRTIO_BASE: u64 = 0x10001000, VIRTIO_END: u64 = 0x10002000; // virtio-net (mmio slot 0)
const VIRTIO2_BASE: u64 = 0x10002000, VIRTIO2_END: u64 = 0x10003000; // virtio-blk (mmio slot 1)
const VIRTIO3_BASE: u64 = 0x10003000, VIRTIO3_END: u64 = 0x10004000; // virtio-9p (mmio slot 2)
const NET_TX_BUF: usize = 0x80000; // scratch in linear memory: assembled TX frame (JS reads)
const NET_RX_BUF: usize = 0x82000; // scratch: incoming RX frame (JS writes, then rxFrame())
const P9_REQ_BUF: usize = 0x84000; // scratch: incoming 9P T-message (JS reads)
const P9_RESP_BUF: usize = 0x88000; // scratch: outgoing 9P R-message (JS writes)
const STATE_BUF: usize = 0x90000; // scratch: serialized CPU/device state (M4 snapshot)
// --- M5a.2: shared device/interrupt control block --------------------------
// Persistent device + interrupt-controller state lives at a FIXED address in (shared)
// linear memory — NOT in per-instance AS globals — so every hart sees ONE set of
// devices (SMP). Zero-initialised with the memory (matching the old `= 0` globals);
// single-hart uses plain load/store, M5c adds the MMIO lock. Per-hart CPU state
// (X/F/pc/CSRs, the LR reservation, the per-hart timer/SW-interrupt bits) STAYS in
// globals. The struct is extended device-by-device (M5a.2 chunks: CLINT+UART → PLIC → virtio).
// NOTE: `mtime` (the CLINT clock) stays a per-hart global — it's touched every
// instruction (run-loop increment + timer compare), so a per-instruction memory
// load+store costs ~50% throughput. Its SMP-coherent shared advancement is an M5c
// concern (plan §2.3: "one shared clock advanced by the run loops" + per-hart mtimecmp).
const CTRL: usize = 0xa0000;
@unmanaged class Dev {
  uIer: i32; uLcr: i32; uMcr: i32; uScr: i32; uDll: i32; uDlm: i32; uThrInt: i32; // UART 16550 regs
  rxHead: i32; rxTail: i32; // UART rx ring head/tail
  vnStatus: u32; vnDevFeatSel: u32; vnDrvFeatSel: u32; vnQueueSel: u32; vnInt: u32; // virtio-net regs
  vbStatus: u32; vbDevFeatSel: u32; vbQueueSel: u32; vbInt: u32; vbNum: u32; vbReady: u32; vbLastAvail: u32; // virtio-blk regs
  vp9Status: u32; vp9DevFeatSel: u32; vp9Num: u32; vp9Ready: u32; vp9LastAvail: u32; vp9Int: u32; vp9Present: u32; // virtio-9p regs
  vbDesc: u64; vbDriver: u64; vbDevice: u64; vbCapacity: u64; // blk queue addrs + disk sectors
  vp9Desc: u64; vp9Driver: u64; vp9Device: u64; // 9p queue addrs (u64s last → 8-aligned)
}
const D = changetype<Dev>(CTRL);
const O_RXBUF: usize = CTRL + 0x100; // UART rx ring storage, u8[1024] (clear of the Dev struct ≈168B)
@inline function rxbuf(i: i32): u32 { return load<u8>(O_RXBUF + <usize>i); }
@inline function setRxbuf(i: i32, v: u32): void { store<u8>(O_RXBUF + <usize>i, <u8>v); }
// PLIC arrays (shared; M5c adds per-hart contexts):
const O_PLICPRIO: usize = CTRL + 0x500; // u32[128] source priorities
const O_PLICPEND: usize = CTRL + 0x700; // u32[4] pending bitmap
// M5c.4: PLIC contexts per (hart, priv) — QEMU-virt interleaving ctx = hart*2 + (S?1:0).
// Sized for up to 4 harts = 8 contexts; the per-context arrays moved to CTRL+0x1000+ to fit.
const NCTX = 8; // 4 harts × {M,S}
const O_PLICEN: usize = CTRL + 0x1000; // u32[NCTX*4] enable  [ctx*4+word]
const O_PLICTHR: usize = CTRL + 0x1100; // u32[NCTX] per-context threshold
const O_PLICCLM: usize = CTRL + 0x1200; // u32[NCTX*4] claimed [ctx*4+word]
@inline function plicPrio(i: i32): u32 { return load<u32>(O_PLICPRIO + (<usize>i << 2)); }
@inline function setPlicPrio(i: i32, v: u32): void { store<u32>(O_PLICPRIO + (<usize>i << 2), v); }
@inline function plicPend(i: i32): u32 { return load<u32>(O_PLICPEND + (<usize>i << 2)); }
@inline function setPlicPend(i: i32, v: u32): void { store<u32>(O_PLICPEND + (<usize>i << 2), v); }
@inline function plicEnable(i: i32): u32 { return load<u32>(O_PLICEN + (<usize>i << 2)); }
@inline function setPlicEnable(i: i32, v: u32): void { store<u32>(O_PLICEN + (<usize>i << 2), v); }
@inline function plicThresh(i: i32): u32 { return load<u32>(O_PLICTHR + (<usize>i << 2)); }
@inline function setPlicThresh(i: i32, v: u32): void { store<u32>(O_PLICTHR + (<usize>i << 2), v); }
@inline function plicClaimed(i: i32): u32 { return load<u32>(O_PLICCLM + (<usize>i << 2)); }
@inline function setPlicClaimed(i: i32, v: u32): void { store<u32>(O_PLICCLM + (<usize>i << 2), v); }
// virtio-net per-queue arrays [2] + the 6-byte MAC (shared device config):
const O_VNNUM: usize = CTRL + 0x800;    // u32[2]
const O_VNREADY: usize = CTRL + 0x810;  // u32[2]
const O_VNLAST: usize = CTRL + 0x820;   // u32[2] lastAvail
const O_VNDESC: usize = CTRL + 0x830;   // u64[2] desc table addr
const O_VNDRV: usize = CTRL + 0x850;    // u64[2] avail ring addr
const O_VNDEV: usize = CTRL + 0x870;    // u64[2] used ring addr
const O_MAC: usize = CTRL + 0x890;      // u32[6]
@inline function vnNum(q: i32): u32 { return load<u32>(O_VNNUM + (<usize>q << 2)); }
@inline function setVnNum(q: i32, v: u32): void { store<u32>(O_VNNUM + (<usize>q << 2), v); }
@inline function vnReady(q: i32): u32 { return load<u32>(O_VNREADY + (<usize>q << 2)); }
@inline function setVnReady(q: i32, v: u32): void { store<u32>(O_VNREADY + (<usize>q << 2), v); }
@inline function vnLastAvail(q: i32): u32 { return load<u32>(O_VNLAST + (<usize>q << 2)); }
@inline function setVnLastAvail(q: i32, v: u32): void { store<u32>(O_VNLAST + (<usize>q << 2), v); }
@inline function vnDesc(q: i32): u64 { return load<u64>(O_VNDESC + (<usize>q << 3)); }
@inline function setVnDesc(q: i32, v: u64): void { store<u64>(O_VNDESC + (<usize>q << 3), v); }
@inline function vnDriver(q: i32): u64 { return load<u64>(O_VNDRV + (<usize>q << 3)); }
@inline function setVnDriver(q: i32, v: u64): void { store<u64>(O_VNDRV + (<usize>q << 3), v); }
@inline function vnDevice(q: i32): u64 { return load<u64>(O_VNDEV + (<usize>q << 3)); }
@inline function setVnDevice(q: i32, v: u64): void { store<u64>(O_VNDEV + (<usize>q << 3), v); }
@inline function macByte(i: i32): u32 { return load<u32>(O_MAC + (<usize>i << 2)); }
const VIRTIO_NET_IRQ = 1;
const VIRTIO_BLK_IRQ = 2;
const VIRTIO_9P_IRQ = 3;
const VNET_HDR = 12; // struct virtio_net_hdr_v1

@inline function ramLoad(pa: u64, size: i32): u64 {
  let o = ramOff(pa);
  if (size == 1) return <u64>load<u8>(o);
  if (size == 2) return <u64>load<u16>(o);
  if (size == 4) return <u64>load<u32>(o);
  return load<u64>(o);
}
@inline function ramStore(pa: u64, size: i32, v: u64): void {
  let o = ramOff(pa);
  if (size == 1) store<u8>(o, <u8>v);
  else if (size == 2) store<u16>(o, <u16>v);
  else if (size == 4) store<u32>(o, <u32>v);
  else store<u64>(o, v);
}

function busLoad(pa: u64, size: i32, accFault: i32): u64 {
  if (inDram(pa)) {
    if (ramOff(pa) + size > RAM_BASE + RAM_BYTES) { trap(accFault, pa); return 0; }
    return ramLoad(pa, size);
  }
  if (smpActive) mmioLock(); // M5d: serialise device access across harts (only when ≥2 run)
  let r: u64 = 0; let ok = true;
  if (pa >= UART_BASE && pa < UART_END) r = uartRead(pa - UART_BASE);
  else if (pa >= PLIC_BASE && pa < PLIC_END) r = plicRead(pa - PLIC_BASE);
  else if (pa >= CLINT_BASE && pa < CLINT_END) r = clintRead(pa - CLINT_BASE, size);
  else if (pa >= TEST_BASE && pa < TEST_END) r = 0;
  else if (pa >= VIRTIO_BASE && pa < VIRTIO_END) r = vnRead(pa - VIRTIO_BASE, size);
  else if (pa >= VIRTIO2_BASE && pa < VIRTIO2_END) r = vbRead(pa - VIRTIO2_BASE, size);
  else if (pa >= VIRTIO3_BASE && pa < VIRTIO3_END) r = vp9Read(pa - VIRTIO3_BASE, size);
  else ok = false;
  if (smpActive) mmioUnlock();
  if (!ok) { trap(accFault, pa); return 0; }
  return r;
}
function busStore(pa: u64, size: i32, v: u64): void {
  if (inDram(pa)) {
    if (ramOff(pa) + size > RAM_BASE + RAM_BYTES) { trap(C_STORE_ACCESS, pa); return; }
    ramStore(pa, size, v); return;
  }
  if (smpActive) mmioLock(); // M5d: serialise device access across harts (only when ≥2 run)
  let ok = true;
  if (pa >= UART_BASE && pa < UART_END) uartWrite(pa - UART_BASE, v);
  else if (pa >= PLIC_BASE && pa < PLIC_END) plicWrite(pa - PLIC_BASE, v);
  else if (pa >= CLINT_BASE && pa < CLINT_END) clintWrite(pa - CLINT_BASE, size, v);
  else if (pa >= TEST_BASE && pa < TEST_END) testWrite(v);
  else if (pa >= VIRTIO_BASE && pa < VIRTIO_END) vnWrite(pa - VIRTIO_BASE, v);
  else if (pa >= VIRTIO2_BASE && pa < VIRTIO2_END) vbWrite(pa - VIRTIO2_BASE, v);
  else if (pa >= VIRTIO3_BASE && pa < VIRTIO3_END) vp9Write(pa - VIRTIO3_BASE, v);
  else ok = false;
  if (smpActive) mmioUnlock();
  if (!ok) trap(C_STORE_ACCESS, pa);
}

// page-aware translated memory access
@inline function fits(vaddr: u64, size: i32): bool { return (vaddr & 0xfff) + size <= 0x1000; }
function memLoad(vaddr: u64, size: i32): u64 {
  let fault = C_LOAD_ACCESS;
  if (fits(vaddr, size)) { let pa = translate(vaddr, ACC_R); if (trapped) return 0; return busLoad(pa, size, fault); }
  let v: u64 = 0;
  for (let i = 0; i < size; i++) { let pa = translate(vaddr + i, ACC_R); if (trapped) return 0; v |= busLoad(pa, 1, fault) << (8 * i); if (trapped) return 0; }
  return v;
}
function memStore(vaddr: u64, size: i32, val: u64): void {
  if (fits(vaddr, size)) { let pa = translate(vaddr, ACC_W); if (trapped) return; busStore(pa, size, val); return; }
  for (let i = 0; i < size; i++) { let pa = translate(vaddr + i, ACC_W); if (trapped) return; busStore(pa, 1, (val >> (8 * i)) & 0xff); if (trapped) return; }
}
function fetch16(vaddr: u64): u32 {
  let pa = translate(vaddr, ACC_X); if (trapped) return 0;
  if (!inDram(pa)) { trap(C_INSN_ACCESS, vaddr); return 0; }
  return <u32>load<u16>(ramOff(pa));
}

// ===================================================================
// UART (NS16550) — in-module; TX → consoleOut import, RX fed by pushRx export
// ===================================================================
@inline function rxEmpty(): bool { return D.rxHead == D.rxTail; }
function rxPush(b: i32): void { let n = (D.rxTail + 1) & 1023; if (n != D.rxHead) { setRxbuf(D.rxTail, <u32>b); D.rxTail = n; } }
function rxPop(): i32 { if (rxEmpty()) return 0; let b = <i32>rxbuf(D.rxHead); D.rxHead = (D.rxHead + 1) & 1023; return b; }
function uartIrq(): bool {
  let rxInt = (D.uIer & 1) != 0 && !rxEmpty();
  let txInt = (D.uIer & 2) != 0 && D.uThrInt != 0;
  return rxInt || txInt;
}
function uartRead(off: u64): u64 {
  let dlab = (D.uLcr & 0x80) != 0;
  if (off == 0) { if (dlab) return D.uDll; return rxEmpty() ? 0 : <u64>rxPop(); }
  if (off == 1) return dlab ? D.uDlm : D.uIer;
  if (off == 2) { let iir = 0x01; if ((D.uIer & 1) != 0 && !rxEmpty()) iir = 0x04; else if (D.uThrInt != 0) { iir = 0x02; D.uThrInt = 0; } return iir | 0xc0; }
  if (off == 3) return D.uLcr;
  if (off == 4) return D.uMcr;
  if (off == 5) return (rxEmpty() ? 0 : 0x01) | 0x20 | 0x40; // DR | THRE | TEMT
  if (off == 7) return D.uScr;
  return 0;
}
function uartWrite(off: u64, val: u64): void {
  let v = <i32>(val & 0xff); let dlab = (D.uLcr & 0x80) != 0;
  if (off == 0) { if (dlab) D.uDll = v; else { consoleOut(v); if ((D.uIer & 2) != 0) D.uThrInt = 1; } }
  else if (off == 1) { if (dlab) D.uDlm = v; else D.uIer = v; }
  else if (off == 3) D.uLcr = v;
  else if (off == 4) D.uMcr = v;
  else if (off == 7) D.uScr = v;
}

// ===================================================================
// PLIC — 2 contexts (M=0, S=1)
// ===================================================================
function plicSetPending(src: i32, on: bool): void { let w = src >> 5, b = src & 31; if (on) setPlicPend(w, plicPend(w) | (1 << b)); else setPlicPend(w, plicPend(w) & ~(1 << b)); }
function plicBest(ctx: i32): i32 {
  if ((plicPend(0) | plicPend(1) | plicPend(2) | plicPend(3)) == 0) return 0; // fast path: nothing pending
  let best = 0; let bestPrio = <i32>plicThresh(ctx);
  for (let src = 1; src < 128; src++) {
    let w = src >> 5, b = src & 31;
    if ((plicPend(w) & (1 << b)) == 0) continue;
    if ((plicEnable(ctx * 4 + w) & (1 << b)) == 0) continue;
    if ((plicClaimed(ctx * 4 + w) & (1 << b)) != 0) continue;
    let p = <i32>plicPrio(src);
    if (p > bestPrio) { bestPrio = p; best = src; }
  }
  return best;
}
function plicPendingCtx(ctx: i32): bool { return plicBest(ctx) != 0; }
function plicRead(off: u64): u64 {
  if (off < 0x1000) return plicPrio(<i32>(off / 4));
  if (off >= 0x1000 && off < 0x2000) return plicPend(<i32>((off - 0x1000) / 4));
  if (off >= 0x2000 && off < 0x200000) {
    let ctx = <i32>((off - 0x2000) / 0x80); let word = <i32>(((off - 0x2000) % 0x80) / 4);
    return ctx < NCTX ? plicEnable(ctx * 4 + word) : 0;
  }
  let ctx = <i32>((off - 0x200000) / 0x1000); let within = (off - 0x200000) % 0x1000;
  if (ctx >= NCTX) return 0;
  if (within == 0) return plicThresh(ctx);
  if (within == 4) { let src = plicBest(ctx); if (src != 0) { plicSetPending(src, false); setPlicClaimed(ctx * 4 + (src >> 5), plicClaimed(ctx * 4 + (src >> 5)) | (1 << (src & 31))); } return src; }
  return 0;
}
function plicWrite(off: u64, val: u64): void {
  let v = <u32>(val & 0xffffffff);
  if (off < 0x1000) { let src = <i32>(off / 4); if (src != 0) setPlicPrio(src, v); return; }
  if (off >= 0x2000 && off < 0x200000) {
    let ctx = <i32>((off - 0x2000) / 0x80); let word = <i32>(((off - 0x2000) % 0x80) / 4);
    if (ctx < NCTX) setPlicEnable(ctx * 4 + word, v); return;
  }
  if (off >= 0x200000) {
    let ctx = <i32>((off - 0x200000) / 0x1000); let within = (off - 0x200000) % 0x1000;
    if (ctx >= NCTX) return;
    if (within == 0) setPlicThresh(ctx, v);
    else if (within == 4) { let idx = ctx * 4 + (<i32>v >> 5); setPlicClaimed(idx, plicClaimed(idx) & ~(1 << (<i32>v & 31))); }
  }
}

// CLINT (minimal — kernel uses SBI; provide mtime for any direct read)
function clintRead(off: u64, size: i32): u64 {
  if (off == 0xbff8) return smpActive ? mtimeNow() : mtime;
  if (off == 0xbffc) return (smpActive ? mtimeNow() : mtime) >> 32;
  return 0;
}
function clintWrite(off: u64, size: i32, v: u64): void { /* mtimecmp via SBI; ignore */ }

function testWrite(val: u64): void { let code = <i32>(val & 0xffff); if (code == 0x5555 || code == 0x7777) { halted = true; haltCode = 0; } else if (code == 0x3333) { halted = true; haltCode = (<i32>(val >> 16)) | 1; } }

// ===================================================================
// virtio-net (virtio-mmio v2) — the guest NIC. TX frames go to the JS NAT
// (`netOut`); RX frames arrive via the `rxFrame` export. Split virtqueues:
// queue 0 = receive, queue 1 = transmit. Authored from the public virtio 1.x spec.
// ===================================================================
// virtio-net persistent state lives in the shared control block (Dev.vn* scalars +
// O_VN* queue arrays + O_MAC). MAC default 52:54:00:12:34:56 is written by init();
// `setNetMac` gives each VM on a shared router a distinct address (L2 keys on it).
export function setNetMac(a: u32, b: u32, c: u32, d: u32, e: u32, f: u32): void {
  store<u32>(O_MAC, a); store<u32>(O_MAC + 4, b); store<u32>(O_MAC + 8, c);
  store<u32>(O_MAC + 12, d); store<u32>(O_MAC + 16, e); store<u32>(O_MAC + 20, f);
}

@inline function g16(pa: u64): u32 { return inDram(pa) ? <u32>load<u16>(ramOff(pa)) : 0; }
@inline function s16(pa: u64, v: u32): void { if (inDram(pa)) store<u16>(ramOff(pa), <u16>v); }
@inline function s32(pa: u64, v: u32): void { if (inDram(pa)) store<u32>(ramOff(pa), v); }

function vnRead(off: u64, size: i32): u64 {
  if (off >= 0x100) { let i = <i32>(off - 0x100); return i < 6 ? macByte(i) : 0; } // config: mac[6]
  switch (<i32>off) {
    case 0x000: return 0x74726976; // MagicValue "virt"
    case 0x004: return 2;          // Version (virtio-mmio v2)
    case 0x008: return 1;          // DeviceID = network
    case 0x00c: return 0x554d4551; // VendorID "QEMU"
    case 0x010: return D.vnDevFeatSel == 0 ? (1 << 5) : 1; // [0]=NET_F_MAC(b5), [1]=VERSION_1(b32)
    case 0x034: return 256;        // QueueNumMax
    case 0x044: return vnReady(<i32>D.vnQueueSel);
    case 0x060: return D.vnInt;       // InterruptStatus
    case 0x070: return D.vnStatus;
    default: return 0;
  }
}
function vnWrite(off: u64, v: u64): void {
  let val = <u32>(v & 0xffffffff); let q = <i32>D.vnQueueSel;
  switch (<i32>off) {
    case 0x014: D.vnDevFeatSel = val; return;
    case 0x020: return; // DriverFeatures (accepted as-is)
    case 0x024: D.vnDrvFeatSel = val; return;
    case 0x030: D.vnQueueSel = val & 1; return;
    case 0x038: setVnNum(q, val); return;
    case 0x044: setVnReady(q, val); return;
    case 0x050: if (val == 1) vnProcessTx(); return; // QueueNotify(TX)
    case 0x064: D.vnInt &= ~val; return;               // InterruptACK
    case 0x070: D.vnStatus = val; return;
    case 0x080: setVnDesc(q, (vnDesc(q) & 0xffffffff00000000) | val); return;
    case 0x084: setVnDesc(q, (vnDesc(q) & 0xffffffff) | (<u64>val << 32)); return;
    case 0x090: setVnDriver(q, (vnDriver(q) & 0xffffffff00000000) | val); return;
    case 0x094: setVnDriver(q, (vnDriver(q) & 0xffffffff) | (<u64>val << 32)); return;
    case 0x0a0: setVnDevice(q, (vnDevice(q) & 0xffffffff00000000) | val); return;
    case 0x0a4: setVnDevice(q, (vnDevice(q) & 0xffffffff) | (<u64>val << 32)); return;
    default: return;
  }
}

// Process the TX queue (1): assemble each available chain (skip the 12-byte net
// header) into NET_TX_BUF and hand the frame to the JS NAT.
function vnProcessTx(): void {
  let q = 1;
  if (vnReady(q) == 0) return;
  let num = vnNum(q); if (num == 0) return;
  let desc = vnDesc(q), avail = vnDriver(q), used = vnDevice(q);
  let availIdx = g16(avail + 2);
  while ((vnLastAvail(q) & 0xffff) != availIdx) {
    let head = g16(avail + 4 + <u64>((vnLastAvail(q) % num) * 2));
    let total: u32 = 0, d = head;
    for (let guard = 0; guard < 64; guard++) {
      let dAddr = desc + <u64>(d * 16);
      let bufAddr = inDram(dAddr) ? load<u64>(ramOff(dAddr)) : 0;
      let bufLen = inDram(dAddr) ? load<u32>(ramOff(dAddr + 8)) : 0;
      let flags = <u32>g16(dAddr + 12);
      for (let i: u32 = 0; i < bufLen && total < 2048; i++) { store<u8>(NET_TX_BUF + total, inDram(bufAddr + i) ? load<u8>(ramOff(bufAddr + i)) : 0); total++; }
      if ((flags & 1) == 0) break;
      d = g16(dAddr + 14);
    }
    let uIdx = g16(used + 2);
    s32(used + 4 + <u64>((uIdx % num) * 8), head);
    s32(used + 8 + <u64>((uIdx % num) * 8), total);
    s16(used + 2, (uIdx + 1) & 0xffff);
    setVnLastAvail(q, (vnLastAvail(q) + 1) & 0xffff);
    D.vnInt |= 1;
    if (total > <u32>VNET_HDR) {
      let flen = total - VNET_HDR;
      for (let i: u32 = 0; i < flen; i++) store<u8>(NET_TX_BUF + i, load<u8>(NET_TX_BUF + VNET_HDR + i));
      netOut(<i32>NET_TX_BUF, <i32>flen);
    }
  }
}

function vnIrqPending(): bool { return D.vnInt != 0; }

// Deliver an RX frame (JS already wrote `len` bytes at NET_RX_BUF) to queue 0.
export function rxFrame(len: i32): bool {
  let q = 0;
  if (vnReady(q) == 0) return false;
  let num = vnNum(q); if (num == 0) return false;
  let desc = vnDesc(q), avail = vnDriver(q), used = vnDevice(q);
  let availIdx = g16(avail + 2);
  if ((vnLastAvail(q) & 0xffff) == availIdx) return false; // no RX buffer posted
  let head = g16(avail + 4 + <u64>((vnLastAvail(q) % num) * 2));
  let dAddr = desc + <u64>(head * 16);
  let bufAddr = inDram(dAddr) ? load<u64>(ramOff(dAddr)) : 0;
  let bufLen = inDram(dAddr) ? load<u32>(ramOff(dAddr + 8)) : 0;
  for (let i = 0; i < VNET_HDR; i++) store<u8>(ramOff(bufAddr + i), 0);
  store<u16>(ramOff(bufAddr + 10), 1); // num_buffers = 1
  let total: u32 = VNET_HDR;
  for (let i = 0; i < len && total < bufLen; i++) { store<u8>(ramOff(bufAddr + total), load<u8>(NET_RX_BUF + i)); total++; }
  let uIdx = g16(used + 2);
  s32(used + 4 + <u64>((uIdx % num) * 8), head);
  s32(used + 8 + <u64>((uIdx % num) * 8), total);
  s16(used + 2, (uIdx + 1) & 0xffff);
  setVnLastAvail(q, (vnLastAvail(q) + 1) & 0xffff);
  D.vnInt |= 1;
  return true;
}
export function rxBufPtr(): i32 { return <i32>NET_RX_BUF; }

// ===================================================================
// virtio-blk (virtio-mmio v2, device id 2) — a persistent disk. Block I/O bridges
// to the host's COW overlay via the blkRead/blkWrite imports. Single request queue.
// ===================================================================
// virtio-blk persistent state is in the shared control block (Dev.vb* scalars);
// vbChain* below stay per-instance scratch (single request at a time).
let vbChainA = new StaticArray<u64>(16);
let vbChainL = new StaticArray<u32>(16);

export function setBlkCapacity(sectors: i32): void { D.vbCapacity = <u64>sectors; }

function vbRead(off: u64, size: i32): u64 {
  if (off >= 0x100) {
    let c = off - 0x100;
    if (c == 0) return D.vbCapacity & 0xffffffff;          // capacity lo
    if (c == 4) return (D.vbCapacity >> 32) & 0xffffffff;  // capacity hi
    return 0;
  }
  switch (<i32>off) {
    case 0x000: return 0x74726976;
    case 0x004: return 2;
    case 0x008: return 2;          // DeviceID = block
    case 0x00c: return 0x554d4551;
    case 0x010: return D.vbDevFeatSel == 0 ? 0 : 1; // only VIRTIO_F_VERSION_1 (bit 32)
    case 0x034: return 256;
    case 0x044: return D.vbReady;
    case 0x060: return D.vbInt;
    case 0x070: return D.vbStatus;
    default: return 0;
  }
}
function vbWrite(off: u64, v: u64): void {
  let val = <u32>(v & 0xffffffff);
  switch (<i32>off) {
    case 0x014: D.vbDevFeatSel = val; return;
    case 0x024: return;
    case 0x030: D.vbQueueSel = val; return;
    case 0x038: D.vbNum = val; return;
    case 0x044: D.vbReady = val; return;
    case 0x050: vbProcessReq(); return; // QueueNotify
    case 0x064: D.vbInt &= ~val; return;
    case 0x070: D.vbStatus = val; return;
    case 0x080: D.vbDesc = (D.vbDesc & 0xffffffff00000000) | val; return;
    case 0x084: D.vbDesc = (D.vbDesc & 0xffffffff) | (<u64>val << 32); return;
    case 0x090: D.vbDriver = (D.vbDriver & 0xffffffff00000000) | val; return;
    case 0x094: D.vbDriver = (D.vbDriver & 0xffffffff) | (<u64>val << 32); return;
    case 0x0a0: D.vbDevice = (D.vbDevice & 0xffffffff00000000) | val; return;
    case 0x0a4: D.vbDevice = (D.vbDevice & 0xffffffff) | (<u64>val << 32); return;
    default: return;
  }
}

// Process each available request: descriptor[0] = 16-byte header (type, sector),
// the middle descriptors = data, the last = a 1-byte status. type 0 = read, 1 = write.
function vbProcessReq(): void {
  if (D.vbReady == 0 || D.vbNum == 0) return;
  let desc = D.vbDesc, avail = D.vbDriver, used = D.vbDevice;
  let availIdx = g16(avail + 2);
  while ((D.vbLastAvail & 0xffff) != availIdx) {
    let head = g16(avail + 4 + <u64>((D.vbLastAvail % D.vbNum) * 2));
    // collect the descriptor chain
    let n = 0, d = head;
    for (let guard = 0; guard < 16; guard++) {
      let dAddr = desc + <u64>(d * 16);
      vbChainA[n] = inDram(dAddr) ? load<u64>(ramOff(dAddr)) : 0;
      vbChainL[n] = inDram(dAddr) ? load<u32>(ramOff(dAddr + 8)) : 0;
      let flags = g16(dAddr + 12);
      n++;
      if ((flags & 1) == 0 || n >= 16) break;
      d = g16(dAddr + 14);
    }
    let hdr = vbChainA[0];
    let type = inDram(hdr) ? load<u32>(ramOff(hdr)) : 0;
    let sector = inDram(hdr) ? <i32>load<u64>(ramOff(hdr + 8)) : 0;
    let totalData: u32 = 0;
    for (let i = 1; i < n - 1; i++) {
      let memOff = <i32>ramOff(vbChainA[i]);
      let cnt = <i32>(vbChainL[i] / 512);
      if (cnt > 0) {
        if (type == 0) blkRead(memOff, sector, cnt);
        else if (type == 1) blkWrite(memOff, sector, cnt);
        sector += cnt;
      }
      totalData += vbChainL[i];
    }
    if (n >= 2) store<u8>(ramOff(vbChainA[n - 1]), 0); // VIRTIO_BLK_S_OK
    let uIdx = g16(used + 2);
    s32(used + 4 + <u64>((uIdx % D.vbNum) * 8), head);
    s32(used + 8 + <u64>((uIdx % D.vbNum) * 8), totalData + 1);
    s16(used + 2, (uIdx + 1) & 0xffff);
    D.vbLastAvail = (D.vbLastAvail + 1) & 0xffff;
    D.vbInt |= 1;
  }
}
function vbIrqPending(): bool { return D.vbInt != 0; }

// ===================================================================
// virtio-9p (virtio-mmio v2, device id 9) — a host filesystem share. The device
// is a dumb pipe: it shuttles the guest's 9P T-message to JS (`p9Request`) and
// writes back the R-message the JS 9P server produces. Mount tag = "fnevol".
// ===================================================================
// virtio-9p persistent state is in the shared control block (Dev.vp9* scalars);
// vp9A/L/W below stay per-instance scratch; P9_TAG is a read-only constant.
let vp9A = new StaticArray<u64>(16);
let vp9L = new StaticArray<u32>(16);
let vp9W = new StaticArray<bool>(16);
const P9_TAG = StaticArray.fromArray<u32>([0x66, 0x6e, 0x65, 0x76, 0x6f, 0x6c]); // "fnevol"

export function setP9Present(v: i32): void { D.vp9Present = <u32>v; }

function vp9Read(off: u64, size: i32): u64 {
  if (off >= 0x100) {
    let c = off - 0x100;
    if (c == 0) return 6; // tag_len lo
    if (c == 1) return 0; // tag_len hi
    let i = <i32>(c - 2);
    return i < 6 ? P9_TAG[i] : 0;
  }
  switch (<i32>off) {
    case 0x000: return 0x74726976;
    case 0x004: return 2;
    case 0x008: return 9;          // DeviceID = 9P transport
    case 0x00c: return 0x554d4551;
    case 0x010: return 1;          // sel0: bit0 MOUNT_TAG · sel1: bit0 VERSION_1
    case 0x034: return 256;
    case 0x044: return D.vp9Ready;
    case 0x060: return D.vp9Int;
    case 0x070: return D.vp9Status;
    default: return 0;
  }
}
function vp9Write(off: u64, v: u64): void {
  let val = <u32>(v & 0xffffffff);
  switch (<i32>off) {
    case 0x014: D.vp9DevFeatSel = val; return;
    case 0x024: return;
    case 0x030: return; // single queue
    case 0x038: D.vp9Num = val; return;
    case 0x044: D.vp9Ready = val; return;
    case 0x050: vp9ProcessReq(); return;
    case 0x064: D.vp9Int &= ~val; return;
    case 0x070: D.vp9Status = val; return;
    case 0x080: D.vp9Desc = (D.vp9Desc & 0xffffffff00000000) | val; return;
    case 0x084: D.vp9Desc = (D.vp9Desc & 0xffffffff) | (<u64>val << 32); return;
    case 0x090: D.vp9Driver = (D.vp9Driver & 0xffffffff00000000) | val; return;
    case 0x094: D.vp9Driver = (D.vp9Driver & 0xffffffff) | (<u64>val << 32); return;
    case 0x0a0: D.vp9Device = (D.vp9Device & 0xffffffff00000000) | val; return;
    case 0x0a4: D.vp9Device = (D.vp9Device & 0xffffffff) | (<u64>val << 32); return;
    default: return;
  }
}

// Each request chain: readable descriptors = the T-message, writable = space for the
// R-message. Gather the request into P9_REQ_BUF, let JS produce the reply, scatter it.
function vp9ProcessReq(): void {
  if (D.vp9Ready == 0 || D.vp9Num == 0) return;
  let desc = D.vp9Desc, avail = D.vp9Driver, used = D.vp9Device;
  let availIdx = g16(avail + 2);
  while ((D.vp9LastAvail & 0xffff) != availIdx) {
    let head = g16(avail + 4 + <u64>((D.vp9LastAvail % D.vp9Num) * 2));
    let n = 0, d = head;
    for (let guard = 0; guard < 16; guard++) {
      let dAddr = desc + <u64>(d * 16);
      vp9A[n] = inDram(dAddr) ? load<u64>(ramOff(dAddr)) : 0;
      vp9L[n] = inDram(dAddr) ? load<u32>(ramOff(dAddr + 8)) : 0;
      vp9W[n] = (g16(dAddr + 12) & 2) != 0; // VIRTQ_DESC_F_WRITE
      n++;
      if ((g16(dAddr + 12) & 1) == 0 || n >= 16) break;
      d = g16(dAddr + 14);
    }
    let reqLen = 0;
    for (let i = 0; i < n; i++) {
      if (!vp9W[i]) {
        for (let j: u32 = 0; j < vp9L[i] && reqLen < 8000; j++) {
          store<u8>(P9_REQ_BUF + reqLen, inDram(vp9A[i] + j) ? load<u8>(ramOff(vp9A[i] + j)) : 0);
          reqLen++;
        }
      }
    }
    let respLen = p9Request(reqLen);
    let off = 0;
    for (let i = 0; i < n; i++) {
      if (vp9W[i]) {
        for (let j: u32 = 0; j < vp9L[i] && off < respLen; j++) {
          store<u8>(ramOff(vp9A[i] + j), load<u8>(P9_RESP_BUF + off));
          off++;
        }
      }
    }
    let uIdx = g16(used + 2);
    s32(used + 4 + <u64>((uIdx % D.vp9Num) * 8), head);
    s32(used + 8 + <u64>((uIdx % D.vp9Num) * 8), <u32>respLen);
    s16(used + 2, (uIdx + 1) & 0xffff);
    D.vp9LastAvail = (D.vp9LastAvail + 1) & 0xffff;
    D.vp9Int |= 1;
  }
}
function vp9IrqPending(): bool { return D.vp9Int != 0; }
export function p9ReqPtr(): i32 { return <i32>P9_REQ_BUF; }
export function p9RespPtr(): i32 { return <i32>P9_RESP_BUF; }

// ===================================================================
// FPU helpers
// ===================================================================
@inline function rs1f(i: i32): f64 { let v = getF(i); return (v >> 32) == 0xffffffff ? <f64>reinterpret<f32>(<i32>(v & MASK32)) : NaN; }
@inline function rdf(i: i32): f64 { return reinterpret<f64>(getF(i)); }
@inline function ws(i: i32, x: f64): void { setF(i, 0xffffffff00000000 | <u64>(<u32>reinterpret<i32>(<f32>x))); }
@inline function wd(i: i32, x: f64): void { setF(i, reinterpret<i64>(x)); }

// ===================================================================
// Compressed expansion (RV64C)
// ===================================================================
@inline function bit(x: u32, n: i32): u32 { return (x >> n) & 1; }
@inline function bits(x: u32, hi: i32, lo: i32): u32 { return (x >> lo) & ((1 << (hi - lo + 1)) - 1); }
@inline function cse(v: u32, w: i32): i32 { let m = 1 << (w - 1); return <i32>((v ^ m) - m); }
@inline function rEnc(op: u32, rd: u32, f3: u32, rs1: u32, rs2: u32, f7: u32): u32 { return op | (rd << 7) | (f3 << 12) | (rs1 << 15) | (rs2 << 20) | (f7 << 25); }
@inline function iEnc(op: u32, rd: u32, f3: u32, rs1: u32, imm: i32): u32 { return op | (rd << 7) | (f3 << 12) | (rs1 << 15) | ((<u32>imm & 0xfff) << 20); }
@inline function sEnc(op: u32, f3: u32, rs1: u32, rs2: u32, imm: i32): u32 { let i = <u32>imm & 0xfff; return op | ((i & 0x1f) << 7) | (f3 << 12) | (rs1 << 15) | (rs2 << 20) | (((i >> 5) & 0x7f) << 25); }
@inline function uEnc(op: u32, rd: u32, imm: i32): u32 { return op | (rd << 7) | (<u32>imm & 0xfffff000); }
@inline function jEnc(op: u32, rd: u32, imm: i32): u32 { let i = <u32>imm & 0x1fffff; return op | (rd << 7) | (((i >> 12) & 0xff) << 12) | (((i >> 11) & 1) << 20) | (((i >> 1) & 0x3ff) << 21) | (((i >> 20) & 1) << 31); }
@inline function bEnc(op: u32, f3: u32, rs1: u32, rs2: u32, imm: i32): u32 { let i = <u32>imm & 0x1fff; return op | (((i >> 11) & 1) << 7) | (((i >> 1) & 0xf) << 8) | (f3 << 12) | (rs1 << 15) | (rs2 << 20) | (((i >> 5) & 0x3f) << 25) | (((i >> 12) & 1) << 31); }
@inline function rvc(r: u32): u32 { return 8 + r; }

function expandC(insn: u32): u32 {
  insn &= 0xffff;
  if (insn == 0) { trap(C_ILLEGAL, insn); return 0; }
  let q = insn & 3; let f3 = bits(insn, 15, 13);
  if (q == 0) {
    let rdp = rvc(bits(insn, 4, 2)); let rs1p = rvc(bits(insn, 9, 7));
    if (f3 == 0) { let nz = (bits(insn, 10, 7) << 6) | (bits(insn, 12, 11) << 4) | (bit(insn, 5) << 3) | (bit(insn, 6) << 2); if (nz == 0) { trap(C_ILLEGAL, insn); return 0; } return iEnc(0x13, rdp, 0, 2, <i32>nz); }
    if (f3 == 2) { let off = (bits(insn, 12, 10) << 3) | (bit(insn, 6) << 2) | (bit(insn, 5) << 6); return iEnc(0x03, rdp, 2, rs1p, <i32>off); }
    if (f3 == 3) { let off = (bits(insn, 12, 10) << 3) | (bits(insn, 6, 5) << 6); return iEnc(0x03, rdp, 3, rs1p, <i32>off); }
    if (f3 == 1) { let off = (bits(insn, 12, 10) << 3) | (bits(insn, 6, 5) << 6); return iEnc(0x07, rdp, 3, rs1p, <i32>off); } // C.FLD
    if (f3 == 5) { let off = (bits(insn, 12, 10) << 3) | (bits(insn, 6, 5) << 6); return sEnc(0x27, 3, rs1p, rdp, <i32>off); } // C.FSD
    if (f3 == 6) { let off = (bits(insn, 12, 10) << 3) | (bit(insn, 6) << 2) | (bit(insn, 5) << 6); return sEnc(0x23, 2, rs1p, rdp, <i32>off); }
    if (f3 == 7) { let off = (bits(insn, 12, 10) << 3) | (bits(insn, 6, 5) << 6); return sEnc(0x23, 3, rs1p, rdp, <i32>off); }
    trap(C_ILLEGAL, insn); return 0;
  }
  if (q == 1) {
    let rd = bits(insn, 11, 7);
    if (f3 == 0) return iEnc(0x13, rd, 0, rd, cse((bit(insn, 12) << 5) | bits(insn, 6, 2), 6));
    if (f3 == 1) { if (rd == 0) { trap(C_ILLEGAL, insn); return 0; } return iEnc(0x1b, rd, 0, rd, cse((bit(insn, 12) << 5) | bits(insn, 6, 2), 6)); }
    if (f3 == 2) return iEnc(0x13, rd, 0, 0, cse((bit(insn, 12) << 5) | bits(insn, 6, 2), 6));
    if (f3 == 3) {
      if (rd == 2) { let imm = cse((bit(insn, 12) << 9) | (bits(insn, 4, 3) << 7) | (bit(insn, 5) << 6) | (bit(insn, 2) << 5) | (bit(insn, 6) << 4), 10); if (imm == 0) { trap(C_ILLEGAL, insn); return 0; } return iEnc(0x13, 2, 0, 2, imm); }
      if (rd == 0) { trap(C_ILLEGAL, insn); return 0; }
      let imm = cse((bit(insn, 12) << 17) | (bits(insn, 6, 2) << 12), 18); if (imm == 0) { trap(C_ILLEGAL, insn); return 0; } return uEnc(0x37, rd, imm);
    }
    if (f3 == 4) {
      let sel = bits(insn, 11, 10); let rdp = rvc(bits(insn, 9, 7));
      if (sel == 0) return iEnc(0x13, rdp, 5, rdp, <i32>((bit(insn, 12) << 5) | bits(insn, 6, 2)));
      if (sel == 1) return iEnc(0x13, rdp, 5, rdp, <i32>(0x400 | (bit(insn, 12) << 5) | bits(insn, 6, 2)));
      if (sel == 2) return iEnc(0x13, rdp, 7, rdp, cse((bit(insn, 12) << 5) | bits(insn, 6, 2), 6));
      let rs2p = rvc(bits(insn, 4, 2));
      if (bit(insn, 12) == 0) { let s = bits(insn, 6, 5); if (s == 0) return rEnc(0x33, rdp, 0, rdp, rs2p, 0x20); if (s == 1) return rEnc(0x33, rdp, 4, rdp, rs2p, 0); if (s == 2) return rEnc(0x33, rdp, 6, rdp, rs2p, 0); return rEnc(0x33, rdp, 7, rdp, rs2p, 0); }
      let s = bits(insn, 6, 5); if (s == 0) return rEnc(0x3b, rdp, 0, rdp, rs2p, 0x20); if (s == 1) return rEnc(0x3b, rdp, 0, rdp, rs2p, 0); trap(C_ILLEGAL, insn); return 0;
    }
    if (f3 == 5) { let off = cse((bit(insn, 12) << 11) | (bit(insn, 8) << 10) | (bits(insn, 10, 9) << 8) | (bit(insn, 6) << 7) | (bit(insn, 7) << 6) | (bit(insn, 2) << 5) | (bit(insn, 11) << 4) | (bits(insn, 5, 3) << 1), 12); return jEnc(0x6f, 0, off); }
    let rs1p = rvc(bits(insn, 9, 7)); let off = cse((bit(insn, 12) << 8) | (bits(insn, 6, 5) << 6) | (bit(insn, 2) << 5) | (bits(insn, 11, 10) << 3) | (bits(insn, 4, 3) << 1), 9);
    return bEnc(0x63, f3 == 6 ? 0 : 1, rs1p, 0, off);
  }
  // q == 2
  let rd = bits(insn, 11, 7);
  if (f3 == 0) return iEnc(0x13, rd, 1, rd, <i32>((bit(insn, 12) << 5) | bits(insn, 6, 2)));
  if (f3 == 2) { if (rd == 0) { trap(C_ILLEGAL, insn); return 0; } let off = (bit(insn, 12) << 5) | (bits(insn, 6, 4) << 2) | (bits(insn, 3, 2) << 6); return iEnc(0x03, rd, 2, 2, <i32>off); }
  if (f3 == 3) { if (rd == 0) { trap(C_ILLEGAL, insn); return 0; } let off = (bit(insn, 12) << 5) | (bits(insn, 6, 5) << 3) | (bits(insn, 4, 2) << 6); return iEnc(0x03, rd, 3, 2, <i32>off); }
  if (f3 == 1) { let off = (bit(insn, 12) << 5) | (bits(insn, 6, 5) << 3) | (bits(insn, 4, 2) << 6); return iEnc(0x07, rd, 3, 2, <i32>off); } // C.FLDSP
  if (f3 == 5) { let rs2 = bits(insn, 6, 2); let off = (bits(insn, 12, 10) << 3) | (bits(insn, 9, 7) << 6); return sEnc(0x27, 3, 2, rs2, <i32>off); } // C.FSDSP
  if (f3 == 4) {
    let rs2 = bits(insn, 6, 2);
    if (bit(insn, 12) == 0) { if (rs2 == 0) { if (rd == 0) { trap(C_ILLEGAL, insn); return 0; } return iEnc(0x67, 0, 0, rd, 0); } return rEnc(0x33, rd, 0, 0, rs2, 0); }
    if (rs2 == 0) { if (rd == 0) return 0x00100073; return iEnc(0x67, 1, 0, rd, 0); }
    return rEnc(0x33, rd, 0, rd, rs2, 0);
  }
  if (f3 == 6) { let rs2 = bits(insn, 6, 2); let off = (bits(insn, 12, 9) << 2) | (bits(insn, 8, 7) << 6); return sEnc(0x23, 2, 2, rs2, <i32>off); }
  let rs2 = bits(insn, 6, 2); let off = (bits(insn, 12, 10) << 3) | (bits(insn, 9, 7) << 6); return sEnc(0x23, 3, 2, rs2, <i32>off);
}

// ===================================================================
// immediates
// ===================================================================
@inline function iImm(insn: u32): u64 { return sext(insn >> 20, 12); }
@inline function sImm(insn: u32): u64 { return sext((((insn >> 25) & 0x7f) << 5) | ((insn >> 7) & 0x1f), 12); }
@inline function bImm(insn: u32): u64 { let i = (((insn >> 31) & 1) << 12) | (((insn >> 7) & 1) << 11) | (((insn >> 25) & 0x3f) << 5) | (((insn >> 8) & 0xf) << 1); return sext(i, 13); }
@inline function uImm(insn: u32): u64 { return sext(<u64>(insn & 0xfffff000), 32); }
@inline function jImm(insn: u32): u64 { let i = (((insn >> 31) & 1) << 20) | (((insn >> 12) & 0xff) << 12) | (((insn >> 20) & 1) << 11) | (((insn >> 21) & 0x3ff) << 1); return sext(i, 21); }

// 64x64 → high 64 (unsigned), and signed variants (no native 128-bit in wasm)
function mulhu(a: u64, b: u64): u64 {
  let aL = a & MASK32, aH = a >> 32, bL = b & MASK32, bH = b >> 32;
  let ll = aL * bL, lh = aL * bH, hl = aH * bL, hh = aH * bH;
  let mid = (ll >> 32) + (lh & MASK32) + (hl & MASK32);
  return hh + (lh >> 32) + (hl >> 32) + (mid >> 32);
}
@inline function mulh(a: u64, b: u64): u64 { let h = mulhu(a, b); if ((<i64>a) < 0) h -= b; if ((<i64>b) < 0) h -= a; return h; }
@inline function mulhsu(a: u64, b: u64): u64 { let h = mulhu(a, b); if ((<i64>a) < 0) h -= b; return h; }

// ===================================================================
// execute
// ===================================================================
function execute(insn: u32): void {
  let op = insn & 0x7f, rd = (insn >> 7) & 0x1f, f3 = (insn >> 12) & 7, rs1 = (insn >> 15) & 0x1f, rs2 = (insn >> 20) & 0x1f, f7 = (insn >> 25) & 0x7f;
  switch (op) {
    case 0x37: setX(rd, uImm(insn)); return;
    case 0x17: setX(rd, pc + uImm(insn)); return;
    case 0x6f: setX(rd, nextPc); nextPc = pc + jImm(insn); return;
    case 0x67: { if (f3 != 0) { trap(C_ILLEGAL, insn); return; } let t = (getX(rs1) + iImm(insn)) & ~<u64>1; setX(rd, nextPc); nextPc = t; return; }
    case 0x63: doBranch(insn, f3, rs1, rs2); return;
    case 0x03: doLoad(insn, f3, rd, rs1); return;
    case 0x23: doStore(insn, f3, rs1, rs2); return;
    case 0x13: doOpImm(insn, f3, rd, rs1); return;
    case 0x1b: doOpImm32(insn, f3, rd, rs1); return;
    case 0x33: doOp(insn, f3, f7, rd, rs1, rs2); return;
    case 0x3b: doOp32(insn, f3, f7, rd, rs1, rs2); return;
    case 0x0f: if (smpActive) atomic.fence(); return; // FENCE — real barrier only when ≥2 harts (else a nop, as before)
    case 0x73: doSystem(insn, f3, rd, rs1); return;
    case 0x2f: doAmo(insn, f3, f7, rd, rs1, rs2); return;
    case 0x07: { let addr = getX(rs1) + iImm(insn); let dbl = f3 == 3; let v = memLoad(addr, dbl ? 8 : 4); if (trapped) return; setF(rd, dbl ? v : (0xffffffff00000000 | (v & MASK32))); markFp(); return; }
    case 0x27: { let addr = getX(rs1) + sImm(insn); let dbl = f3 == 3; memStore(addr, dbl ? 8 : 4, dbl ? getF(rs2) : (getF(rs2) & MASK32)); return; }
    case 0x53: fpOp(insn, rd, f3, rs1, rs2, f7); return;
    case 0x43: fma(insn, 0); markFp(); return;
    case 0x47: fma(insn, 1); markFp(); return;
    case 0x4b: fma(insn, 2); markFp(); return;
    case 0x4f: fma(insn, 3); markFp(); return;
    default: trap(C_ILLEGAL, insn);
  }
}

function doBranch(insn: u32, f3: u32, rs1: u32, rs2: u32): void {
  let a = getX(rs1), b = getX(rs2); let take = false;
  if (f3 == 0) take = a == b; else if (f3 == 1) take = a != b;
  else if (f3 == 4) take = (<i64>a) < (<i64>b); else if (f3 == 5) take = (<i64>a) >= (<i64>b);
  else if (f3 == 6) take = a < b; else if (f3 == 7) take = a >= b;
  else { trap(C_ILLEGAL, insn); return; }
  if (take) nextPc = pc + bImm(insn);
}
function doLoad(insn: u32, f3: u32, rd: u32, rs1: u32): void {
  let addr = getX(rs1) + iImm(insn); let v: u64;
  if (f3 == 0) { v = memLoad(addr, 1); if (trapped) return; setX(rd, sext(v, 8)); }
  else if (f3 == 1) { v = memLoad(addr, 2); if (trapped) return; setX(rd, sext(v, 16)); }
  else if (f3 == 2) { v = memLoad(addr, 4); if (trapped) return; setX(rd, sext(v, 32)); }
  else if (f3 == 3) { v = memLoad(addr, 8); if (trapped) return; setX(rd, v); }
  else if (f3 == 4) { v = memLoad(addr, 1); if (trapped) return; setX(rd, v); }
  else if (f3 == 5) { v = memLoad(addr, 2); if (trapped) return; setX(rd, v); }
  else if (f3 == 6) { v = memLoad(addr, 4); if (trapped) return; setX(rd, v); }
  else trap(C_ILLEGAL, insn);
}
function doStore(insn: u32, f3: u32, rs1: u32, rs2: u32): void {
  let addr = getX(rs1) + sImm(insn); let val = getX(rs2);
  if (f3 == 0) memStore(addr, 1, val); else if (f3 == 1) memStore(addr, 2, val);
  else if (f3 == 2) memStore(addr, 4, val); else if (f3 == 3) memStore(addr, 8, val);
  else trap(C_ILLEGAL, insn);
}
function doOpImm(insn: u32, f3: u32, rd: u32, rs1: u32): void {
  let a = getX(rs1), imm = iImm(insn);
  if (f3 == 0) setX(rd, a + imm);
  else if (f3 == 2) setX(rd, (<i64>a) < (<i64>imm) ? 1 : 0);
  else if (f3 == 3) setX(rd, a < imm ? 1 : 0);
  else if (f3 == 4) setX(rd, a ^ imm);
  else if (f3 == 6) setX(rd, a | imm);
  else if (f3 == 7) setX(rd, a & imm);
  else if (f3 == 1) setX(rd, a << ((insn >> 20) & 0x3f));
  else { let sh: u64 = (insn >> 20) & 0x3f; if ((insn >> 30) & 1) setX(rd, <u64>((<i64>a) >> sh)); else setX(rd, a >> sh); }
}
function doOpImm32(insn: u32, f3: u32, rd: u32, rs1: u32): void {
  let a = getX(rs1);
  if (f3 == 0) setX(rd, sext((a + iImm(insn)) & MASK32, 32));
  else if (f3 == 1) setX(rd, sext((a << ((insn >> 20) & 0x1f)) & MASK32, 32));
  else if (f3 == 5) { let sh: u64 = (insn >> 20) & 0x1f; if ((insn >> 30) & 1) setX(rd, sext(<u64>((<i64><i32>(a & MASK32)) >> sh) & MASK32, 32)); else setX(rd, sext((a & MASK32) >> sh, 32)); }
  else trap(C_ILLEGAL, insn);
}
function doOp(insn: u32, f3: u32, f7: u32, rd: u32, rs1: u32, rs2: u32): void {
  let a = getX(rs1), b = getX(rs2);
  if (f7 == 0x01) {
    if (f3 == 0) setX(rd, a * b);
    else if (f3 == 1) setX(rd, mulh(a, b));
    else if (f3 == 2) setX(rd, mulhsu(a, b));
    else if (f3 == 3) setX(rd, mulhu(a, b));
    else if (f3 == 4) { if (b == 0) setX(rd, <u64>-1); else if ((<i64>a) == (<i64>(<u64>1 << 63)) && (<i64>b) == -1) setX(rd, a); else setX(rd, <u64>((<i64>a) / (<i64>b))); }
    else if (f3 == 5) setX(rd, b == 0 ? <u64>-1 : a / b);
    else if (f3 == 6) { if (b == 0) setX(rd, a); else if ((<i64>a) == (<i64>(<u64>1 << 63)) && (<i64>b) == -1) setX(rd, 0); else setX(rd, <u64>((<i64>a) % (<i64>b))); }
    else setX(rd, b == 0 ? a : a % b);
    return;
  }
  if (f3 == 0) setX(rd, f7 == 0x20 ? a - b : a + b);
  else if (f3 == 1) setX(rd, a << (b & 0x3f));
  else if (f3 == 2) setX(rd, (<i64>a) < (<i64>b) ? 1 : 0);
  else if (f3 == 3) setX(rd, a < b ? 1 : 0);
  else if (f3 == 4) setX(rd, a ^ b);
  else if (f3 == 5) setX(rd, f7 == 0x20 ? <u64>((<i64>a) >> (b & 0x3f)) : a >> (b & 0x3f));
  else if (f3 == 6) setX(rd, a | b);
  else setX(rd, a & b);
}
function doOp32(insn: u32, f3: u32, f7: u32, rd: u32, rs1: u32, rs2: u32): void {
  let a = getX(rs1) & MASK32, b = getX(rs2) & MASK32;
  if (f7 == 0x01) {
    if (f3 == 0) setX(rd, sext((a * b) & MASK32, 32));
    else if (f3 == 4) { if (b == 0) setX(rd, <u64>-1); else { let sa = <i64><i32>a, sb = <i64><i32>b; if (sa == -2147483648 && sb == -1) setX(rd, sext(a, 32)); else setX(rd, sext(<u64>(sa / sb) & MASK32, 32)); } }
    else if (f3 == 5) setX(rd, b == 0 ? <u64>-1 : sext((a / b) & MASK32, 32));
    else if (f3 == 6) { if (b == 0) setX(rd, sext(a, 32)); else { let sa = <i64><i32>a, sb = <i64><i32>b; if (sa == -2147483648 && sb == -1) setX(rd, 0); else setX(rd, sext(<u64>(sa % sb) & MASK32, 32)); } }
    else setX(rd, b == 0 ? sext(a, 32) : sext((a % b) & MASK32, 32));
    return;
  }
  if (f3 == 0) setX(rd, sext((f7 == 0x20 ? a - b : a + b) & MASK32, 32));
  else if (f3 == 1) setX(rd, sext((a << (b & 0x1f)) & MASK32, 32));
  else if (f3 == 5) { if (f7 == 0x20) setX(rd, sext(<u64>((<i64><i32>a) >> (b & 0x1f)) & MASK32, 32)); else setX(rd, sext(a >> (b & 0x1f), 32)); }
  else trap(C_ILLEGAL, insn);
}
// M5b: real LR/SC + AMO atomics on SHARED memory (SMP-correct). RISC-V atomics are
// always naturally aligned + on a memory (DRAM) region; translate to the linear offset
// (faults set `trapped`), then use WASM atomic RMW. Single-hart: identical results.
function amoLinear(vaddr: u64, size: i32, acc: i32): usize {
  if ((vaddr & <u64>(size - 1)) != 0) { trap(acc == ACC_W ? C_STORE_MISALIGNED : C_LOAD_MISALIGNED, vaddr); return 0; }
  let pa = translate(vaddr, acc); if (trapped) return 0;
  if (!inDram(pa)) { trap(acc == ACC_W ? C_STORE_ACCESS : C_LOAD_ACCESS, vaddr); return 0; }
  return ramOff(pa);
}
// amomin/max have no direct WASM atomic — a cmpxchg retry loop (returns the old value).
function amoMinMax32(off: usize, src: u32, isMax: bool, isSigned: bool): u32 {
  while (true) {
    let orig = atomic.load<u32>(off);
    let keep = isSigned ? (isMax ? <i32>orig > <i32>src : <i32>orig < <i32>src) : (isMax ? orig > src : orig < src);
    if (atomic.cmpxchg<u32>(off, orig, keep ? orig : src) == orig) return orig;
  }
}
function amoMinMax64(off: usize, src: u64, isMax: bool, isSigned: bool): u64 {
  while (true) {
    let orig = atomic.load<u64>(off);
    let keep = isSigned ? (isMax ? <i64>orig > <i64>src : <i64>orig < <i64>src) : (isMax ? orig > src : orig < src);
    if (atomic.cmpxchg<u64>(off, orig, keep ? orig : src) == orig) return orig;
  }
}
function doAmo(insn: u32, f3: u32, f7: u32, rd: u32, rs1: u32, rs2: u32): void {
  let funct5 = f7 >> 2; let size = f3 == 3 ? 8 : f3 == 2 ? 4 : 0;
  if (size == 0) { trap(C_ILLEGAL, insn); return; }
  let addr = getX(rs1);
  if (funct5 == 0x02) { // LR — atomic load + record the reservation (addr + value)
    let off = amoLinear(addr, size, ACC_R); if (trapped) return;
    let v = size == 4 ? <u64>atomic.load<u32>(off) : atomic.load<u64>(off);
    reservation = addr; reservationVal = v; reservationValid = true;
    setX(rd, size == 4 ? sext(v, 32) : v); return;
  }
  if (funct5 == 0x03) { // SC — succeeds iff the reserved word is unchanged (cmpxchg)
    let ok = false;
    if (reservationValid && reservation == addr) {
      let off = amoLinear(addr, size, ACC_W); if (trapped) return;
      let nv = getX(rs2);
      if (size == 4) { let exp = <u32>reservationVal; ok = atomic.cmpxchg<u32>(off, exp, <u32>nv) == exp; }
      else { let exp = reservationVal; ok = atomic.cmpxchg<u64>(off, exp, nv) == exp; }
    }
    setX(rd, ok ? 0 : 1); reservationValid = false; return;
  }
  // AMO* — atomic read-modify-write; returns the original value.
  let off = amoLinear(addr, size, ACC_W); if (trapped) return;
  let src = size == 4 ? (getX(rs2) & MASK32) : getX(rs2); let orig: u64 = 0;
  if (size == 4) {
    let s = <u32>src, o: u32 = 0;
    if (funct5 == 0x01) o = atomic.xchg<u32>(off, s);
    else if (funct5 == 0x00) o = atomic.add<u32>(off, s);
    else if (funct5 == 0x04) o = atomic.xor<u32>(off, s);
    else if (funct5 == 0x0c) o = atomic.and<u32>(off, s);
    else if (funct5 == 0x08) o = atomic.or<u32>(off, s);
    else if (funct5 == 0x10) o = amoMinMax32(off, s, false, true);  // amomin
    else if (funct5 == 0x14) o = amoMinMax32(off, s, true, true);   // amomax
    else if (funct5 == 0x18) o = amoMinMax32(off, s, false, false); // amominu
    else if (funct5 == 0x1c) o = amoMinMax32(off, s, true, false);  // amomaxu
    else { trap(C_ILLEGAL, insn); return; }
    orig = <u64>o;
  } else {
    let s = src, o: u64 = 0;
    if (funct5 == 0x01) o = atomic.xchg<u64>(off, s);
    else if (funct5 == 0x00) o = atomic.add<u64>(off, s);
    else if (funct5 == 0x04) o = atomic.xor<u64>(off, s);
    else if (funct5 == 0x0c) o = atomic.and<u64>(off, s);
    else if (funct5 == 0x08) o = atomic.or<u64>(off, s);
    else if (funct5 == 0x10) o = amoMinMax64(off, s, false, true);
    else if (funct5 == 0x14) o = amoMinMax64(off, s, true, true);
    else if (funct5 == 0x18) o = amoMinMax64(off, s, false, false);
    else if (funct5 == 0x1c) o = amoMinMax64(off, s, true, false);
    else { trap(C_ILLEGAL, insn); return; }
    orig = o;
  }
  setX(rd, size == 4 ? sext(orig, 32) : orig);
}

// ===================================================================
// FPU ops
// ===================================================================
function clampI32(t: f64): i32 { if (isNaN(t)) return 0x7fffffff; if (t >= 2147483647.0) return 2147483647; if (t <= -2147483648.0) return -2147483648; return <i32>t; }
function clampU32(t: f64): u32 { if (isNaN(t)) return 0xffffffff; if (t <= 0) return 0; if (t >= 4294967295.0) return 4294967295; return <u32>t; }
function clampI64(t: f64): i64 { if (isNaN(t)) return 0x7fffffffffffffff; if (t >= 9223372036854775807.0) return 0x7fffffffffffffff; if (t <= -9223372036854775808.0) return <i64>(<u64>1 << 63); return <i64>t; }
function clampU64(t: f64): u64 { if (isNaN(t) || t < 0) return isNaN(t) ? <u64>-1 : 0; if (t >= 18446744073709551615.0) return <u64>-1; return <u64>t; }

function fpOp(insn: u32, rd: u32, f3: u32, rs1: u32, rs2: u32, f7: u32): void {
  let D = (f7 & 1) == 1;
  switch (f7) {
    case 0x00: ws(rd, <f32>(rs1f(rs1) + rs1f(rs2))); markFp(); return;
    case 0x01: wd(rd, rdf(rs1) + rdf(rs2)); markFp(); return;
    case 0x04: ws(rd, <f32>(rs1f(rs1) - rs1f(rs2))); markFp(); return;
    case 0x05: wd(rd, rdf(rs1) - rdf(rs2)); markFp(); return;
    case 0x08: ws(rd, <f32>(rs1f(rs1) * rs1f(rs2))); markFp(); return;
    case 0x09: wd(rd, rdf(rs1) * rdf(rs2)); markFp(); return;
    case 0x0c: ws(rd, <f32>(rs1f(rs1) / rs1f(rs2))); markFp(); return;
    case 0x0d: wd(rd, rdf(rs1) / rdf(rs2)); markFp(); return;
    case 0x2c: ws(rd, <f32>Math.sqrt(rs1f(rs1))); markFp(); return;
    case 0x2d: wd(rd, Math.sqrt(rdf(rs1))); markFp(); return;
    case 0x10: case 0x11: fsgnj(rd, rs1, rs2, f3, D); markFp(); return;
    case 0x14: case 0x15: fminmax(rd, rs1, rs2, f3, D); markFp(); return;
    case 0x20: ws(rd, <f32>rdf(rs1)); markFp(); return;
    case 0x21: wd(rd, rs1f(rs1)); markFp(); return;
    case 0x50: case 0x51: { let a = D ? rdf(rs1) : rs1f(rs1), b = D ? rdf(rs2) : rs1f(rs2); let r = f3 == 0 ? a <= b : f3 == 1 ? a < b : a == b; setX(rd, r ? 1 : 0); return; }
    case 0x60: case 0x61: fcvtToInt(rd, rs1, rs2, D); return;
    case 0x68: case 0x69: fcvtFromInt(rd, rs1, rs2, D); markFp(); return;
    case 0x70: case 0x71: if (f3 == 0) setX(rd, D ? getF(rs1) : sext(getF(rs1) & MASK32, 32)); else setX(rd, fclass(rs1, D)); return;
    case 0x78: setF(rd, 0xffffffff00000000 | (getX(rs1) & MASK32)); markFp(); return;
    case 0x79: setF(rd, getX(rs1)); markFp(); return;
    default: trap(C_ILLEGAL, insn);
  }
}
function fsgnj(rd: u32, rs1: u32, rs2: u32, f3: u32, D: bool): void {
  if (D) { let a = getF(rs1); let sg = getF(rs2) & (<u64>1 << 63); let s = f3 == 0 ? sg : f3 == 1 ? sg ^ (<u64>1 << 63) : (a ^ getF(rs2)) & (<u64>1 << 63); setF(rd, (a & ~(<u64>1 << 63)) | s); }
  else { let a = getF(rs1) & MASK32, b = getF(rs2) & MASK32; let sg = b & 0x80000000; let s = f3 == 0 ? sg : f3 == 1 ? sg ^ 0x80000000 : (a ^ b) & 0x80000000; setF(rd, 0xffffffff00000000 | ((a & 0x7fffffff) | s)); }
}
function fminmax(rd: u32, rs1: u32, rs2: u32, f3: u32, D: bool): void {
  let a = D ? rdf(rs1) : rs1f(rs1), b = D ? rdf(rs2) : rs1f(rs2); let r: f64;
  if (isNaN(a) && isNaN(b)) r = reinterpret<f64>(<u64>0x7ff8000000000000);
  else if (isNaN(a)) r = b; else if (isNaN(b)) r = a; else r = f3 == 0 ? Math.min(a, b) : Math.max(a, b);
  if (D) wd(rd, r); else ws(rd, <f32>r);
}
function fcvtToInt(rd: u32, rs1: u32, rs2: u32, D: bool): void {
  let x = D ? rdf(rs1) : rs1f(rs1); let t = Math.trunc(x); let v: u64;
  if (rs2 == 0) v = sext(<u64>(<u32>clampI32(t)) & MASK32, 32);
  else if (rs2 == 1) v = sext(<u64>clampU32(t), 32);
  else if (rs2 == 2) v = <u64>clampI64(t);
  else v = clampU64(t);
  setX(rd, v);
}
function fcvtFromInt(rd: u32, rs1: u32, rs2: u32, D: bool): void {
  let xv = getX(rs1); let num: f64;
  if (rs2 == 0) num = <f64><i32>(xv & MASK32);
  else if (rs2 == 1) num = <f64><u32>(xv & MASK32);
  else if (rs2 == 2) num = <f64><i64>xv;
  else num = <f64>xv;
  if (D) wd(rd, num); else ws(rd, <f32>num);
}
function fclass(rs1: u32, D: bool): u64 {
  let x = D ? rdf(rs1) : rs1f(rs1); let bitsv = D ? getF(rs1) : (getF(rs1) & MASK32);
  let neg = (D ? (bitsv >> 63) : (bitsv >> 31)) & 1;
  if (isNaN(x)) return <u64>1 << 9;
  if (x == 0) return neg ? <u64>1 << 3 : <u64>1 << 4;
  if (!isFinite(x)) return neg ? <u64>1 << 0 : <u64>1 << 7;
  return neg ? <u64>1 << 1 : <u64>1 << 6;
}
function fma(insn: u32, kind: i32): void {
  let rd = (insn >> 7) & 0x1f, rs1 = (insn >> 15) & 0x1f, rs2 = (insn >> 20) & 0x1f, rs3 = (insn >> 27) & 0x1f;
  let D = ((insn >> 25) & 1) == 1;
  let a = D ? rdf(rs1) : rs1f(rs1), b = D ? rdf(rs2) : rs1f(rs2), c = D ? rdf(rs3) : rs1f(rs3); let r: f64;
  if (kind == 0) r = a * b + c; else if (kind == 1) r = a * b - c; else if (kind == 2) r = -(a * b) + c; else r = -(a * b) - c;
  if (D) wd(rd, r); else ws(rd, <f32>r);
}

// ===================================================================
// CSRs
// ===================================================================
function computeMip(): u64 {
  let mip: u64 = 0;
  if (plicPendingCtx(hartId * 2)) mip |= MIP_MEIP;     // this hart's M-mode PLIC context
  if (plicPendingCtx(hartId * 2 + 1)) mip |= MIP_SEIP; // this hart's S-mode PLIC context
  if (softStip) mip |= MIP_STIP;
  if (softSsip) mip |= MIP_SSIP;
  return mip;
}
function csrRead(addr: u32): u64 {
  switch (addr) {
    case 0x100: return mstatus & SSTATUS_MASK;
    case 0x104: return mie & (MIE_SSIE | MIE_STIE | MIE_SEIE);
    case 0x105: return stvec;
    case 0x140: return sscratch;
    case 0x141: return sepc;
    case 0x142: return scause;
    case 0x143: return stval;
    case 0x144: return computeMip() & (MIP_SSIP | MIP_STIP | MIP_SEIP);
    case 0x180: return satp;
    case 0x106: return scounteren;
    case 0x300: return mstatus;
    case 0x301: return (<u64>2 << 62) | (1 << 0) | (1 << 2) | (1 << 3) | (1 << 5) | (1 << 8) | (1 << 12);
    case 0x302: return medeleg;
    case 0x303: return mideleg;
    case 0x304: return mie;
    case 0x305: return mtvec;
    case 0x340: return mscratch;
    case 0x341: return mepc;
    case 0x342: return mcause;
    case 0x343: return mtval;
    case 0x344: return computeMip();
    case 0x306: return mcounteren;
    case 0xf14: case 0xf11: case 0xf12: case 0xf13: return 0;
    case 0xc00: case 0xc02: return instretLo;
    case 0xc01: return smpActive ? mtimeNow() : mtime; // rdtime — coherent shared clock only when ≥2 harts
    case 0x001: return fflags;
    case 0x002: return frm;
    case 0x003: return (frm << 5) | (fflags & 0x1f);
    default: trap(C_ILLEGAL, 0); return 0;
  }
}
function csrWrite(addr: u32, v: u64): void {
  switch (addr) {
    case 0x100: mstatus = (mstatus & ~SSTATUS_MASK) | (v & SSTATUS_MASK); return;
    case 0x104: { let m = MIE_SSIE | MIE_STIE | MIE_SEIE; mie = (mie & ~m) | (v & m); return; }
    case 0x105: stvec = v; return;
    case 0x140: sscratch = v; return;
    case 0x141: sepc = v & ~<u64>1; return;
    case 0x142: scause = v; return;
    case 0x143: stval = v; return;
    case 0x144: softSsip = (v & MIP_SSIP) != 0; return;
    case 0x180: { let mode = (v >> 60) & 0xf; if (mode == 0 || mode == 8) { satp = v; flushTlb(); } return; }
    case 0x106: scounteren = v; return;
    case 0x300: mstatus = v; return;
    case 0x302: medeleg = v; return;
    case 0x303: mideleg = v; return;
    case 0x304: mie = v & (MIE_SSIE | MIE_MSIE | MIE_STIE | MIE_MTIE | MIE_SEIE | MIE_MEIE); return;
    case 0x305: mtvec = v; return;
    case 0x340: mscratch = v; return;
    case 0x341: mepc = v & ~<u64>1; return;
    case 0x342: mcause = v; return;
    case 0x343: mtval = v; return;
    case 0x344: softSsip = (v & MIP_SSIP) != 0; return;
    case 0x306: mcounteren = v; return;
    case 0x001: fflags = v & 0x1f; markFp(); return;
    case 0x002: frm = v & 7; markFp(); return;
    case 0x003: fflags = v & 0x1f; frm = (v >> 5) & 7; markFp(); return;
    case 0x301: case 0xf14: case 0xc00: case 0xc01: case 0xc02: return;
    default: trap(C_ILLEGAL, 0);
  }
}

function doSystem(insn: u32, f3: u32, rd: u32, rs1: u32): void {
  if (f3 == 0) {
    let imm = (insn >> 20) & 0xfff;
    if (imm == 0x000) { if (priv == 1) { handleSbi(); return; } trap(priv == 3 ? C_ECALL_M : C_ECALL_U, 0); return; }
    if (imm == 0x001) { trap(C_BREAK, 0); return; }
    if (imm == 0x102) { sret(); return; }
    if (imm == 0x302) { mret(); return; }
    if (imm == 0x105) return; // WFI (nop) — park disabled per request; harts spin while idle
    if (((insn >> 25) & 0x7f) == 0x09) { flushTlb(); return; } // SFENCE.VMA
    trap(C_ILLEGAL, insn); return;
  }
  let csr = (insn >> 20) & 0xfff; let uimm: u64 = rs1;
  if (f3 == 1) { let t = rd != 0 ? csrRead(csr) : 0; if (trapped) return; csrWrite(csr, getX(rs1)); if (trapped) return; setX(rd, t); }
  else if (f3 == 2) { let t = csrRead(csr); if (trapped) return; if (rs1 != 0) { csrWrite(csr, t | getX(rs1)); if (trapped) return; } setX(rd, t); }
  else if (f3 == 3) { let t = csrRead(csr); if (trapped) return; if (rs1 != 0) { csrWrite(csr, t & ~getX(rs1)); if (trapped) return; } setX(rd, t); }
  else if (f3 == 5) { let t = rd != 0 ? csrRead(csr) : 0; if (trapped) return; csrWrite(csr, uimm); if (trapped) return; setX(rd, t); }
  else if (f3 == 6) { let t = csrRead(csr); if (trapped) return; if (rs1 != 0) { csrWrite(csr, t | uimm); if (trapped) return; } setX(rd, t); }
  else if (f3 == 7) { let t = csrRead(csr); if (trapped) return; if (rs1 != 0) { csrWrite(csr, t & ~uimm); if (trapped) return; } setX(rd, t); }
  else trap(C_ILLEGAL, insn);
}

// ===================================================================
// traps + interrupts
// ===================================================================
function doTrapDeleg(cause: i32, tval: u64, isInt: bool): void {
  let deleg = isInt ? mideleg : medeleg;
  let toS = priv <= 1 && ((deleg >> cause) & 1) == 1;
  if (toS) {
    sepc = pc; scause = (isInt ? CAUSE_INT : 0) | <u64>cause; stval = tval;
    let sie: u64 = (mstatus & MSTATUS_SIE) != 0 ? 1 : 0;
    mstatus = (mstatus & ~MSTATUS_SPIE) | (sie << 5); mstatus &= ~MSTATUS_SIE;
    mstatus = (mstatus & ~MSTATUS_SPP) | (<u64>(priv == 1 ? 1 : 0) << 8);
    let base = stvec & ~<u64>3; pc = (isInt && (stvec & 3) == 1) ? base + 4 * <u64>cause : base; priv = 1;
  } else {
    mepc = pc; mcause = (isInt ? CAUSE_INT : 0) | <u64>cause; mtval = tval;
    let mieB: u64 = (mstatus & MSTATUS_MIE) != 0 ? 1 : 0;
    mstatus = (mstatus & ~MSTATUS_MPIE) | (mieB << 7); mstatus &= ~MSTATUS_MIE;
    mstatus = (mstatus & ~MSTATUS_MPP) | (<u64>priv << 11);
    let base = mtvec & ~<u64>3; pc = (isInt && (mtvec & 3) == 1) ? base + 4 * <u64>cause : base; priv = 3;
  }
}
function mret(): void {
  let mpie: u64 = (mstatus & MSTATUS_MPIE) != 0 ? 1 : 0;
  mstatus = (mstatus & ~MSTATUS_MIE) | (mpie << 3); mstatus |= MSTATUS_MPIE;
  priv = <i32>((mstatus & MSTATUS_MPP) >> 11); mstatus &= ~MSTATUS_MPP; nextPc = mepc;
}
function sret(): void {
  let spie: u64 = (mstatus & MSTATUS_SPIE) != 0 ? 1 : 0;
  mstatus = (mstatus & ~MSTATUS_SIE) | (spie << 1); mstatus |= MSTATUS_SPIE;
  priv = (mstatus & MSTATUS_SPP) != 0 ? 1 : 0; mstatus &= ~MSTATUS_SPP; nextPc = sepc;
}
function tryInt(pend: u64, b: u64, cause: i32, mG: bool, sG: bool): bool {
  if ((pend & b) == 0) return false;
  let deleg = ((mideleg >> cause) & 1) == 1;
  if (deleg) { if (priv <= 1 && sG) { doTrapDeleg(cause, 0, true); return true; } }
  else if (mG) { doTrapDeleg(cause, 0, true); return true; }
  return false;
}
function takeInterrupt(): bool {
  if (mie == 0) return false; // no interrupts enabled — skip the whole check
  let pend = computeMip() & mie;
  if (pend == 0) return false;
  let mG = priv < 3 || (mstatus & MSTATUS_MIE) != 0;
  let sG = priv < 1 || (mstatus & MSTATUS_SIE) != 0;
  if (tryInt(pend, MIP_MEIP, I_M_EXT, mG, sG)) return true;
  if (tryInt(pend, MIP_MSIP, I_M_SOFT, mG, sG)) return true;
  if (tryInt(pend, MIP_MTIP, I_M_TIMER, mG, sG)) return true;
  if (tryInt(pend, MIP_SEIP, I_S_EXT, mG, sG)) return true;
  if (tryInt(pend, MIP_SSIP, I_S_SOFT, mG, sG)) return true;
  if (tryInt(pend, MIP_STIP, I_S_TIMER, mG, sG)) return true;
  return false;
}

// ===================================================================
// SBI (in-module)
// ===================================================================
@inline function sbiSetTimer(t: u64): void { sbiTimecmp = t; timerArmed = true; softStip = false; }
function sbiSupported(eid: u64): bool { return eid == 0x10 || eid == 0x54494d45 || eid == 0x735049 || eid == 0x52464e43 || eid == 0x48534d || eid == 0x53525354 || eid == 0x4442434e || eid == 0x00 || eid == 0x01 || eid == 0x02 || eid == 0x08; }
function handleSbi(): void {
  let eid = getX(17), fid = getX(16), a0 = getX(10);
  let err: u64 = 0, val: u64 = 0;
  if (eid == 0x01) consoleOut(<i32>(a0 & 0xff));
  else if (eid == 0x02) err = rxEmpty() ? <u64>-1 : <u64>rxPop();
  else if (eid == 0x00) sbiSetTimer(a0);
  else if (eid == 0x08) halted = true;
  else if (eid == 0x54494d45) sbiSetTimer(a0);
  else if (eid == 0x735049) { // sbi_send_ipi(a0=hart_mask, a1=hart_mask_base) → set targets' SSIP
    let mask = getX(10), base = getX(11);
    for (let h = 0; h < 8; h++) { if ((mask & (<u64>1 << h)) != 0) { let t = <i32>base + h; if (t >= 0 && t < 8) sendIpi(t); } }
  }
  else if (eid == 0x52464e43) { // RFENCE: remote_fence_i / sfence_vma[_asid] — flush targets' TLBs
    let mask = getX(10), maskBase = getX(11);
    for (let h = 0; h < 8; h++) {
      let inMask = maskBase == <u64>-1 || ((maskBase <= <u64>h) && ((mask & (<u64>1 << <i32>(<u64>h - maskBase))) != 0));
      if (inMask) flushHartTlb(h);
    }
  }
  else if (eid == 0x53525354) halted = true;
  else if (eid == 0x48534d) { // HSM
    if (fid == 0) { // hart_start(a0=hartid, a1=start_addr, a2=opaque)
      let tgt = <i32>a0;
      if (tgt >= 0 && tgt < 8 && hsmStatus(tgt) == HSM_STOPPED) {
        let base = HSM_BASE + <usize>tgt * HSM_STRIDE;
        store<u64>(base + 8, getX(11)); store<u64>(base + 16, getX(12));
        hsmSetStatus(tgt, HSM_START_PENDING); // notifies the parked hart
        smpActive = true; // a 2nd hart is coming up → enable the SMP coherence costs
      } else err = <u64>-6; // SBI_ERR_ALREADY_AVAILABLE
    } else if (fid == 1) { hsmSetStatus(hartId, HSM_STOPPED); } // hart_stop(self) → run() will yield
    else if (fid == 2) { val = (a0 >= 0 && a0 < 8) ? <u64>hsmStatus(<i32>a0) : <u64>-3; } // hart_get_status
    else if (fid == 3) { } // hart_suspend → no-op success
    else err = <u64>-3;
  }
  else if (eid == 0x4442434e) {
    let a1 = getX(11), a2 = getX(12);
    if (fid == 0) { let n = <i32>(a0 & MASK32); let base = (a2 << 32) | (a1 & MASK32); for (let i = 0; i < n; i++) { let c = busLoad(base + i, 1, C_LOAD_ACCESS); consoleOut(<i32>c); } val = a0; }
    else if (fid == 2) consoleOut(<i32>(a0 & 0xff));
  }
  else if (eid == 0x10) { if (fid == 0) val = 0x01000000; else if (fid == 3) val = sbiSupported(a0) ? 1 : 0; }
  else err = <u64>-2;
  setX(10, err); setX(11, val);
}

// ===================================================================
// step + run
// ===================================================================
function stepOne(): void {
  trapped = false;
  let p = pc;
  if ((p & 1) != 0) { doTrapDeleg(C_INSN_MISALIGNED, p, false); return; }
  let lo = fetch16(p);
  if (trapped) { doTrapDeleg(trapCause, trapTval, false); return; }
  let insn: u32; let len: u64;
  if ((lo & 3) == 3) { let hi = fetch16(p + 2); if (trapped) { doTrapDeleg(trapCause, trapTval, false); return; } insn = lo | (hi << 16); len = 4; }
  else { insn = expandC(lo); if (trapped) { doTrapDeleg(trapCause, trapTval, false); return; } len = 2; }
  nextPc = p + len;
  execute(insn);
  if (trapped) { doTrapDeleg(trapCause, trapTval, false); return; }
  pc = nextPc; instretLo++;
}

export function run(maxInsns: u32, ticks: u64): i32 {
  if (hsmStatus(hartId) != HSM_STARTED) return 0; // STOPPED/parked hart doesn't execute (M5c.2)
  mtime = atomic.load<u64>(MTIME_ADDR); // M5c.3: adopt the shared clock (other harts' advances)
  if (atomic.xchg<u32>(IPI_BASE + <usize>hartId * 4, 0) != 0) softSsip = true; // consume a pending IPI
  let owner = hartId == 0; // M5d: device-IRQ sampling is owned by hart 0 (devices route to its
  for (let n: u32 = 0; n < maxInsns; n++) { // PLIC context); avoids a per-instruction RMW race on the pending bitmap
    mtime += ticks;
    if (timerArmed && mtime >= sbiTimecmp) softStip = true;
    if (owner) {
      plicSetPending(10, uartIrq());
      plicSetPending(VIRTIO_NET_IRQ, vnIrqPending());
      plicSetPending(VIRTIO_BLK_IRQ, vbIrqPending());
      plicSetPending(VIRTIO_9P_IRQ, vp9IrqPending());
    }
    if (takeInterrupt()) continue;
    stepOne();
    if (halted) { mtimePublish(mtime); return 1; }
    if (wfiIdle) { wfiIdle = false; mtimePublish(mtime); return 2; } // idle → let the worker park (wake on IPI/timer)
  }
  mtimePublish(mtime); // M5c.3/d: publish the shared clock (monotonic)
  return 0;
}

// ===================================================================
// exports for the JS host
// ===================================================================
// init() = the BOOT hart (hartId 0): shared-once init (memory sizing + device defaults)
// PLUS its own per-hart init. Secondary harts (M5c) call initHart(hid) — per-hart only.
export function init(memMiB: i32): void {
  let bytes = <usize>memMiB * 1024 * 1024;
  let need = <i32>((RAM_BASE + bytes + 0xffff) >> 16);
  let have = <i32>memory.size();
  if (need > have) memory.grow(need - have);             // shared: size the guest RAM
  setNetMac(0x52, 0x54, 0x00, 0x12, 0x34, 0x56);         // shared: default NIC MAC
  initHart(0, memMiB);                                   // hart 0's per-hart state
}
// Per-hart init (the memory layout is the same for every hart). Sets `hartId` +
// register/TLB bases, resets them, marks the hart STARTED (hart 0) or STOPPED (others).
// Shared state — guest RAM, device control block — is NOT touched (init'd once by hart 0).
export function initHart(hid: i32, memMiB: i32): void {
  RAM_BYTES = <usize>memMiB * 1024 * 1024; DRAM_END = DRAM_BASE + RAM_BYTES;
  setHartBases(hid);
  for (let i = 0; i < 32; i++) { setX(i, 0); setF(i, 0); }
  flushTlb();
  hsmSetStatus(hid, hid == 0 ? HSM_STARTED : HSM_STOPPED);
}
// Worker-facing HSM (M5c.2): after the parked worker's Atomics.wait wakes (status went
// START_PENDING), it calls wakeHart() to begin executing at the SBI-supplied entry.
export function wakeHart(): void {
  let base = HSM_BASE + <usize>hartId * HSM_STRIDE;
  pc = load<u64>(base + 8);
  setX(10, <u64>hartId);     // a0 = hartid
  setX(11, load<u64>(base + 16)); // a1 = opaque
  medeleg = 0xb1ff; mideleg = 0x222; // SBI gives each hart S-mode trap delegation (cf. setupBoot)
  priv = 1;                  // S-mode
  smpActive = true;          // this secondary hart runs in parallel → SMP coherence on
  hsmSetStatus(hartId, HSM_STARTED);
}
export function hartStatus(): i32 { return hsmStatus(hartId); }
export function hsmStatusOffset(): i32 { return <i32>(HSM_BASE + <usize>hartId * HSM_STRIDE); }
export function setReg(i: i32, v: u64): void { setX(i, v); }
export function getReg(i: i32): u64 { return getX(i); }
export function setPc(v: u64): void { pc = v; }
export function getPc(): u64 { return pc; }
export function setPriv(p: i32): void { priv = p; }
export function setMedeleg(v: u64): void { medeleg = v; }
export function setMideleg(v: u64): void { mideleg = v; }
export function pushRx(b: i32): void { rxPush(b); }
export function getMtime(): u64 { return mtime; }
export function isHalted(): bool { return halted; }
export function ramBaseAddr(): i32 { return <i32>RAM_BASE; }
export function dramBaseAddr(): u64 { return DRAM_BASE; }

// ===================================================================
// VM snapshot (M4) — serialize all CPU + device state to STATE_BUF so JS can pair
// it with the guest RAM (the linear-memory region) for a resume-not-reboot restore.
// The TLB is a cache (rebuilt from satp on restore); scratch arrays are transient.
// ===================================================================
let stCur: usize = 0;
@inline function wv(v: u64): void { store<u64>(STATE_BUF + stCur, v); stCur += 8; }
@inline function rv(): u64 { let v = load<u64>(STATE_BUF + stCur); stCur += 8; return v; }

export function stateBufPtr(): i32 { return <i32>STATE_BUF; }

export function saveState(): i32 {
  stCur = 0;
  for (let i = 0; i < 32; i++) wv(getX(i));
  for (let i = 0; i < 32; i++) wv(getF(i));
  wv(pc); wv(<u64>priv); wv(instretLo);
  wv(mstatus); wv(medeleg); wv(mideleg); wv(mie); wv(mtvec); wv(mscratch); wv(mepc); wv(mcause); wv(mtval); wv(mcounteren);
  wv(stvec); wv(sscratch); wv(sepc); wv(scause); wv(stval); wv(satp); wv(scounteren);
  wv(fflags); wv(frm); wv(reservation); wv(reservationVal); wv(reservationValid ? 1 : 0);
  wv(timerArmed ? 1 : 0); wv(softStip ? 1 : 0); wv(softSsip ? 1 : 0); wv(halted ? 1 : 0); wv(<u64>haltCode);
  wv(mtime); wv(sbiTimecmp);
  wv(<u64>D.uIer); wv(<u64>D.uLcr); wv(<u64>D.uMcr); wv(<u64>D.uScr); wv(<u64>D.uDll); wv(<u64>D.uDlm); wv(D.uThrInt != 0 ? 1 : 0);
  wv(<u64>D.rxHead); wv(<u64>D.rxTail);
  for (let i = 0; i < 1024; i++) { store<u8>(STATE_BUF + stCur, <u8>rxbuf(i)); stCur += 1; }
  for (let i = 0; i < 128; i++) wv(<u64>plicPrio(i));
  for (let i = 0; i < 4; i++) wv(<u64>plicPend(i));
  for (let i = 0; i < 32; i++) wv(<u64>plicEnable(i));
  for (let i = 0; i < 8; i++) wv(<u64>plicThresh(i));
  for (let i = 0; i < 32; i++) wv(<u64>plicClaimed(i));
  wv(<u64>D.vnStatus); wv(<u64>D.vnDevFeatSel); wv(<u64>D.vnDrvFeatSel); wv(<u64>D.vnQueueSel); wv(<u64>D.vnInt);
  for (let i = 0; i < 2; i++) { wv(<u64>vnNum(i)); wv(<u64>vnReady(i)); wv(vnDesc(i)); wv(vnDriver(i)); wv(vnDevice(i)); wv(<u64>vnLastAvail(i)); }
  for (let i = 0; i < 6; i++) wv(<u64>macByte(i));
  wv(<u64>D.vbStatus); wv(<u64>D.vbDevFeatSel); wv(<u64>D.vbQueueSel); wv(<u64>D.vbInt); wv(<u64>D.vbNum); wv(<u64>D.vbReady); wv(<u64>D.vbLastAvail);
  wv(D.vbDesc); wv(D.vbDriver); wv(D.vbDevice); wv(D.vbCapacity);
  wv(<u64>D.vp9Status); wv(<u64>D.vp9DevFeatSel); wv(<u64>D.vp9Num); wv(<u64>D.vp9Ready); wv(<u64>D.vp9LastAvail); wv(<u64>D.vp9Int);
  wv(D.vp9Desc); wv(D.vp9Driver); wv(D.vp9Device); wv(<u64>D.vp9Present);
  return <i32>stCur;
}

export function loadState(): void {
  stCur = 0;
  for (let i = 0; i < 32; i++) setX(i, rv());
  for (let i = 0; i < 32; i++) setF(i, rv());
  pc = rv(); priv = <i32>rv(); instretLo = rv();
  mstatus = rv(); medeleg = rv(); mideleg = rv(); mie = rv(); mtvec = rv(); mscratch = rv(); mepc = rv(); mcause = rv(); mtval = rv(); mcounteren = rv();
  stvec = rv(); sscratch = rv(); sepc = rv(); scause = rv(); stval = rv(); satp = rv(); scounteren = rv();
  fflags = rv(); frm = rv(); reservation = rv(); reservationVal = rv(); reservationValid = rv() != 0;
  timerArmed = rv() != 0; softStip = rv() != 0; softSsip = rv() != 0; halted = rv() != 0; haltCode = <i32>rv();
  mtime = rv(); sbiTimecmp = rv();
  D.uIer = <i32>rv(); D.uLcr = <i32>rv(); D.uMcr = <i32>rv(); D.uScr = <i32>rv(); D.uDll = <i32>rv(); D.uDlm = <i32>rv(); D.uThrInt = rv() != 0 ? 1 : 0;
  D.rxHead = <i32>rv(); D.rxTail = <i32>rv();
  for (let i = 0; i < 1024; i++) { setRxbuf(i, load<u8>(STATE_BUF + stCur)); stCur += 1; }
  for (let i = 0; i < 128; i++) setPlicPrio(i, <u32>rv());
  for (let i = 0; i < 4; i++) setPlicPend(i, <u32>rv());
  for (let i = 0; i < 32; i++) setPlicEnable(i, <u32>rv());
  for (let i = 0; i < 8; i++) setPlicThresh(i, <u32>rv());
  for (let i = 0; i < 32; i++) setPlicClaimed(i, <u32>rv());
  D.vnStatus = <u32>rv(); D.vnDevFeatSel = <u32>rv(); D.vnDrvFeatSel = <u32>rv(); D.vnQueueSel = <u32>rv(); D.vnInt = <u32>rv();
  for (let i = 0; i < 2; i++) { setVnNum(i, <u32>rv()); setVnReady(i, <u32>rv()); setVnDesc(i, rv()); setVnDriver(i, rv()); setVnDevice(i, rv()); setVnLastAvail(i, <u32>rv()); }
  for (let i = 0; i < 6; i++) store<u32>(O_MAC + (<usize>i << 2), <u32>rv());
  D.vbStatus = <u32>rv(); D.vbDevFeatSel = <u32>rv(); D.vbQueueSel = <u32>rv(); D.vbInt = <u32>rv(); D.vbNum = <u32>rv(); D.vbReady = <u32>rv(); D.vbLastAvail = <u32>rv();
  D.vbDesc = rv(); D.vbDriver = rv(); D.vbDevice = rv(); D.vbCapacity = rv();
  D.vp9Status = <u32>rv(); D.vp9DevFeatSel = <u32>rv(); D.vp9Num = <u32>rv(); D.vp9Ready = <u32>rv(); D.vp9LastAvail = <u32>rv(); D.vp9Int = <u32>rv();
  D.vp9Desc = rv(); D.vp9Driver = rv(); D.vp9Device = rv(); D.vp9Present = <u32>rv();
  flushTlb();
}
