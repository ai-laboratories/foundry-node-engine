/**
 * uart — NS16550 UART (the guest console), MMIO. Authored from the public 16550
 * register layout. TX bytes go to a callback (→ host console); RX bytes are pushed
 * in (host keystrokes) and read via RBR; the device raises an IRQ the PLIC polls.
 */

import type { MmioDevice } from "../bus";

// Register offsets (8-bit registers; DLAB in LCR selects the divisor latch).
const RBR_THR_DLL = 0n; // read: RBR, write: THR (DLAB=0); DLL (DLAB=1)
const IER_DLM = 1n;
const IIR_FCR = 2n;
const LCR = 3n;
const MCR = 4n;
const LSR = 5n;
const MSR = 6n;
const SCR = 7n;

// LSR bits
const LSR_DR = 0x01; // data ready (RX)
const LSR_THRE = 0x20; // transmit holding register empty
const LSR_TEMT = 0x40; // transmitter empty
// LCR bit
const LCR_DLAB = 0x80;
// IER bits
const IER_ERBFI = 0x01; // RX data available interrupt enable
const IER_ETBEI = 0x02; // THR empty interrupt enable

export class Uart16550 implements MmioDevice {
  private ier = 0;
  private lcr = 0;
  private mcr = 0;
  private scr = 0;
  private dll = 0;
  private dlm = 0;
  private fcr = 0;
  private rx: number[] = [];
  /** Set after THR write when ETBEI is on; cleared when IIR is read. */
  private thrInterrupt = false;

  constructor(private onByte: (b: number) => void) {}

  /** Push a received byte (host keystroke → UART RX FIFO). */
  pushRx(byte: number): void {
    this.rx.push(byte & 0xff);
  }

  /** Whether the UART is currently asserting an interrupt (polled by the PLIC). */
  irqPending(): boolean {
    const rxInt = (this.ier & IER_ERBFI) !== 0 && this.rx.length > 0;
    const txInt = (this.ier & IER_ETBEI) !== 0 && this.thrInterrupt;
    return rxInt || txInt;
  }

  read(offset: bigint, _size: number): bigint {
    const dlab = (this.lcr & LCR_DLAB) !== 0;
    switch (offset) {
      case RBR_THR_DLL:
        if (dlab) return BigInt(this.dll);
        return BigInt(this.rx.length > 0 ? this.rx.shift()! : 0);
      case IER_DLM:
        return BigInt(dlab ? this.dlm : this.ier);
      case IIR_FCR: {
        // Report the highest-priority pending interrupt; reading clears a pending
        // THR-empty interrupt (16550 semantics).
        let iir = 0x01; // bit0 set = "no interrupt pending"
        if ((this.ier & IER_ERBFI) !== 0 && this.rx.length > 0) iir = 0x04; // RX available
        else if (this.thrInterrupt) {
          iir = 0x02; // THR empty
          this.thrInterrupt = false;
        }
        return BigInt(iir | 0xc0); // FIFO bits always set
      }
      case LCR:
        return BigInt(this.lcr);
      case MCR:
        return BigInt(this.mcr);
      case LSR:
        return BigInt((this.rx.length > 0 ? LSR_DR : 0) | LSR_THRE | LSR_TEMT);
      case MSR:
        return 0n;
      case SCR:
        return BigInt(this.scr);
      default:
        return 0n;
    }
  }

  write(offset: bigint, _size: number, value: bigint): void {
    const v = Number(value & 0xffn);
    const dlab = (this.lcr & LCR_DLAB) !== 0;
    switch (offset) {
      case RBR_THR_DLL:
        if (dlab) {
          this.dll = v;
        } else {
          this.onByte(v); // TX — emit immediately (THRE always set)
          if ((this.ier & IER_ETBEI) !== 0) this.thrInterrupt = true;
        }
        return;
      case IER_DLM:
        if (dlab) this.dlm = v;
        else this.ier = v;
        return;
      case IIR_FCR:
        this.fcr = v;
        return;
      case LCR:
        this.lcr = v;
        return;
      case MCR:
        this.mcr = v;
        return;
      case SCR:
        this.scr = v;
        return;
      default:
        return; // LSR/MSR read-only
    }
  }
}
