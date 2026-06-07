# FoundryOS — M5: true-parallel SMP (default 2 vCPUs) + scale/reach

> **Status: PLANNED.** The headline is **real multithreading**: each VM runs ≥2 RISC-V
> harts on ≥2 host threads (Web Workers) sharing **one** WASM memory — *actual* parallel
> speedup, not time-slicing. **VMs default to 2 vCPUs.** Secondary tracks: inbound
> preview (service-worker), full TCP, a JIT, and an x86-64 core.

This doc **upgrades** plan [decisions #10 and #12](./os-engine-plan.md): single-hart and
"SMP is a later/time-sliced optimisation" applied to v1 (M0–M4). **M5 commits to
true-parallel SMP as the deliverable**, and makes 2 vCPUs the default.

---

## 1. Why true-parallel — and why it's hard

Two ways a guest can "have 2 CPUs":

| | Time-sliced (rejected) | **True-parallel (M5 target)** |
|---|---|---|
| Host threads per VM | 1 | **≥2 (one Web Worker per hart)** |
| Speedup | none (one thread runs both harts in turn) | **~2× on parallel workloads** (2 real cores) |
| WASM memory | per-instance | **one shared memory** (`SharedArrayBuffer`) |
| LR/SC + AMO | non-atomic (fine, single thread) | **real WASM atomics** |
| Device state | module globals | **must move to shared memory** (both harts see one UART/PLIC/virtio) |

True-parallel is the only model that actually uses multiple host cores. The cost is
that the single-threaded assumptions baked into the core (devices in AS globals,
non-atomic memory ops, one run loop) must be undone. **This is the hardest milestone in
the project** — see §6.

We can do it because the prerequisites are already in place: the studio is
**cross-origin isolated** (COOP/COEP — see [service-worker-setup.md](./service-worker-setup.md)),
so `SharedArrayBuffer` + WASM threads/atomics are available, and AssemblyScript compiles
to shared memory (`--sharedMemory --importMemory`) with `atomic.*` builtins.

## 2. Architecture

```
 main thread ── creates shared wasm memory (SAB) ──┐
   │  spawns N worker threads, gives each: { sharedMemory, hartId }
   ▼
 worker 0 (hart 0) ─┐                         ┌─ worker 1 (hart 1)
   own CPU globals  │   ONE shared memory:    │   own CPU globals
   X/F/pc/CSRs      ├─  guest RAM             ─┤   X/F/pc/CSRs
   run() loop       │   + device control block │   run() loop
                    └─  (UART/CLINT/PLIC/virtio)┘
```

### 2.1 Per-hart (private) vs shared state — the crux

- **Per-hart, stays in per-instance AS globals** (each worker instantiates the module →
  its own globals): `X[32]`, `F[32]`, `pc`, `priv`, **all CSRs**, `fflags/frm`, the
  **LR/SC reservation**. These are correctly private to each hart for free.
- **Shared, must MOVE from globals into a fixed shared control block in linear memory**
  (atomic loads/stores, a coarse lock for multi-field ops):
  - **UART** (rx ring, IER/LCR/MCR/LSR/scratch, the THR→host path),
  - **CLINT** — `mtime` (one clock!), per-hart `mtimecmp`, per-hart `msip` (software IRQ / IPI),
  - **PLIC** — priority, **pending**, per-context enable/threshold/**claim** (context 0 =
    hart0 S-mode, context 1 = hart1 S-mode, …),
  - **virtio-net/blk/9p** — queue addrs, ready/status, avail/used indices, interrupt status.

  This is the bulk of the work: a `~few-KB` shared struct at a fixed offset, and every
  device access in `asm/rv64.ts` becomes a `atomic.load`/`atomic.store` (or a locked
  critical section) against it instead of a global.

### 2.2 Real atomics (memory subsystem)

- **LR/SC**: a shared reservation table (per-hart reserved address + valid flag in the
  control block). `SC` succeeds only if no other hart wrote the line — implement with
  `atomic.cmpxchg` on the target word + reservation bookkeeping.
- **AMO*** (`amoadd/amoswap/amoor/...`): WASM `atomic.rmw` ops on the shared guest RAM.
- These already exist non-atomically; M5b swaps them for the atomic forms.

### 2.3 Interrupts

- **Timer**: `mtime` is one shared clock advanced by the run loops; each hart's
  `mtimecmp` fires its own S-timer (via SBI TIME / the existing `softStip` path, now
  per-hart in shared memory).
- **IPI**: SBI `send_ipi` / CLINT `msip[hart]` — writing a target hart's `msip` (shared,
  atomic) sets its software-interrupt pending; the target observes it each run iteration
  and takes the interrupt. `Atomics.wait/notify` parks a hart idle in WFI without spinning.
- **External (PLIC)**: shared pending/enable/claim with **per-hart contexts**; a device
  IRQ is claimed by whichever hart's context is enabled+threshold-eligible.

### 2.4 Hart bring-up — SBI HSM

Hart 0 boots Linux; harts 1..N-1 **park** (`Atomics.wait` on a per-hart "started" flag).
Linux calls SBI **`hart_start(hartid, start_addr, opaque)`** → we set that hart's
`start_addr`/`a1=opaque`, flip its flag, `Atomics.notify`; the parked worker wakes, sets
`pc=start_addr`, `priv=S`, and runs. `hart_stop`/`hart_suspend` park it again.

### 2.5 DTB

Emit **N `cpu@k` nodes** (each with its `interrupt-controller`), and **N PLIC contexts**,
so Linux enumerates and onlines every hart (`smp: Brought up 1 node, 2 CPUs`).

### 2.6 Host I/O across threads + the MMIO lock

Console/block/net are triggered by MMIO (UART THR, virtio notify). A **coarse MMIO
spinlock** (an `Atomics`-based mutex in the control block) serialises all device access,
so only one hart touches a device — and thus does host I/O — at a time. Within that lock:
console TX `postMessage`s from either worker (the host merges one ordered stream); block
I/O uses the existing SAB block-channel (the lock makes the single channel safe);
net frames post to the main-thread `VirtualRouter` as today.

## 3. API

```ts
FoundryOsEngine.boot({ backend: "rv64-wasm", vcpus: 2 /* DEFAULT */, … });
```

- `vcpus?: number` on `OsBootOptions`/`MachineConfig` — **defaults to 2**; `1` forces
  uniprocessor (the M0–M4 path). Each hart = one Web Worker, so `vcpus` ≤ available
  hardware concurrency is the sensible cap.
- `OsVmHost` allocates the shared memory and spawns `vcpus` workers; snapshot/restore
  (M4) capture **all** harts' CPU state + the one shared RAM.

## 4. Phased delivery

| Phase | Deliverable | Verifies |
|---|---|---|
| **M5a.1** ✅ | Compile the core with **shared, imported memory** (`--enable threads --sharedMemory --importMemory`, 2 GiB ceiling); the loader (`wasm-cpu.ts`) creates a per-VM `SharedArrayBuffer` **sized to `memMiB`** and imports it as `env.memory`; the constructor can adopt an externally-provided shared memory (the M5c orchestrator path). | single-hart boot **byte-identical** (814/814 + guarded boot/disk/snapshot); guest RAM is a `SharedArrayBuffer`; physical use ∝ `memMiB` (no 2 GiB waste); snapshots stay transferable. Test: `rv64-shared-memory.test.ts`. |
| **M5a.2** ✅ | Move **all device + interrupt state** out of AS globals into a shared control block at a fixed linear-memory address (`CTRL = 0xa0000`): an `@unmanaged` `Dev` struct (AS computes field offsets) for scalars + fixed-offset `load/store` helpers for arrays; snapshot stays format-compatible (saveState/loadState just retarget the moved fields). **Done:** **UART · PLIC · virtio-net · virtio-blk · virtio-9p**, each byte-identical (full suite 814/814; net DHCP+distinct-MAC, disk, boot, snapshot all green; 9p device code-verified + probe works). `mtime` deliberately **stays a per-hart global** (touched every instruction; its SMP-coherent shared clock is M5c §2.3 — wall-clock-derived, per-chunk sync, locally cached). | single-hart byte-identical; all device state shareable |
| **M5b** ✅ | **Real atomics** — `amoLinear()` translates the (aligned, DRAM) atomic address to its linear offset, then **WASM `atomic.*`**: AMO via `atomic.add/xchg/and/or/xor` (+ a `cmpxchg` retry loop for `amomin/max`), and **LR/SC** via `atomic.load` + a reservation `(addr, value)` and **`atomic.cmpxchg`** SC (cross-hart writes are detected by the value compare). Still single-hart → identical results. | **6 direct WASM-core conformance tests** (`rv64-wasm-atomic.test.ts`: add/swap/and/or/xor, signed-min/unsigned-max, lr+sc success+fail) + single-hart Linux boot (every kernel lock = LR/SC or AMO) + full suite **820/820**. |
| **M5c** | **Second hart**: 2-worker orchestration, SBI HSM bring-up, IPIs, PLIC per-hart contexts, 2-CPU DTB. | **SMP Linux boots** — `nproc` = 2, `smp: Brought up … 2 CPUs`, scheduler runs on both |
| **M5d** | **Default 2 vCPUs** + perf: minimise MMIO-lock contention, tune IPI/timer latency. | a parallel workload (`stress -c 2`, `make -j2`) shows **~2× throughput** vs `vcpus:1`; no data races (TSan-style atomic audit) |

## 5. Risk / honest magnitude

This is **months of focused work, high-risk** — the device-state-to-shared-memory
refactor touches every device in `asm/rv64.ts`, and shared-memory concurrency is
undefined behaviour unless every shared access is atomic or lock-guarded. The mitigations:
M5a/M5b land and are fully verified **single-hart** (no behaviour change) before any
second hart exists, so we de-risk the refactor and the atomics independently before
turning on real parallelism in M5c.

## 6. Other M5 tracks (independent, schedule alongside)

- **B. Inbound preview (service-worker)** — reverse-NAT/port-forward in `VirtualRouter`
  + the FNE SW bridge (`buildServiceWorker`/`createProxyBridge`/`previewUrl`) → iframe-
  preview a server running *inside* the Linux VM. Highest-leverage, lowest-risk; uses
  infra that already exists (see [service-worker-setup.md](./service-worker-setup.md)).
- **C. Full outbound TCP** — a WebSocket↔TCP relay (host process with real sockets) for
  raw ports / SSH (plan decision #17, tier b).
- **D. JIT** — block-translation RV64→wasm to lift the ~28 MIPS interpreter; composes
  with SMP (per-hart code cache).
- **E. x86-64 core** — a second ISA (plan decision #2).
