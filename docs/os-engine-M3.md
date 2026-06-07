# FoundryOS — M3 (persist + dual model)

> **Status: ✅ DONE.** Two capabilities: **(a)** a **virtio-blk persistent disk** —
> the guest gets `/dev/vda`, and writes survive a refresh via the COW overlay →
> IndexedDB; **(b)** the **dual model** — the FoundryNodeEngine Node.js runtime and a
> FoundryOS Linux VM coexist in **one tab, one terminal**, switched by an `os` command.
> Verified through the worker path and in a real (headless) browser. 797/797 suite.

## M3a — virtio-blk persistent disk

### The device (`asm/rv64.ts`)
A virtio-mmio v2 block device (device id 2) at `0x1000_2000` (DTB node + PLIC IRQ 2),
authored from the public virtio 1.x spec. One request queue; each request is a
descriptor chain — a 16-byte header (`type`, `sector`), data descriptors, and a 1-byte
status. `type` 0 = read, 1 = write. The device walks the chain and bridges each data
segment to the host via the **`blkRead`/`blkWrite`** imports (linear-memory offset ↔
disk sector); capacity is set by `setBlkCapacity`. The DTB node is only emitted when a
disk is configured (`hasBlock`), so a diskless boot is unchanged.

### The persistence path (reusing M0)
```
guest /dev/vda ─virtio-blk─► WASM core ─blkRead/blkWrite─► host.readSectors/writeSectors
                                                            └─ SAB block channel ─► main-thread
   BlockDevice (base + COW overlay)  ──overlayEntries──►  makeSnapshot ──► IndexedDB (persistKey)
   restore on boot:  store.get(persistKey) ──► loadOverlay  (before the worker reads)
```
The guest's sector writes ride the **existing M0 SAB block channel** to the main-thread
`BlockDevice`, whose **copy-on-write overlay** is the only thing persisted (sparse —
just the written sectors). `FoundryOsHandle.snapshot()` (and best-effort `kill()`)
persist it; `FoundryOsEngine.boot()` restores it before the machine starts.

### API
`FoundryOsEngine.boot({ backend:"rv64-wasm", diskMiB: 16, persistKey, snapshotStore })`
gives the guest a blank `/dev/vda` of `diskMiB` whose writes persist. (`MachineConfig`
gains `diskSectors`; the facade derives it from the device's `sectorCount`.)

### Bug fixed
A `size`-only blank `BlockDevice` (no base, no url) tried to **fetch a base image** for
sectors within its capacity → threw → the block-server serve failed → the worker
deadlocked on the first sector read. Fixed: a blank disk reads **zeros** for unwritten
sectors ([block-device.ts](../src/os/block-device.ts) `readBaseSector`).

### Verified
- `rv64-blk.test.ts` (unit, CI): blank disk reads zeros; write → snapshot → restore →
  readback; the overlay is JSON/base64-safe.
- `rv64-wasm-disk.test.ts` (guarded integration): boot → guest `dd` to `/dev/vda` +
  `sync` → persist → **reboot → restore**, with a host-side overlay assertion that the
  token survived (the kernel sees `254 0 16384 vda`).

## M3b — the dual model (`os` terminal command)

`DualTerminal` ([src/sdk/dual-terminal.ts](../src/sdk/dual-terminal.ts)) multiplexes **one
xterm** between two runtimes: the **FoundryNodeEngine** Node.js shell (active by default)
and a **FoundryOS** Linux VM. `registerOsCommand` adds an `os` (and `linux`) command to
the FNE shell; running it boots the OS and routes all terminal I/O to it until the guest
halts or the user presses **Ctrl-]** (detach), which returns control to the Node shell.
Each engine runs in its **own worker** — *js-in-worker* **+** *os-in-worker*, the dual
model the plan set out (§2).

The mux is framework-free + unit-tested (`dual-terminal.test.ts`, 5 tests: default
routing, attach, Ctrl-] detach, OS-halt return, command registration).

### Demo
[`examples/dual-terminal/`](../examples/dual-terminal/) — one terminal: a `node $` shell;
type `os` to boot Linux and attach, `Ctrl-]` to detach. Headless-browser verified
(`crossOriginIsolated`, the Node shell boots, `os` boots Linux to `Run /init` in the same
xterm).

## Files

- `asm/rv64.ts` — virtio-blk device (+ `blkRead`/`blkWrite` imports, `setBlkCapacity`)
- `src/os/machines/rv64/dtb.ts` — conditional `virtio_mmio@10002000` node
- `src/os/machines/rv64/wasm-cpu.ts` — `BlockBackend`; block backend in `createWasmMachine`
- `src/os/block-device.ts` — blank-disk-reads-zeros fix
- `src/os/os-engine.ts`, `src/sdk/foundry-os-engine.ts` — `diskMiB`/`diskSectors`
- `src/sdk/dual-terminal.ts` (+ test) — the dual-model mux + `registerOsCommand`
- `examples/dual-terminal/` — the dual-model demo
- tests: `rv64-blk.test.ts`, `rv64-wasm-disk.test.ts`, `dual-terminal.test.ts`

## Status vs the plan

M3's gate — *"COW overlay survives refresh; the `os` command coexists with the FNE `js`
runtime in one tab"* — is met. **Owned CheerpOS parity (M2–M3) is complete.** What's left
overall is M4's 9p mount + the optional RAM/CPU snapshot (networking is already done).
