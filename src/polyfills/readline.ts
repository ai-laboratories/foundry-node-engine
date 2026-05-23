/**
 * readline — Node's `readline` for FoundryNodeEngine.
 * ============================================
 *
 * Line-oriented reading over an input Readable + output Writable (e.g. the
 * terminal's stdin/stdout, or any pair the caller passes). Implements the
 * documented surface: `createInterface`, the `line`/`close` events,
 * `question()`, `prompt()`, `setPrompt`, `write`, `close`, plus the
 * `readline/promises` `question` variant + the static cursor helpers.
 */

import { EventEmitter } from "./events";

interface ReadableLike {
  on(event: string, fn: (...a: unknown[]) => void): unknown;
  setEncoding?(enc: string): void;
}
interface WritableLike {
  write(data: string): void;
}
interface InterfaceOptions {
  input: ReadableLike;
  output?: WritableLike;
  prompt?: string;
}

export class Interface extends EventEmitter {
  private input: ReadableLike;
  private output?: WritableLike;
  private buffer = "";
  private promptText: string;
  // When set, the next completed line resolves a `question()` instead of
  // emitting a 'line' event.
  private questionCb: ((answer: string) => void) | null = null;

  constructor(opts: InterfaceOptions) {
    super();
    this.input = opts.input;
    this.output = opts.output;
    this.promptText = opts.prompt ?? "> ";
    this.input.setEncoding?.("utf8");
    // Accumulate input and split into lines on '\n'.
    this.input.on("data", (chunk: unknown) => this.feed(String(chunk)));
    this.input.on("end", () => this.close());
  }

  private feed(text: string): void {
    this.buffer += text;
    let nl: number;
    while ((nl = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, nl).replace(/\r$/, "");
      this.buffer = this.buffer.slice(nl + 1);
      if (this.questionCb) {
        const cb = this.questionCb;
        this.questionCb = null;
        cb(line);
      } else {
        this.emit("line", line);
      }
    }
  }

  setPrompt(p: string): void {
    this.promptText = p;
  }
  prompt(): void {
    this.output?.write(this.promptText);
  }
  write(data: string): void {
    this.output?.write(data);
  }

  /** Ask a question; the next input line is the answer (callback or Promise). */
  question(query: string, cb?: (answer: string) => void): Promise<string> | void {
    this.output?.write(query);
    if (cb) {
      this.questionCb = cb;
      return;
    }
    return new Promise<string>((resolve) => {
      this.questionCb = resolve;
    });
  }

  close(): void {
    this.emit("close");
  }
  [Symbol.asyncIterator](): AsyncIterableIterator<string> {
    const lines: string[] = [];
    let resolveNext: ((r: IteratorResult<string>) => void) | null = null;
    let done = false;
    this.on("line", (l) => (resolveNext ? (resolveNext({ value: l as string, done: false }), (resolveNext = null)) : lines.push(l as string)));
    this.on("close", () => (done = true) && resolveNext && resolveNext({ value: undefined, done: true }));
    return {
      next: () =>
        lines.length > 0
          ? Promise.resolve({ value: lines.shift()!, done: false })
          : done
            ? Promise.resolve({ value: undefined, done: true } as IteratorResult<string>)
            : new Promise<IteratorResult<string>>((r) => (resolveNext = r)),
      [Symbol.asyncIterator]() {
        return this;
      },
    } as AsyncIterableIterator<string>;
  }
}

export function createInterface(opts: InterfaceOptions): Interface {
  return new Interface(opts);
}

// Cursor/screen helpers are no-ops over a non-ANSI sink (the terminal handles
// real cursor movement itself); kept for API completeness.
export function clearLine(): boolean {
  return true;
}
export function cursorTo(): boolean {
  return true;
}
export function moveCursor(): boolean {
  return true;
}

/** `readline/promises` — `question` returns a Promise. */
export const promises = {
  createInterface: (opts: InterfaceOptions) => {
    const rl = new Interface(opts);
    return {
      question: (query: string) => rl.question(query) as Promise<string>,
      close: () => rl.close(),
      on: (e: string, fn: (...a: unknown[]) => void) => rl.on(e, fn),
      [Symbol.asyncIterator]: () => rl[Symbol.asyncIterator](),
    };
  },
};

export default { Interface, createInterface, clearLine, cursorTo, moveCursor, promises };
