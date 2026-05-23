/**
 * waitFor — deterministic async-condition wait for tests (no wall-clock guesses).
 * ===============================================================================
 *
 * The flaky pattern this replaces: `await sleep(100); expect(cond).toBe(true)`.
 * A fixed sleep is a *guess* at how long an async operation takes — a real
 * `worker_threads.Worker` round-trip (boot → instantiate WASM → run → post →
 * receive) is ~30 ms idle but blows past 100 ms when the full suite saturates
 * the CPU, so the assertion races the work and fails intermittently.
 *
 * `waitFor` instead polls the actual condition and resolves the **instant** it
 * holds (typically a tick or two). The `timeout` only bounds a *pathological*
 * hang — it is NOT a delay — so a fast machine finishes fast and a loaded one
 * still passes. This is the same primitive as Testing-Library's `waitFor` /
 * Playwright's `expect.poll`. Test-only: not exported from the package barrel,
 * never bundled into `dist`.
 */
export async function waitFor(
  predicate: () => boolean | Promise<boolean>,
  opts: { timeout?: number; interval?: number; message?: string } = {},
): Promise<void> {
  const timeout = opts.timeout ?? 5000;
  const interval = opts.interval ?? 5;
  const deadline = Date.now() + timeout;
  for (;;) {
    if (await predicate()) return;
    if (Date.now() >= deadline) {
      throw new Error(opts.message ?? `waitFor: condition not met within ${timeout}ms`);
    }
    await new Promise((r) => setTimeout(r, interval));
  }
}
