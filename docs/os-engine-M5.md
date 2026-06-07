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
 main thread ── creates ONE shared wasm memory (SAB) ──┐
   │  spawns N workers; each instantiates the module with { sharedMemory, hartId }
   ▼
 worker 0 (hartId 0)           ONE shared memory            worker 1 (hartId 1)
  per-instance globals: ──┐   guest RAM                 ┌── per-instance globals:
  pc / priv / CSRs /      ├─  device control block @CTRL ┤  pc / priv / CSRs /
  fflags / reservation    │   per-hart X/F/TLB:          │  fflags / reservation
  run() loop              └─  PERHART_BASE + hartId·stride ┘ run() loop
```

### 2.1 Per-hart (private) vs shared state — the crux

- **Per-hart, stays in per-instance AS globals** (each worker instantiates the module →
  its own globals): `pc`, `priv`, **all CSRs** (`mstatus`/`mie`/`satp`/…), `fflags/frm`,
  the **LR/SC reservation** — these are scalar `let` globals → genuinely per-instance, free.

  > **⚠️ M5c.1 crux (found during M5c scoping — the plan understated this).** `X[32]`,
  > `F[32]`, and the **TLB** (`tlbKey`/`tlbVal`, 4096 entries each) are **`StaticArray`s,
  > i.e. heap-allocated in *linear* memory** — not globals. With one shared memory, the
  > second instance's AS allocator hands them the **same heap addresses** as the first →
  > the two harts would **share registers + TLB**. So they must move to **per-hart regions
  > in shared memory** indexed by a per-instance `hartId`: a `PERHART_BASE` with a ~65 KB
  > stride (`X` 256 B + `F` 256 B + `tlbKey`/`tlbVal` 32 KB each), and `getX/setX/getF/setF`
  > + the TLB sites read/write `base + hartId*stride + i*8`. `getX/setX` are the hot path,
  > so verify single-hart byte-identical (`hartId=0`) before adding hart 1 — exactly the
  > M5a.2 method. (CSRs etc. stay globals — no change.)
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
- **Orchestration (matches the M5c.1 fix).** `OsVmHost` allocates **one** `SharedArrayBuffer`
  (sized to `memMiB`) and spawns `vcpus` workers; each instantiates the core over that same
  memory with its **`hartId`** (`0…vcpus-1`). The core's per-hart `X`/`F`/TLB live at
  `PERHART_BASE + hartId·stride` (so the instances don't collide — §2.1); CSRs/pc/priv are
  per-instance globals. **Init is split to avoid double-init:** `hartId 0` runs the
  *shared-once* init (memory layout, the device control block, the default MAC) **and** its
  per-hart init; `hartId ≥ 1` run **only** their per-hart init (reset *their* X/F/TLB region)
  then **park** (SBI HSM, §2.4) until `hart_start`.
- **Snapshot/restore (M4)** capture every hart's per-hart region (X/F/TLB) + its per-instance
  CSRs **and** the one shared RAM + device control block.

## 4. Phased delivery

| Phase | Deliverable | Verifies |
|---|---|---|
| **M5a.1** ✅ | Compile the core with **shared, imported memory** (`--enable threads --sharedMemory --importMemory`, 2 GiB ceiling); the loader (`wasm-cpu.ts`) creates a per-VM `SharedArrayBuffer` **sized to `memMiB`** and imports it as `env.memory`; the constructor can adopt an externally-provided shared memory (the M5c orchestrator path). | single-hart boot **byte-identical** (814/814 + guarded boot/disk/snapshot); guest RAM is a `SharedArrayBuffer`; physical use ∝ `memMiB` (no 2 GiB waste); snapshots stay transferable. Test: `rv64-shared-memory.test.ts`. |
| **M5a.2** ✅ | Move **all device + interrupt state** out of AS globals into a shared control block at a fixed linear-memory address (`CTRL = 0xa0000`): an `@unmanaged` `Dev` struct (AS computes field offsets) for scalars + fixed-offset `load/store` helpers for arrays; snapshot stays format-compatible (saveState/loadState just retarget the moved fields). **Done:** **UART · PLIC · virtio-net · virtio-blk · virtio-9p**, each byte-identical (full suite 814/814; net DHCP+distinct-MAC, disk, boot, snapshot all green; 9p device code-verified + probe works). `mtime` deliberately **stays a per-hart global** (touched every instruction; its SMP-coherent shared clock is M5c §2.3 — wall-clock-derived, per-chunk sync, locally cached). | single-hart byte-identical; all device state shareable |
| **M5b** ✅ | **Real atomics** — `amoLinear()` translates the (aligned, DRAM) atomic address to its linear offset, then **WASM `atomic.*`**: AMO via `atomic.add/xchg/and/or/xor` (+ a `cmpxchg` retry loop for `amomin/max`), and **LR/SC** via `atomic.load` + a reservation `(addr, value)` and **`atomic.cmpxchg`** SC (cross-hart writes are detected by the value compare). Still single-hart → identical results. | **6 direct WASM-core conformance tests** (`rv64-wasm-atomic.test.ts`: add/swap/and/or/xor, signed-min/unsigned-max, lr+sc success+fail) + single-hart Linux boot (every kernel lock = LR/SC or AMO) + full suite **820/820**. |
| **M5c.1** ✅ | **Per-hart state → shared memory** (the crux, §2.1): `X`/`F`/TLB moved out of heap `StaticArray`s into per-hart regions at `PERHART_BASE(0xb0000) + hartId·0x11000`; `getX/setX/getF/setF` + the TLB sites read/write `base + i*8` (the base is a per-instance global — perf-neutral); `hartId` global + **split init** (`init()` = hart 0 shared-once + per-hart; **`initHart(hid)`** = per-hart only). `WasmRv64.initHart()` exposes it. | single-hart **byte-identical** (boot 9 s — *faster*; atomic + snapshot green) **and** the **2-instance isolation test** (`rv64-smp-isolation.test.ts`): two cores over one `SharedArrayBuffer` keep **separate registers/TLB** while **sharing guest RAM**. Full suite **822/822**. |
| **M5c.2** ✅ | **SBI HSM bring-up**: a shared per-hart block (`HSM_BASE=0xf8000`: status/startAddr/opaque) + `hart_start`/`hart_stop`/`hart_get_status`; a secondary hart marks STOPPED and `run()` no-ops until started; `wakeHart()` (what the parked worker calls after `Atomics.wait`) begins execution at the SBI entry (a0=hartid, a1=opaque, S-mode); `atomic.store`+`atomic.notify` on the status word ready for the worker. | single-hart byte-identical; **deterministic HSM test** (`rv64-smp-hsm.test.ts`): hart 0 starts hart 1 via a real `hart_start` ecall → START_PENDING → wake → hart 1 runs at the entry; `hart_get_status` reports state. Full suite **824/824**. |
| **M5c.3** ✅ | **IPIs + shared `mtime`**: `sbi_send_ipi(mask, base)` sets each target hart's shared pending word (`IPI_BASE`, atomic + notify); a running hart consumes its own at the chunk boundary → local `softSsip` → `mip.SSIP` (one-chunk latency). `mtime` stays a per-hart global (hot path) but `run()` **loads it from `MTIME_ADDR` at chunk start and stores it back at the end**, so all harts share one monotonic clock. | single-hart byte-identical; **`rv64-smp-ipi.test.ts`**: send-ipi sets+consumes the target's bit; `mtime` published per chunk and adopted by another hart. Full suite **826/826**. |
| **M5c.4** ✅ | **PLIC per-hart contexts**: `NCTX=8` (4 harts × {M,S}); context = `hart*2 + (S?1:0)` (QEMU-virt interleaving); the per-context enable/threshold/claim arrays re-laid out (`CTRL+0x1000+`); `computeMip` delivers each hart's external IRQ via `plicPendingCtx(hartId*2 [+1])`. | single-hart byte-identical (boot routes all device IRQs via hart 0's ctx 1); **`rv64-smp-plic.test.ts`**: real PLIC MMIO to ctx 1 vs ctx 3 lands in independent registers. Full suite **827/827**. |
| **M5c.5** ✅ | **SMP Linux boots!** `buildDtb({nCpus})` emits `cpu@0..N-1` (each with its cpu-intc) + per-hart CLINT/PLIC `interrupts-extended`; `bootLinuxWasm({vcpus, sharedMemory})`; `wakeHart()` sets each hart's S-mode trap delegation (`medeleg/mideleg`, as the SBI does). Two harts run **interleaved** over one shared memory; the kernel HSM-starts hart 1, which comes online. | **`smp: Brought up 1 node, 2 CPUs`** + **reached interactive shell** (`test-images/boot-smp.mjs`: both CPUs online, hart 1 woke at iter 10, 44 s); deterministic `dtb-smp.test.ts` (cpu@0..3). Full suite **831/831**. |
| **M5d.1** ✅ | **Real parallel threads** (not interleaved): `test-images/boot-smp-threads.mjs` runs hart 0 on the main thread and hart 1 in a **worker_thread**, sharing one `WebAssembly.Memory`; hart 1 **parks on `Atomics.wait`** on its HSM status word and is woken by the core's `atomic.notify`. Plus true-parallel infra: a **coarse MMIO lock** (§2.6); a **monotonic (atomic-max) `mtime`** publish; **hart-0-owned device-IRQ sampling** (no per-instruction PLIC-pending RMW race). | `smp: Brought up 1 node, 2 CPUs` in real threads; all infra single-hart byte-identical. |
| **M5d.2** ✅ | **Memory-model hardening → full userspace boot under true parallelism.** Fixes: **RFENCE** (`sbi_remote_sfence_vma`) cross-hart TLB shootdown (was a no-op); guest **`FENCE`→`atomic.fence`** (host store→load barrier); and **the key one — a COHERENT `mtime`**: `rdtime`/CLINT now `mtimeNow()` (publish local → read the shared max) so all harts read **one global clock**. The per-hart clock divergence was corrupting Linux `sched_clock`/timekeeping → the non-deterministic early-init hangs. (`retain_initrd` also skips a bulk page-free.) | **true-parallel 2-CPU SMP boots to an interactive shell, 3/3 runs** (`boot-smp-threads.mjs`, 12–22 s); single-hart **byte-identical** (boot 9 s; full suite **831/831**). |
| **M5d.2b** | wfiIdle infra is in place (run() returns 2 on secondary WFI) but **dormant** (WFI is a nop) — spinning hart 1 is more IPI/timer-responsive; revisit for idle-CPU efficiency once perf-tuning. | — |
| **M5d.3** 🟡 | **N-worker orchestration wired** (`OsVmHost` makes the shared memory + spawns one worker per hart; os-worker `start-secondary` runs a secondary that parks on `Atomics.wait`; `vcpus` flows `OsBootOptions`→`MachineConfig`→DTB). The **Linux terminal example sets `vcpus:2`**. Remaining: browser verification + the ~2× perf measurement on a parallel workload. | typecheck + dist build green; node `boot-smp-threads.mjs` (the same core) boots 2-CPU to a shell. |

## 5. Risk / honest magnitude

This is **months of focused work, high-risk**, on two fronts:
1. **The device-state-to-shared-memory refactor** (M5a.2) touches every device in
   `asm/rv64.ts` — **done & verified.**
2. **The per-hart-state refactor** (M5c.1, the crux of §2.1) touches the **hottest path** —
   `getX/setX` / TLB on every instruction. `X`/`F`/TLB are heap `StaticArray`s that would
   silently collide across instances, so they must move to per-hart shared regions; this
   must be both **byte-identical and perf-neutral**.

And shared-memory concurrency is undefined behaviour unless every shared access is atomic
or lock-guarded. **Mitigations:** every refactor (M5a.2 devices, M5b atomics, M5c.1
per-hart state) lands and is fully verified **single-hart / `hartId=0`** — no behaviour
change — *before* a second hart exists, so the refactors and the atomics are de-risked
independently of the concurrency.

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
