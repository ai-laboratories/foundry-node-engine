/**
 * net-slirp — a clean-room user-space NAT for the guest NIC (browser/Node).
 * ========================================================================
 *
 * The browser sandbox can't open raw sockets, so guest network traffic is
 * terminated here and bridged to `fetch`: the guest sees a normal Ethernet LAN
 * (gateway 10.0.2.2, itself 10.0.2.15), and HTTP requests it makes are turned into
 * `fetch()` calls against the real internet — the WebVM / container2wasm
 * "net=browser" model. Implements ARP, DHCP, DNS (spoofed A records → synthetic
 * IPs), ICMP echo (to the gateway), and a minimal TCP state machine that proxies
 * HTTP. Authored from the public RFCs (no third-party stack).
 *
 * `ping <anything>` works — the NAT answers ICMP echo for any address (a synthesized
 * reply, not a real round-trip). Inherent browser limits: HTTP egress only — no raw
 * TCP to arbitrary ports, no end-to-end TLS from the guest. `wget http://…` works.
 */

const GUEST_IP = [10, 0, 2, 15];
const GW_IP = [10, 0, 2, 2];
const GW_MAC = [0x52, 0x54, 0x00, 0x12, 0x35, 0x02];
const DNS_BASE = [10, 4, 0, 0]; // synthetic A-record pool 10.4.x.y

const ip4 = (a: number[]): number => ((a[0] << 24) | (a[1] << 16) | (a[2] << 8) | a[3]) >>> 0;
const toIp = (v: number): number[] => [(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff];
const eq = (a: Uint8Array | number[], o: number, b: number[]): boolean => b.every((x, i) => a[o + i] === x);

/** Internet 16-bit one's-complement checksum over a slice. */
function checksum(buf: Uint8Array, off: number, len: number, init = 0): number {
  let sum = init;
  for (let i = 0; i < len - 1; i += 2) sum += (buf[off + i] << 8) | buf[off + i + 1];
  if (len & 1) sum += buf[off + len - 1] << 8;
  while (sum >> 16) sum = (sum & 0xffff) + (sum >> 16);
  return (~sum) & 0xffff;
}

interface TcpConn {
  key: string;
  guestPort: number;
  dstIp: number;
  dstPort: number;
  irs: number; // initial client seq
  rcvNext: number; // next seq we expect from the guest
  sndNext: number; // our next seq
  established: boolean;
  req: number[]; // accumulated request bytes
  fetched: boolean;
  finSent: boolean;
}

export interface SlirpOptions {
  /** Deliver an Ethernet frame to the guest (→ core.pushNetFrame). */
  send: (frame: Uint8Array) => void;
  /** Transport for the HTTP bridge (defaults to global fetch). */
  fetchImpl?: typeof fetch;
  /**
   * A same-origin CORS proxy the browser can use to reach arbitrary hosts: the
   * NAT requests `${corsProxy}${encodeURIComponent(targetUrl)}`. In Node (no CORS)
   * leave it unset to fetch directly; the examples server exposes one at
   * `/__net__?url=`.
   */
  corsProxy?: string;
  /** Optional log sink. */
  log?: (msg: string) => void;
}

export class Slirp {
  private guestMac: number[] = [0x52, 0x54, 0x00, 0x12, 0x34, 0x56];
  private dnsMap = new Map<number, string>(); // synthetic IP → hostname
  private dnsNext = 1;
  private conns = new Map<string, TcpConn>();
  private fetchImpl: typeof fetch;

  constructor(private opts: SlirpOptions) {
    this.fetchImpl = opts.fetchImpl ?? (globalThis.fetch.bind(globalThis) as typeof fetch);
  }
  private log(m: string): void {
    this.opts.log?.(m);
  }

  /** A guest TX Ethernet frame. */
  input(f: Uint8Array): void {
    if (f.length < 14) return;
    this.guestMac = [f[6], f[7], f[8], f[9], f[10], f[11]];
    const eth = (f[12] << 8) | f[13];
    if (eth === 0x0806) this.arp(f);
    else if (eth === 0x0800) this.ipv4(f);
    // 0x86dd (IPv6) — ignored; the guest falls back to IPv4.
  }

  // --- ethernet/IP framing ----------------------------------------------
  private ethSend(etherType: number, payload: Uint8Array): void {
    const fr = new Uint8Array(14 + payload.length);
    fr.set(this.guestMac, 0);
    fr.set(GW_MAC, 6);
    fr[12] = etherType >> 8;
    fr[13] = etherType & 0xff;
    fr.set(payload, 14);
    this.opts.send(fr);
  }
  private ipSend(proto: number, srcIp: number, dstIp: number, payload: Uint8Array): void {
    const ip = new Uint8Array(20 + payload.length);
    ip[0] = 0x45;
    const total = ip.length;
    ip[2] = total >> 8;
    ip[3] = total & 0xff;
    ip[8] = 64; // TTL
    ip[9] = proto;
    ip.set(toIp(srcIp), 12);
    ip.set(toIp(dstIp), 16);
    const c = checksum(ip, 0, 20);
    ip[10] = c >> 8;
    ip[11] = c & 0xff;
    ip.set(payload, 20);
    this.ethSend(0x0800, ip);
  }

  // --- ARP ---------------------------------------------------------------
  private arp(f: Uint8Array): void {
    if (f.length < 42) return;
    const op = (f[20] << 8) | f[21];
    if (op !== 1) return; // request only
    const tip = [f[38], f[39], f[40], f[41]];
    // Answer for the gateway and for any address in our subnet (so the guest ARPs resolve).
    if (!(eq(tip, 0, GW_IP) || (tip[0] === 10 && tip[1] === 0 && tip[2] === 2) || tip[0] === 10)) return;
    const r = new Uint8Array(28);
    r.set([0, 1, 8, 0, 6, 4, 0, 2], 0); // ethernet/ipv4, reply
    r.set(GW_MAC, 8);
    r.set(tip, 14); // sender IP = the requested target
    r.set(this.guestMac, 18);
    r.set([f[28], f[29], f[30], f[31]], 24); // target IP = original sender
    this.ethSend(0x0806, r);
  }

  // --- IPv4 dispatch -----------------------------------------------------
  private ipv4(f: Uint8Array): void {
    const o = 14;
    const ihl = (f[o] & 0x0f) * 4;
    const proto = f[o + 9];
    const srcIp = (f[o + 12] << 24) | (f[o + 13] << 16) | (f[o + 14] << 8) | f[o + 15];
    const dstIp = ((f[o + 16] << 24) | (f[o + 17] << 16) | (f[o + 18] << 8) | f[o + 19]) >>> 0;
    const l4 = o + ihl;
    if (proto === 1) this.icmp(f, l4, srcIp >>> 0, dstIp);
    else if (proto === 17) this.udp(f, l4, srcIp >>> 0, dstIp);
    else if (proto === 6) this.tcp(f, l4, srcIp >>> 0, dstIp);
  }

  // --- ICMP echo (answered locally for ANY address, so `ping x` always works) ---
  private icmp(f: Uint8Array, o: number, srcIp: number, dstIp: number): void {
    if (f[o] !== 8) return; // echo request
    const body = f.slice(o, f.length);
    body[0] = 0; // echo reply
    body[2] = 0;
    body[3] = 0;
    const c = checksum(body, 0, body.length);
    body[2] = c >> 8;
    body[3] = c & 0xff;
    this.ipSend(1, dstIp, srcIp, body);
  }

  // --- UDP: DHCP + DNS ---------------------------------------------------
  private udp(f: Uint8Array, o: number, srcIp: number, dstIp: number): void {
    const sport = (f[o] << 8) | f[o + 1];
    const dport = (f[o + 2] << 8) | f[o + 3];
    const payload = f.slice(o + 8, f.length);
    if (dport === 67) this.dhcp(payload);
    else if (dport === 53) this.dns(payload, srcIp, sport);
  }
  private udpSend(srcIp: number, dstIp: number, sport: number, dport: number, payload: Uint8Array): void {
    const u = new Uint8Array(8 + payload.length);
    u[0] = sport >> 8;
    u[1] = sport & 0xff;
    u[2] = dport >> 8;
    u[3] = dport & 0xff;
    u[4] = u.length >> 8;
    u[5] = u.length & 0xff;
    u.set(payload, 8);
    // UDP checksum with pseudo-header (optional for IPv4 → leave 0).
    this.ipSend(17, srcIp, dstIp, u);
  }

  private dhcp(p: Uint8Array): void {
    if (p.length < 240 || p[0] !== 1) return; // BOOTREQUEST
    // find option 53 (message type)
    let msgType = 0;
    for (let i = 240; i < p.length && p[i] !== 255; ) {
      const opt = p[i],
        len = p[i + 1];
      if (opt === 53) msgType = p[i + 2];
      i += 2 + len;
    }
    if (msgType !== 1 && msgType !== 3) return; // DISCOVER or REQUEST
    const reply = new Uint8Array(300);
    reply[0] = 2; // BOOTREPLY
    reply[1] = 1;
    reply[2] = 6;
    reply.set(p.slice(4, 8), 4); // xid
    reply.set(GUEST_IP, 16); // yiaddr
    reply.set(p.slice(28, 34), 28); // chaddr (client MAC)
    reply.set([0x63, 0x82, 0x53, 0x63], 236); // magic cookie
    let i = 240;
    const put = (opt: number, ...vals: number[]) => {
      reply[i++] = opt;
      reply[i++] = vals.length;
      for (const v of vals) reply[i++] = v;
    };
    put(53, msgType === 1 ? 2 : 5); // OFFER : ACK
    put(54, ...GW_IP); // server id
    put(51, 0, 0xff, 0xff, 0xff); // lease time (~194 days)
    put(1, 255, 255, 255, 0); // subnet mask
    put(3, ...GW_IP); // router
    put(6, ...GW_IP); // DNS = the gateway
    reply[i++] = 255; // end
    this.udpSend(ip4(GW_IP), ip4(GUEST_IP), 67, 68, reply.slice(0, Math.max(300, i)));
  }

  // DNS: answer A queries with a synthetic IP, remembering the hostname so the
  // matching TCP connection can be proxied to the real host via fetch.
  private dns(p: Uint8Array, srcIp: number, sport: number): void {
    if (p.length < 12) return;
    const qd = (p[4] << 8) | p[5];
    if (qd < 1) return;
    let o = 12;
    const labels: string[] = [];
    while (o < p.length && p[o] !== 0) {
      const len = p[o++];
      labels.push(String.fromCharCode(...p.slice(o, o + len)));
      o += len;
    }
    o++; // null
    const qtype = (p[o] << 8) | p[o + 1];
    o += 4; // qtype + qclass
    const qend = o;
    const host = labels.join(".");
    if (qtype !== 1) {
      // not A — return an empty (no answer) response so the resolver moves on.
      this.dnsReply(p.slice(0, qend), 0, [], srcIp, sport);
      return;
    }
    const synth = (ip4(DNS_BASE) + this.dnsNext++) >>> 0;
    this.dnsMap.set(synth, host);
    this.dnsReply(p.slice(0, qend), 1, toIp(synth), srcIp, sport);
  }
  private dnsReply(query: Uint8Array, answers: number, addr: number[], srcIp: number, sport: number): void {
    const ans = answers ? 16 : 0;
    const r = new Uint8Array(query.length + ans);
    r.set(query, 0);
    r[2] = 0x81;
    r[3] = 0x80; // response, recursion available
    r[6] = 0;
    r[7] = answers; // ANCOUNT
    if (answers) {
      let i = query.length;
      r[i++] = 0xc0;
      r[i++] = 0x0c; // name pointer to the question
      r[i++] = 0;
      r[i++] = 1; // type A
      r[i++] = 0;
      r[i++] = 1; // class IN
      r[i++] = 0;
      r[i++] = 0;
      r[i++] = 0;
      r[i++] = 60; // TTL 60s
      r[i++] = 0;
      r[i++] = 4; // rdlength
      r.set(addr, i);
    }
    this.udpSend(ip4(GW_IP), ip4(GUEST_IP), 53, sport, r);
  }

  // --- TCP → HTTP-over-fetch --------------------------------------------
  private tcpSeg(conn: TcpConn, flags: number, payload: Uint8Array): void {
    const srcIp = conn.dstIp,
      dstIp = ip4(GUEST_IP);
    const t = new Uint8Array(20 + payload.length);
    t[0] = conn.dstPort >> 8;
    t[1] = conn.dstPort & 0xff;
    t[2] = conn.guestPort >> 8;
    t[3] = conn.guestPort & 0xff;
    const seq = conn.sndNext >>> 0;
    t[4] = (seq >>> 24) & 0xff;
    t[5] = (seq >>> 16) & 0xff;
    t[6] = (seq >>> 8) & 0xff;
    t[7] = seq & 0xff;
    const ack = conn.rcvNext >>> 0;
    t[8] = (ack >>> 24) & 0xff;
    t[9] = (ack >>> 16) & 0xff;
    t[10] = (ack >>> 8) & 0xff;
    t[11] = ack & 0xff;
    t[12] = 0x50; // data offset 5 words
    t[13] = flags;
    t[14] = 0xff;
    t[15] = 0xff; // window
    t.set(payload, 20);
    // checksum with pseudo-header
    const pseudo = new Uint8Array(12);
    pseudo.set(toIp(srcIp), 0);
    pseudo.set(toIp(dstIp), 4);
    pseudo[9] = 6;
    pseudo[10] = t.length >> 8;
    pseudo[11] = t.length & 0xff;
    let sum = 0;
    for (let i = 0; i < 12; i += 2) sum += (pseudo[i] << 8) | pseudo[i + 1];
    const c = checksum(t, 0, t.length, sum);
    t[16] = c >> 8;
    t[17] = c & 0xff;
    this.ipSend(6, srcIp, dstIp, t);
    if (payload.length) conn.sndNext = (conn.sndNext + payload.length) >>> 0;
    if (flags & 0x02) conn.sndNext = (conn.sndNext + 1) >>> 0; // SYN consumes a seq
    if (flags & 0x01) conn.sndNext = (conn.sndNext + 1) >>> 0; // FIN consumes a seq
  }

  private tcp(f: Uint8Array, o: number, srcIp: number, dstIp: number): void {
    const sport = (f[o] << 8) | f[o + 1];
    const dport = (f[o + 2] << 8) | f[o + 3];
    const seq = ((f[o + 4] << 24) | (f[o + 5] << 16) | (f[o + 6] << 8) | f[o + 7]) >>> 0;
    const flags = f[o + 13];
    const dataOff = (f[o + 12] >> 4) * 4;
    const data = f.slice(o + dataOff, f.length);
    const key = `${sport}->${dstIp}:${dport}`;

    if (flags & 0x02 && !(flags & 0x10)) {
      // SYN: open a connection, reply SYN-ACK.
      const conn: TcpConn = {
        key,
        guestPort: sport,
        dstIp: dstIp,
        dstPort: dport,
        irs: seq,
        rcvNext: (seq + 1) >>> 0,
        sndNext: (Math.floor(0x40000000) + (this.dnsNext * 1000)) >>> 0,
        established: false,
        req: [],
        fetched: false,
        finSent: false,
      };
      this.conns.set(key, conn);
      this.tcpSeg(conn, 0x12, new Uint8Array(0)); // SYN-ACK
      return;
    }
    const conn = this.conns.get(key);
    if (!conn) {
      return;
    }
    if (flags & 0x10) conn.established = true;
    if (data.length) {
      conn.rcvNext = (conn.rcvNext + data.length) >>> 0;
      for (const b of data) conn.req.push(b);
      this.tcpSeg(conn, 0x10, new Uint8Array(0)); // ACK the data
      this.maybeFetch(conn);
    }
    if (flags & 0x01) {
      // guest FIN → ACK it (and close)
      conn.rcvNext = (conn.rcvNext + 1) >>> 0;
      this.tcpSeg(conn, 0x10, new Uint8Array(0));
      if (!conn.finSent) {
        this.tcpSeg(conn, 0x11, new Uint8Array(0));
        conn.finSent = true;
      }
      this.conns.delete(key);
    }
  }

  private maybeFetch(conn: TcpConn): void {
    if (conn.fetched) return;
    const text = String.fromCharCode(...conn.req);
    const headEnd = text.indexOf("\r\n\r\n");
    if (headEnd < 0) return; // request not complete yet
    conn.fetched = true;
    const reqLine = text.split("\r\n")[0];
    const m = /^(\w+)\s+(\S+)\s+HTTP/.exec(reqLine);
    const hostHdr = /host:\s*(\S+)/i.exec(text);
    const host = hostHdr ? hostHdr[1] : this.dnsMap.get(conn.dstIp) || "";
    if (!m || !host) {
      this.httpRespond(conn, 502, "Bad Gateway", "no host");
      return;
    }
    const url = `http://${host}${m[2].startsWith("/") ? m[2] : "/" + m[2]}`;
    this.log(`[net] ${m[1]} ${url}`);
    const target = this.opts.corsProxy ? this.opts.corsProxy + encodeURIComponent(url) : url;
    this.fetchImpl(target, { method: m[1], redirect: "follow" })
      .then(async (res) => {
        const body = new Uint8Array(await res.arrayBuffer());
        const head = `HTTP/1.1 ${res.status} ${res.statusText}\r\ncontent-length: ${body.length}\r\nconnection: close\r\n\r\n`;
        this.sendHttp(conn, head, body);
      })
      .catch((e) => this.httpRespond(conn, 502, "Bad Gateway", String((e as Error)?.message ?? e)));
  }

  private httpRespond(conn: TcpConn, status: number, msg: string, body: string): void {
    const head = `HTTP/1.1 ${status} ${msg}\r\ncontent-length: ${body.length}\r\nconnection: close\r\n\r\n`;
    this.sendHttp(conn, head, new TextEncoder().encode(body));
  }
  private sendHttp(conn: TcpConn, head: string, body: Uint8Array): void {
    const all = new Uint8Array(head.length + body.length);
    all.set(new TextEncoder().encode(head), 0);
    all.set(body, head.length);
    // segment into ≤1400-byte TCP payloads
    for (let i = 0; i < all.length; i += 1400) this.tcpSeg(conn, 0x18, all.subarray(i, i + 1400)); // PSH|ACK
    if (!conn.finSent) {
      this.tcpSeg(conn, 0x11, new Uint8Array(0)); // FIN|ACK
      conn.finSent = true;
    }
  }
}
