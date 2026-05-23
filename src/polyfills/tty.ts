/**
 * tty — Node's `tty` for FoundryNodeEngine.
 * ==================================
 *
 * The runtime's stdio behave like a TTY (the terminal renders ANSI), so
 * `isatty(0|1|2)` is true and the stream classes carry `isTTY` + a default
 * `columns`/`rows`. ReadStream/WriteStream extend P3's stream classes so code
 * that does `process.stdout instanceof tty.WriteStream`-style duck-typing and
 * reads `.columns` works.
 */

import { Readable, Writable } from "./stream";

/** stdin/stdout/stderr (fd 0/1/2) are TTYs in the runtime. */
export function isatty(fd: number): boolean {
  return fd === 0 || fd === 1 || fd === 2;
}

export class ReadStream extends Readable {
  readonly isTTY = true;
  isRaw = false;
  setRawMode(mode: boolean): this {
    this.isRaw = mode;
    return this;
  }
}

export class WriteStream extends Writable {
  readonly isTTY = true;
  columns = 80;
  rows = 24;
  getColorDepth(): number {
    return 8; // 256-colour terminal
  }
  hasColors(): boolean {
    return true;
  }
  getWindowSize(): [number, number] {
    return [this.columns, this.rows];
  }
  clearLine(): boolean {
    return true;
  }
  cursorTo(): boolean {
    return true;
  }
}

export default { isatty, ReadStream, WriteStream };
