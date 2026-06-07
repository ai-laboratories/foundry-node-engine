/**
 * decode-c — expand an RV64C (compressed) 16-bit instruction to its 32-bit form.
 * ==============================================================================
 *
 * Authored from the public RISC-V "C" Standard Extension spec. Every compressed
 * instruction has an exact 32-bit equivalent; expanding here means the CPU has a
 * single 32-bit execution path. Covers the RV64 C set (excluding F/D, which the
 * M1 core doesn't implement). Reserved/undefined encodings raise an illegal-
 * instruction trap.
 */

import { Cause, CpuTrap } from "./types";

const bit = (x: number, n: number): number => (x >>> n) & 1;
const bits = (x: number, hi: number, lo: number): number => (x >>> lo) & ((1 << (hi - lo + 1)) - 1);
const signExtend = (v: number, width: number): number => {
  const m = 1 << (width - 1);
  return (v ^ m) - m;
};
const rvc = (r3: number): number => 8 + r3; // x8..x15

// --- 32-bit instruction encoders ----------------------------------------
const rEnc = (op: number, rd: number, f3: number, rs1: number, rs2: number, f7: number): number =>
  (op | (rd << 7) | (f3 << 12) | (rs1 << 15) | (rs2 << 20) | (f7 << 25)) >>> 0;
const iEnc = (op: number, rd: number, f3: number, rs1: number, imm: number): number =>
  (op | (rd << 7) | (f3 << 12) | (rs1 << 15) | ((imm & 0xfff) << 20)) >>> 0;
const sEnc = (op: number, f3: number, rs1: number, rs2: number, imm: number): number => {
  const i = imm & 0xfff;
  return (op | ((i & 0x1f) << 7) | (f3 << 12) | (rs1 << 15) | (rs2 << 20) | (((i >> 5) & 0x7f) << 25)) >>> 0;
};
const bEnc = (op: number, f3: number, rs1: number, rs2: number, imm: number): number => {
  const i = imm & 0x1fff;
  return (
    (op | (((i >> 11) & 1) << 7) | (((i >> 1) & 0xf) << 8) | (f3 << 12) | (rs1 << 15) | (rs2 << 20) | (((i >> 5) & 0x3f) << 25) | (((i >> 12) & 1) << 31)) >>>
    0
  );
};
const uEnc = (op: number, rd: number, imm: number): number => (op | (rd << 7) | (imm & 0xfffff000)) >>> 0;
const jEnc = (op: number, rd: number, imm: number): number => {
  const i = imm & 0x1fffff;
  return (op | (rd << 7) | (((i >> 12) & 0xff) << 12) | (((i >> 11) & 1) << 20) | (((i >> 1) & 0x3ff) << 21) | (((i >> 20) & 1) << 31)) >>> 0;
};

const illegal = (insn: number): never => {
  throw new CpuTrap(Cause.ILLEGAL_INSN, BigInt(insn));
};

export function expandCompressed(insn: number): number {
  insn &= 0xffff;
  if (insn === 0) illegal(insn); // defined illegal
  const quadrant = insn & 3;
  const f3 = bits(insn, 15, 13);

  // ---- Quadrant 0 ----
  if (quadrant === 0) {
    const rdp = rvc(bits(insn, 4, 2));
    const rs1p = rvc(bits(insn, 9, 7));
    switch (f3) {
      case 0: {
        // C.ADDI4SPN → addi rd', x2, nzuimm
        const nz = (bits(insn, 10, 7) << 6) | (bits(insn, 12, 11) << 4) | (bit(insn, 5) << 3) | (bit(insn, 6) << 2);
        if (nz === 0) illegal(insn);
        return iEnc(0x13, rdp, 0, 2, nz);
      }
      case 2: {
        // C.LW → lw rd', off(rs1')
        const off = (bits(insn, 12, 10) << 3) | (bit(insn, 6) << 2) | (bit(insn, 5) << 6);
        return iEnc(0x03, rdp, 2, rs1p, off);
      }
      case 3: {
        // C.LD → ld rd', off(rs1')
        const off = (bits(insn, 12, 10) << 3) | (bits(insn, 6, 5) << 6);
        return iEnc(0x03, rdp, 3, rs1p, off);
      }
      case 1: {
        // C.FLD → fld rd', off(rs1')  (RV64C double-precision FP load)
        const off = (bits(insn, 12, 10) << 3) | (bits(insn, 6, 5) << 6);
        return iEnc(0x07, rdp, 3, rs1p, off);
      }
      case 5: {
        // C.FSD → fsd rs2', off(rs1')
        const off = (bits(insn, 12, 10) << 3) | (bits(insn, 6, 5) << 6);
        return sEnc(0x27, 3, rs1p, rdp, off);
      }
      case 6: {
        // C.SW → sw rs2', off(rs1')
        const off = (bits(insn, 12, 10) << 3) | (bit(insn, 6) << 2) | (bit(insn, 5) << 6);
        return sEnc(0x23, 2, rs1p, rdp, off);
      }
      case 7: {
        // C.SD → sd rs2', off(rs1')
        const off = (bits(insn, 12, 10) << 3) | (bits(insn, 6, 5) << 6);
        return sEnc(0x23, 3, rs1p, rdp, off);
      }
      default:
        return illegal(insn); // FLD/FSD/reserved
    }
  }

  // ---- Quadrant 1 ----
  if (quadrant === 1) {
    const rd = bits(insn, 11, 7);
    switch (f3) {
      case 0: {
        // C.ADDI (rd==0 → C.NOP)
        const imm = signExtend((bit(insn, 12) << 5) | bits(insn, 6, 2), 6);
        return iEnc(0x13, rd, 0, rd, imm);
      }
      case 1: {
        // C.ADDIW (RV64) — rd must be nonzero
        if (rd === 0) illegal(insn);
        const imm = signExtend((bit(insn, 12) << 5) | bits(insn, 6, 2), 6);
        return iEnc(0x1b, rd, 0, rd, imm);
      }
      case 2: {
        // C.LI → addi rd, x0, imm
        const imm = signExtend((bit(insn, 12) << 5) | bits(insn, 6, 2), 6);
        return iEnc(0x13, rd, 0, 0, imm);
      }
      case 3: {
        if (rd === 2) {
          // C.ADDI16SP → addi x2, x2, nzimm
          const imm = signExtend((bit(insn, 12) << 9) | (bits(insn, 4, 3) << 7) | (bit(insn, 5) << 6) | (bit(insn, 2) << 5) | (bit(insn, 6) << 4), 10);
          if (imm === 0) illegal(insn);
          return iEnc(0x13, 2, 0, 2, imm);
        }
        // C.LUI → lui rd, nzimm (rd != 0, 2)
        if (rd === 0) illegal(insn);
        const imm = signExtend((bit(insn, 12) << 17) | (bits(insn, 6, 2) << 12), 18);
        if (imm === 0) illegal(insn);
        return uEnc(0x37, rd, imm);
      }
      case 4: {
        // MISC-ALU
        const sel = bits(insn, 11, 10);
        const rdp = rvc(bits(insn, 9, 7));
        if (sel === 0) {
          const shamt = (bit(insn, 12) << 5) | bits(insn, 6, 2); // C.SRLI
          return iEnc(0x13, rdp, 5, rdp, shamt);
        }
        if (sel === 1) {
          const shamt = (bit(insn, 12) << 5) | bits(insn, 6, 2); // C.SRAI
          return iEnc(0x13, rdp, 5, rdp, 0x400 | shamt);
        }
        if (sel === 2) {
          const imm = signExtend((bit(insn, 12) << 5) | bits(insn, 6, 2), 6); // C.ANDI
          return iEnc(0x13, rdp, 7, rdp, imm);
        }
        // sel === 3: register ALU
        const rs2p = rvc(bits(insn, 4, 2));
        if (bit(insn, 12) === 0) {
          switch (bits(insn, 6, 5)) {
            case 0:
              return rEnc(0x33, rdp, 0, rdp, rs2p, 0x20); // C.SUB
            case 1:
              return rEnc(0x33, rdp, 4, rdp, rs2p, 0); // C.XOR
            case 2:
              return rEnc(0x33, rdp, 6, rdp, rs2p, 0); // C.OR
            default:
              return rEnc(0x33, rdp, 7, rdp, rs2p, 0); // C.AND
          }
        }
        // RV64 word ops
        switch (bits(insn, 6, 5)) {
          case 0:
            return rEnc(0x3b, rdp, 0, rdp, rs2p, 0x20); // C.SUBW
          case 1:
            return rEnc(0x3b, rdp, 0, rdp, rs2p, 0); // C.ADDW
          default:
            return illegal(insn);
        }
      }
      case 5: {
        // C.J → jal x0, off
        const off = signExtend(
          (bit(insn, 12) << 11) |
            (bit(insn, 8) << 10) |
            (bits(insn, 10, 9) << 8) |
            (bit(insn, 6) << 7) |
            (bit(insn, 7) << 6) |
            (bit(insn, 2) << 5) |
            (bit(insn, 11) << 4) |
            (bits(insn, 5, 3) << 1),
          12,
        );
        return jEnc(0x6f, 0, off);
      }
      case 6:
      case 7: {
        // C.BEQZ / C.BNEZ → beq/bne rs1', x0, off
        const rs1p = rvc(bits(insn, 9, 7));
        const off = signExtend((bit(insn, 12) << 8) | (bits(insn, 6, 5) << 6) | (bit(insn, 2) << 5) | (bits(insn, 11, 10) << 3) | (bits(insn, 4, 3) << 1), 9);
        return bEnc(0x63, f3 === 6 ? 0 : 1, rs1p, 0, off);
      }
      default:
        return illegal(insn);
    }
  }

  // ---- Quadrant 2 ----
  const rd = bits(insn, 11, 7);
  switch (f3) {
    case 0: {
      // C.SLLI
      const shamt = (bit(insn, 12) << 5) | bits(insn, 6, 2);
      return iEnc(0x13, rd, 1, rd, shamt);
    }
    case 2: {
      // C.LWSP → lw rd, off(x2)
      if (rd === 0) illegal(insn);
      const off = (bit(insn, 12) << 5) | (bits(insn, 6, 4) << 2) | (bits(insn, 3, 2) << 6);
      return iEnc(0x03, rd, 2, 2, off);
    }
    case 3: {
      // C.LDSP → ld rd, off(x2)
      if (rd === 0) illegal(insn);
      const off = (bit(insn, 12) << 5) | (bits(insn, 6, 5) << 3) | (bits(insn, 4, 2) << 6);
      return iEnc(0x03, rd, 3, 2, off);
    }
    case 1: {
      // C.FLDSP → fld rd, off(x2)  (RV64C double-precision FP load, sp-relative)
      const off = (bit(insn, 12) << 5) | (bits(insn, 6, 5) << 3) | (bits(insn, 4, 2) << 6);
      return iEnc(0x07, rd, 3, 2, off);
    }
    case 5: {
      // C.FSDSP → fsd rs2, off(x2)
      const rs2 = bits(insn, 6, 2);
      const off = (bits(insn, 12, 10) << 3) | (bits(insn, 9, 7) << 6);
      return sEnc(0x27, 3, 2, rs2, off);
    }
    case 4: {
      const rs2 = bits(insn, 6, 2);
      if (bit(insn, 12) === 0) {
        if (rs2 === 0) {
          if (rd === 0) illegal(insn);
          return iEnc(0x67, 0, 0, rd, 0); // C.JR → jalr x0, 0(rd)
        }
        return rEnc(0x33, rd, 0, 0, rs2, 0); // C.MV → add rd, x0, rs2
      }
      if (rs2 === 0) {
        if (rd === 0) return 0x00100073; // C.EBREAK
        return iEnc(0x67, 1, 0, rd, 0); // C.JALR → jalr x1, 0(rd)
      }
      return rEnc(0x33, rd, 0, rd, rs2, 0); // C.ADD → add rd, rd, rs2
    }
    case 6: {
      // C.SWSP → sw rs2, off(x2)
      const rs2 = bits(insn, 6, 2);
      const off = (bits(insn, 12, 9) << 2) | (bits(insn, 8, 7) << 6);
      return sEnc(0x23, 2, 2, rs2, off);
    }
    case 7: {
      // C.SDSP → sd rs2, off(x2)
      const rs2 = bits(insn, 6, 2);
      const off = (bits(insn, 12, 10) << 3) | (bits(insn, 9, 7) << 6);
      return sEnc(0x23, 3, 2, rs2, off);
    }
    default:
      return illegal(insn); // FLDSP/FSDSP/reserved
  }
}
