# FoundryOS — M4: networking + virtio-9p + VM snapshot + multi-VM LAN

> **Status: ✅ DONE.** Each capability is its own virtio device + a clean-room host bridge:
> - **Networking** — `eth0` + DHCP IP + ARP/ICMP/DNS + **HTTP egress to the real
>   internet** (`wget http://example.com`) via a slirp NAT → `fetch`. §2–§6.
> - **virtio-9p** — mount an FNE **`MemoryVolume`** inside the guest (`mount -t 9p …
>   fnevol /mnt`), **bidirectionally** (the capability CheerpOS never had). §7.
> - **VM snapshot** — capture the whole machine (CPU + all devices + guest RAM) and
>   **resume it in a fresh core** (resume-not-reboot). §8.
> - **Multi-VM LAN** — several VMs on one in-browser **`VirtualRouter`** (a NAT
>   router/gateway with integrated L2 switching): distinct DHCP IPs + MACs, real
>   VM↔VM ping, shared internet egress. §9.
> - **Snapshot via the handle + UI** — `os.snapshotVm()`/`restoreVm()` across the
>   worker, the os-terminal save/download/upload/reset + resume-on-refresh, **2 GiB**
>   RAM. §10.

## 1. The shape of the problem

A browser tab can't open raw sockets — only `fetch` (HTTP/HTTPS) and WebSocket. So
guest network traffic can't go straight to the wire; it has to be **terminated in
the host and re-originated as `fetch`**. This is the WebVM / container2wasm
"net=browser" model, built clean-room here from the public RFCs:

```
guest kernel ──virtio-net──► WASM core ──netOut──► slirp NAT (worker) ──fetch──► internet
   (eth0)      (virtqueues)   (rv64.ts)            (net-slirp.ts)      (HTTP)
        ◄───────────────────── rxFrame ◄───────────── send() ◄────────── response
```

### What works / what can't (inherent browser limits)

| Capability | Status |
|---|---|
| `eth0`, DHCP lease, ARP, link up | ✅ |
| `ping <anything>` — `8.8.8.8`, `google.com`, the gateway | ✅ the NAT answers ICMP echo itself (a synthesized reply, not a real round-trip — the ~30 ms is emulation latency) |
| DNS resolution | ✅ (spoofed → synthetic IPs the NAT proxies) |
| `wget http://…`, package mirrors, HTTP APIs | ✅ (bridged to `fetch`) |
| raw TCP to arbitrary ports | ❌ — the browser has no raw sockets; HTTP egress goes via `fetch` |
| end-to-end HTTPS *from the guest* | ❌ — the NAT can't terminate the guest's TLS |

So `ping 8.8.8.8` and `wget http://google.com` both work; a raw `nc host 22` does not.

## 2. virtio-net in the WASM core (`asm/rv64.ts`)

A virtio-mmio v2 device at `0x1000_1000` (DTB node + PLIC IRQ 1), authored from the
public virtio 1.x spec:

- **Feature negotiation** offering `VIRTIO_NET_F_MAC` + `VIRTIO_F_VERSION_1`; MAC
  `52:54:00:12:34:56` in config space.
- **Split virtqueues** — queue 0 = RX, queue 1 = TX. On `QueueNotify(TX)` the device
  walks each available descriptor chain, strips the 12-byte `virtio_net_hdr_v1`, and
  hands the Ethernet frame to JS via the **`netOut`** import.
- **`rxFrame` export** delivers an inbound frame: it writes the net header + payload
  into an available RX descriptor, advances the used ring, and raises the device IRQ.
- Scratch buffers `NET_TX_BUF`/`NET_RX_BUF` in linear memory carry frames across the
  WASM↔JS boundary; `wasm-cpu.ts` exposes `pushNetFrame()` / the `onNetTx` callback.

## 3. The NAT (`net-slirp.ts`)

A clean-room user-space stack (`Slirp`) that speaks just enough of the LAN the kernel
expects — gateway `10.0.2.2`, guest `10.0.2.15` (QEMU-user numbering):

- **ARP** — answers for the gateway/subnet so the guest's neighbour table resolves.
- **DHCP** — DISCOVER→OFFER, REQUEST→ACK with the lease + router + DNS (option set).
- **DNS** — answers A queries with a synthetic IP from `10.4.0.0/16`, remembering
  `synthetic-IP → hostname` so the matching TCP connection can be proxied.
- **ICMP** — echo reply for pings to **any** address (so `ping 8.8.8.8` succeeds — a
  synthesized reply, not a real round-trip).
- **TCP → HTTP-over-fetch** — a minimal state machine (SYN/ACK/data/FIN with correct
  seq/ack + pseudo-header checksums) terminates the guest's HTTP connection, reads the
  request, `fetch()`es the real URL (from the `Host` header / DNS map), and streams the
  response back as TCP segments.

### Browser CORS

In Node `fetch` has no CORS, so it reaches anything. In the browser, cross-origin
responses aren't readable without CORS headers, so the NAT takes an optional
**`corsProxy`** and requests `${corsProxy}${encodeURIComponent(url)}`. The examples
server exposes a same-origin one at **`/__net__?url=`**; `examples/os-terminal/`
passes `netProxy: "/__net__?url="`.

## 4. Wiring + API

- `bootLinuxWasm({ …, onNetTx })` + `machine.pushNetFrame()` expose the raw seam.
- `createWasmMachine` (the `rv64-wasm` worker backend) builds the `Slirp` NAT by
  default; `MachineConfig`/`OsBootOptions` add **`net?: boolean`** (default on) and
  **`netProxy?: string`**.
- `FoundryOsEngine.boot({ backend: "rv64-wasm", net: true, netProxy })` → the guest
  has networking with no further setup (the BusyBox init runs `udhcpc`).
- Exported: `Slirp` / `SlirpOptions`.

## 5. Verification

| Check | Result |
|---|---|
| `eth0` created (virtio-net probe) | ✅ UP, MAC `52:54:00:12:34:56` |
| DHCP lease | ✅ `inet addr:10.0.2.15` |
| ICMP | ✅ `ping -c2 10.0.2.2` → 0% loss |
| DNS + TCP + HTTP egress (node) | ✅ `wget http://example.com` → live HTML |
| **Worker path** | ✅ `FoundryOsEngine.boot({net:true})` → IP + `wget` reaches the internet |
| NAT unit tests (CI) | ✅ `net-slirp.test.ts` — ARP/ICMP/DHCP/DNS, 4 tests |
| Worker boot test (guarded) | ✅ asserts the guest gets `10.0.2.15` |
| Browser CORS proxy | ✅ `serve.js /__net__?url=` returns the page same-origin |
| Full suite | ✅ 811/811 (incl. `net-router` + guarded boot/9p/snapshot tests) |

## 6. Files (all of M4)

- `asm/rv64.ts` — virtio-net/blk/9p devices; `netOut`/`rxFrame`; `setNetMac` (§9);
  `saveState`/`loadState` (§8)
- `src/os/machines/rv64/dtb.ts` — `virtio_mmio@10001000/2000/3000` nodes
- `src/os/machines/rv64/net-slirp.ts` — the single-VM NAT (+ `net-slirp.test.ts`)
- `src/os/machines/rv64/net-router.ts` — the multi-VM `VirtualRouter` (§9, + `net-router.test.ts`)
- `src/os/machines/rv64/p9-server.ts` — clean-room 9P2000.L server (§7, + `p9-server.test.ts`)
- `src/os/machines/rv64/wasm-cpu.ts` — `onNetTx`/`pushNetFrame`/`setNetMac`; `saveSnapshot`/`loadSnapshot`
- `src/os/os-engine.ts` — `net`(+`"external"`)/`netProxy`/`mac`/`shareFiles` config; `net-tx`/`net-rx`/`snapshot-*` wire protocol; `VmSnapshot`
- `src/os/os-vm-host.ts`, `src/sdk/foundry-os-engine.ts` — `snapshotVm`/`restoreVm`/`onNetTx`/`pushNetFrame` on the handle; auto-MAC
- `examples/serve.js` — `/__net__?url=` CORS proxy; demos `examples/os-terminal/` (net + snapshot UI) and `examples/two-vms/` (multi-VM router)

## 7. virtio-9p — mount an FNE MemoryVolume in the guest

The "bonus capability CheerpOS never had": FNE's in-tab filesystem appears **inside**
the Linux VM, both ways.

- **Device** ([asm/rv64.ts](../asm/rv64.ts)) — a virtio-9p-mmio device (device id 9)
  at `0x1000_3000`, IRQ 3, mount tag **`fnevol`**. It's a *dumb pipe*: it shuttles the
  guest's 9P T-message to JS (`p9Request`) and writes back the R-message.
- **Server** ([p9-server.ts](../src/os/machines/rv64/p9-server.ts)) — a clean-room
  **9P2000.L** server bridging to a `MemoryVolume` (version/attach/walk/lopen/lcreate/
  read/write/readdir/getattr/setattr/mkdir/remove/clunk/statfs). fids → absolute paths.
- **Mount:** `mount -t 9p -o trans=virtio,version=9p2000.L,msize=4096 fnevol /mnt`.
  Then `cat /mnt/<file>` reads host files and `echo … > /mnt/<file>` writes back to the
  volume.
- **API:** `bootLinuxWasm({ share: vol })` (an in-process `MemoryVolume`), or
  `FoundryOsEngine.boot({ shareFiles: { "/path": "content" } })` (seeded in the worker).
- *Note:* the 9p device needs at least one other active virtio device (net or disk)
  alongside it; the usual configs (net on by default, or `diskMiB`) satisfy this.
- **Verified:** `p9-server.test.ts` (6 protocol tests, CI), `rv64-wasm-9p.test.ts`
  (guarded: mount + read a host file + write back through the worker).

## 8. VM snapshot — resume, don't reboot

Capture the **whole machine** and restore it into a fresh core.

- **Core** ([asm/rv64.ts](../asm/rv64.ts)) — `saveState`/`loadState` serialize all CPU
  state (X/F, pc, every CSR, FP flags, the LR/SC reservation, the timer) **and** all
  device state (UART, PLIC, virtio-net/blk/9p queues) to a scratch buffer; the TLB is a
  cache (rebuilt on restore). `wasm-cpu.ts` pairs that blob with the guest-RAM image
  (`VmSnapshot = { cpu, ram }`) — `core.saveSnapshot()` / `core.loadSnapshot()`.
- **Resume:** a new `WasmRv64` + `init(memMiB)` + `loadSnapshot(snap)` reproduces a
  **byte-identical** machine that keeps running from the exact instruction — not a
  reboot.
- **Verified:** `rv64-snapshot.test.ts` (deterministic CPU/RAM round-trip, CI),
  `rv64-wasm-snapshot.test.ts` (guarded: a tmpfs token written before the snapshot is in
  the RAM image, restore is byte-identical, and the restored VM executes new input
  without re-printing the boot log).
- *Cost:* the RAM image is the full guest RAM (e.g., 256 MiB) — heavy, hence opt-in
  (decision #16). The disk-overlay persistence of M3 is the cheap, sparse alternative.

## 9. Multi-VM LAN — a `VirtualRouter` (a router, not a switch)

Several VMs can share one virtual LAN (`10.0.2.0/24`) through a
[`VirtualRouter`](../src/os/machines/rv64/net-router.ts) on the main thread. Despite the
"LAN" framing it is a **router / NAT gateway**, not a bare L2 switch:

| What it does | What that makes it |
|---|---|
| owns the gateway IP `10.0.2.2`; routes the LAN to the internet via **NAT → `fetch`** | **router + NAT** (L3) |
| **DHCP** server (a distinct lease per VM: `10.0.2.15`, `.16`, …), **DNS**, **ICMP** | gateway services |
| MAC learning + **proxy-ARP** + unicast forwarding between VMs | integrated **L2 switch** |

A pure switch is L2-only — no IP, no DHCP/NAT, transparent to ARP. This owns `10.0.2.2`,
answers ARP/DHCP/DNS, and routes off-LAN, so it's a **router with a built-in switch**
(like a home-router box). VM↔VM traffic is switched (real ping between guests); off-LAN
traffic is NATed to the host's `fetch`.

**External-net wiring.** Boot each VM with **`net: "external"`** — the worker forwards
its NIC's TX frames to the main thread (`net-tx` → `os.onNetTx`) instead of running an
in-worker NAT, and inbound frames return via `os.pushNetFrame` (`net-rx`).
`router.connect(send, { slot })` gives each VM a port + a stable IP slot:

```js
const router = new VirtualRouter({ corsProxy: "/__net__?url=" });
const port = router.connect((frame) => os.pushNetFrame(frame), { slot: 0 });
os.onNetTx((frame) => port.input(frame));
```

**Per-VM MAC (the bug that broke inter-VM ping).** The core originally hard-coded ONE
virtio-net MAC (`52:54:00:12:34:56`) and advertised `VIRTIO_NET_F_MAC`, so every guest
used the *same* address — L2 forwarding couldn't tell them apart, and a VM's echo reply
matched its *own* port and was dropped (inter-VM ping = 100% loss). Fixed with a
`setNetMac` core export + a `mac` boot option; the facade **auto-assigns a unique MAC**
per `net:"external"` VM (`52:54:00:00:00:0N`).

**Scaling.** Unique MACs up to 65 535 VMs; the real ceiling is the IP scheme
(`10.0.2.{15+slot}` → ~240 usable on the `/24`). In practice RAM/cores bind first — each
VM is a worker (≈ its `memMiB` + its own host thread).

**Demo + tests.** [`examples/two-vms/`](../examples/two-vms/) — three stacked cards
(router on top, then VM 1 / VM 2), each with its own ▶Start/■Stop + terminal (no main
Run button); the router card streams a live log (DHCP/ARP/L2/DNS/NAT). Verified by
`net-router.test.ts` (5 deterministic tests: distinct leases, proxy-ARP, L2 forwarding,
ICMP synth, drop-unknown) and end-to-end in the browser (VM2→VM1 `ping`, 0 % loss).

## 10. Snapshot through the `OsHandle` + the terminal UI; 2 GiB RAM

The core snapshot (§8) is now exposed on the worker handle: `os.snapshotVm()` /
`os.restoreVm(snap)` cross the worker boundary — the worker **transfers** the
`{cpu, ram}` ArrayBuffers to the main thread (no copy). The
[`examples/os-terminal/`](../examples/os-terminal/) toolbar drives them:

- **💾 Save state** → snapshot → IndexedDB; a **page refresh then resumes** the VM
  instead of rebooting (it also auto-saves periodically).
- **⬇ Download / ⬆ Upload** → move the snapshot as a `.vmsnap` file.
- **↻ Reset** → wipe the saved snapshot and reboot fresh.

Guest RAM is configurable up to **2 GiB** (`memMiB: 2048` boots fine — wasm32's linear
memory caps at 4 GiB). Note the snapshot scales with RAM, so a 2 GiB VM is a 2 GiB image
(the sparse M3 disk-overlay stays cheap).

## 11. Beyond M4

Full TCP / HTTPS / raw ports need a **WebSocket↔TCP relay** (a host process that
owns real sockets); the virtio-net seam is already in place to tunnel frames to one.
That's the optional next step; the in-browser HTTP-egress model here needs no extra
infrastructure beyond the same-origin CORS proxy. SMP (≥2 vCPUs per VM) and a JIT are
M5.
