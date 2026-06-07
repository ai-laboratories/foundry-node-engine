# FoundryOS — Phase M1: "CPU + Console"

> **Status: ✅ COMPLETE & VERIFIED** (clean-room, FlowFoundry IP).
> Plan: [os-engine-plan.md](./os-engine-plan.md) · Milestone M1. Builds on
> [M0](./os-engine-M0.md).
> Authored from the **public RISC-V ISA manual** + the QEMU `virt` device map —
> no proprietary engine source was read (provenance guardrails, plan §0).

---

## 1. What M1 is

The plan's M1 gate: a clean-room **RV64 CPU + UART + CLINT + PLIC** online, and a
**bare-metal program prints `HELLO` over the UART**. M1 delivers the real engine
core that plugs into the M0 seam — replacing the stub backend with an actual
instruction interpreter — and proves it end-to-end **through a real worker**.

This is our own version of CheerpOS's "a raw binary printed to the terminal"
proof (PROJECT_NOTES §4) — except the engine is **ours**.

**M1 is NOT yet a Linux boot** — no F/D float, no S/U modes, no MMU, no SBI. Those
are M2 (which then boots a real kernel). M1 is the verified CPU + devices the
kernel will run on.

---

## 2. What was accomplished

A clean-room **RV64IMAC** interpreter (machine mode) and its SoC:

- **CPU** (`rv64/cpu.ts`) — RV64**I** (full base integer), **M** (mul/div/rem +
  W-forms), **A** (LR/SC + all AMOs, .w/.d), **Zicsr** (CSRRW/S/C + immediates),
  and the system/privileged subset (ECALL/EBREAK/MRET/WFI/FENCE), with **precise
  M-mode traps** and **interrupt delivery** (priority MEI > MSI > MTI). 64-bit
  state is `bigint` for exact two's-complement semantics.
- **Compressed** (`rv64/decode-c.ts`) — the RV64**C** set expanded to its 32-bit
  form, so there's one execution path.
- **Devices** — `uart.ts` (NS16550: TX→console, RX FIFO, IRQ), `clint.ts`
  (mtime/mtimecmp/msip), `plic.ts` (priority/enable/threshold/claim/complete),
  `testdev.ts` (SiFive finisher → halt).
- **Memory bus** (`rv64/bus.ts`) — DRAM + MMIO routing on the QEMU `virt` map,
  little-endian, with spec'd access-fault traps.
- **Backend** (`machines/rv64/machine.ts`) — wires it into a `Machine` that loads
  a flat boot blob from the disk (over the **M0 block channel**) into DRAM, runs
  the hart, streams UART → host console, and halts via the finisher. `os-worker`
  now selects it with `case "rv64"`.

The `HELLO` program is a real RV64 binary (built by the test assembler) that
writes `"HELLO\n"` to the UART and powers off — executed by the clean-room CPU,
**in a worker**, reaching the host console.

---

## 3. How it works (M1 boot path)

```
FoundryOsEngine.boot({ backend:"rv64", devices:[{base: program}], loadSectors })   [main]
   └─ OsVmHost → OS worker (M0 plumbing, unchanged)
        os-worker: case "rv64" → createRv64Machine(host, config)        [worker]
          boot(): host.readSectors(0, loadSectors)  ──(M0 SAB block channel)──► program bytes
                  bus.loadBlob(DRAM_BASE, program); hart.pc = DRAM_BASE
                  run loop: { plic.setPending(uart.irq); clint.tick(); hart.step() } until halt
            hart.step(): fetch (16/32b) → [expandCompressed] → execute → trap?/advance
            UART TX byte ──► host.writeConsole ──► OsVmHost ConsoleSink ──► onStdout
            finisher write 0x5555 ──► halt(0) ──► host.halt ──► onExit
```

Everything left of `hart.step()` is **reused M0 code** — M1 only added the core
and devices behind the existing `Machine` seam, exactly as M0 was designed for.

---

## 4. What was written (files)

**Core — `src/os/machines/rv64/`:**

| File | Role |
|---|---|
| `types.ts` | constants (CSRs, trap causes, QEMU `virt` map), 64-bit `bigint` helpers, `CpuTrap` |
| `bus.ts` | DRAM (little-endian) + MMIO routing + access-fault traps + instruction fetch |
| `cpu.ts` | the hart: RV64IMAC + Zicsr + system, M-mode traps + interrupt delivery |
| `decode-c.ts` | RV64C → 32-bit expansion (single execution path) |
| `devices/uart.ts` · `clint.ts` · `plic.ts` · `testdev.ts` | the SoC devices |
| `machines/rv64/machine.ts` | the `rv64` backend (disk→RAM load, run loop, console, halt) |

**Wiring:** `os-worker.ts` (`case "rv64"`), `os-engine.ts` + `foundry-os-engine.ts`
(`loadSectors`/`loadAddr`/`entry` config), `src/index.ts` (exports).

**Test helpers (TEST-ONLY, never bundled) — `src/testing/`:**
`rv64-asm.ts` (an independent RV64 assembler + RV64C encoder), `rv64-harness.ts`
(hart+bus+devices builder with captured console).

**Tests (`src/os/machines/rv64/*.test.ts`):**

| File | Covers |
|---|---|
| `rv64-isa.test.ts` | I (arith/logic/shift/slt/loads/stores/branches/jal/jalr/x0), word ops, M (mul/mulh*/div/rem + W, div-by-0, overflow), A (amo*/lr/sc), Zicsr, misa |
| `rv64-compressed.test.ts` | RV64C: encoder↔decoder cross-check + execution |
| `rv64-traps.test.ts` | ecall/ebreak/illegal/load-access-fault, mret, CLINT timer + PLIC external interrupts, MIE masking |
| `rv64-devices.test.ts` | UART/CLINT/PLIC/test-finisher register behaviour |
| `rv64-m1-integration.test.ts` | **the gate**: HELLO over UART, real worker, halt(0), no fault |

---

## 5. Verification (critical, post-completion)

| Check | Result |
|---|---|
| `pnpm typecheck` | ✅ clean |
| rv64 tests (`vitest run src/os/machines/rv64`) | ✅ **42/42** (5 files) |
| Full suite (`pnpm test`) | ✅ **760/760** across 101 files (+42 vs M0, **0 regressions**) |
| `pnpm build` (tsup) | ✅ `dist/os-worker.js` = **47 KB, self-contained** (rv64 core bundled, 0 chunk-splits); `FoundryOsEngine` in `dist/index.d.ts` |
| Flake | ✅ rv64 suite + HELLO gate 3×/3 stable |

**Notable during bring-up:** every one of the 6 initial test failures was a
**test-expectation typo or step-count off-by-one** (e.g. `li` expands to two
instructions; `lui` of a `0x8000_0000`-based address sign-extends bit 31 per
spec) — the **CPU returned the spec-correct value in each case**, which is itself
evidence the core is sound. Fixed the expectations; green.

**Done-gate (plan M1):** "RV64 core + UART/CLINT/PLIC online; a bare-metal program
prints `HELLO`." → **met**, end-to-end through the real worker.

---

## 6. Honest scope notes

- **Language: TypeScript** (the plan-sanctioned v0 — decision #5); correctness is
  M1's job and `bigint` gives exact 64-bit semantics. The native-i64 WASM port —
  **AssemblyScript**, not Rust (no Rust toolchain in-sandbox) — is the later
  **performance** milestone, **done in M2** (~17×, ≈28 MIPS, boots Linux in ~10 s).
  This TS core stays as the readable reference + the unit-test target.
- **`riscv-tests` official ELF suite not run** — it needs a riscv-gcc toolchain +
  downloads not assumed here. Substituted with **comprehensive hand-authored
  per-extension ISA tests** (rv64ui/um/ua/uc-equivalent coverage) + an independent
  assembler cross-check for compressed + the HELLO gate. Wiring the official ELFs
  is a follow-up once a toolchain is available.
- **Deferred to M2 (now ✅ done):** F/D floating point, **S/U privilege modes +
  Sv39 MMU**, the **SBI shim**, and the real **kernel `Image` + DTB boot protocol**
  (replacing the flat-blob loader). **virtio-blk was NOT needed** — M2 boots from an
  **initramfs in RAM**; virtio-blk (persistent disk) is M4. Misaligned data accesses
  are handled (not trapped), which is spec-permissible.

---

## 7. Handoff to M2 ("Boot Linux")

The CPU + devices are proven. **M2 (✅ done — see [os-engine-M2.md](./os-engine-M2.md))**
added, on top of this same core, and reached an **interactive BusyBox shell on stock
riscv64 Linux 6.11**:
1. **F/D** floating point (incl. the compressed `C.FLD`/`C.FSD` — the last bug
   before the shell);
2. **Sv39 MMU** + **S/U privilege modes** + trap/interrupt delegation;
3. a minimal **clean-room SBI** (TIME/IPI/RFENCE/HSM/SRST/DBCN/legacy console);
4. a minimal **DTB** + the **boot protocol** (`Image` + DTB + initramfs, S-mode
   entry), replacing the flat-blob loader; rootfs is an **initramfs in RAM (no
   virtio-blk)** — virtio-blk is M4;
5. the whole machine compiled to **AssemblyScript→WASM** (~17×) alongside the TS core.

Target: a stock **riscv64 buildroot/Alpine** kernel boots to an interactive
busybox `/bin/sh` in the terminal — **owned CheerpOS parity**.
