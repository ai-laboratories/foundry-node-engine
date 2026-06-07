# FoundryOS — Phase M2: "Boot Linux"

> **Status: ✅ COMPLETE & VERIFIED — a stock riscv64 Linux 6.11 + BusyBox boots to
> an interactive shell on the clean-room FoundryOS engine.**
> Plan: [os-engine-plan.md](./os-engine-plan.md) · Milestone M2. Builds on
> [M0](./os-engine-M0.md) + [M1](./os-engine-M1.md).
> Authored from the public RISC-V ISA/privileged + virtio + PLIC + SBI + Devicetree
> specs, and the `risc-v-machines` "simple Linux" recipe — no proprietary engine
> source. The kernel is a **stock, unmodified** download; we never wrote a kernel.

---

## 1. The result

```
[   76.156999] Run /init as init process
Welcome to you Linux RISC-V 64 Environment!
arch: riscv64: Linux (none) 6.11.0-rc4 ... riscv64 GNU/Linux
~ # uname -m; echo PROOF=$((6*7))
riscv64
PROOF=42
```

A **stock riscv64 Linux 6.11 kernel + a BusyBox initramfs** boots through OpenSBI-
equivalent firmware (our own clean-room SBI), the Sv39 MMU, the full driver init,
and `/init` to an **interactive BusyBox shell that executes typed commands** — all
on the FoundryOS engine. This is **owned CheerpOS parity, and then some**: where the
old CheerpX build could not even boot a glibc i386 userland (PROJECT_NOTES §4), this
boots a *modern 64-bit* Linux to a real shell.

It runs two ways from one clean-room codebase:
- the **TypeScript** interpreter (the readable reference + unit-test target), and
- the **AssemblyScript→WASM** core (native `i64`) — **~17× faster**, which boots to
  the shell in **~10 seconds** at **≈28 MIPS**.

---

## 2. What was accomplished (on top of M1's RV64IMAC core)

The kernel-enablement engine — every subsystem a Linux kernel needs:

- **S/U privilege modes** + the full S-mode CSR set (sstatus/sie/sip views,
  stvec/sepc/scause/stval/satp/…), **SRET**, ecall-cause-by-privilege.
- **Trap + interrupt delegation** (`medeleg`/`mideleg`) so the kernel takes its own
  page-faults / syscalls / timer in S-mode; **multi-source interrupt priority**.
- **Sv39 MMU** ([mmu.ts](../src/os/machines/rv64/mmu.ts)) — 3-level page-table walk,
  R/W/X + U/SUM/MXR permissions, A/D bits, page-fault traps; a **software TLB** for
  speed; `SFENCE.VMA` + `satp`-write flush. `satp.MODE` is WARL (Sv57/Sv48 probes
  fall back to Sv39).
- **F/D floating point** ([fpu.ts](../src/os/machines/rv64/fpu.ts)) — load/store,
  add/sub/mul/div/sqrt (.s/.d), min/max, sign-inject, compares, int↔fp converts,
  classify, fmv, fused multiply-add; **NaN-boxed singles** via native bit-casts.
  Plus the **compressed FP** instructions `C.FLD/C.FSD/C.FLDSP/C.FSDSP` (the last
  bug before the shell — BusyBox's FP-state restore uses `C.FLD`).
- **Clean-room SBI** ([sbi.ts](../src/os/machines/rv64/sbi.ts)) — Base, TIME, IPI,
  RFENCE, HSM, SRST, **DBCN** (debug console), and legacy console/timer/shutdown.
  The emulator *is* the M-mode firmware (intercepts ecall-from-S); the SBI timer
  drives the S-mode timer interrupt (STIP).
- **Minimal DTB builder** ([dtb.ts](../src/os/machines/rv64/dtb.ts)) — a clean-room
  flattened device tree (memory / cpu+ISA / clint / **2-context PLIC** / 16550
  UART / `/chosen` with bootargs + initrd) describing only what we implement.
- **Multi-context PLIC** — M context 0 + **S context 1** (the kernel programs S).
- **Boot protocol** ([boot.ts](../src/os/machines/rv64/boot.ts)) — load `Image` at
  `0x8020_0000`, initramfs + DTB high in RAM, delegate traps, enter the kernel in
  **S-mode** with `a0=hartid, a1=DTB`. Rootfs is an initramfs in RAM — **no virtio
  needed** for the BusyBox boot.

### The WASM core (the speed detour, fully landed)
The whole machine is also compiled to **WebAssembly via AssemblyScript**
([asm/rv64.ts](../asm/rv64.ts) → `src/os/machines/rv64/rv64-core.wasm`, 15.8 KB):
native `i64` (no BigInt), guest RAM in linear memory, exception-free trap model,
only `consoleOut` crossing to JS. Loaded + driven by
[wasm-cpu.ts](../src/os/machines/rv64/wasm-cpu.ts) (`WasmRv64` + `bootLinuxWasm`).
**≈1.6 MIPS (TS) → ≈28 MIPS (WASM), ~17×**, boot-to-shell from ~8 min → ~10 s.

---

## 3. How it boots (the data path)

```
bootLinuxWasm/bootLinux:  load Image@0x80200000 + initramfs + DTB (high RAM)
  firmware handoff: priv=S, pc=0x80200000, a0=0, a1=DTB, medeleg/mideleg set
  run loop: mtime += ticks; SBI-timer → STIP; PLIC ← UART irq; takeInterrupt; step
    fetch → [expandCompressed] → execute (Sv39-translated mem, FPU) → trap?/advance
    ecall-from-S → clean-room SBI (TIME/HSM/DBCN/SRST/…)
    UART THR write → consoleOut → host → console
  kernel: OpenSBI-less S-mode entry → Sv39 paging → driver init → /init → BusyBox sh
```

---

## 4. Bring-up journey (each fix found via the QEMU oracle)

`qemu-system-riscv64 -machine virt` ran the same Image as the ground-truth oracle.
The boot came up in stages, each gated by one real bug:

1. **satp mode WARL** — the kernel probed Sv57 by writing `satp.mode=10`; we stored
   it verbatim → it enabled Sv57 → instruction page-fault. Fix: reject unimplemented
   modes so it falls back to Sv39. *(→ MMU enable + phys→virt transition.)*
2. **DBCN earlycon** — 6.11 `earlycon=sbi` uses the SBI debug-console extension;
   adding it (and `earlycon=uart8250` direct MMIO) surfaced the boot log. *(→ full
   driver init visible.)*
3. **`C.FLD` compressed FP load** — unimplemented → illegal-instruction Oops in
   `__fstate_restore` when exec'ing BusyBox. Fix: implement the compressed FP
   load/stores. *(→ the shell.)*
4. **PLIC fast-path** (WASM) — the per-instruction interrupt check looped 128 PLIC
   sources twice → 2.8 MIPS. An early-out took it to 27.6 MIPS.

Validated: QEMU+our DTB boots this kernel to `Run /init` (our DTB is correct);
FoundryOS reaches the same, plus an interactive shell running commands.

---

## 5. Files

**New core — `src/os/machines/rv64/`:** `mmu.ts`, `fpu.ts`, `sbi.ts`, `dtb.ts`,
`boot.ts` (TS reference boot), `wasm-cpu.ts` (WASM loader + `bootLinuxWasm`),
`rv64-core.wasm` (the committed 15.8 KB artifact). Extended: `cpu.ts` (S/U + MMU +
FPU + delegation + SBI hook), `types.ts` (S-CSRs/causes/PTE bits), `devices/plic.ts`
(2 contexts), `decode-c.ts` (compressed FP). **AssemblyScript source:**
`asm/rv64.ts` (+ `asm/asconfig.json`; `pnpm build:wasm`).

---

## 6. Verification

| Check | Result |
|---|---|
| `pnpm typecheck` | ✅ clean (incl. the new MMU/FPU/SBI/DTB/boot/wasm-cpu) |
| **Full suite** | ✅ **784/784** (106 files) |
| rv64 ISA unit tests (TS) | ✅ **42/42** — M1 suite still green after the large M2 CPU changes |
| **M2 subsystem unit tests** | ✅ **23** new CI tests: Sv39 MMU (walk/superpages/A-D/faults), S/U + delegation + SRET, F/D FPU, SBI dispatch |
| QEMU oracle | ✅ the same stock Image boots to `Run /init` under `qemu-system-riscv64 -machine virt` **with our DTB** |
| **TS engine boot** | ✅ boots stock Linux 6.11 → BusyBox `~ #` (≈1.6 MIPS) |
| **WASM core boot** | ✅ boots to `~ #` in **~10 s @ 27.6 MIPS** (raw harness, `bootLinuxWasm`, AND the `FoundryOsEngine` worker path) |
| **M3 worker path** | ✅ `FoundryOsEngine.boot({ backend:"rv64-wasm" })` boots Linux **inside the FNE worker**, console→`onStdout`/`bindTerminal`; guarded integration test `rv64-wasm-boot.test.ts` |
| **Interactive shell** | ✅ runs `uname -m`→`riscv64`, `echo $((6*7))`→`42` |
| **Browser example** | ✅ headless chromium: `crossOriginIsolated=true`, kernel boots through full init + BusyBox runs (`examples/os-terminal/`) |
| WASM build | ✅ `asc` → 15.8 KB, native i64 |

**Done-gate (plan M2):** "a stock riscv64 Linux + BusyBox boots to an interactive
`/bin/sh`." → **met.**

---

## 7. Honest scope notes

- **Stock kernel, downloaded** (`felipeagger/linux-from-scratch` riscv64 Image 6.11
  + BusyBox initramfs). It is **not committed** (22 MB; `test-images/` is
  gitignored). Reproduce: download Image + `initramfs.cpio`, then
  `bootLinuxWasm({ wasm, kernelImage, initramfs })`. Any stock `qemu virt` riscv64
  Image works.
- **Time model:** `mtime` advances by `ticksPerInsn` per instruction (the slow
  interpreter can't track wall-clock). Boots are run with `nosoftlockup nowatchdog`
  because that instruction-proportional clock inflates guest seconds and trips the
  soft-lockup watchdog spuriously (the work is finite, not hung).
- **FPU** uses round-to-nearest-even; directed rounding modes + exact sticky flags
  are simplified (boot + BusyBox don't depend on them).
- **No virtio yet** — the rootfs is an initramfs in RAM. virtio-blk (persistent
  disk) is a later add (it isn't needed for a BusyBox boot).
- The TS `boot.ts` is the readable reference; `wasm-cpu.ts` is the production-speed
  path. Both share the same DTB/SBI/boot logic.

---

## 8. Handoff / next

- ✅ **Done:** wired the WASM core in as the `rv64-wasm` worker backend —
  `FoundryOsEngine.boot({ backend:"rv64-wasm" })` runs the OS VM **in the FNE
  worker**, console → `onStdout`/`bindTerminal` (xterm). Browser demo:
  [`examples/os-terminal/`](../examples/os-terminal/) (provide a stock `Image` +
  initramfs — see its README).
- virtio-blk over the M0 block channel for a persistent disk + larger distros
  (Alpine/Debian riscv64).
- Performance: a block-translation JIT (plan M5) if ≈28 MIPS isn't enough.
