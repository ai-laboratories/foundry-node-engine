/**
 * VirtualRouter — deterministic multi-VM LAN tests (no kernel): distinct DHCP
 * leases, proxy-ARP, L2 unicast forwarding between VMs, and gateway ICMP.
 */
import { describe, it, expect } from "vitest";
import { VirtualRouter } from "@/os/machines/rv64/net-router";

const MAC0 = [0x52, 0x54, 0, 0, 0, 1];
const MAC1 = [0x52, 0x54, 0, 0, 0, 2];
const GW_MAC = [0x52, 0x54, 0x00, 0x12, 0x35, 0x02];
const BCAST = [255, 255, 255, 255, 255, 255];
const eth = (dst: number[], src: number[], type: number, payload: number[]): Uint8Array =>
  Uint8Array.from([...dst, ...src, type >> 8, type & 0xff, ...payload]);

function dhcpDiscover(mac: number[]): Uint8Array {
  const bootp = new Array(240).fill(0);
  bootp[0] = 1; bootp[1] = 1; bootp[2] = 6;
  bootp.splice(28, 6, ...mac);
  bootp.splice(236, 4, 0x63, 0x82, 0x53, 0x63);
  bootp.push(53, 1, 1, 255);
  const udp = [0, 68, 0, 67, 0, 8 + bootp.length, 0, 0, ...bootp];
  const ip = [0x45, 0, 0, 0, 0, 0, 0, 0, 64, 17, 0, 0, 0, 0, 0, 0, 255, 255, 255, 255, ...udp];
  ip[2] = (ip.length >> 8) & 0xff;
  ip[3] = ip.length & 0xff;
  return eth(BCAST, mac, 0x0800, ip);
}
function harness() {
  const sw = new VirtualRouter();
  const out0: Uint8Array[] = [], out1: Uint8Array[] = [];
  const p0 = sw.connect((f) => out0.push(f));
  const p1 = sw.connect((f) => out1.push(f));
  // boot both: each DHCPs (learns its MAC + gets its lease)
  p0.input(dhcpDiscover(MAC0));
  p1.input(dhcpDiscover(MAC1));
  return { sw, p0, p1, out0, out1 };
}
const yiaddr = (f: Uint8Array) => [...f.slice(14 + 20 + 8 + 16, 14 + 20 + 8 + 20)].join(".");

describe("VirtualRouter (multi-VM LAN)", () => {
  it("assigns each VM a distinct DHCP lease (.15, .16)", () => {
    const { out0, out1 } = harness();
    expect(yiaddr(out0[0])).toBe("10.0.2.15");
    expect(yiaddr(out1[0])).toBe("10.0.2.16");
  });

  it("proxy-ARPs another VM's IP with that VM's MAC", () => {
    const { p0, out0 } = harness();
    out0.length = 0;
    const arp = [0, 1, 8, 0, 6, 4, 0, 1, ...MAC0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 10, 0, 2, 16]; // who-has 10.0.2.16
    p0.input(eth(BCAST, MAC0, 0x0806, arp));
    expect(out0.length).toBe(1);
    const r = out0[0];
    expect((r[12] << 8) | r[13]).toBe(0x0806);
    expect(r[21]).toBe(2); // ARP reply
    expect([...r.slice(22, 28)]).toEqual(MAC1); // 10.0.2.16 is at VM2's MAC
    expect([...r.slice(0, 6)]).toEqual(MAC0); // delivered to the asker
  });

  it("L2-forwards a unicast frame to the destination VM's port", () => {
    const { p0, out1 } = harness();
    out1.length = 0;
    // VM1 → VM2 ICMP echo (dst = VM2's MAC) — must reach VM2's port unchanged
    const ip = [0x45, 0, 0, 28, 0, 0, 0, 0, 64, 1, 0, 0, 10, 0, 2, 15, 10, 0, 2, 16, 8, 0, 0, 0, 0, 1, 0, 1];
    p0.input(eth(MAC1, MAC0, 0x0800, ip));
    expect(out1.length).toBe(1);
    expect([...out1[0].slice(0, 6)]).toEqual(MAC1);
    expect([...out1[0].slice(6, 12)]).toEqual(MAC0);
  });

  it("synthesizes an ICMP echo reply for a gateway-routed ping (e.g. 8.8.8.8)", () => {
    const { p0, out0 } = harness();
    out0.length = 0;
    const icmp = [8, 0, 0, 0, 0, 1, 0, 1, 1, 2, 3, 4];
    const ip = [0x45, 0, 0, 20 + icmp.length, 0, 0, 0, 0, 64, 1, 0, 0, 10, 0, 2, 15, 8, 8, 8, 8, ...icmp];
    p0.input(eth(GW_MAC, MAC0, 0x0800, ip)); // routed via the gateway
    expect(out0.length).toBe(1);
    const r = out0[0];
    expect(r[14 + 9]).toBe(1); // IP proto ICMP
    expect(r[34]).toBe(0); // echo reply
    expect([...r.slice(14 + 12, 14 + 16)]).toEqual([8, 8, 8, 8]); // src = the pinged host
  });

  it("a unicast to an unknown MAC is dropped (not flooded)", () => {
    const { p0, out0, out1 } = harness();
    out0.length = 0; out1.length = 0;
    p0.input(eth([0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff], MAC0, 0x0800, [0x45, 0, 0, 20, 0, 0, 0, 0, 64, 1, 0, 0, 10, 0, 2, 15, 9, 9, 9, 9]));
    expect(out0.length).toBe(0);
    expect(out1.length).toBe(0);
  });
});
