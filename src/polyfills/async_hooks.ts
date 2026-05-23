/**
 * async_hooks — Node's `async_hooks` for FoundryNodeEngine.
 * ==================================================
 *
 * The browser has no async-context tracking, so `createHook` is a no-op and
 * `executionAsyncId` is constant. The valuable part — `AsyncLocalStorage` —
 * IS implemented: `run(store, cb)` makes `getStore()` return `store` for the
 * synchronous body and (best-effort) until an async callback's promise settles.
 *
 * Limitation (documented): without real async_hooks, the store can be lost
 * across an `await` that yields to unrelated code. The dominant pattern —
 * reading `getStore()` synchronously within `run()` (request-scoped context) —
 * works correctly.
 */

export class AsyncLocalStorage<T> {
  private current: { store: T } | undefined;

  /** Run `cb` with `store` as the active store, restoring the previous store
   *  afterwards (after the returned promise settles, if `cb` is async). */
  run<R>(store: T, cb: (...args: unknown[]) => R, ...args: unknown[]): R {
    const previous = this.current;
    this.current = { store };
    const restore = () => {
      this.current = previous;
    };
    try {
      const result = cb(...args);
      if (result && typeof (result as { then?: unknown }).then === "function") {
        return (result as unknown as Promise<unknown>).then(
          (v) => (restore(), v),
          (e) => {
            restore();
            throw e;
          },
        ) as unknown as R;
      }
      restore();
      return result;
    } catch (e) {
      restore();
      throw e;
    }
  }

  /** The store of the nearest enclosing `run`, or undefined. */
  getStore(): T | undefined {
    return this.current?.store;
  }

  /** Set the store for the current sync execution without a callback. */
  enterWith(store: T): void {
    this.current = { store };
  }

  /** Run `cb` with no active store. */
  exit<R>(cb: (...args: unknown[]) => R, ...args: unknown[]): R {
    const previous = this.current;
    this.current = undefined;
    try {
      return cb(...args);
    } finally {
      this.current = previous;
    }
  }

  disable(): void {
    this.current = undefined;
  }
}

/** Like a single-value AsyncLocalStorage, identity-keyed (Node 20+). */
export class AsyncResource {
  constructor(public readonly type: string) {}
  runInAsyncScope<R>(fn: (...a: unknown[]) => R, thisArg?: unknown, ...args: unknown[]): R {
    return fn.apply(thisArg, args);
  }
  emitDestroy(): this {
    return this;
  }
  asyncId(): number {
    return 0;
  }
}

export function createHook(): { enable(): void; disable(): void } {
  // No browser async-context tracking — hooks never fire.
  return { enable() {}, disable() {} };
}
export const executionAsyncId = (): number => 0;
export const triggerAsyncId = (): number => 0;
export const executionAsyncResource = (): object => ({});

export default { AsyncLocalStorage, AsyncResource, createHook, executionAsyncId, triggerAsyncId, executionAsyncResource };
