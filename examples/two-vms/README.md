# Two VMs on one virtual LAN

Two stock **riscv64 Linux** VMs, each booting on **FoundryOS** in its **own Web
Worker** (so each runs on its own host CPU core), sharing **one in-browser virtual
router**. It proves the networking stack works *between* VMs, not just VM↔internet:

- each VM gets a **distinct DHCP lease** — `10.0.2.15` and `10.0.2.16`;
- they **reach each other** over the virtual router (proxy-ARP + L2 forwarding) — e.g.
  `ping 10.0.2.16` from VM 1, or run a server in one and `wget` it from the other;
- both also reach the **real internet** through the router's shared NAT → `fetch`.

## How it works

```
VM 1 (worker)  ──virtio-net──►  onNetTx ─┐                 ┌─ port 1
                ◄──pushNetFrame──────────┤  VirtualRouter  ├─ gateway 10.0.2.2
VM 2 (worker)  ──virtio-net──►  onNetTx ─┘  (main thread)  └─ port 2   → fetch
                ◄──pushNetFrame──────────
```

Each VM boots with `net: "external"`, so its NIC frames are forwarded to the main
thread (`os.onNetTx`) instead of an in-worker NAT; a `VirtualRouter` port is wired
back to the guest with `os.pushNetFrame`. The `VirtualRouter` **is the LAN's gateway**
(`10.0.2.2`): it runs DHCP (a distinct lease per VM), DNS, ICMP, and **NATs** the LAN
onto the real internet via `fetch`. It *also* integrates **L2 switching** — MAC
learning + proxy-ARP + unicast forwarding between ports — so the VMs reach each other
directly. (So it's a router with a built-in switch, like a home-router box — not a
bare L2 switch.)

```js
const router = new VirtualRouter({ corsProxy: "/__net__?url=" });
const os = await FoundryOsEngine.boot({ backend: "rv64-wasm", net: "external", … });
const port = router.connect((frame) => os.pushNetFrame(frame));
os.onNetTx((frame) => port.input(frame));
```

## Run

```bash
pnpm build && node examples/serve.js   # → http://localhost:4400
```

Gallery → **Two VMs + a virtual router**. You get **three stacked cards**, each with its
own **▶ Start / ■ Stop** and terminal (no main Run button) — top to bottom: the
**Router**, **VM 1**, **VM 2**. Start them independently:

1. **▶ Start** the *router* first (its terminal is a live router log — DHCP / ARP / L2
   forwarding / DNS / NAT).
2. **▶ Start** each VM — it boots, DHCPs through the router, and shows its lease.
3. **■ Stop** any of them anytime; restart a VM and it keeps its IP; stop the router and
   the VMs go offline.

Then, in **VM 1**:

```sh
ping -c 3 10.0.2.16                      # reach VM 2 across the router
# in VM 2: httpd -p 80 -h /  (or: while true; do nc -lp 1234; done)
# in VM 1: wget -O - http://10.0.2.16/   # talk to a server in the other VM
ping 8.8.8.8 ; wget -O - http://example.com   # the internet, via the shared NAT
```

Uses the same kernel `Image` + `initramfs.cpio` as [`../os-terminal/`](../os-terminal/)
— provide those there first (see its README).
