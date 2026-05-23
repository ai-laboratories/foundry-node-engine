/**
 * perf_hooks — Node's `perf_hooks` for FoundryNodeEngine.
 * ================================================
 *
 * Thin adapter over the platform `performance` (high-resolution timing exists
 * natively in browsers + Node). Exposes `performance` (now/timeOrigin/mark/
 * measure/getEntries), `PerformanceObserver` (native where present), and the
 * `monitorEventLoopDelay` shape (a no-op histogram — there's no libuv loop to
 * measure in the browser).
 */

const perf = globalThis.performance;

export const performance = perf;
export const PerformanceObserver =
  (globalThis as { PerformanceObserver?: unknown }).PerformanceObserver ??
  class {
    observe(): void {}
    disconnect(): void {}
    takeRecords(): unknown[] {
      return [];
    }
  };

/** No-op event-loop-delay histogram (no libuv loop in the browser). */
export function monitorEventLoopDelay(): {
  enable(): void;
  disable(): void;
  reset(): void;
  readonly min: number;
  readonly max: number;
  readonly mean: number;
  percentile(p: number): number;
} {
  return { enable() {}, disable() {}, reset() {}, min: 0, max: 0, mean: 0, percentile: () => 0 };
}

export const constants = { NODE_PERFORMANCE_GC_MAJOR: 4, NODE_PERFORMANCE_GC_MINOR: 1 };

export default { performance: perf, PerformanceObserver, monitorEventLoopDelay, constants };
