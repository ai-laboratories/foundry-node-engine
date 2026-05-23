/**
 * stream — Node streams for FoundryNodeEngine (Readable/Writable/Duplex/Transform).
 * ==========================================================================
 *
 * Original implementation of the real-world stream surface on top of our
 * EventEmitter: flowing vs paused Readables, write backpressure + `drain`,
 * `pipe`, object mode, `setEncoding`, async iteration, and the Transform
 * pipeline. Faithful event ordering (`data`/`end`/`finish`/`drain`/`close`)
 * because http/process/fs all depend on it.
 *
 * Duplex/Transform use composition (a Duplex owns a Writable side and delegates
 * to it) rather than Node's multiple-inheritance — duck-typing, which is what
 * the ecosystem actually relies on.
 */

import { EventEmitter } from "./events";
import { Buffer } from "./buffer";

type Chunk = Uint8Array | string | unknown;
export interface ReadableOptions {
  highWaterMark?: number;
  objectMode?: boolean;
  encoding?: string;
  read?: (this: Readable, size: number) => void;
}
interface WritableOptions {
  highWaterMark?: number;
  objectMode?: boolean;
  write?: (this: Writable, chunk: Chunk, encoding: string, cb: (err?: Error | null) => void) => void;
  final?: (this: Writable, cb: (err?: Error | null) => void) => void;
}

const DEFAULT_HWM = 16384;
const DEFAULT_HWM_OBJ = 16;

// ---- Readable -----------------------------------------------------------

export class Readable extends EventEmitter {
  _buffer: Chunk[] = [];
  _flowing: boolean | null = null;
  _ended = false;
  _destroyed = false;
  _encoding: string | null = null;
  readonly objectMode: boolean;
  readonly highWaterMark: number;
  readableEnded = false;

  constructor(opts: ReadableOptions = {}) {
    super();
    this.objectMode = opts.objectMode ?? false;
    this.highWaterMark = opts.highWaterMark ?? (this.objectMode ? DEFAULT_HWM_OBJ : DEFAULT_HWM);
    this._encoding = opts.encoding ?? null;
    if (opts.read) this._read = opts.read.bind(this);
    // 'data' listeners switch the stream into flowing mode (Node semantics).
    this.on("newListener", (event) => {
      if (event === "data") queueMicrotask(() => this.resume());
    });
  }

  /** Subclass hook — pull more data and `push()` it. Default: nothing. */
  _read(_size: number): void {}

  /** Push a chunk into the read buffer (`null` signals end-of-stream). Returns
   *  false when the buffer is over the high-water mark (caller should pause). */
  push(chunk: Chunk | null): boolean {
    if (chunk === null) {
      this._ended = true;
      queueMicrotask(() => this._maybeEnd());
      return false;
    }
    const data = this._encoding && chunk instanceof Uint8Array ? Buffer.from(chunk).toString(this._encoding as never) : chunk;
    this._buffer.push(data);
    if (this._flowing) queueMicrotask(() => this._flow());
    else this.emit("readable");
    return this._buffer.length < this.highWaterMark;
  }

  _flow(): void {
    if (!this._flowing) return;
    while (this._flowing && this._buffer.length > 0) {
      this.emit("data", this._buffer.shift());
    }
    this._maybeEnd();
  }
  _maybeEnd(): void {
    if (this._ended && this._buffer.length === 0 && !this.readableEnded) {
      this.readableEnded = true;
      this.emit("end");
      queueMicrotask(() => this.emit("close"));
    }
  }

  /** Read one buffered chunk (paused-mode pull), or null if empty. */
  read(): Chunk | null {
    const chunk = this._buffer.shift() ?? null;
    if (chunk === null) this._maybeEnd();
    return chunk;
  }

  resume(): this {
    if (this._flowing) return this;
    this._flowing = true;
    this.emit("resume");
    queueMicrotask(() => this._flow());
    return this;
  }
  pause(): this {
    this._flowing = false;
    this.emit("pause");
    return this;
  }
  isPaused(): boolean {
    return this._flowing === false;
  }
  setEncoding(enc: string): this {
    this._encoding = enc;
    return this;
  }

  /** Pipe all data to a Writable, ending it when this stream ends (unless
   *  `{ end: false }`). Honours backpressure via pause/resume on `drain`. */
  pipe<T extends Writable>(dest: T, opts: { end?: boolean } = {}): T {
    const onData = (chunk: Chunk) => {
      const ok = dest.write(chunk);
      if (!ok) {
        this.pause();
        dest.once("drain", () => this.resume());
      }
    };
    this.on("data", onData);
    if (opts.end !== false) this.once("end", () => dest.end());
    this.once("error", (err) => dest.emit("error", err));
    dest.emit("pipe", this);
    return dest;
  }

  destroy(err?: Error): this {
    if (this._destroyed) return this;
    this._destroyed = true;
    if (err) this.emit("error", err);
    queueMicrotask(() => this.emit("close"));
    return this;
  }

  /** Async iteration: `for await (const chunk of readable)`. */
  [Symbol.asyncIterator](): AsyncIterableIterator<Chunk> {
    const self = this;
    const pending: Chunk[] = [];
    let resolveNext: ((r: IteratorResult<Chunk>) => void) | null = null;
    let done = false;
    self.on("data", (c) => {
      if (resolveNext) {
        resolveNext({ value: c, done: false });
        resolveNext = null;
      } else pending.push(c);
    });
    self.once("end", () => {
      done = true;
      if (resolveNext) {
        resolveNext({ value: undefined, done: true });
        resolveNext = null;
      }
    });
    return {
      next(): Promise<IteratorResult<Chunk>> {
        if (pending.length > 0) return Promise.resolve({ value: pending.shift()!, done: false });
        if (done) return Promise.resolve({ value: undefined, done: true });
        return new Promise((resolve) => (resolveNext = resolve));
      },
      [Symbol.asyncIterator]() {
        return this;
      },
    } as AsyncIterableIterator<Chunk>;
  }

  /** Build a Readable from an array/iterable (Node `Readable.from`). */
  static from(iterable: Iterable<Chunk>, opts: ReadableOptions = {}): Readable {
    const r = new Readable({ objectMode: true, ...opts });
    queueMicrotask(() => {
      for (const item of iterable) r.push(item);
      r.push(null);
    });
    return r;
  }
}

// ---- Writable -----------------------------------------------------------

export class Writable extends EventEmitter {
  _queue: Array<{ chunk: Chunk; cb?: (e?: Error | null) => void }> = [];
  _writing = false;
  _ended = false;
  _destroyed = false;
  _corked = 0;
  readonly objectMode: boolean;
  readonly highWaterMark: number;
  writableFinished = false;

  constructor(opts: WritableOptions = {}) {
    super();
    this.objectMode = opts.objectMode ?? false;
    this.highWaterMark = opts.highWaterMark ?? (this.objectMode ? DEFAULT_HWM_OBJ : DEFAULT_HWM);
    if (opts.write) this._write = opts.write.bind(this);
    if (opts.final) this._final = opts.final.bind(this);
  }

  /** Subclass hook — consume one chunk, then call `cb`. Default: accept it. */
  _write(_chunk: Chunk, _encoding: string, cb: (err?: Error | null) => void): void {
    cb();
  }
  /** Subclass hook — called before `finish`. Default: no-op. */
  _final(cb: (err?: Error | null) => void): void {
    cb();
  }

  write(chunk: Chunk, encodingOrCb?: string | ((e?: Error | null) => void), cb?: (e?: Error | null) => void): boolean {
    const callback = typeof encodingOrCb === "function" ? encodingOrCb : cb;
    const encoding = typeof encodingOrCb === "string" ? encodingOrCb : "utf8";
    if (this._ended) {
      callback?.(new Error("write after end"));
      return false;
    }
    this._queue.push({ chunk, cb: callback });
    void encoding;
    if (this._corked === 0) this._processQueue();
    return this._queue.length < this.highWaterMark;
  }

  _processQueue(): void {
    if (this._writing || this._corked > 0) return;
    const item = this._queue.shift();
    if (!item) {
      // Buffer drained — let a backpressured producer resume.
      if (!this._ended) this.emit("drain");
      return;
    }
    this._writing = true;
    this._write(item.chunk, "utf8", (err) => {
      this._writing = false;
      item.cb?.(err);
      if (err) this.emit("error", err);
      else queueMicrotask(() => this._processQueue());
    });
  }

  cork(): void {
    this._corked++;
  }
  uncork(): void {
    if (this._corked > 0) this._corked--;
    if (this._corked === 0) this._processQueue();
  }

  end(chunk?: Chunk | (() => void), encodingOrCb?: string | (() => void), cb?: () => void): this {
    const finalCb = typeof chunk === "function" ? chunk : typeof encodingOrCb === "function" ? encodingOrCb : cb;
    if (chunk !== undefined && typeof chunk !== "function") this.write(chunk);
    this._ended = true;
    // Drain the queue, then run _final + emit finish.
    const finish = () => {
      if (this._queue.length > 0 || this._writing) {
        queueMicrotask(finish);
        return;
      }
      this._final((err) => {
        if (err) return this.emit("error", err);
        this.writableFinished = true;
        this.emit("finish");
        finalCb?.();
        queueMicrotask(() => this.emit("close"));
      });
    };
    queueMicrotask(finish);
    return this;
  }

  destroy(err?: Error): this {
    if (this._destroyed) return this;
    this._destroyed = true;
    if (err) this.emit("error", err);
    queueMicrotask(() => this.emit("close"));
    return this;
  }
}

// ---- Duplex / Transform / PassThrough ----------------------------------

// Duplex = a Readable that also exposes a Writable side (by composition). The
// writable side's events/methods are delegated so duck-typing works.
export class Duplex extends Readable {
  _writable: Writable;

  constructor(opts: ReadableOptions & WritableOptions = {}) {
    super(opts);
    this._writable = new Writable(opts);
    // Re-emit the writable-side lifecycle events on the duplex itself.
    for (const ev of ["drain", "finish", "pipe", "unpipe"]) {
      this._writable.on(ev, (...a: unknown[]) => this.emit(ev, ...a));
    }
    this._writable.on("error", (e) => this.emit("error", e as Error));
  }

  write(chunk: Chunk, enc?: string | ((e?: Error | null) => void), cb?: (e?: Error | null) => void): boolean {
    return this._writable.write(chunk, enc as string, cb);
  }
  end(chunk?: Chunk | (() => void), enc?: string | (() => void), cb?: () => void): this {
    this._writable.end(chunk as Chunk, enc as string, cb);
    return this;
  }
  cork(): void {
    this._writable.cork();
  }
  uncork(): void {
    this._writable.uncork();
  }
}

interface TransformOptions extends ReadableOptions, WritableOptions {
  transform?: (this: Transform, chunk: Chunk, encoding: string, cb: (err?: Error | null, data?: Chunk) => void) => void;
  flush?: (this: Transform, cb: (err?: Error | null, data?: Chunk) => void) => void;
}

// Transform: the writable side feeds `_transform`, whose output is `push`ed to
// the readable side. PassThrough is the identity transform.
export class Transform extends Duplex {
  constructor(opts: TransformOptions = {}) {
    super(opts);
    if (opts.transform) this._transform = opts.transform.bind(this);
    if (opts.flush) this._flush = opts.flush.bind(this);
    // Route writes through _transform → push to the readable side.
    this._writable._write = (chunk, _enc, cb) => {
      this._transform(chunk, "utf8", (err, data) => {
        if (data !== undefined && data !== null) this.push(data);
        cb(err);
      });
    };
    this._writable._final = (cb) => {
      this._flush((err, data) => {
        if (data !== undefined && data !== null) this.push(data);
        this.push(null); // end the readable side when the writable side finishes
        cb(err);
      });
    };
  }
  _transform(chunk: Chunk, _encoding: string, cb: (err?: Error | null, data?: Chunk) => void): void {
    cb(null, chunk);
  }
  _flush(cb: (err?: Error | null, data?: Chunk) => void): void {
    cb();
  }
}

export class PassThrough extends Transform {}

// ---- pipeline / finished helpers ---------------------------------------

/** Pipe a chain of streams together, calling `cb` on completion/error. */
export function pipeline(...args: unknown[]): Writable {
  const cb = typeof args[args.length - 1] === "function" ? (args.pop() as (e?: Error | null) => void) : undefined;
  const streams = args as Array<Readable | Writable>;
  for (let i = 0; i < streams.length - 1; i++) {
    (streams[i] as Readable).pipe(streams[i + 1] as Writable);
  }
  const last = streams[streams.length - 1];
  last.once("finish", () => cb?.(null));
  last.once("end", () => cb?.(null));
  last.once("error", (e) => cb?.(e as Error));
  return last as Writable;
}

/** Resolve when a stream finishes/ends or errors (Node `stream.finished`). */
export function finished(stream: EventEmitter, cb: (err?: Error | null) => void): void {
  stream.once("end", () => cb(null));
  stream.once("finish", () => cb(null));
  stream.once("error", (e) => cb(e as Error));
}

export const Stream = Readable; // legacy alias used by some packages

// Node compatibility: `require('stream')` is the **callable Stream base class**
// (so it has a `.prototype`), with the stream classes + helpers attached as
// properties — NOT a plain namespace object. Packages rely on both forms:
//   util.inherits(MyStream, require('stream'))   // needs require('stream').prototype
//   class MyStream extends require('stream') {}   // needs a constructable base
//   const { Readable } = require('stream')        // needs the named props
// We use `Readable` as that base (it extends EventEmitter and carries the
// streaming surface). Attaching the classes to it mirrors Node's
// `Stream.Readable = Readable` shape.
const streamModule = Object.assign(Readable, {
  Readable,
  Writable,
  Duplex,
  Transform,
  PassThrough,
  pipeline,
  finished,
  Stream: Readable,
});
export default streamModule;
