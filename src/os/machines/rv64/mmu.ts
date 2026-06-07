/**
 * mmu — Sv39 virtual-memory translation (clean-room, RISC-V Privileged spec).
 * ===========================================================================
 *
 * Translates a 39-bit virtual address to a physical one via a 3-level page-table
 * walk, enforcing R/W/X + U/SUM/MXR permissions and updating A/D bits, raising the
 * spec'd page-fault trap on any violation. Used by the hart for every load/store/
 * fetch when `satp.mode == Sv39` and the effective privilege is S or U.
 */

import {
  Access,
  Cause,
  CpuTrap,
  PAGE_SHIFT,
  PTE_V,
  PTE_R,
  PTE_W,
  PTE_X,
  PTE_U,
  PTE_A,
  PTE_D,
  PTE_PPN_SHIFT,
  PRIV_U,
  PRIV_S,
  MSTATUS_SUM,
  MSTATUS_MXR,
} from "./types";
import type { Bus } from "./bus";

const pageFaultCause = (access: Access): number =>
  access === Access.Exec ? Cause.INSN_PAGE_FAULT : access === Access.Write ? Cause.STORE_PAGE_FAULT : Cause.LOAD_PAGE_FAULT;

/**
 * Translate `vaddr` for `access` at effective privilege `priv`. `satpPpn` is the
 * root page-table PPN; `sum`/`mxr` come from mstatus. Returns the physical
 * address, or throws a `CpuTrap` page fault. Reads/writes PTEs through the bus
 * (physical), setting A (and D on writes).
 */
export function translateSv39(
  bus: Bus,
  satpPpn: bigint,
  priv: number,
  mstatus: bigint,
  vaddr: bigint,
  access: Access,
): bigint {
  // Sv39 requires bits 63..39 to equal bit 38 (canonical). A non-canonical VA
  // faults.
  const top = vaddr >> 39n;
  if (top !== 0n && top !== (1n << 25n) - 1n) throw new CpuTrap(pageFaultCause(access), vaddr);

  const sum = (mstatus & MSTATUS_SUM) !== 0n;
  const mxr = (mstatus & MSTATUS_MXR) !== 0n;
  const vpn = [(vaddr >> 12n) & 0x1ffn, (vaddr >> 21n) & 0x1ffn, (vaddr >> 30n) & 0x1ffn];

  let a = satpPpn << PAGE_SHIFT; // root table physical address
  for (let level = 2; level >= 0; level--) {
    const pteAddr = a + vpn[level] * 8n;
    const pte = bus.load(pteAddr, 8, pageFaultCause(access));
    if ((pte & PTE_V) === 0n || ((pte & PTE_R) === 0n && (pte & PTE_W) !== 0n)) {
      throw new CpuTrap(pageFaultCause(access), vaddr); // invalid / W-without-R
    }
    const isLeaf = (pte & (PTE_R | PTE_X)) !== 0n;
    if (!isLeaf) {
      a = ((pte >> PTE_PPN_SHIFT) & ((1n << 44n) - 1n)) << PAGE_SHIFT; // descend
      continue;
    }

    // Leaf — check permissions for the access.
    const r = (pte & PTE_R) !== 0n;
    const w = (pte & PTE_W) !== 0n;
    const x = (pte & PTE_X) !== 0n;
    const u = (pte & PTE_U) !== 0n;
    if (access === Access.Read && !(r || (mxr && x))) throw new CpuTrap(pageFaultCause(access), vaddr);
    if (access === Access.Write && !w) throw new CpuTrap(pageFaultCause(access), vaddr);
    if (access === Access.Exec && !x) throw new CpuTrap(pageFaultCause(access), vaddr);
    // U-page accessed by S without SUM (and never executable from S); S-page by U.
    if (priv === PRIV_U && !u) throw new CpuTrap(pageFaultCause(access), vaddr);
    if (priv === PRIV_S && u && (access === Access.Exec || !sum)) throw new CpuTrap(pageFaultCause(access), vaddr);

    // Superpage alignment: lower PPN bits must be zero at this level.
    const ppn = (pte >> PTE_PPN_SHIFT) & ((1n << 44n) - 1n);
    for (let l = 0; l < level; l++) {
      if (((ppn >> BigInt(l * 9)) & 0x1ffn) !== 0n) throw new CpuTrap(pageFaultCause(access), vaddr);
    }

    // Set A (and D on a write). We update in place (the spec permits the
    // hardware-managed scheme).
    let newPte = pte | PTE_A;
    if (access === Access.Write) newPte |= PTE_D;
    if (newPte !== pte) bus.store(pteAddr, 8, newPte);

    // Compose the physical address: high PPN bits from the PTE, low bits (and any
    // superpage VPN bits) from the VA.
    let phys = (vaddr & 0xfffn) | (((ppn >> BigInt(level * 9)) << BigInt(level * 9 + 12)) & ~0xfffn & ((1n << 56n) - 1n));
    for (let l = 0; l < level; l++) {
      phys |= ((vaddr >> BigInt(12 + l * 9)) & 0x1ffn) << BigInt(12 + l * 9);
    }
    return phys & ((1n << 56n) - 1n);
  }
  throw new CpuTrap(pageFaultCause(access), vaddr); // walked off the end
}
