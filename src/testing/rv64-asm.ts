/**
 * rv64-asm — a tiny RV64 assembler for tests (TEST-ONLY; never bundled).
 * ======================================================================
 *
 * Encodes the RV64IMAC instructions the core implements so ISA tests read like
 * assembly and the M1 HELLO program is legible. Independent of the CPU's decoder
 * (this encodes; the CPU decodes) so the two cross-check each other. Also carries
 * a compact RV64C encoder (`C`) used by the compressed tests.
 *
 * Encoders follow the public RISC-V encoding; immediates are JS numbers (byte
 * offsets for branches/jumps) and are masked to their field widths.
 */

// ABI register names.
export const X = {
  zero: 0, ra: 1, sp: 2, gp: 3, tp: 4, t0: 5, t1: 6, t2: 7, s0: 8, fp: 8, s1: 9,
  a0: 10, a1: 11, a2: 12, a3: 13, a4: 14, a5: 15, a6: 16, a7: 17,
  s2: 18, s3: 19, s4: 20, s5: 21, s6: 22, s7: 23, s8: 24, s9: 25, s10: 26, s11: 27,
  t3: 28, t4: 29, t5: 30, t6: 31,
} as const;

const u = (x: number): number => x >>> 0;
const rType = (op: number, rd: number, f3: number, rs1: number, rs2: number, f7: number): number =>
  u(op | (rd << 7) | (f3 << 12) | (rs1 << 15) | (rs2 << 20) | (f7 << 25));
const iType = (op: number, rd: number, f3: number, rs1: number, imm: number): number =>
  u(op | (rd << 7) | (f3 << 12) | (rs1 << 15) | ((imm & 0xfff) << 20));
const sType = (op: number, f3: number, rs1: number, rs2: number, imm: number): number => {
  const i = imm & 0xfff;
  return u(op | ((i & 0x1f) << 7) | (f3 << 12) | (rs1 << 15) | (rs2 << 20) | (((i >> 5) & 0x7f) << 25));
};
const bType = (op: number, f3: number, rs1: number, rs2: number, imm: number): number => {
  const i = imm & 0x1fff;
  return u(op | (((i >> 11) & 1) << 7) | (((i >> 1) & 0xf) << 8) | (f3 << 12) | (rs1 << 15) | (rs2 << 20) | (((i >> 5) & 0x3f) << 25) | (((i >> 12) & 1) << 31));
};
const uType = (op: number, rd: number, val: number): number => u(op | (rd << 7) | (val & 0xfffff000));
const jType = (op: number, rd: number, imm: number): number => {
  const i = imm & 0x1fffff;
  return u(op | (rd << 7) | (((i >> 12) & 0xff) << 12) | (((i >> 11) & 1) << 20) | (((i >> 1) & 0x3ff) << 21) | (((i >> 20) & 1) << 31));
};
const amo = (f5: number, f3: number, rd: number, rs1: number, rs2: number): number => rType(0x2f, rd, f3, rs1, rs2, f5 << 2);

/** 32-bit instruction mnemonics. */
export const asm = {
  // OP
  add: (rd: number, a: number, b: number) => rType(0x33, rd, 0, a, b, 0),
  sub: (rd: number, a: number, b: number) => rType(0x33, rd, 0, a, b, 0x20),
  sll: (rd: number, a: number, b: number) => rType(0x33, rd, 1, a, b, 0),
  slt: (rd: number, a: number, b: number) => rType(0x33, rd, 2, a, b, 0),
  sltu: (rd: number, a: number, b: number) => rType(0x33, rd, 3, a, b, 0),
  xor: (rd: number, a: number, b: number) => rType(0x33, rd, 4, a, b, 0),
  srl: (rd: number, a: number, b: number) => rType(0x33, rd, 5, a, b, 0),
  sra: (rd: number, a: number, b: number) => rType(0x33, rd, 5, a, b, 0x20),
  or: (rd: number, a: number, b: number) => rType(0x33, rd, 6, a, b, 0),
  and: (rd: number, a: number, b: number) => rType(0x33, rd, 7, a, b, 0),
  // M
  mul: (rd: number, a: number, b: number) => rType(0x33, rd, 0, a, b, 1),
  mulh: (rd: number, a: number, b: number) => rType(0x33, rd, 1, a, b, 1),
  mulhsu: (rd: number, a: number, b: number) => rType(0x33, rd, 2, a, b, 1),
  mulhu: (rd: number, a: number, b: number) => rType(0x33, rd, 3, a, b, 1),
  div: (rd: number, a: number, b: number) => rType(0x33, rd, 4, a, b, 1),
  divu: (rd: number, a: number, b: number) => rType(0x33, rd, 5, a, b, 1),
  rem: (rd: number, a: number, b: number) => rType(0x33, rd, 6, a, b, 1),
  remu: (rd: number, a: number, b: number) => rType(0x33, rd, 7, a, b, 1),
  // OP-32 (W)
  addw: (rd: number, a: number, b: number) => rType(0x3b, rd, 0, a, b, 0),
  subw: (rd: number, a: number, b: number) => rType(0x3b, rd, 0, a, b, 0x20),
  sllw: (rd: number, a: number, b: number) => rType(0x3b, rd, 1, a, b, 0),
  srlw: (rd: number, a: number, b: number) => rType(0x3b, rd, 5, a, b, 0),
  sraw: (rd: number, a: number, b: number) => rType(0x3b, rd, 5, a, b, 0x20),
  mulw: (rd: number, a: number, b: number) => rType(0x3b, rd, 0, a, b, 1),
  divw: (rd: number, a: number, b: number) => rType(0x3b, rd, 4, a, b, 1),
  divuw: (rd: number, a: number, b: number) => rType(0x3b, rd, 5, a, b, 1),
  remw: (rd: number, a: number, b: number) => rType(0x3b, rd, 6, a, b, 1),
  remuw: (rd: number, a: number, b: number) => rType(0x3b, rd, 7, a, b, 1),
  // OP-IMM
  addi: (rd: number, a: number, imm: number) => iType(0x13, rd, 0, a, imm),
  slti: (rd: number, a: number, imm: number) => iType(0x13, rd, 2, a, imm),
  sltiu: (rd: number, a: number, imm: number) => iType(0x13, rd, 3, a, imm),
  xori: (rd: number, a: number, imm: number) => iType(0x13, rd, 4, a, imm),
  ori: (rd: number, a: number, imm: number) => iType(0x13, rd, 6, a, imm),
  andi: (rd: number, a: number, imm: number) => iType(0x13, rd, 7, a, imm),
  slli: (rd: number, a: number, sh: number) => iType(0x13, rd, 1, a, sh & 0x3f),
  srli: (rd: number, a: number, sh: number) => iType(0x13, rd, 5, a, sh & 0x3f),
  srai: (rd: number, a: number, sh: number) => iType(0x13, rd, 5, a, 0x400 | (sh & 0x3f)),
  // OP-IMM-32
  addiw: (rd: number, a: number, imm: number) => iType(0x1b, rd, 0, a, imm),
  slliw: (rd: number, a: number, sh: number) => iType(0x1b, rd, 1, a, sh & 0x1f),
  srliw: (rd: number, a: number, sh: number) => iType(0x1b, rd, 5, a, sh & 0x1f),
  sraiw: (rd: number, a: number, sh: number) => iType(0x1b, rd, 5, a, 0x400 | (sh & 0x1f)),
  // loads
  lb: (rd: number, rs1: number, off: number) => iType(0x03, rd, 0, rs1, off),
  lh: (rd: number, rs1: number, off: number) => iType(0x03, rd, 1, rs1, off),
  lw: (rd: number, rs1: number, off: number) => iType(0x03, rd, 2, rs1, off),
  ld: (rd: number, rs1: number, off: number) => iType(0x03, rd, 3, rs1, off),
  lbu: (rd: number, rs1: number, off: number) => iType(0x03, rd, 4, rs1, off),
  lhu: (rd: number, rs1: number, off: number) => iType(0x03, rd, 5, rs1, off),
  lwu: (rd: number, rs1: number, off: number) => iType(0x03, rd, 6, rs1, off),
  // stores: (rs2 = data, rs1 = base, off)
  sb: (rs2: number, rs1: number, off: number) => sType(0x23, 0, rs1, rs2, off),
  sh: (rs2: number, rs1: number, off: number) => sType(0x23, 1, rs1, rs2, off),
  sw: (rs2: number, rs1: number, off: number) => sType(0x23, 2, rs1, rs2, off),
  sd: (rs2: number, rs1: number, off: number) => sType(0x23, 3, rs1, rs2, off),
  // U
  lui: (rd: number, val: number) => uType(0x37, rd, val),
  auipc: (rd: number, val: number) => uType(0x17, rd, val),
  // branches (off = signed byte offset from the branch)
  beq: (a: number, b: number, off: number) => bType(0x63, 0, a, b, off),
  bne: (a: number, b: number, off: number) => bType(0x63, 1, a, b, off),
  blt: (a: number, b: number, off: number) => bType(0x63, 4, a, b, off),
  bge: (a: number, b: number, off: number) => bType(0x63, 5, a, b, off),
  bltu: (a: number, b: number, off: number) => bType(0x63, 6, a, b, off),
  bgeu: (a: number, b: number, off: number) => bType(0x63, 7, a, b, off),
  // jumps
  jal: (rd: number, off: number) => jType(0x6f, rd, off),
  jalr: (rd: number, rs1: number, off: number) => iType(0x67, rd, 0, rs1, off),
  // CSR
  csrrw: (rd: number, csr: number, rs1: number) => iType(0x73, rd, 1, rs1, csr),
  csrrs: (rd: number, csr: number, rs1: number) => iType(0x73, rd, 2, rs1, csr),
  csrrc: (rd: number, csr: number, rs1: number) => iType(0x73, rd, 3, rs1, csr),
  csrrwi: (rd: number, csr: number, uimm: number) => iType(0x73, rd, 5, uimm & 0x1f, csr),
  csrrsi: (rd: number, csr: number, uimm: number) => iType(0x73, rd, 6, uimm & 0x1f, csr),
  csrrci: (rd: number, csr: number, uimm: number) => iType(0x73, rd, 7, uimm & 0x1f, csr),
  // system
  ecall: () => 0x00000073,
  ebreak: () => 0x00100073,
  mret: () => 0x30200073,
  wfi: () => 0x10500073,
  fence: () => 0x0000000f,
  nop: () => iType(0x13, 0, 0, 0, 0),
  // A (word)
  lr_w: (rd: number, rs1: number) => amo(0x02, 2, rd, rs1, 0),
  sc_w: (rd: number, rs1: number, rs2: number) => amo(0x03, 2, rd, rs1, rs2),
  amoswap_w: (rd: number, rs1: number, rs2: number) => amo(0x01, 2, rd, rs1, rs2),
  amoadd_w: (rd: number, rs1: number, rs2: number) => amo(0x00, 2, rd, rs1, rs2),
  amoor_w: (rd: number, rs1: number, rs2: number) => amo(0x08, 2, rd, rs1, rs2),
  amoand_w: (rd: number, rs1: number, rs2: number) => amo(0x0c, 2, rd, rs1, rs2),
  amoxor_w: (rd: number, rs1: number, rs2: number) => amo(0x04, 2, rd, rs1, rs2),
  amomax_w: (rd: number, rs1: number, rs2: number) => amo(0x14, 2, rd, rs1, rs2),
  amomin_w: (rd: number, rs1: number, rs2: number) => amo(0x10, 2, rd, rs1, rs2),
  amomaxu_w: (rd: number, rs1: number, rs2: number) => amo(0x1c, 2, rd, rs1, rs2),
  amominu_w: (rd: number, rs1: number, rs2: number) => amo(0x18, 2, rd, rs1, rs2),
  // A (double)
  lr_d: (rd: number, rs1: number) => amo(0x02, 3, rd, rs1, 0),
  sc_d: (rd: number, rs1: number, rs2: number) => amo(0x03, 3, rd, rs1, rs2),
  amoadd_d: (rd: number, rs1: number, rs2: number) => amo(0x00, 3, rd, rs1, rs2),
  amoswap_d: (rd: number, rs1: number, rs2: number) => amo(0x01, 3, rd, rs1, rs2),
};

/** Pseudo `li` (load 32-bit immediate): one `addi` when it fits a signed 12-bit
 *  field, else `lui` + `addi`. Returns the word(s). */
export function li(rd: number, imm: number): number[] {
  if (imm >= -2048 && imm <= 2047) return [asm.addi(rd, X.zero, imm)];
  const hi = (imm + 0x800) & 0xfffff000;
  const lo = imm - hi; // signed remainder for the addi
  return [asm.lui(rd, hi), asm.addi(rd, rd, lo)];
}

/** Pack a flat list of 32-bit words (and word-arrays) into little-endian bytes. */
export function assemble(words: Array<number | number[]>): Uint8Array {
  const flat: number[] = [];
  for (const w of words) Array.isArray(w) ? flat.push(...w) : flat.push(w);
  const out = new Uint8Array(flat.length * 4);
  const dv = new DataView(out.buffer);
  flat.forEach((w, i) => dv.setUint32(i * 4, w >>> 0, true));
  return out;
}

// --- RV64C encoder (compact; used by the compressed tests) ---------------
const cbit = (off: number, n: number): number => (off >> n) & 1;
const rp = (r: number): number => r - 8; // x8..x15 → 0..7

export const C = {
  nop: (): number => 0x0001,
  ebreak: (): number => 0x9002,
  li: (rd: number, imm: number): number => 0x4001 | (cbit(imm, 5) << 12) | (rd << 7) | ((imm & 0x1f) << 2),
  addi: (rd: number, imm: number): number => 0x0001 | (cbit(imm, 5) << 12) | (rd << 7) | ((imm & 0x1f) << 2),
  slli: (rd: number, sh: number): number => 0x0002 | (cbit(sh, 5) << 12) | (rd << 7) | ((sh & 0x1f) << 2),
  mv: (rd: number, rs2: number): number => 0x8002 | (rd << 7) | (rs2 << 2),
  add: (rd: number, rs2: number): number => 0x9002 | (rd << 7) | (rs2 << 2),
  jr: (rs1: number): number => 0x8002 | (rs1 << 7),
  // C.LWSP / C.SWSP / C.LDSP / C.SDSP (sp-relative, off scaled by the inst)
  lwsp: (rd: number, off: number): number => 0x4002 | (cbit(off, 5) << 12) | (rd << 7) | ((off >> 2 & 0x7) << 4) | ((off >> 6 & 0x3) << 2),
  swsp: (rs2: number, off: number): number => 0xc002 | ((off >> 2 & 0xf) << 9) | ((off >> 6 & 0x3) << 7) | (rs2 << 2),
  ldsp: (rd: number, off: number): number => 0x6002 | (cbit(off, 5) << 12) | (rd << 7) | ((off >> 3 & 0x3) << 5) | ((off >> 6 & 0x7) << 2),
  sdsp: (rs2: number, off: number): number => 0xe002 | ((off >> 3 & 0x7) << 10) | ((off >> 6 & 0x7) << 7) | (rs2 << 2),
  // C.J — off is a signed byte offset
  j: (off: number): number =>
    0xa001 |
    (cbit(off, 11) << 12) |
    (cbit(off, 4) << 11) |
    (cbit(off, 9) << 10) |
    (cbit(off, 8) << 9) |
    (cbit(off, 10) << 8) |
    (cbit(off, 6) << 7) |
    (cbit(off, 7) << 6) |
    ((off >> 1 & 0x7) << 3) |
    (cbit(off, 5) << 2),
  // C.BEQZ / C.BNEZ on a compressed reg (x8..x15)
  beqz: (rs1: number, off: number): number => C.branch(0, rs1, off),
  bnez: (rs1: number, off: number): number => C.branch(1, rs1, off),
  branch: (kind: number, rs1: number, off: number): number =>
    (kind === 0 ? 0xc001 : 0xe001) |
    (cbit(off, 8) << 12) |
    (cbit(off, 4) << 11) |
    (cbit(off, 3) << 10) |
    (rp(rs1) << 7) |
    (cbit(off, 7) << 6) |
    (cbit(off, 6) << 5) |
    (cbit(off, 2) << 4) |
    (cbit(off, 1) << 3) |
    (cbit(off, 5) << 2),
};
