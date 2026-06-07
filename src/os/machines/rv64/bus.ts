/**
 * bus — guest physical memory + MMIO routing.
 * ============================================
 *
 * DRAM is a flat little-endian byte buffer based at `DRAM_BASE`; everything else
 * in the QEMU `virt` map (CLINT/PLIC/UART/test-finisher) is routed to a device.
 * Loads/stores/fetches outside any mapped region raise the spec'd access-fault
 * trap (`CpuTrap`) so the CPU can take it precisely.
 */

import {
  CpuTrap,
  Cause,
  DRAM_BASE,
  TEST_BASE,
  TEST_SIZE,
  CLINT_BASE,
  CLINT_SIZE,
  PLIC_BASE,
  PLIC_SIZE,
  UART_BASE,
  UART_SIZE,
} from "./types";

export interface MmioDevice {
  read(offset: bigint, size: number): bigint;
  write(offset: bigint, size: number, value: bigint): void;
}

export interface BusDevices {
  uart: MmioDevice;
  clint: MmioDevice;
  plic: MmioDevice;
  test: MmioDevice;
}

export class Bus {
  readonly dramSize: number;
  private ram: DataView;
  private bytes: Uint8Array;

  constructor(
    dramSizeBytes: number,
    private dev: BusDevices,
  ) {
    this.dramSize = dramSizeBytes;
    this.bytes = new Uint8Array(dramSizeBytes);
    this.ram = new DataView(this.bytes.buffer);
  }

  /** Copy a blob into DRAM at a physical address (program/kernel loading). */
  loadBlob(physAddr: bigint, data: Uint8Array): void {
    const off = Number(physAddr - DRAM_BASE);
    if (off < 0 || off + data.length > this.dramSize) {
      throw new Error(`bus.loadBlob: blob [0x${physAddr.toString(16)}, +${data.length}] outside DRAM`);
    }
    this.bytes.set(data, off);
  }

  /** Direct DRAM read (tests / loaders), bypassing MMIO. */
  peek(physAddr: bigint, size: number): bigint {
    return this.ramRead(Number(physAddr - DRAM_BASE), size);
  }

  private inRange(addr: bigint, base: bigint, size: bigint): boolean {
    return addr >= base && addr < base + size;
  }

  private ramRead(off: number, size: number): bigint {
    switch (size) {
      case 1:
        return BigInt(this.ram.getUint8(off));
      case 2:
        return BigInt(this.ram.getUint16(off, true));
      case 4:
        return BigInt(this.ram.getUint32(off, true));
      case 8:
        return this.ram.getBigUint64(off, true);
      default:
        throw new Error(`ramRead: bad size ${size}`);
    }
  }

  private ramWrite(off: number, size: number, value: bigint): void {
    switch (size) {
      case 1:
        this.ram.setUint8(off, Number(value & 0xffn));
        return;
      case 2:
        this.ram.setUint16(off, Number(value & 0xffffn), true);
        return;
      case 4:
        this.ram.setUint32(off, Number(value & 0xffffffffn), true);
        return;
      case 8:
        this.ram.setBigUint64(off, value & 0xffffffffffffffffn, true);
        return;
      default:
        throw new Error(`ramWrite: bad size ${size}`);
    }
  }

  /** Load `size` bytes (unsigned) from a guest physical address. */
  load(addr: bigint, size: number, accessCause: number = Cause.LOAD_ACCESS_FAULT): bigint {
    if (this.inRange(addr, DRAM_BASE, BigInt(this.dramSize))) {
      const off = Number(addr - DRAM_BASE);
      if (off + size > this.dramSize) throw new CpuTrap(accessCause, addr);
      return this.ramRead(off, size);
    }
    if (this.inRange(addr, UART_BASE, UART_SIZE)) return this.dev.uart.read(addr - UART_BASE, size);
    if (this.inRange(addr, CLINT_BASE, CLINT_SIZE)) return this.dev.clint.read(addr - CLINT_BASE, size);
    if (this.inRange(addr, PLIC_BASE, PLIC_SIZE)) return this.dev.plic.read(addr - PLIC_BASE, size);
    if (this.inRange(addr, TEST_BASE, TEST_SIZE)) return this.dev.test.read(addr - TEST_BASE, size);
    throw new CpuTrap(accessCause, addr);
  }

  /** Store `size` bytes to a guest physical address. */
  store(addr: bigint, size: number, value: bigint): void {
    if (this.inRange(addr, DRAM_BASE, BigInt(this.dramSize))) {
      const off = Number(addr - DRAM_BASE);
      if (off + size > this.dramSize) throw new CpuTrap(Cause.STORE_ACCESS_FAULT, addr);
      this.ramWrite(off, size, value);
      return;
    }
    if (this.inRange(addr, UART_BASE, UART_SIZE)) return this.dev.uart.write(addr - UART_BASE, size, value);
    if (this.inRange(addr, CLINT_BASE, CLINT_SIZE)) return this.dev.clint.write(addr - CLINT_BASE, size, value);
    if (this.inRange(addr, PLIC_BASE, PLIC_SIZE)) return this.dev.plic.write(addr - PLIC_BASE, size, value);
    if (this.inRange(addr, TEST_BASE, TEST_SIZE)) return this.dev.test.write(addr - TEST_BASE, size, value);
    throw new CpuTrap(Cause.STORE_ACCESS_FAULT, addr);
  }

  /** Fetch a 16-bit parcel for instruction decode (DRAM only). */
  fetch16(addr: bigint): number {
    if (!this.inRange(addr, DRAM_BASE, BigInt(this.dramSize))) throw new CpuTrap(Cause.INSN_ACCESS_FAULT, addr);
    const off = Number(addr - DRAM_BASE);
    if (off + 2 > this.dramSize) throw new CpuTrap(Cause.INSN_ACCESS_FAULT, addr);
    return this.ram.getUint16(off, true);
  }
}
