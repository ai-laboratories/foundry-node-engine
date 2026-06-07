/**
 * plic — Platform-Level Interrupt Controller (RISC-V PLIC spec), 2 contexts.
 * ==========================================================================
 *
 * QEMU `virt` maps, for one hart, context 0 = hart0 M-mode and context 1 = hart0
 * S-mode. A booting Linux kernel runs in S-mode and programs **context 1**, so the
 * PLIC must support both: per-context enable bits + threshold + claim/complete,
 * and a per-context "pending?" query the CPU uses to drive MEIP (ctx0) / SEIP
 * (ctx1). Authored from the public PLIC spec.
 */

import type { MmioDevice } from "../bus";

const PRIORITY_BASE = 0x0n;
const PENDING_BASE = 0x1000n;
const ENABLE_BASE = 0x2000n; // context c at +c*0x80
const ENABLE_STRIDE = 0x80n;
const CONTEXT_BASE = 0x200000n; // context c at +c*0x1000: threshold@+0, claim@+4
const CONTEXT_STRIDE = 0x1000n;
const NUM_CONTEXTS = 2;

export class Plic implements MmioDevice {
  private priority = new Map<number, number>();
  private pendingSet = new Set<number>();
  private enabled: Array<Set<number>> = [new Set(), new Set()];
  private threshold = [0, 0];
  private claimed: Array<Set<number>> = [new Set(), new Set()];

  /** A device asserts/deasserts its interrupt line (level-sensitive). */
  setPending(source: number, asserted: boolean): void {
    if (asserted) this.pendingSet.add(source);
    else this.pendingSet.delete(source);
  }

  /** Highest-priority eligible source for `context` (0 = none). */
  private best(context: number): number {
    let best = 0;
    let bestPrio = this.threshold[context];
    for (const src of this.pendingSet) {
      if (!this.enabled[context].has(src) || this.claimed[context].has(src)) continue;
      const prio = this.priority.get(src) ?? 0;
      if (prio > bestPrio) {
        bestPrio = prio;
        best = src;
      }
    }
    return best;
  }

  /** Is `context` asserting an external interrupt? (→ MEIP for ctx0, SEIP ctx1.) */
  pending(context: number): boolean {
    return this.best(context) !== 0;
  }

  read(offset: bigint, _size: number): bigint {
    if (offset >= PRIORITY_BASE && offset < PENDING_BASE) {
      return BigInt(this.priority.get(Number(offset / 4n)) ?? 0);
    }
    if (offset >= PENDING_BASE && offset < ENABLE_BASE) {
      const word = Number((offset - PENDING_BASE) / 4n);
      return BigInt(this.bitsetWord(this.pendingSet, word));
    }
    if (offset >= ENABLE_BASE && offset < CONTEXT_BASE) {
      const ctx = Number((offset - ENABLE_BASE) / ENABLE_STRIDE);
      const word = Number(((offset - ENABLE_BASE) % ENABLE_STRIDE) / 4n);
      if (ctx < NUM_CONTEXTS) return BigInt(this.bitsetWord(this.enabled[ctx], word));
      return 0n;
    }
    if (offset >= CONTEXT_BASE) {
      const ctx = Number((offset - CONTEXT_BASE) / CONTEXT_STRIDE);
      const within = (offset - CONTEXT_BASE) % CONTEXT_STRIDE;
      if (ctx >= NUM_CONTEXTS) return 0n;
      if (within === 0n) return BigInt(this.threshold[ctx]);
      if (within === 4n) {
        // CLAIM: highest pending, mark claimed, clear its pending bit.
        const src = this.best(ctx);
        if (src !== 0) {
          this.pendingSet.delete(src);
          this.claimed[ctx].add(src);
        }
        return BigInt(src);
      }
    }
    return 0n;
  }

  write(offset: bigint, _size: number, value: bigint): void {
    const v = Number(value & 0xffffffffn) >>> 0;
    if (offset >= PRIORITY_BASE && offset < PENDING_BASE) {
      const src = Number(offset / 4n);
      if (src !== 0) this.priority.set(src, v);
      return;
    }
    if (offset >= ENABLE_BASE && offset < CONTEXT_BASE) {
      const ctx = Number((offset - ENABLE_BASE) / ENABLE_STRIDE);
      const word = Number(((offset - ENABLE_BASE) % ENABLE_STRIDE) / 4n);
      if (ctx < NUM_CONTEXTS) this.setBitsetWord(this.enabled[ctx], word, v);
      return;
    }
    if (offset >= CONTEXT_BASE) {
      const ctx = Number((offset - CONTEXT_BASE) / CONTEXT_STRIDE);
      const within = (offset - CONTEXT_BASE) % CONTEXT_STRIDE;
      if (ctx >= NUM_CONTEXTS) return;
      if (within === 0n) this.threshold[ctx] = v;
      else if (within === 4n) this.claimed[ctx].delete(v); // COMPLETE
    }
  }

  private bitsetWord(set: Set<number>, word: number): number {
    let bits = 0;
    for (const s of set) if (s >= word * 32 && s < word * 32 + 32) bits |= 1 << (s - word * 32);
    return bits >>> 0;
  }
  private setBitsetWord(set: Set<number>, word: number, v: number): void {
    for (let b = 0; b < 32; b++) {
      const src = word * 32 + b;
      if (src === 0) continue;
      if (v & (1 << b)) set.add(src);
      else set.delete(src);
    }
  }
}
