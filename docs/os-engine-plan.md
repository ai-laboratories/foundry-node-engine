# FoundryOS Engine — Implementation Plan & Specification

> **Status:** **M0–M2 DONE** — the clean-room engine **boots stock riscv64 Linux
> 6.11 + BusyBox to an interactive shell** (TS reference + a ~17× AssemblyScript→WASM
> core; see [M0](./os-engine-M0.md)/[M1](./os-engine-M1.md)/[M2](./os-engine-M2.md)
> and "Implementation reality" below for the **as-built** stack). M3+ planned. This
> remains the Team-A clean-room document: it defines *what* was built and *from
> which public specs*, so the engine is provably independent of any proprietary one.
>
> **Goal:** a clean‑room, FlowFoundry‑owned WebAssembly **OS engine** that boots a
> real, unmodified Linux kernel in a Web Worker — reaching at least CheerpOS
> parity (real userland + console + persistent disk in the browser tab) — wired
> into FoundryNodeEngine's existing cross‑origin‑isolated worker stack. The
> product model becomes **dual**: *JS‑in‑worker* (FNE today) **+** *OS‑in‑worker*
> (this engine).
>
> **Non‑goals (v1 = M0–M4):** x86 binary compatibility, a JIT, SMP, GUI/framebuffer.
> **Upgraded for M5:** **SMP is now in scope** — M5 delivers **true‑parallel** multi‑hart
> (≥2 host threads / shared wasm memory / real atomics), VMs **default to 2 vCPUs**. See
> [os-engine-M5.md](./os-engine-M5.md). (x86‑64 + JIT remain M5 too.)

---

## 0. Provenance & licensing guardrails (non‑negotiable)

These rules are what make the result licensable. Violating any one of them
poisons the clean‑room IP claim.

1. **Public specs only.** Every behaviour is implemented from open standards
   (listed in §3). No proprietary source is read to implement anything.
2. **CheerpX is quarantined.** `cheerpos/cxcore.js`, `cheerpos/cxcore.wasm`,
   `cheerpos/cx.js` are kept **only** as a runnable reference demo. Their
   internals are never read by anyone who writes engine code. (CheerpX is
   proprietary; reverse‑engineering it would create a derivative work and breach
   its licence.)
3. **Reference emulators are black‑box oracles only.** TinyEMU (MIT), v86 (BSD),
   and QEMU may be *run* to compare observable output (console/trace diff). Their
   source is **not** read to write ours. (They're MIT/BSD, so legal even to fork —
   but forking would forfeit "100% own IP", which is the chosen goal.)
4. **Guest images are separate, third‑party OSS.** The Linux kernel (GPLv2),
   busybox/musl/glibc, etc. are **loaded at runtime**, distributed under their own
   licences — exactly like QEMU or CheerpX loading a distro image. They are not
   part of the engine's IP. (`loading ≠ linking`.)
5. **Standard test vectors are fine.** The official `riscv-tests` suite and the
   RISC‑V ISA conformance vectors are permissively licensed and are the intended
   way to validate an independent implementation.

---

## 1. Locked decisions

Decisions 1–7 were locked earlier in planning; 8–18 are the additional decisions
this document resolves so implementation is unblocked.

| # | Decision | Choice | Why |
|---|---|---|---|
| 1 | Emulation model | **Full‑machine** (boot a real kernel), **not** syscall emulation | The real kernel provides syscalls/TLS/ext4/signals; avoids CheerpX's hardest subsystem (the i386 `%gs`/TLS path that stalled the cheerpos demo). |
| 2 | First ISA | **RISC‑V RV64GC** | Clean ISA, smallest device set, real 64‑bit Linux + glibc/musl. x86‑64 is deferred to M5. |
| 3 | Knowledge source | **Public specs**; reference emulators as oracles | Clean‑room provenance (§0). |
| 4 | Build vs fork | **Build from scratch** (own IP), not fork MIT/BSD | User chose pristine ownership over time‑to‑demo. |
| 5 | Core language | **AssemblyScript → `wasm32`** for the **whole machine** (CPU + MMU + FPU + UART/PLIC/CLINT); **TypeScript** for the loader + boot glue. A **TypeScript BigInt interpreter** (`cpu.ts`) is the readable reference + unit‑test target. | No Rust toolchain in‑sandbox; AS is TS‑syntax with native `i64` — the BigInt tax was *the* bottleneck, so the TS core ported ~1:1 and runs **~17× faster (≈28 MIPS)**. Devices live in‑module so the per‑instruction interrupt check stays native. *(Original plan said Rust→wasm; superseded.)* |
| 6 | First guest image | **buildroot riscv64** → Alpine riscv64 → Debian 13 riscv64 | Smallest first boot; musl sidesteps glibc‑TLS; Debian = full distro. |
| 7 | Home + reuse | New **`src/os/`** subsystem reusing FNE's worker stack | ~80% of host plumbing already exists (§2). |
| 8 | **Machine layout** | Follow the **QEMU `virt`** memory map + device set | Stock kernels/DTBs "just work"; makes the QEMU diff‑oracle apples‑to‑apples. |
| 9 | **Firmware / SBI** | **Own minimal SBI shim**; emulate M/S/U; boot kernel in S‑mode | Keeps the whole boot path own‑IP; SBI is a tiny call interface; avoids bundling OpenSBI. (Fallback: OpenSBI is BSD‑2 and shippable if ever needed.) |
| 10 | **Harts** | **Single hart** for v1 (M0–M4); **M5 upgrades to true‑parallel SMP, default 2 vCPUs** | v1 eliminated SMP atomics/RFENCE/IPI complexity to reach a Linux boot fast. **M5 reverses this**: real multithreading — ≥2 harts on ≥2 Web‑Worker threads sharing one wasm memory, real LR/SC+AMO atomics, device state moved to a shared control block, SBI HSM bring‑up, per‑hart PLIC contexts, N‑CPU DTB. NOT time‑sliced (that gives no speedup). See [os-engine-M5.md](./os-engine-M5.md) §1–§5. |
| 11 | **Run‑loop ownership** | The **WASM core owns the inner loop AND the devices**, runs an instruction budget per `run(n)` call; only `consoleOut` crosses to JS | Keeps the *entire* hot path — incl. the per‑instruction interrupt check — native; guest RAM is WASM linear memory. *(Original plan exited to JS for MMIO; moving devices in‑module was the 2.8→28 MIPS fix.)* |
| 12 | **Execution tier** | **Interpreter only** in v1; block‑translation JIT deferred to M5 | An interpreter boots Linux (JSLinux proves it). Add JIT only if throughput demands. |
| 13 | **Disk model** | **Raw block device**: immutable base via HTTP **byte‑range** + **copy‑on‑write sector overlay** in IndexedDB | The CheerpOS disk model, clean‑room. Filesystem (ext4/squashfs) is the guest's concern. |
| 14 | **Block transport** | **SAB sync‑channel**, main‑thread‑served — identical to `vfs-bridge` | Proven pattern; a cache miss blocks the hart like a real slow disk (acceptable v1; async overlap is a v2 optimisation). |
| 15 | **Console transport** | **`postMessage`** (TX batched per frame; RX into the UART FIFO) | Low‑bandwidth, async‑friendly; no SAB needed for the tty. |
| 16 | **Persistence** | **Disk overlay** persisted at M3; **full RAM/CPU snapshot** deferred to M4 (behind a flag) | Overlay is sparse + cheap; a 256 MiB RAM snapshot is heavy. |
| 17 | **Networking** | **Deferred to M4**: virtio‑net → worker NAT → browser `fetch` (HTTP/HTTPS egress); WebSocket relay optional | Design the seam now, build later. Flag: a clean‑room L4 NAT (own IP) vs. an Apache‑2 dep (shippable, not "own"). |
| 18 | **Public API** | A **separate `FoundryOsEngine` facade** (parallel to `FoundryNodeEngine`), both reusing `src/threading` | The raw‑byte console lifecycle differs enough from `run`/`spawn` to warrant its own facade. |

Two of these the user may still want to veto; absent a veto, implementation
proceeds as written: **#9 (own SBI shim vs. bundle OpenSBI)** and **#17 (own NAT
vs. Apache‑2 networking dep)**.

### Implementation reality — the exact stack we built (M0–M2)

The plan above is the original design; this is **what shipped** (the rows tagged
"superseded"/"as built" reflect it). The single source of truth for the engine:

- **Two engines, one clean-room codebase.** A **TypeScript BigInt interpreter**
  (`src/os/machines/rv64/cpu.ts` + `mmu/fpu/sbi/dtb/boot.ts`) is the *readable
  reference* and the unit-test target (42 rv64 tests). The **AssemblyScript→WASM
  core** (`asm/rv64.ts` → `rv64-core.wasm`, driven by `wasm-cpu.ts`) is the
  *production-speed* path — the **whole machine** (CPU + Sv39 MMU + FPU + CSRs +
  traps + SBI + UART + PLIC) in one 15.8 KB module, native `i64`, guest RAM in
  linear memory, only `consoleOut` crossing to JS. **≈28 MIPS, boots stock Linux
  6.11 + BusyBox to an interactive shell in ~10 s.**
- **AssemblyScript, not Rust** (decision #5, superseded): no Rust toolchain
  in-sandbox; AS gives native i64 + ~1:1 port from the TS. `pnpm build:wasm`.
- **SBI: our own** (decision #9, as designed) — Base/TIME/IPI/RFENCE/HSM/SRST +
  **DBCN** + legacy console, intercepting ecall-from-S. No OpenSBI bundled.
- **Boot = initramfs in RAM, no virtio** (refines decisions #13/#14 for M2): the
  BusyBox rootfs is an initramfs the kernel finds via the DTB; `wasm-cpu.ts` loads
  `Image`+DTB+initramfs directly into WASM memory. The **M0 SAB block-channel +
  `BlockDevice`** remain in use for the stub/M1 backends and are the path for
  **virtio-blk persistent disk → M4**. (So `coreWasmUrl` in §3.10 is now the
  `rv64-core.wasm` URL.)
- **Two boot entry points, now unified at the worker (✅ M3 piece done):**
  `bootLinuxWasm()` is the standalone/direct path, **and** `"rv64-wasm"` is a worker
  backend — `FoundryOsEngine.boot({ backend: "rv64-wasm", coreWasm, kernelImage,
  initramfs })` → `OsVmHost` → `os-worker`'s `createWasmMachine` boots the kernel
  **inside the FNE worker**, console bridged through `onStdout`/`bindTerminal` (→
  xterm), reusing all the M0 plumbing. Boots to a shell in ~10 s through the worker;
  a guarded integration test (`rv64-wasm-boot.test.ts`) proves it (skips in CI when
  the gitignored image is absent).
- **CI unit tests for the M2 subsystems:** Sv39 MMU, S/U + delegation + SRET, the
  FPU, and SBI dispatch (`rv64-{mmu,priv,fpu,sbi}.test.ts`, 23 tests) — on top of the
  42 M1 ISA tests and the boot-to-shell integration proof.
- **Guest image:** a downloaded **stock** riscv64 Linux 6.11 `Image` + BusyBox
  initramfs (not committed; `test-images/` is gitignored). Validated against the
  in-sandbox **`qemu-system-riscv64 -machine virt`** oracle.

---

## 2. Architecture & the dual model

```
┌─ cross-origin-isolated page (COOP: same-origin, COEP: require-corp/credentialless) ─┐
│                                                                                     │
│   xterm ──TerminalSession──┬─► "js" → FNE Node runtime          (today, unchanged)  │
│                            └─► "os" → FoundryOsEngine            (NEW)               │
│                                          │ postMessage + SAB                         │
│   ┌───────────────────────────────────────▼─────────────────────────────────────┐  │
│   │  OS Worker  (src/os/os-worker.ts)                                             │  │
│   │     vm/machine.ts ── rv64-core.wasm (RV64GC CPU)  +  MMIO devices               │  │
│   │       UART16550 ─► console bytes ──┐        virtio-blk ─► sector reads ──┐     │  │
│   │       CLINT/PLIC (timer+irq)       │        (SBI shim in M-mode)         │     │  │
│   └────────────────────────────────────┼──────────────────────────────────────┼────┘  │
│        console-bridge (postMessage) ◄──┘          block-channel (SAB) ◄─────────┘     │
│              │                                          │                             │
│        xterm I/O                              block-device.ts:                        │
│                                               base image (byte-range fetch, cached)   │
│                                               + COW sector overlay → IndexedDB        │
└───────────────────────────────────────────────────────────────────────────────────────┘
```

**Reuse map** — the OS engine stands on FNE primitives that already exist:

| OS‑engine need | Reused FNE primitive | File |
|---|---|---|
| Create a worker from source, env‑neutral | `createInlineWorker` / `WORKER_BOOTSTRAP` | `src/threading/inline-worker.ts` |
| Synchronous cross‑thread reads (block on `Atomics.wait`, main serves with `Atomics.waitAsync`) | the sync‑channel | `src/threading/sync-channel.ts` |
| "Main serves a worker's sync requests over SAB" server | `startVfsServer` shape → `block-channel` | `src/threading/vfs-bridge.ts` |
| Spawn/track/kill a worker runtime + pool | `ProcessManager` shape | `src/threading/process-manager.ts` |
| Byte‑range disk fetch | range‑aware fetch | `src/helpers/fetch.ts` |
| COW overlay persisted in IndexedDB + LRU | `IndexedDbSnapshotStore` | `src/sdk/persistence.ts` |
| xterm binding + an `os`/`linux` command | `TerminalSession.registerCommand` (prototyped in `cheerpos/index.html`) | `src/sdk/terminal.ts` |
| Guest net → browser fetch (M4) | request proxy + server registry + `allowedFetchDomains` | `src/request-proxy.ts`, `src/polyfills/net/server-registry.ts` |
| COOP/COEP + SAB guard | isolation helpers + `canUseSyncChannel()` | `src/integrations/headers.ts` |

**Bonus capability (M4):** a `virtio-9p` device can mount FNE's `MemoryVolume`
**inside** the Linux guest — files written by the Node runtime appear in the
Linux VM and vice‑versa. CheerpOS never had this; it falls out of the shared‑page
architecture for free.

---

## 3. Technical specification

### 3.1 Machine model & physical memory map (QEMU `virt`)

Little‑endian. One hart. MMIO follows the QEMU `virt` board so stock kernels/DTBs
match:

| Base | Size | Region |
|---|---|---|
| `0x0000_1000` | 4 KiB | boot ROM / reset vector (jumps to firmware) |
| `0x0010_0000` | — | `virt` test/finisher (poweroff/reboot signal) |
| `0x0200_0000` | 64 KiB | **CLINT** (`msip`, `mtimecmp`, `mtime`) |
| `0x0C00_0000` | 64 MiB | **PLIC** |
| `0x1000_0000` | 256 B | **UART0** (NS16550) |
| `0x1000_1000` | 4 KiB × N | **virtio‑mmio** slots (blk, then net@M4, 9p@M4) |
| `0x8000_0000` | `memMiB` | **DRAM** (firmware shim → kernel `Image` → DTB → initrd) |

### 3.2 CPU core — RV64GC

- **Extensions:** I, M, A, F, D, C, `Zicsr`, `Zifencei` (= "GC"). Stock distro
  images assume hard‑float, so F/D are in scope from the start (sequenced after
  the integer core, before the first stock‑image boot).
- **Privilege modes:** M, S, U. Full CSR file for each. `misa`, `mstatus/sstatus`,
  `mtvec/stvec`, `mepc/sepc`, `mcause/scause`, `medeleg/mideleg`, `mie/sie`,
  `mip/sip`, `satp`, `mscratch/sscratch`, `mtval/stval`, counters.
- **Traps:** precise; exception + interrupt delegation (`medeleg`/`mideleg`) so
  the kernel takes S‑mode traps directly.
- **MMU:** **Sv39** (3‑level, 39‑bit VA) with a software TLB; A/D bit updates;
  `SFENCE.VMA`. (Sv48 later.)
- **Atomics:** LR/SC + AMO* (single‑hart: SC always succeeds if the reservation
  is intact).
- **Decode/execute:** the WASM core (AssemblyScript) owns the run loop executing an
  instruction budget per `run(n)` call (decision #11); only `consoleOut` crosses to
  JS. The TS reference shares the structure, using a `trapped` flag in place of
  AssemblyScript's missing exceptions.

### 3.3 SBI shim (our minimal firmware, in M‑mode)

A reset stub at `0x0000_1000` sets up M‑mode and enters the kernel `Image` in
S‑mode (a0 = hartid, a1 = DTB addr). `ecall` from S‑mode traps to M‑mode, where
the shim services SBI:

- **Legacy (v0.1):** `set_timer`, `console_putchar`, `console_getchar`,
  `shutdown`. (IPI/fence calls are no‑ops on a single hart.)
- **v0.2+ extensions:** `base` (probe), `TIME` (`set_timer`), `IPI` (no‑op),
  `RFENCE` (no‑op), `HSM` (single‑hart trivial), `SRST` (system reset → `exit`).
- Console SBI is routed to the same byte stream as the UART (the early kernel
  uses SBI console before the 8250 driver is up).

### 3.4 Devices

- **UART (NS16550):** RBR/THR, IER, IIR/FCR, LCR, LSR, with an RX FIFO + THR‑empty
  IRQ wired to the PLIC. TX bytes → console bridge; RX from console bridge → FIFO.
- **CLINT:** `mtime` (monotonic guest clock, §3.8), `mtimecmp` (timer IRQ),
  `msip` (unused single‑hart).
- **PLIC:** priority/pending/enable/claim/complete for UART + virtio sources.
- **virtio‑mmio (v2) blk:** standard descriptor table + avail/used rings; request
  header `{type, reserved, sector}` + data + 1‑byte status; serviced via the
  block backend (§3.5); completion raises the device's PLIC IRQ.
- **virtio‑net (M4), virtio‑9p (M4):** same virtio‑mmio framework.

### 3.5 Block device & disk

- **Base image:** raw sectors (512 B), immutable, fetched lazily by **HTTP
  byte‑range** (`src/helpers/fetch.ts`) and cached in the worker (LRU).
- **Overlay:** **copy‑on‑write** sector map; writes go to the overlay only. The
  overlay is sparse (touched sectors), persisted to **IndexedDB** under
  `persistKey` (`src/sdk/persistence.ts`). Read = overlay sector if present, else
  base sector.
- **Transport (decision #14):** the in‑worker virtio‑blk backend requests
  cache‑miss sectors over a **SAB sync‑channel** identical to `vfs-bridge`; the
  main thread serves them (`serveSyncChannelAsync`) by merging base+overlay. The
  hart blocks during a miss (like a real disk); async overlap is a v2 item.
- **Range encoding (CheerpOS lesson):** the base image is fetched with byte ranges
  encoded **both** as query params (`?s=<start>&e=<end>`, inclusive) **and** the
  HTTP `Range` header. CheerpX uses the query‑param form because a service worker or
  CDN can strip/mangle `Range` — and FNE's *own* preview service worker sits in that
  request path, so the query‑param form is the SW‑proof default. The serving side
  must emit `Accept‑Ranges: bytes`, `206`/`416`, correct `Content‑Range`, and
  `application/octet-stream` (see `cheerpos/serve.py` for the reference behaviour).
- **Channel ops:** `READ {lba,count} → bytes`, `WRITE {lba,bytes} → ok`,
  `FLUSH → ok`.

### 3.6 Console bridge

Raw, bidirectional bytes (no cooked mode — the guest tty driver owns line
discipline). UART TX → `postMessage` (coalesced per animation frame on the main
side, mirroring the example's batched logger) → `onStdout`. xterm input →
`postMessage` → pushed into the UART RX FIFO + RX IRQ. `resize(cols,rows)` is
advisory (passed via boot env / a later virtio‑console).

### 3.7 Boot protocol

1. Load firmware shim at `0x0000_1000`.
2. Load kernel **`Image`** (uncompressed `arch/riscv/boot/Image`) at
   `0x8020_0000`.
3. Load **DTB** (prebuilt at build time to match §3.1) near the top of DRAM;
   patch `bootargs` (`cmdline`) and, if an initrd is present,
   `chosen/linux,initrd-{start,end}`.
4. Optional **initramfs** loaded where the DTB points.
5. Enter the kernel in **S‑mode**: `a0 = 0` (hartid), `a1 = <DTB phys addr>`.

### 3.8 Time model

`mtime` advances from a monotonic base calibrated to wall‑clock, incremented per
retired‑instruction quantum, so timer interrupts fire and the clock is
snapshot‑safe and roughly reproducible. `WFI` fast‑forwards `mtime` to the next
`mtimecmp` instead of busy‑spinning.

### 3.9 Worker host & lifecycle

`os-vm-host.ts` (main thread) — analog of `process-manager.ts`:
1. `createInlineWorker(osWorkerSrc)`; post `__fpInit` with the block SAB channel +
   config (URLs, `memMiB`, `cmdline`, `coreWasmUrl`).
2. Worker replies `ready` → host posts `start`.
3. Wire `stdout`/`exit`/`ready`/(M4)`server-listening`; expose `kill()`,
   `snapshot()`, `reset()`.
4. `block-device.ts` serves the block channel; the VFS‑change/server bridges from
   `process-manager.ts` are reused verbatim for the M4 network path.

### 3.10 Public API

```ts
export interface OsBootOptions {
  kernelUrl: string;          // raw uncompressed Image
  dtbUrl?: string;            // prebuilt DTB (else engine ships a default for §3.1)
  initrdUrl?: string;
  diskUrl?: string;           // raw base image, byte-range served
  memMiB?: number;            // default 256
  cmdline?: string;           // kernel bootargs (default: "console=ttyS0 ...")
  persistKey?: string;        // IndexedDB overlay namespace (omit = ephemeral)
  coreWasmUrl?: string;       // override rv64-core.wasm location (CSP/COEP)
  net?: NetOptions;           // M4
}

export interface OsHandle {
  writeStdin(data: Uint8Array | string): void;
  onStdout(cb: (chunk: Uint8Array) => void): () => void;
  onReady(cb: () => void): void;        // first console output / login prompt
  onExit(cb: (code: number) => void): () => void;
  resize(cols: number, rows: number): void;
  snapshot(): Promise<OsSnapshot>;      // disk overlay (+ RAM/CPU at M4)
  restore(s: OsSnapshot): Promise<void>;
  reset(): Promise<void>;
  request?(port: number, req: VirtualRequest): Promise<VirtualResponse>; // M4
  kill(): void;
}

export class FoundryOsEngine {
  static boot(opts: OsBootOptions): Promise<OsHandle>;
}
```

### 3.11 Snapshot format

Versioned, mirroring `VolumeSnapshot`:
- **v1 (M3):** `{ version, kind:"foundry-os", cmdline, memMiB, diskOverlay: SparseSectorMap }`.
- **v2 (M4):** adds `{ cpu: RegFile+CSRs, ram: compressed bytes, devices: {...} }`
  for full save/restore.

### 3.12 Networking (M4 seam)

`virtio-net` frames → a worker **NAT** that terminates guest TCP and issues
browser `fetch` for HTTP/HTTPS egress (DNS resolved via the host), gated by
`allowedFetchDomains` and routed through the existing request proxy. WebSocket
relay (full TCP) is optional. **Licensing flag:** a clean‑room L4 NAT keeps "own
IP"; an Apache‑2 user‑space TCP stack is shippable but not own‑IP — choose at M4.

### 3.13 Cross‑origin isolation & serving

Requires a cross‑origin‑isolated document (SAB). Kernel + DTB + base disk must be
**same‑origin** or served with `Cross‑Origin‑Resource‑Policy: cross‑origin`, and
the disk host must honour **byte‑range** requests (the cheerpos `serve.py`
constraint). `rv64-core.wasm` must pass COEP. Reuse `ISOLATION_HEADERS` /
`canUseSyncChannel()`.

---

## 4. File plan

**Bucket A — reused unchanged:** the 9 primitives in §2's reuse map.

**Bucket B — new clean‑room glue (small; mirrors `threading/` + `sdk/`):**

```
src/os/
  os-engine.ts        # OsEngine interface + shared types (the backend seam)
  os-vm-host.ts       # MAIN: spawn worker, wire channels + lifecycle (≈ process-manager)
  os-worker.ts        # WORKER: instantiate vm/machine, pump CPU, block on SAB (≈ engine-worker)
  block-device.ts     # MAIN: base byte-range fetch + COW IndexedDB overlay
  block-channel.ts    # SAB sync block read/write (≈ vfs-bridge)
  console-bridge.ts   # raw byte stdin/stdout over postMessage
  net-proxy.ts        # M4: virtio-net ↔ fetch/WS (≈ request-proxy reuse)
  snapshot.ts         # disk-overlay (+ M4 RAM/CPU) persistence
src/sdk/
  foundry-os-engine.ts # public FoundryOsEngine facade
```

**Bucket C — the clean‑room core (the real work; from §3):**

```
src/os/machines/rv64/         # the clean-room machine (AS BUILT, M1–M2)
  cpu.ts                      # RV64GC + M/S/U + Sv39 + FPU + traps/delegation (TS reference)
  mmu.ts  fpu.ts              # Sv39 walk · F/D FPU
  bus.ts  devices/{uart,clint,plic,testdev}.ts
  sbi.ts                      # clean-room SBI (Base/TIME/IPI/RFENCE/HSM/SRST/DBCN/legacy)
  dtb.ts                      # minimal flattened device tree
  decode-c.ts                 # RV64C expansion (incl. compressed F/D)
  boot.ts                     # TS reference boot (BigInt) — readable, unit-tested
  machine.ts                  # M1 "rv64" worker backend (flat blob over the M0 block channel)
  rv64-core.wasm              # the committed WASM artifact (15.8 KB)
  wasm-cpu.ts                 # WASM loader + bootLinuxWasm() — the production-speed path
asm/rv64.ts + asm/asconfig.json  # AssemblyScript source → rv64-core.wasm (`pnpm build:wasm`)
  # virtio-blk / virtio-net / virtio-9p → M4 (initramfs-in-RAM needs no block device)
```

**Wiring edits:** `src/index.ts` (export `FoundryOsEngine` + `src/os` surface),
`tsup.config.ts` (add `src/os/os-worker.ts` entry, like `engine-worker`),
`examples/linux-vm/` (the demo), this doc.

---

## 5. Build & toolchain

- **`asm/rv64.ts`** (AssemblyScript) → `pnpm build:wasm` (`asc`) →
  `src/os/machines/rv64/rv64-core.wasm` (own IP, committed, 15.8 KB). One import:
  `consoleOut`. Guest RAM is the module's linear memory; `wasm-cpu.ts` loads the
  kernel/DTB/initramfs into it and drives `run(n)`.
- **`tsup`** builds `os-worker` as a worker chunk (as it does `engine-worker`).
- **Guest images** are fetched at runtime, never bundled (licensing §0.4). A
  small `scripts/build-image.sh` (Docker, like the cheerpos one) can produce a
  buildroot/Alpine riscv64 `Image` + raw rootfs + DTB for local dev.

---

## 6. Milestones (each gate is a concrete signal)

| M | Goal | Done‑gate | Capability |
|---|---|---|---|
| **M0** ✅ | Glue proven | **DONE** — the `src/os/` host boots a machine in a worker and streams a console, persisting the overlay, validated against the throwaway stub oracle. typecheck clean · 20/20 OS tests · 718/718 full suite · `os-worker.js` 7.59 KB self-contained. See [os-engine-M0.md](./os-engine-M0.md). | de‑risk integration |
| **M1** ✅ | CPU + console | **DONE** — clean‑room RV64IMAC core + UART/CLINT/PLIC + M‑mode traps/interrupts; a bare‑metal program prints `HELLO` over the UART end‑to‑end in a real worker. TS core (compiled to **AssemblyScript→WASM** in M2 for the perf path); hand‑authored per‑extension ISA tests stand in for the official `riscv-tests` ELFs. 42/42 rv64 tests · 760/760 full suite. See [os-engine-M1.md](./os-engine-M1.md). | own CPU proven |
| **M2** ✅ | **Boot Linux** | **DONE** — stock **riscv64 Linux 6.11 + BusyBox boots to an interactive shell** (`uname`→riscv64, `echo $((6*7))`→42). Added S/U modes + Sv39 MMU + F/D + clean‑room SBI + minimal DTB + 2‑context PLIC + the boot protocol; validated vs the QEMU oracle. Rootfs is an initramfs (no virtio needed). Also compiled to **WASM (AssemblyScript, native i64): ~17× faster — boots in ~10 s @ 28 MIPS**. See [os-engine-M2.md](./os-engine-M2.md). | **CheerpOS parity (owned), exceeded** |
| **M3** ✅ | Persist + dual | **DONE** — **virtio‑blk persistent disk** (`/dev/vda`; guest writes survive a refresh via the COW overlay → IndexedDB) + the **dual model** (`DualTerminal` + an `os` command: the FNE Node shell and a FoundryOS Linux VM share one xterm, each in its own worker). See [os-engine-M3.md](./os-engine-M3.md). | WebContainer‑/CheerpOS‑class persistence + the dual model |
| **M4** ✅ | Net + 9p | **DONE** — (1) **networking**: virtio‑net + a clean‑room slirp NAT (ARP/DHCP/DNS/ICMP + TCP→`fetch`) → DHCP IP + `wget http://…` reaches the real internet (browser via a same‑origin CORS proxy; `ping` to any address works too — NAT‑synthesized); (2) **virtio‑9p**: mount FNE's `MemoryVolume` in the guest, bidirectionally (the capability CheerpOS never had); (3) **VM snapshot**: capture CPU + all devices + guest RAM, resume in a fresh core (resume‑not‑reboot), exposed on the handle (`os.snapshotVm`/`restoreVm`) + a save/download/upload/reset + resume‑on‑refresh UI; (4) **multi‑VM LAN**: several VMs on one in‑browser **`VirtualRouter`** (a NAT router/gateway + integrated L2 switch) — distinct DHCP IPs + auto‑assigned MACs, real VM↔VM ping, shared internet egress; (5) **2 GiB** guest RAM. See [os-engine-M4.md](./os-engine-M4.md). | **exceeds** CheerpOS |
| **M5** | Scale + reach | **(1) TRUE‑PARALLEL SMP — the headline:** each VM runs ≥2 RISC‑V harts on ≥2 Web‑Worker threads sharing one wasm memory (real atomics, shared device control block, SBI HSM, per‑hart PLIC, N‑CPU DTB) → actual ~2× speedup, **VMs default to 2 vCPUs** (not time‑sliced). Phased M5a shared‑mem core → M5b real atomics → M5c 2nd hart boots SMP Linux → M5d default 2 vCPUs + perf. **(2)** inbound preview of guest‑hosted servers via the service‑worker bridge (reverse‑NAT). **(3)** full TCP via a WebSocket relay. **(4)** block‑translation JIT (RV→wasm). **(5)** begin an x86‑64 core. See [os-engine-M5.md](./os-engine-M5.md). | speed (real cores); reach |

**The cut line for "owned CheerpOS parity" is M2–M3.** Everything after is upside.

---

## 7. Testing & verification

- **ISA conformance:** the official **`riscv-tests`** suite, per extension, gates
  M1 (permissively licensed — the standard way to validate an independent core).
- **Black‑box oracle:** boot the *same* kernel on **QEMU `virt`** and on
  vm‑core; diff console output (and, when chasing a bug, a single‑step PC/reg
  trace). Compares *behaviour*, never source (§0.3).
- **FNE integration:** `src/os/*.test.ts` under the existing **vitest** +
  `fake-indexeddb`, covering the block channel, COW overlay, snapshot/restore,
  and the host lifecycle (mirroring `p14*` integration tests).

---

## 8. Effort & risks

- **Effort:** Bucket B glue — *days* (it re‑skins proven FNE code). The Bucket C
  CPU+device spine to first Linux boot (M1–M2) — *weeks* of focused work. A JIT
  (M5) — *months*, only if the interpreter is too slow.
- **Risks:** (a) the CPU core is the real cost — don't let the cheap 80% hide it;
  (b) interpreter boot speed/RAM (256 MiB SAB) — JIT is the mitigation;
  (c) clean‑room discipline must hold (specs in, oracles black‑box) to keep the IP
  claim; (d) guest‑image licence hygiene in distribution; (e) decisions #9 and #17
  may swap "own IP" for a permissive dep — flagged, user's call.

## 9. Deferred / future

x86‑64 core (M5), JIT (M5), SMP/multi‑hart, Sv48, framebuffer/GUI, virtio‑9p
write‑back to `MemoryVolume`, full‑TCP networking, VM live‑migration via the v2
snapshot format.

---

## 10. Additional CheerpOS inspiration (public / behavioural only)

Everything here is drawn from **public sources** — CheerpX's documented public API
(PROJECT_NOTES §6, `cheerpos/README.md`), our own glue code (`index.html`,
`serve.py`), and Leaning Tech's public blog posts. **None of it is from the engine
internals** (`cxcore.js`/`.wasm`), so it's all safe clean‑room input.

| # | Inspiration | Public source | Folds into |
|---|---|---|---|
| 1 | **Declarative `devices` + `mounts`** API (`create({devices:[{type:"block",name,url}], mounts:[{type,dev,path}]})`) instead of a flat `diskUrl` — future‑proofs multi‑disk + the 9p `MemoryVolume` mount | CheerpX public API | §3.10 `OsBootOptions` gains `devices[]`/`mounts[]`; per‑device COW overlay keyed by `name` |
| 2 | **Two console modes**: a batteries‑included `bindTerminal()` (the `setConsole` analog) **and** the raw `onStdout`/`writeStdin` stream (the `setCustomConsole` analog) | CheerpX public API | §3.10 `OsHandle.bindTerminal?()` + the existing raw stream |
| 3 | **Fault surfacing** — push CPU faults / core panics / unsupported‑insn / boot‑timeout to a callback instead of dying silently | CheerpX `setJITErrorCallback` (used in `index.html`) | §3.10 `OsHandle.onError({kind,detail})` |
| 4 | **Byte ranges via BOTH `?s=&e=` query params and the HTTP `Range` header** — query‑param form is SW/CDN‑proof (FNE's own preview SW sits in the path) | `serve.py` + PROJECT_NOTES §6 | §3.5 (done) + the fetch‑server helper must honour both |
| 5 | **Serving recipe**: `COOP: same-origin`, **`COEP: credentialless`** (so the outer app keeps cross‑origin `fetch` for npm/git), `CORP: cross-origin`, `Accept-Ranges: bytes`, `.wasm`→`application/wasm`, `Cache-Control: no-store` | `serve.py` | §3.13 + the dev/fetch‑server |
| 6 | **Three networking tiers** — (a) NAT→`fetch` (own IP, HTTP only), (b) virtio‑net→**WebSocket relay** (full TCP, the old CheerpX socket‑over‑WS model, clean‑room‑able), (c) **userspace WireGuard/Tailscale** uplink (full mesh, WebVM 2.0 — but a BSD/MIT *dependency*, not own IP) | cxcore observable behaviour + WebVM 2.0 blog | §3.12 / decision #17 |
| 7 | **Graceful boot‑detect + the 0×0‑tty gotcha** — fire `onReady` on first console byte, bail with a clear message on boot‑timeout, and size the tty *before* boot (a hidden 0×0 element stalls the guest) | `index.html` + PROJECT_NOTES §5 | §3.6/§3.9 + the terminal `os` command |
| 8 | **An `os-only.html` diagnostic page** that boots just the VM (no FNE) to isolate engine bugs from integration bugs | `cx-only.html` pattern | §7 testing |
| 9 | **Image build pipeline** (Docker rootfs → `mke2fs -d` → image; `Dockerfile.rootfs` + `build-image.sh`) | `cheerpos/build-image.sh` | §5 `scripts/build-os-image.sh` (riscv64 `Image` + raw rootfs + DTB) |
| 10 | **Multi‑tier execution** (a profiling interpreter that detects hot blocks → block JIT) | CheerpX public blog | M5 JIT design |
| 11 | **Full Linux desktop** (X11/framebuffer in the tab) | WebVM 2.0 blog | §9 future (virtio‑gpu + a canvas display) |
| 12 | **`exec(argv,{env})` ergonomics** — an SDK convenience that runs one command and captures its output (via a tiny guest agent / control channel) on top of the raw console | CheerpX `run(path,args,{env})` | §3.10 optional |

**The boundary, restated:** we mine CheerpOS's *behaviour, API ergonomics, UX, and
published architecture* freely; we never read its compiled engine to reproduce it.
That's what keeps the result licensable.
