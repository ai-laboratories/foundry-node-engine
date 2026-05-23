/**
 * timers — Node's `timers` for FoundryNodeEngine.
 * ========================================
 *
 * Thin adapters over the platform timer globals, plus `setImmediate`/
 * `clearImmediate` (implemented as a 0ms timeout — there's no libuv check
 * phase in the browser) and the `timers/promises` API (`setTimeout` that
 * resolves a Promise). Node returns Timeout objects with `ref`/`unref`; we
 * return the platform handle wrapped so those no-op methods exist.
 */

interface TimerHandle {
  ref(): TimerHandle;
  unref(): TimerHandle;
  hasRef(): boolean;
}

function wrap(id: ReturnType<typeof setTimeout>): TimerHandle & { _id: typeof id } {
  // ref/unref are no-ops in the browser (no event-loop refcount to keep alive).
  const handle = { _id: id, ref: () => handle, unref: () => handle, hasRef: () => true };
  return handle;
}

export function setTimeoutFn(fn: (...a: unknown[]) => void, ms?: number, ...args: unknown[]): TimerHandle {
  return wrap(setTimeout(fn, ms, ...args));
}
export function clearTimeoutFn(handle: TimerHandle & { _id?: ReturnType<typeof setTimeout> }): void {
  if (handle?._id !== undefined) clearTimeout(handle._id);
}
export function setIntervalFn(fn: (...a: unknown[]) => void, ms?: number, ...args: unknown[]): TimerHandle {
  return wrap(setInterval(fn, ms, ...args) as unknown as ReturnType<typeof setTimeout>);
}
export function clearIntervalFn(handle: TimerHandle & { _id?: ReturnType<typeof setTimeout> }): void {
  if (handle?._id !== undefined) clearInterval(handle._id as unknown as ReturnType<typeof setInterval>);
}
export function setImmediateFn(fn: (...a: unknown[]) => void, ...args: unknown[]): TimerHandle {
  return wrap(setTimeout(fn, 0, ...args));
}
export function clearImmediateFn(handle: TimerHandle & { _id?: ReturnType<typeof setTimeout> }): void {
  if (handle?._id !== undefined) clearTimeout(handle._id);
}

// `timers/promises` — the Promise-returning variants.
export const promises = {
  setTimeout: (ms?: number, value?: unknown): Promise<unknown> => new Promise((resolve) => setTimeout(() => resolve(value), ms)),
  setImmediate: (value?: unknown): Promise<unknown> => new Promise((resolve) => setTimeout(() => resolve(value), 0)),
};

// Export under Node's names.
export {
  setTimeoutFn as setTimeout,
  clearTimeoutFn as clearTimeout,
  setIntervalFn as setInterval,
  clearIntervalFn as clearInterval,
  setImmediateFn as setImmediate,
  clearImmediateFn as clearImmediate,
};

export default {
  setTimeout: setTimeoutFn,
  clearTimeout: clearTimeoutFn,
  setInterval: setIntervalFn,
  clearInterval: clearIntervalFn,
  setImmediate: setImmediateFn,
  clearImmediate: clearImmediateFn,
  promises,
};
