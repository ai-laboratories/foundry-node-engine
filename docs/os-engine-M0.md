# FoundryOS — Phase M0: "Glue Proven"

> **Status: ✅ COMPLETE & VERIFIED** (clean-room, FlowFoundry IP).
> Plan: [os-engine-plan.md](./os-engine-plan.md) · Milestone M0.
> All code authored from the plan + public specs only — no CheerpX engine source
> was read (provenance guardrails, plan §0).

---

## 1. What M0 is (and isn't)

**Goal (from the plan):** prove the *entire* host↔worker↔disk↔console↔persistence
plumbing for the OS-in-a-worker engine **before** the clean-room RV64 CPU exists,
by running it against a deterministic **throwaway "stub" backend** (the oracle).

A green M0 means the real RISC-V machine (M1) drops into the **same seam** with
**zero changes** to the host, channels, disk, persistence, or SDK.

**M0 is NOT:** an emulator. There is no CPU, no kernel, no real Linux yet — that's
M1/M2. M0 is the load-bearing *integration* the CPU will sit inside.

---

## 2. What was accomplished

A new, self-contained `src/os/` subsystem (parallel to `FoundryNodeEngine`),
exposing a `FoundryOsEngine.boot()` facade that:

- spawns an **OS worker** and runs a pluggable **`Machine` backend** inside it;
- gives that backend **synchronous disk I/O** across the worker boundary over a
  **SharedArrayBuffer block-channel** (the same `Atomics.wait`/`waitAsync` pattern
  as FNE's `vfs-bridge`);
- serves disk sectors from an **immutable base image + copy-on-write overlay**
  (`BlockDevice`), with the base fetchable by **byte-range** (`?s=&e=` **and** the
  `Range` header — the CheerpOS/SW-proof lesson, plan §3.5);
- streams the guest **console** (UART-style raw bytes) to any number of listeners
  and to an **xterm** (`bindTerminal`, the `setConsole` analog) while keeping the
  raw stream (`onStdout`/`writeStdin`, the `setCustomConsole` analog);
- **persists the overlay** to IndexedDB (or memory) so a disk survives a reboot;
- surfaces **faults** (`onError`) instead of dying silently.

The **stub backend** (`machines/stub-machine.ts`) is the oracle: it executes a
fixed script that touches every one of those paths — base read, COW write +
read-back, a **persistent counter sector** (boot _N_ prints `counter=N`), a
multi-sector read, console out, console in (echo), `ready`, and a clean `halt`.

### Dual model — now real in code
`FoundryNodeEngine` (Node-in-worker) and `FoundryOsEngine` (OS-in-worker) are both
exported from the package root and share the same `src/threading` primitives. The
"second category of runtime" from the plan exists.

---

## 3. How it works (data path)

```
FoundryOsEngine.boot(opts)                                   [main thread]
  └─ BlockDevice(base + COW overlay)  ◄── load persisted overlay (snapshotStore)
  └─ OsVmHost
       ├─ createSyncChannel()  ───────────────► SAB block-channel
       ├─ startBlockServer(device, channel)   (serves sectors, async — never blocks UI)
       └─ osWorkerFactory() ──► OS worker  ─────────────────────────────┐
                                                                         │ postMessage
   ┌─────────────────────────────────────────────────────────────────── ▼ ───────┐
   │ os-worker.ts                                            [worker thread]       │
   │   __fpInit{blockChannel} → BlockClient                                        │
   │   start{config} → makeMachine("stub") → MachineHost:                          │
   │      readSectors/writeSectors ─► BlockClient ─► (Atomics.wait) ─► block-channel│
   │      writeConsole/ready/halt/fault ─► postMessage ─► OsVmHost ─► ConsoleSink   │
   │      stdin ◄─ postMessage ◄─ host.writeStdin                                   │
   └───────────────────────────────────────────────────────────────────────────────┘
```

- **Disk = synchronous over SAB** (a cache miss blocks the machine like a real
  disk; plan decision #14). **Console = postMessage** (low-bandwidth; decision #15).
- The worker is created by an injected factory (production:
  `new Worker(new URL('foundry-node-engine/os-worker', …))`; tests: an
  esbuild-bundled inline worker) — the host carries no build concerns, exactly
  like `ProcessManager`.

---

## 4. What was written (files)

**New subsystem — `src/os/`:**

| File | Role |
|---|---|
| `os-engine.ts` | The backend seam + all types: `Machine`/`MachineHost`/`MachineConfig`, the worker wire protocol, and the public `OsBootOptions`/`OsHandle`/`OsSnapshot` surface. `OS_SECTOR_SIZE`. |
| `block-channel.ts` | `BlockClient` (worker, synchronous sector R/W) + `startBlockServer` (main, async) over the SAB sync-channel. Binary wire codec. |
| `block-device.ts` | `BlockDevice`: immutable base (in-memory or byte-range URL) + copy-on-write overlay; `fetchRange` (`?s=&e=` + `Range`); `overlayEntries`/`loadOverlay`/`reset`. |
| `console-bridge.ts` | `ConsoleSink`: fan-out to `onStdout` listeners + `bind(term)` (xterm both ways). |
| `snapshot.ts` | `OsSnapshot` format + `OsSnapshotStore` (`MemoryOsSnapshotStore`, `IndexedDbOsSnapshotStore` over its own `foundry-os` DB); overlay (de)serialise. |
| `os-vm-host.ts` | `OsVmHost`: main-thread driver — spawn worker, wire channel + lifecycle/events, stdin, teardown. |
| `os-worker.ts` | The worker entry (env-neutral, like `engine-worker`): builds the `MachineHost`, selects the backend (`makeMachine`), pumps stdin, reports exit. |
| `machines/stub-machine.ts` | The M0 throwaway oracle (the only backend today; RV64 plugs in beside it at M1). |
| `sdk/foundry-os-engine.ts` | `FoundryOsEngine.boot()` facade + the `OsHandle` impl (snapshot/restore/reset/kill, persistence). |

**Wiring:** `src/index.ts` (exports), `tsup.config.ts` (`os-worker` build entry),
`package.json` (`./os-worker` subpath export).

**Tests (`src/os/*.test.ts`):**

| File | Covers |
|---|---|
| `block-device.test.ts` | base reads, multi-sector, past-base zeros, COW shadowing, base immutability, unaligned-write rejection, overlay round-trip, reset, **byte-range `?s=&e=` + `Range` encoding** + cache. |
| `snapshot.test.ts` | overlay (de)serialise (binary-safe, sorted), `makeSnapshot`, memory store clone-safety, IndexedDB store (fake-indexeddb), loud no-IDB error. |
| `console-bridge.test.ts` | fan-out, unsubscribe, `bind` both ways (UTF-8). |
| `os-m0-integration.test.ts` | **the done-gate**: real worker — boot, disk R/W over SAB, console stream, `ready`, stdin echo, clean halt; **overlay persistence across reboot**; **fault** on unknown backend. |

---

## 5. Verification (critical, post-completion)

| Check | Result |
|---|---|
| `pnpm typecheck` (`tsc --noEmit`) | ✅ clean |
| OS tests (`vitest run src/os/`) | ✅ **20/20** |
| Full suite (`pnpm test`) | ✅ **718/718** across 96 files (20 added, 0 regressions) |
| `pnpm build` (tsup) | ✅ `dist/os-worker.js` = **7.59 KB, self-contained** (no chunk splits → blob-loadable); `FoundryOsEngine`/`OsHandle`/`OsBootOptions` present in `dist/index.d.ts` |
| Worker browser-safety | ✅ `node:worker_threads` require is `isNode`-guarded, identical to the shipped `engine-worker` |
| Flake check | ✅ integration test 3×/3 (real-worker timing stable) |

**Done-gate (plan M0):** "host boots a [machine] in a worker, streams a console,
persists the overlay, validated against a throwaway oracle." → **met**, and the
integration test is the executable proof.

---

## 6. Deliberately deferred (not part of M0)

- **The CPU** — RV64GC core, MMU, SBI, virtio-blk, real kernel boot → **M1/M2**.
- **`net-proxy.ts`** (virtio-net → fetch/WS) → **M4**.
- **A browser example** (`examples/linux-vm/`) → deferred to **M2**, when there's a
  real boot to show; a stub demo would be noise. The integration test is M0's proof.
- **Full RAM/CPU snapshot** (only the disk overlay persists today) → **M4**.
- Accepted-but-unused-yet boot options (`kernelUrl`, `dtbUrl`, `initrdUrl`,
  `mounts`, `coreWasmUrl`) are forward-looking for **M1+** and documented as such.

---

## 7. Handoff to M1

The seam is ready. M1 adds `machines/rv64/` (the clean-room RV64GC core — written in
TypeScript, then compiled to WASM via **AssemblyScript** in M2 for ~17× speed) and a
`case "rv64":` in `os-worker.ts`'s `makeMachine`. Nothing in the host,
block-channel, `BlockDevice`, `ConsoleSink`, persistence, or `FoundryOsEngine`
changes — M0 exists precisely so that swap is the only new surface. First target:
a bare-metal program that prints `HELLO` over the UART, gated on the official
`riscv-tests` suite.
