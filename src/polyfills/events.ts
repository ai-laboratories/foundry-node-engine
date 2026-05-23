/**
 * events — Node's `EventEmitter` for FoundryNodeEngine.
 * ==============================================
 *
 * The base class half the Node ecosystem extends (streams, process, net,
 * http…). Original implementation of the documented surface: on/once/off,
 * prepend variants, emit, listener introspection, the `newListener`/
 * `removeListener` meta-events, the max-listeners warning, the special
 * `error`-with-no-listener throw, and the static `once`/`on` helpers.
 */

type Listener = (...args: unknown[]) => void;

export class EventEmitter {
  // Listener lists keyed by event name. A wrapped "once" listener carries a
  // `.listener` back-reference so removeListener(original) still finds it.
  //
  // Exposed as a LAZILY-created accessor (not a plain field) so the methods work
  // even when `EventEmitter.prototype` is mixed onto an object that never ran our
  // constructor — a common Node pattern (e.g. Express's `mixin(app,
  // EventEmitter.prototype)`, where `app.on(...)` would otherwise hit an
  // undefined `_events`). A field initializer only runs for `new EventEmitter()`.
  // (public, not `private`, so anonymous subclasses returned from factories can
  // still be declared in the .d.ts — see the TS4094 note across the polyfills.)
  _ev?: Map<string | symbol, Listener[]>;
  get _events(): Map<string | symbol, Listener[]> {
    return (this._ev ??= new Map());
  }
  set _events(m: Map<string | symbol, Listener[]>) {
    this._ev = m;
  }
  _maxListeners: number | undefined;

  static defaultMaxListeners = 10;
  // Node exposes these symbols/strings; kept for ecosystem compatibility.
  static readonly errorMonitor = Symbol("events.errorMonitor");
  static readonly captureRejectionSymbol = Symbol("nodejs.rejection");

  setMaxListeners(n: number): this {
    this._maxListeners = n;
    return this;
  }
  getMaxListeners(): number {
    return this._maxListeners ?? EventEmitter.defaultMaxListeners;
  }

  _add(event: string | symbol, fn: Listener, prepend: boolean): this {
    // 'newListener' fires BEFORE the listener is added (Node semantics), with
    // the actual function (unwrap a once-wrapper to report the original).
    if (this._events.has("newListener")) {
      this.emit("newListener", event, (fn as Listener & { listener?: Listener }).listener ?? fn);
    }
    const list = this._events.get(event) ?? [];
    if (!this._events.has(event)) this._events.set(event, list);
    if (prepend) list.unshift(fn);
    else list.push(fn);
    // Possible-leak warning (matches Node), never throws.
    const max = this.getMaxListeners();
    if (max > 0 && list.length > max) {
      console.warn(
        `MaxListenersExceededWarning: ${list.length} ${String(event)} listeners added. Use emitter.setMaxListeners() to increase the limit.`,
      );
    }
    return this;
  }

  on(event: string | symbol, fn: Listener): this {
    return this._add(event, fn, false);
  }
  addListener(event: string | symbol, fn: Listener): this {
    return this._add(event, fn, false);
  }
  prependListener(event: string | symbol, fn: Listener): this {
    return this._add(event, fn, true);
  }

  once(event: string | symbol, fn: Listener): this {
    return this._add(event, this._onceWrap(event, fn), false);
  }
  prependOnceListener(event: string | symbol, fn: Listener): this {
    return this._add(event, this._onceWrap(event, fn), true);
  }
  _onceWrap(event: string | symbol, fn: Listener): Listener {
    const wrap = (...args: unknown[]): void => {
      this.removeListener(event, wrap);
      fn.apply(this, args);
    };
    (wrap as Listener & { listener?: Listener }).listener = fn;
    return wrap;
  }

  off(event: string | symbol, fn: Listener): this {
    return this.removeListener(event, fn);
  }
  removeListener(event: string | symbol, fn: Listener): this {
    const list = this._events.get(event);
    if (!list) return this;
    // Match either the function itself or a once-wrapper around it.
    const idx = list.findIndex((l) => l === fn || (l as Listener & { listener?: Listener }).listener === fn);
    if (idx >= 0) {
      list.splice(idx, 1);
      if (list.length === 0) this._events.delete(event);
      if (this._events.has("removeListener")) this.emit("removeListener", event, fn);
    }
    return this;
  }
  removeAllListeners(event?: string | symbol): this {
    if (event === undefined) this._events.clear();
    else this._events.delete(event);
    return this;
  }

  emit(event: string | symbol, ...args: unknown[]): boolean {
    const list = this._events.get(event);
    if (!list || list.length === 0) {
      // An unhandled 'error' event throws (the single most important Node rule).
      if (event === "error") {
        const err = args[0];
        throw err instanceof Error ? err : Object.assign(new Error("Unhandled 'error' event"), { context: err });
      }
      return false;
    }
    // Copy so removal during emit doesn't skip listeners.
    for (const fn of [...list]) fn.apply(this, args);
    return true;
  }

  listeners(event: string | symbol): Listener[] {
    return (this._events.get(event) ?? []).map((l) => (l as Listener & { listener?: Listener }).listener ?? l);
  }
  rawListeners(event: string | symbol): Listener[] {
    return [...(this._events.get(event) ?? [])];
  }
  listenerCount(event: string | symbol): number {
    return this._events.get(event)?.length ?? 0;
  }
  eventNames(): (string | symbol)[] {
    return [...this._events.keys()];
  }

  /** Resolve when `emitter` next emits `event` (Node `events.once`). Rejects
   *  if the emitter emits `error` first. */
  static once(emitter: EventEmitter, event: string): Promise<unknown[]> {
    return new Promise((resolve, reject) => {
      const onEvent = (...args: unknown[]) => {
        emitter.removeListener("error", onError);
        resolve(args);
      };
      const onError = (err: unknown) => {
        emitter.removeListener(event, onEvent);
        reject(err);
      };
      emitter.once(event, onEvent);
      if (event !== "error") emitter.once("error", onError);
    });
  }

  /** Async iterator over `event` emissions (Node `events.on`). */
  static on(emitter: EventEmitter, event: string): AsyncIterableIterator<unknown[]> {
    const queue: unknown[][] = [];
    const resolvers: Array<(v: IteratorResult<unknown[]>) => void> = [];
    emitter.on(event, (...args: unknown[]) => {
      const r = resolvers.shift();
      if (r) r({ value: args, done: false });
      else queue.push(args);
    });
    return {
      next(): Promise<IteratorResult<unknown[]>> {
        if (queue.length > 0) return Promise.resolve({ value: queue.shift()!, done: false });
        return new Promise((resolve) => resolvers.push(resolve));
      },
      [Symbol.asyncIterator]() {
        return this;
      },
    } as AsyncIterableIterator<unknown[]>;
  }
}

// Node aliases `EventEmitter.EventEmitter === EventEmitter` and default-exports
// the class; mirror both so `require('events')` and `require('events').EventEmitter`
// and `import EventEmitter from 'events'` all work.
(EventEmitter as unknown as { EventEmitter: typeof EventEmitter }).EventEmitter = EventEmitter;
export const once = EventEmitter.once;
export const on = EventEmitter.on;
export default EventEmitter;
