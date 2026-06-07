/**
 * SBI — the clean-room firmware dispatched on ecall-from-S (TIME/console/SRST/Base).
 */
import { describe, it, expect } from "vitest";
import { makeHart } from "@/testing/rv64-harness";
import { asm } from "@/testing/rv64-asm";
import { createSbi, type SbiContext } from "@/os/machines/rv64/sbi";
import { DRAM_BASE, PRIV_S } from "@/os/machines/rv64/types";

function harness() {
  const log = { timer: -1n, putc: -1, shut: false };
  const ctx: SbiContext = {
    putchar: (b) => void (log.putc = b),
    getchar: () => -1,
    setTimer: (t) => void (log.timer = t),
    sendIpi: () => {},
    shutdown: () => void (log.shut = true),
    readPhys: () => new Uint8Array(0),
    writePhys: () => {},
  };
  const h = makeHart();
  h.hart.sbiHandler = createSbi(ctx);
  h.hart.priv = PRIV_S;
  h.load([asm.ecall()]);
  // run one ecall with a7=eid, a6=fid, a0..=args
  const call = (a7: bigint, a6: bigint, a0: bigint): void => {
    h.hart.setReg(17, a7);
    h.hart.setReg(16, a6);
    h.hart.setReg(10, a0);
    h.hart.pc = DRAM_BASE;
    h.step(1);
  };
  return { h, log, call };
}

describe("SBI dispatch (ecall from S-mode)", () => {
  it("TIME set_timer programs the timer and returns success", () => {
    const { h, log, call } = harness();
    call(0x54494d45n, 0n, 0xc0ffeen); // EID "TIME", FID 0
    expect(log.timer).toBe(0xc0ffeen);
    expect(h.hart.reg(10)).toBe(0n); // SBI error = success
    expect(h.hart.pc).toBe(DRAM_BASE + 4n); // advanced past the ecall (no trap)
    expect(h.hart.priv).toBe(PRIV_S); // stayed in S-mode
  });

  it("legacy console putchar emits the byte", () => {
    const { log, call } = harness();
    call(0x01n, 0n, 0x41n); // legacy putchar 'A'
    expect(log.putc).toBe(0x41);
  });

  it("Base probe_extension reports TIME supported, an unknown EID not", () => {
    const { h, call } = harness();
    call(0x10n, 3n, 0x54494d45n); // Base.probe_extension(TIME)
    expect(h.hart.reg(11)).toBe(1n); // value = supported
    call(0x10n, 3n, 0x99999999n); // probe a bogus EID
    expect(h.hart.reg(11)).toBe(0n);
  });

  it("Base get_spec_version returns v1.0", () => {
    const { h, call } = harness();
    call(0x10n, 0n, 0n);
    expect(h.hart.reg(11)).toBe(0x01000000n);
  });

  it("SRST system_reset powers off", () => {
    const { log, call } = harness();
    call(0x53525354n, 0n, 0n); // EID "SRST"
    expect(log.shut).toBe(true);
  });

  it("an unknown extension returns SBI_ERR_NOT_SUPPORTED", () => {
    const { h, call } = harness();
    call(0x7fffffffn, 0n, 0n);
    expect(h.hart.reg(10)).toBe((-2n) & 0xffffffffffffffffn);
  });
});
