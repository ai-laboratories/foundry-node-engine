/**
 * slirp NAT — deterministic protocol tests (no kernel, no internet).
 * Feeds hand-built guest frames and asserts the NAT's ARP / ICMP / DHCP replies.
 */
import { describe, it, expect } from "vitest";
import { Slirp } from "@/os/machines/rv64/net-slirp";

const GMAC = [0x52, 0x54, 0x00, 0x12, 0x34, 0x56];
const GW_MAC = [0x52, 0x54, 0x00, 0x12, 0x35, 0x02];
const eth = (dst: number[], src: number[], type: number, payload: number[]): Uint8Array =>
  Uint8Array.from([...dst, ...src, type >> 8, type & 0xff, ...payload]);
const harness = () => {
  const out: Uint8Array[] = [];
  const s = new Slirp({ send: (f) => out.push(f) });
  return { s, out };
};

describe("slirp NAT", () => {
  it("answers ARP for the gateway with the gateway MAC + IP", () => {
    const { s, out } = harness();
    const arp = [0, 1, 8, 0, 6, 4, 0, 1, ...GMAC, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 10, 0, 2, 2];
    s.input(eth([255, 255, 255, 255, 255, 255], GMAC, 0x0806, arp));
    expect(out.length).toBe(1);
    const r = out[0];
    expect((r[12] << 8) | r[13]).toBe(0x0806); // ARP
    expect(r[21]).toBe(2); // op = reply
    expect([...r.slice(22, 28)]).toEqual(GW_MAC); // sender hardware addr
    expect([...r.slice(28, 32)]).toEqual([10, 0, 2, 2]); // sender protocol addr
    expect([...r.slice(0, 6)]).toEqual(GMAC); // delivered back to the guest
  });

  it("replies to an ICMP echo to the gateway", () => {
    const { s, out } = harness();
    const icmp = [8, 0, 0, 0, 0, 1, 0, 1, 1, 2, 3, 4]; // type8 echo, id, seq, data
    const ip = [0x45, 0, 0, 20 + icmp.length, 0, 0, 0, 0, 64, 1, 0, 0, 10, 0, 2, 15, 10, 0, 2, 2, ...icmp];
    s.input(eth(GW_MAC, GMAC, 0x0800, ip));
    expect(out.length).toBe(1);
    const r = out[0];
    expect(r[14 + 9]).toBe(1); // IP proto = ICMP
    expect(r[34]).toBe(0); // ICMP type = echo reply
    expect([...r.slice(14 + 12, 14 + 16)]).toEqual([10, 0, 2, 2]); // src = gateway
    expect([...r.slice(14 + 16, 14 + 20)]).toEqual([10, 0, 2, 15]); // dst = guest
  });

  it("offers a DHCP lease of 10.0.2.15 on DISCOVER", () => {
    const { s, out } = harness();
    const bootp = new Array(240).fill(0);
    bootp[0] = 1; // BOOTREQUEST
    bootp[1] = 1;
    bootp[2] = 6;
    bootp.splice(28, 6, ...GMAC); // chaddr
    bootp.splice(236, 4, 0x63, 0x82, 0x53, 0x63); // magic cookie
    bootp.push(53, 1, 1, 255); // option 53 = DISCOVER, end
    const udp = [0, 68, 0, 67, 0, 8 + bootp.length, 0, 0, ...bootp];
    const ip = [0x45, 0, 0, 0, 0, 0, 0, 0, 64, 17, 0, 0, 0, 0, 0, 0, 255, 255, 255, 255, ...udp];
    ip[2] = (ip.length >> 8) & 0xff;
    ip[3] = ip.length & 0xff;
    s.input(eth([255, 255, 255, 255, 255, 255], GMAC, 0x0800, ip));
    expect(out.length).toBe(1);
    const r = out[0];
    const yi = 14 + 20 + 8 + 16; // eth + ip + udp + bootp.yiaddr
    expect([...r.slice(yi, yi + 4)]).toEqual([10, 0, 2, 15]);
    // option 53 (message type) somewhere after the cookie should be 2 (OFFER)
    const dhcp = r.slice(14 + 20 + 8);
    const cookie = dhcp.indexOf(0x63);
    expect(dhcp[cookie + 4]).toBe(53); // first option tag
    expect(dhcp[cookie + 6]).toBe(2); // OFFER
  });

  it("resolves DNS A queries to a synthetic IP it can later proxy", () => {
    const { s, out } = harness();
    // DNS query for "a.com" (labels 1+a 3+com) type A
    const q = [0x12, 0x34, 0x01, 0x00, 0, 1, 0, 0, 0, 0, 0, 0, 1, 0x61, 3, 0x63, 0x6f, 0x6d, 0, 0, 1, 0, 1];
    const udp = [0, 53, 0, 53, 0, 8 + q.length, 0, 0, ...q];
    const ip = [0x45, 0, 0, 0, 0, 0, 0, 0, 64, 17, 0, 0, 10, 0, 2, 15, 10, 0, 2, 2, ...udp];
    ip[2] = (ip.length >> 8) & 0xff;
    ip[3] = ip.length & 0xff;
    s.input(eth(GW_MAC, GMAC, 0x0800, ip));
    expect(out.length).toBe(1);
    const dns = out[0].slice(14 + 20 + 8);
    expect((dns[6] << 8) | dns[7]).toBe(1); // ANCOUNT = 1
    // the 4-byte A record is the last 4 bytes; in the synthetic 10.4.0.0/16 pool
    const addr = [...out[0].slice(out[0].length - 4)];
    expect(addr[0]).toBe(10);
    expect(addr[1]).toBe(4);
  });
});
