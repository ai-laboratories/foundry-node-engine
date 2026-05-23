/**
 * timers — Node's `timers` for FoundryNodeEngine (per-engine, keep-alive aware).
 * =============================================================================
 *
 * Adapters over the platform timer globals, plus `setImmediate`/`clearImmediate`
 * (a 0ms timeout — there's no libuv check phase in the browser) and the
 * `timers/promises` API.
 *
 * THE IMPORTANT PART: a pending timer must keep its PROCESS ALIVE, exactly as
 * libuv keeps the event loop alive while a timer is scheduled. Without this, a
 * spawned `node` process whose work is timer-driven (e.g. `setInterval(tick)`
 * then `process.exit()` after N ticks) would exit the instant its synchronous
 * top-level finished — before any callback ran (the engine-worker exits when
 * `process._activeHandles()` is 0). So `createTimers(keepAlive)` binds every
 * timer to the engine's keep-alive accounting (`process._ref` / `_unref`):
 *
 *   - scheduling a timer refs the process;
 *   - a `setTimeout`/`setImmediate` unrefs once it fires (after the callback, so
 *     a recursive `setTimeout` chain never momentarily drops to 0 and exits);
 *   - a `setInterval` stays refed until it's cleared;
 *   - `clear*` and the user-facing `.unref()` release the ref (idempotently).
 *
 * The SAME instance backs both `require('timers')` AND the injected global
 * `setTimeout`/`setInterval` (script-engine wires both), so a program gets
 * identical behaviour whichever it uses — one implementation, no drift.
 */

/** The slice of `process` timers need for keep-alive accounting. */
export interface TimerKeepAlive {
  _ref(): void;
  _unref(): void;
}

/** Node `Timeout`/`Immediate`: truthy object exposing `ref`/`unref`/`hasRef`. */
export interface TimerHandle {
  ref(): TimerHandle;
  unref(): TimerHandle;
  hasRef(): boolean;
}

export interface EngineTimers {
  setTimeout(fn: (...a: unknown[]) => void, ms?: number, ...args: unknown[]): TimerHandle;
  clearTimeout(handle?: TimerHandle): void;
  setInterval(fn: (...a: unknown[]) => void, ms?: number, ...args: unknown[]): TimerHandle;
  clearInterval(handle?: TimerHandle): void;
  setImmediate(fn: (...a: unknown[]) => void, ...args: unknown[]): TimerHandle;
  clearImmediate(handle?: TimerHandle): void;
  promises: {
    setTimeout(ms?: number, value?: unknown): Promise<unknown>;
    setImmediate(value?: unknown): Promise<unknown>;
  };
}

// Internal handle shape — carries `_clear` so the (handle-agnostic) clear*
// functions can cancel + release whatever this engine scheduled.
interface InternalHandle extends TimerHandle {
  _clear(): void;
}

/** Build a keep-alive-aware timer set bound to one process. */
export function createTimers(keepAlive: TimerKeepAlive): EngineTimers {
  function schedule(kind: "timeout" | "interval", fn: (...a: unknown[]) => void, ms: number | undefined, args: unknown[]): TimerHandle {
    let refed = true;
    let cleared = false;
    keepAlive._ref();

    // Drop this timer's process hold (idempotent) — on fire, clear, or unref.
    const release = (): void => {
      if (refed) {
        refed = false;
        keepAlive._unref();
      }
    };

    let id: ReturnType<typeof setTimeout>;
    if (kind === "interval") {
      // Interval keeps the process alive until explicitly cleared.
      id = setInterval(() => fn(...args), ms) as unknown as ReturnType<typeof setTimeout>;
    } else {
      // One-shot: run the callback FIRST, then release — so if the callback
      // schedules another timer (recursive setTimeout), the ref count goes
      // 1→2→1 and never touches 0 across the hand-off (which would otherwise
      // fire the process's idle/exit).
      id = setTimeout(() => {
        if (cleared) return;
        try {
          fn(...args);
        } finally {
          release();
        }
      }, ms);
    }

    const handle: InternalHandle = {
      ref(): TimerHandle {
        if (!refed && !cleared) {
          refed = true;
          keepAlive._ref();
        }
        return handle;
      },
      unref(): TimerHandle {
        release();
        return handle;
      },
      hasRef: () => refed,
      _clear: () => {
        if (cleared) return;
        cleared = true;
        if (kind === "interval") clearInterval(id as unknown as ReturnType<typeof setInterval>);
        else clearTimeout(id);
        release();
      },
    };
    return handle;
  }

  const clear = (handle?: TimerHandle): void => {
    (handle as InternalHandle | undefined)?._clear?.();
  };

  return {
    setTimeout: (fn, ms, ...args) => schedule("timeout", fn, ms, args),
    clearTimeout: clear,
    setInterval: (fn, ms, ...args) => schedule("interval", fn, ms, args),
    clearInterval: clear,
    setImmediate: (fn, ...args) => schedule("timeout", fn, 0, args),
    clearImmediate: clear,
    promises: {
      // The awaited timer holds the process alive for its duration.
      setTimeout: (ms, value) =>
        new Promise((resolve) => {
          keepAlive._ref();
          setTimeout(() => {
            keepAlive._unref();
            resolve(value);
          }, ms);
        }),
      setImmediate: (value) =>
        new Promise((resolve) => {
          keepAlive._ref();
          setTimeout(() => {
            keepAlive._unref();
            resolve(value);
          }, 0);
        }),
    },
  };
}
