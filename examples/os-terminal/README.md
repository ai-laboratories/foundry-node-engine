# Linux (RISC-V) terminal — boot real Linux in a worker

Boots a **stock, unmodified riscv64 Linux + BusyBox** inside a Web Worker on
**FoundryOS** — a clean-room RV64 emulator (CPU + Sv39 MMU + FPU + SBI) compiled to
WebAssembly — and bridges the kernel console to an xterm so you can run shell
commands. The browser counterpart of the [`terminal`](../terminal/) example, but
it's *Linux* in the tab instead of Node.

## You provide two files

The kernel + rootfs are large third-party OSS, so they aren't committed. Drop two
files into this folder:

| File | What |
|---|---|
| `Image` | an **uncompressed** riscv64 kernel for the QEMU `virt` machine |
| `initramfs.cpio` | a BusyBox **cpio** rootfs (gunzip a `.cpio.gz`) |

A known-good pair (Linux 6.11 + BusyBox), as used to validate FoundryOS:

```bash
curl -L -o examples/os-terminal/Image \
  https://raw.githubusercontent.com/felipeagger/linux-from-scratch/main/riscv64/KernelImage
curl -L https://raw.githubusercontent.com/felipeagger/linux-from-scratch/main/riscv64/initramfs.cpio.gz \
  | gunzip > examples/os-terminal/initramfs.cpio
```

Any stock `qemu-system-riscv64 -machine virt` riscv64 `Image` + initramfs works.

## Run

```bash
pnpm build              # produces dist/ (incl. os-worker.js with the rv64-wasm backend)
node examples/serve.js  # → http://localhost:4400  (cross-origin isolated, for SAB)
```

Open the gallery → **Linux (RISC-V) terminal** → ▶ Run. Wait ~10 s for the kernel
to boot to a `~ #` prompt, then type: `ls /`, `uname -a`, `cat /proc/cpuinfo`,
`echo $((6*7))`, …

### Networking

The guest has a real `eth0` (virtio-net) + an in-worker NAT, so it gets a DHCP IP and
can reach the internet over HTTP:

```sh
ifconfig eth0                 # inet addr:10.0.2.15
ping -c 2 8.8.8.8             # works — the NAT answers ICMP echo
wget -O - http://example.com  # real page, fetched via the host
```

The browser can't read cross-origin responses, so the example routes HTTP egress
through the examples server's same-origin proxy (`/__net__?url=`, set via `netProxy`).
`ping` to **any** address works because the in-worker NAT replies to ICMP echo itself
(a synthesized reply for connectivity testing — not a real round-trip; the ~30 ms is
emulation latency). The real browser limits: no **raw TCP** to arbitrary ports (HTTP
egress goes via `fetch`) and no **end-to-end HTTPS** from the guest (the NAT can't
terminate the guest's TLS). See [../../docs/os-engine-M4.md](../../docs/os-engine-M4.md).

### VM snapshots (Save / Download / Upload / Reset / resume-on-refresh)

The toolbar above the console captures the **whole machine** (CPU + every device +
the guest RAM) via `os.snapshotVm()` / `os.restoreVm()`:

- **💾 Save state** — freeze the VM to IndexedDB. **Refreshing the page then resumes
  it** instead of rebooting (the example also auto-saves every ~45 s). 
- **⬇ Download / ⬆ Upload** — move that snapshot as a `.vmsnap` file.
- **↻ Reset** — wipe the saved snapshot and reboot fresh.

The snapshot is the full guest RAM (256 MiB here — up to **2 GiB** is supported via
`memMiB`; bigger RAM ⇒ bigger snapshots).

## How it works

`FoundryOsEngine.boot({ backend: "rv64-wasm", coreWasm, kernelImage, initramfs })`
→ `OsVmHost` spawns the **OS worker** → `os-worker`'s `createWasmMachine` boots the
kernel on the WASM core (`rv64-core.wasm`) → the kernel's UART console streams back
over the worker boundary → `os.bindTerminal(term)` writes it to xterm and feeds your
keystrokes to the guest tty. ~28 MIPS; the rootfs is an initramfs in RAM (no disk).
