/**
 * net-router — a virtual NAT router / gateway for a multi-VM LAN.
 * ==============================================================
 *
 * This is a ROUTER, not a bare switch. It is the default gateway (`10.0.2.2`) for an
 * in-browser LAN (`10.0.2.0/24`) shared by several guest VMs (each a virtio-net NIC in
 * its own worker): it owns an IP, runs a DHCP server (a distinct lease per VM —
 * `10.0.2.15`, `.16`, …), a DNS server, answers ICMP, and **NATs** the LAN onto the
 * real internet by bridging guest TCP to `fetch`. It *also* integrates L2 switching —
 * proxy-ARP + unicast forwarding between VMs — so guests reach each other directly
 * (real VM↔VM ping). Same NAT model as the single-VM `net-slirp`, but multi-port.
 * Lives on the main thread; each `OsHandle`'s `onNetTx`/`pushNetFrame` (with
 * `net:"external"`) wires a VM to a port. Clean-room, from the RFCs.
 */

const GW_IP = [10, 0, 2, 2];
const GW_MAC = [0x52, 0x54, 0x00, 0x12, 0x35, 0x02];
const DNS_BASE = [10, 4, 0, 0]; // synthetic A-record pool

const ip4 = (a: number[]): number => ((a[0] << 24) | (a[1] << 16) | (a[2] << 8) | a[3]) >>> 0;
const toIp = (v: number): number[] => [(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff];
const macKey = (m: number[] | Uint8Array, o = 0): string => `${m[o]}:${m[o + 1]}:${m[o + 2]}:${m[o + 3]}:${m[o + 4]}:${m[o + 5]}`;
const isBroadcast = (f: Uint8Array): boolean => f[0] === 0xff && f[1] === 0xff && f[2] === 0xff;
const sameMac = (f: Uint8Array, o: number, m: number[]): boolean => m.every((b, i) => f[o + i] === b);

function checksum(buf: Uint8Array, off: number, len: number, init = 0): number {
  let sum = init;
  for (let i = 0; i < len - 1; i += 2) sum += (buf[off + i] << 8) | buf[off + i + 1];
  if (len & 1) sum += buf[off + len - 1] << 8;
  while (sum >> 16) sum = (sum & 0xffff) + (sum >> 16);
  return (~sum) & 0xffff;
}

interface Port {
  id: number;
  send: (frame: Uint8Array) => void;
  mac: number[] | null; // learned from the VM's frames
  ip: number[]; // assigned by DHCP
}
interface TcpConn {
  port: Port;
  guestMac: number[];
  guestIp: number;
  guestPort: number;
  dstIp: number;
  dstPort: number;
  rcvNext: number;
  sndNext: number;
  req: number[];
  fetched: boolean;
  finSent: boolean;
}

export interface VirtualRouterOptions {
  fetchImpl?: typeof fetch;
  corsProxy?: string;
  log?: (msg: string) => void;
}

export class VirtualRouter {
  private ports: Port[] = [];
  private dnsMap = new Map<number, string>();
  private dnsNext = 1;
  private conns = new Map<string, TcpConn>();
  private fetchImpl: typeof fetch;

  constructor(private opts: VirtualRouterOptions = {}) {
    this.fetchImpl = opts.fetchImpl ?? (globalThis.fetch.bind(globalThis) as typeof fetch);
  }
  private log(m: string) {
    this.opts.log?.(m);
  }

  /**
   * Plug a VM's NIC into the router. Pass a stable `slot` to pin the lease (so a
   * stopped/restarted VM keeps its IP); otherwise the lowest free slot is used.
   * Returns `{ input, ip, disconnect }`.
   */
  connect(send: (frame: Uint8Array) => void, opts: { slot?: number } = {}): { input: (f: Uint8Array) => void; ip: string; disconnect: () => void } {
    let id = opts.slot;
    if (id === undefined) {
      const used = new Set(this.ports.map((p) => p.id));
      id = 0;
      while (used.has(id)) id++;
    }
    const port: Port = { id, send, mac: null, ip: [10, 0, 2, 15 + id] };
    this.ports.push(port);
    // a fresh connection has no learned MAC and a clean slate of conns
    for (const k of [...this.conns.keys()]) if (k.startsWith(`${id}:`)) this.conns.delete(k);
    return {
      input: (f) => this.onFrame(port, f),
      ip: port.ip.join("."),
      disconnect: () => { this.ports = this.ports.filter((p) => p !== port); },
    };
  }

  /** Find the port owning an IP (a VM lease, learned MAC present). */
  private portForIp(ip: number): Port | null {
    return this.ports.find((p) => p.mac && ip4(p.ip) === ip) ?? null;
  }

  private onFrame(port: Port, f: Uint8Array): void {
    if (f.length < 14) return;
    port.mac = [f[6], f[7], f[8], f[9], f[10], f[11]]; // learn
    const eth = (f[12] << 8) | f[13];
    if (isBroadcast(f)) {
      if (eth === 0x0806) this.arp(port, f); // ARP request → proxy-ARP
      else if (eth === 0x0800) this.ipv4(port, f, true); // DHCP discover, etc.
      return;
    }
    if (sameMac(f, 0, GW_MAC)) {
      if (eth === 0x0800) this.ipv4(port, f, false); // to the gateway (DNS / ICMP / TCP)
      return;
    }
    // unicast to another VM on the LAN → L2 forward
    const dest = this.ports.find((p) => p.mac && sameMac(f, 0, p.mac));
    if (dest && dest !== port) {
      this.log(`L2  ${port.ip.join(".")} → ${dest.ip.join(".")}  (${f.length}B)`);
      dest.send(f.slice());
    }
  }

  // --- framing -----------------------------------------------------------
  private ethTo(port: Port, srcMac: number[], etherType: number, payload: Uint8Array): void {
    const fr = new Uint8Array(14 + payload.length);
    fr.set(port.mac!, 0);
    fr.set(srcMac, 6);
    fr[12] = etherType >> 8;
    fr[13] = etherType & 0xff;
    fr.set(payload, 14);
    port.send(fr);
  }
  private ipTo(port: Port, proto: number, srcIp: number, dstIp: number, payload: Uint8Array, srcMac = GW_MAC): void {
    const ip = new Uint8Array(20 + payload.length);
    ip[0] = 0x45;
    ip[2] = ip.length >> 8;
    ip[3] = ip.length & 0xff;
    ip[8] = 64;
    ip[9] = proto;
    ip.set(toIp(srcIp), 12);
    ip.set(toIp(dstIp), 16);
    const c = checksum(ip, 0, 20);
    ip[10] = c >> 8;
    ip[11] = c & 0xff;
    ip.set(payload, 20);
    this.ethTo(port, srcMac, 0x0800, ip);
  }

  // --- ARP: proxy-ARP for the gateway + any VM's IP ----------------------
  private arp(port: Port, f: Uint8Array): void {
    if (f.length < 42 || ((f[20] << 8) | f[21]) !== 1) return; // request only
    const target = ((f[38] << 24) | (f[39] << 16) | (f[40] << 8) | f[41]) >>> 0; // target IP
    let mac: number[] | null = null;
    if (target === ip4(GW_IP)) mac = GW_MAC;
    else { const p = this.portForIp(target); if (p && p !== port) mac = p.mac; }
    if (!mac) return;
    this.log(`ARP ${toIp(target).join(".")} is-at ${macKey(mac)}`);
    const r = new Uint8Array(28);
    r.set([0, 1, 8, 0, 6, 4, 0, 2], 0);
    r.set(mac, 8);
    r.set([f[38], f[39], f[40], f[41]], 14); // sender IP = the queried target
    r.set([f[6], f[7], f[8], f[9], f[10], f[11]], 18); // target = requester
    r.set([f[28], f[29], f[30], f[31]], 24);
    this.ethTo(port, mac, 0x0806, r);
  }

  // --- IPv4: DHCP / DNS / ICMP(synthesized) / TCP→fetch -------------------
  private ipv4(port: Port, f: Uint8Array, broadcast: boolean): void {
    const o = 14;
    const ihl = (f[o] & 0x0f) * 4;
    const proto = f[o + 9];
    const srcIp = ((f[o + 12] << 24) | (f[o + 13] << 16) | (f[o + 14] << 8) | f[o + 15]) >>> 0;
    const dstIp = ((f[o + 16] << 24) | (f[o + 17] << 16) | (f[o + 18] << 8) | f[o + 19]) >>> 0;
    const l4 = o + ihl;
    if (proto === 17) this.udp(port, f, l4);
    else if (proto === 1 && !broadcast) this.icmp(port, f, l4, srcIp, dstIp);
    else if (proto === 6 && !broadcast) this.tcp(port, f, l4, srcIp, dstIp);
  }

  private udp(port: Port, f: Uint8Array, o: number): void {
    const sport = (f[o] << 8) | f[o + 1];
    const dport = (f[o + 2] << 8) | f[o + 3];
    const payload = f.slice(o + 8);
    if (dport === 67) this.dhcp(port, payload);
    else if (dport === 53) this.dns(port, payload, sport);
  }
  private udpTo(port: Port, sport: number, dport: number, srcIp: number, dstIp: number, payload: Uint8Array): void {
    const u = new Uint8Array(8 + payload.length);
    u[0] = sport >> 8; u[1] = sport & 0xff; u[2] = dport >> 8; u[3] = dport & 0xff;
    u[4] = u.length >> 8; u[5] = u.length & 0xff;
    u.set(payload, 8);
    this.ipTo(port, 17, srcIp, dstIp, u);
  }

  private dhcp(port: Port, p: Uint8Array): void {
    if (p.length < 240 || p[0] !== 1) return;
    let msgType = 0;
    for (let i = 240; i < p.length && p[i] !== 255; ) { if (p[i] === 53) msgType = p[i + 2]; i += 2 + p[i + 1]; }
    if (msgType !== 1 && msgType !== 3) return;
    const reply = new Uint8Array(300);
    reply[0] = 2; reply[1] = 1; reply[2] = 6;
    reply.set(p.slice(4, 8), 4);
    reply.set(port.ip, 16); // yiaddr — this port's lease
    reply.set(p.slice(28, 34), 28);
    reply.set([0x63, 0x82, 0x53, 0x63], 236);
    let i = 240;
    const put = (opt: number, ...v: number[]) => { reply[i++] = opt; reply[i++] = v.length; for (const x of v) reply[i++] = x; };
    put(53, msgType === 1 ? 2 : 5);
    put(54, ...GW_IP);
    put(51, 0, 0xff, 0xff, 0xff);
    put(1, 255, 255, 255, 0);
    put(3, ...GW_IP);
    put(6, ...GW_IP);
    reply[i++] = 255;
    if (msgType === 3) this.log(`DHCP lease ${port.ip.join(".")} → ${macKey(port.mac!)}`);
    this.udpTo(port, 67, 68, ip4(GW_IP), ip4(port.ip), reply.slice(0, Math.max(300, i)));
  }

  private dns(port: Port, p: Uint8Array, sport: number): void {
    if (p.length < 12 || ((p[4] << 8) | p[5]) < 1) return;
    let o = 12;
    const labels: string[] = [];
    while (o < p.length && p[o] !== 0) { const len = p[o++]; labels.push(String.fromCharCode(...p.slice(o, o + len))); o += len; }
    o++;
    const qtype = (p[o] << 8) | p[o + 1];
    o += 4;
    const query = p.slice(0, o);
    const r = new Uint8Array(query.length + (qtype === 1 ? 16 : 0));
    r.set(query, 0);
    r[2] = 0x81; r[3] = 0x80;
    if (qtype === 1) {
      const synth = (ip4(DNS_BASE) + this.dnsNext++) >>> 0;
      this.dnsMap.set(synth, labels.join("."));
      this.log(`DNS ${labels.join(".")} → ${toIp(synth).join(".")}`);
      r[7] = 1;
      let i = query.length;
      r[i++] = 0xc0; r[i++] = 0x0c; r[i++] = 0; r[i++] = 1; r[i++] = 0; r[i++] = 1;
      r[i++] = 0; r[i++] = 0; r[i++] = 0; r[i++] = 60; r[i++] = 0; r[i++] = 4;
      r.set(toIp(synth), i);
    }
    this.udpTo(port, 53, sport, ip4(GW_IP), ip4(port.ip), r);
  }

  // ICMP echo to an EXTERNAL host (routed via the gateway) — synthesized reply.
  private icmp(port: Port, f: Uint8Array, o: number, srcIp: number, dstIp: number): void {
    if (f[o] !== 8) return;
    this.log(`ICMP ${toIp(srcIp).join(".")} → ${toIp(dstIp).join(".")} (gateway echo)`);
    const body = f.slice(o);
    body[0] = 0; body[2] = 0; body[3] = 0;
    const c = checksum(body, 0, body.length);
    body[2] = c >> 8; body[3] = c & 0xff;
    this.ipTo(port, 1, dstIp, srcIp, body); // src = the pinged host, dst = the VM
  }

  // --- TCP → HTTP-over-fetch (same as net-slirp, keyed per port) ----------
  private tcpSeg(conn: TcpConn, flags: number, payload: Uint8Array): void {
    const t = new Uint8Array(20 + payload.length);
    t[0] = conn.dstPort >> 8; t[1] = conn.dstPort & 0xff;
    t[2] = conn.guestPort >> 8; t[3] = conn.guestPort & 0xff;
    const seq = conn.sndNext >>> 0;
    t[4] = (seq >>> 24) & 0xff; t[5] = (seq >>> 16) & 0xff; t[6] = (seq >>> 8) & 0xff; t[7] = seq & 0xff;
    const ack = conn.rcvNext >>> 0;
    t[8] = (ack >>> 24) & 0xff; t[9] = (ack >>> 16) & 0xff; t[10] = (ack >>> 8) & 0xff; t[11] = ack & 0xff;
    t[12] = 0x50; t[13] = flags; t[14] = 0xff; t[15] = 0xff;
    t.set(payload, 20);
    const pseudo = new Uint8Array(12);
    pseudo.set(toIp(conn.dstIp), 0); pseudo.set(toIp(conn.guestIp), 4); pseudo[9] = 6;
    pseudo[10] = t.length >> 8; pseudo[11] = t.length & 0xff;
    let sum = 0;
    for (let i = 0; i < 12; i += 2) sum += (pseudo[i] << 8) | pseudo[i + 1];
    const c = checksum(t, 0, t.length, sum);
    t[16] = c >> 8; t[17] = c & 0xff;
    this.ipTo(conn.port, 6, conn.dstIp, conn.guestIp, t);
    if (payload.length) conn.sndNext = (conn.sndNext + payload.length) >>> 0;
    if (flags & 0x02) conn.sndNext = (conn.sndNext + 1) >>> 0;
    if (flags & 0x01) conn.sndNext = (conn.sndNext + 1) >>> 0;
  }

  private tcp(port: Port, f: Uint8Array, o: number, srcIp: number, dstIp: number): void {
    const sport = (f[o] << 8) | f[o + 1], dport = (f[o + 2] << 8) | f[o + 3];
    const seq = ((f[o + 4] << 24) | (f[o + 5] << 16) | (f[o + 6] << 8) | f[o + 7]) >>> 0;
    const flags = f[o + 13];
    const data = f.slice(o + (f[o + 12] >> 4) * 4);
    const key = `${port.id}:${sport}->${dstIp}:${dport}`;
    if (flags & 0x02 && !(flags & 0x10)) {
      const conn: TcpConn = { port, guestMac: [...port.mac!], guestIp: srcIp, guestPort: sport, dstIp, dstPort: dport, rcvNext: (seq + 1) >>> 0, sndNext: (0x40000000 + this.dnsNext * 1000) >>> 0, req: [], fetched: false, finSent: false };
      this.conns.set(key, conn);
      this.tcpSeg(conn, 0x12, new Uint8Array(0));
      return;
    }
    const conn = this.conns.get(key);
    if (!conn) return;
    if (data.length) { conn.rcvNext = (conn.rcvNext + data.length) >>> 0; for (const b of data) conn.req.push(b); this.tcpSeg(conn, 0x10, new Uint8Array(0)); this.maybeFetch(conn); }
    if (flags & 0x01) { conn.rcvNext = (conn.rcvNext + 1) >>> 0; this.tcpSeg(conn, 0x10, new Uint8Array(0)); if (!conn.finSent) { this.tcpSeg(conn, 0x11, new Uint8Array(0)); conn.finSent = true; } this.conns.delete(key); }
  }

  private maybeFetch(conn: TcpConn): void {
    if (conn.fetched) return;
    const text = String.fromCharCode(...conn.req);
    if (text.indexOf("\r\n\r\n") < 0) return;
    conn.fetched = true;
    const m = /^(\w+)\s+(\S+)\s+HTTP/.exec(text.split("\r\n")[0]);
    const host = (/host:\s*(\S+)/i.exec(text) || [])[1] || this.dnsMap.get(conn.dstIp) || "";
    if (!m || !host) return this.sendHttp(conn, `HTTP/1.1 502 Bad Gateway\r\ncontent-length: 0\r\nconnection: close\r\n\r\n`, new Uint8Array(0));
    const url = `http://${host}${m[2].startsWith("/") ? m[2] : "/" + m[2]}`;
    this.log(`[router] NAT ${m[1]} ${url} (from ${conn.guestIp >>> 0 ? toIp(conn.guestIp).join(".") : "?"})`);
    const target = this.opts.corsProxy ? this.opts.corsProxy + encodeURIComponent(url) : url;
    this.fetchImpl(target, { method: m[1], redirect: "follow" })
      .then(async (res) => { const body = new Uint8Array(await res.arrayBuffer()); this.sendHttp(conn, `HTTP/1.1 ${res.status} ${res.statusText}\r\ncontent-length: ${body.length}\r\nconnection: close\r\n\r\n`, body); })
      .catch((e) => this.sendHttp(conn, `HTTP/1.1 502 Bad Gateway\r\ncontent-length: 0\r\nconnection: close\r\n\r\n`, new TextEncoder().encode(String((e as Error)?.message ?? e))));
  }
  private sendHttp(conn: TcpConn, head: string, body: Uint8Array): void {
    const all = new Uint8Array(head.length + body.length);
    all.set(new TextEncoder().encode(head), 0);
    all.set(body, head.length);
    for (let i = 0; i < all.length; i += 1400) this.tcpSeg(conn, 0x18, all.subarray(i, i + 1400));
    if (!conn.finSent) { this.tcpSeg(conn, 0x11, new Uint8Array(0)); conn.finSent = true; }
  }
}
