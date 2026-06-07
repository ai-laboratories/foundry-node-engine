/**
 * M5c.5 — the SMP device tree.
 * ============================
 *
 * `buildDtb({ nCpus })` must emit one `cpu@h` per hart (each with its own cpu-intc) and a
 * CLINT/PLIC `interrupts-extended` entry per hart. (The full interleaved 2-hart SMP boot —
 * "Brought up 1 node, 2 CPUs" — is verified end-to-end by test-images/boot-smp.mjs.)
 */
import { describe, it, expect } from "vitest";
import { buildDtb } from "@/os/machines/rv64/dtb";

const base = {
  memBase: 0x80000000n,
  memSize: 256n * 1024n * 1024n,
  bootargs: "console=ttyS0",
  initrdStart: 0x80000000n,
  initrdEnd: 0x80001000n,
};
const txt = (b: Uint8Array) => new TextDecoder("latin1").decode(b);

describe("M5c.5 — SMP DTB", () => {
  it("nCpus=1 emits exactly cpu@0", () => {
    const t = txt(buildDtb({ ...base, nCpus: 1 }));
    expect(t).toContain("cpu@0");
    expect(t).not.toContain("cpu@1");
  });

  it("nCpus=2 emits cpu@0 and cpu@1, and a larger blob", () => {
    const d1 = buildDtb({ ...base, nCpus: 1 });
    const d2 = buildDtb({ ...base, nCpus: 2 });
    const t2 = txt(d2);
    expect(t2).toContain("cpu@0");
    expect(t2).toContain("cpu@1"); // the second CPU node
    expect(d2.length).toBeGreaterThan(d1.length); // extra cpu node + per-hart CLINT/PLIC contexts
  });

  it("default (no nCpus) is uniprocessor", () => {
    expect(txt(buildDtb({ ...base }))).not.toContain("cpu@1");
  });

  it("nCpus=4 emits all four CPU nodes", () => {
    const t = txt(buildDtb({ ...base, nCpus: 4 }));
    for (const h of [0, 1, 2, 3]) expect(t).toContain(`cpu@${h}`);
  });
});
