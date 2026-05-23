/**
 * rollup — the `rollup` module, lazily loaded from `@rollup/browser` (CDN).
 * =========================================================================
 *
 * Rollup is build-only (the production bundle is built on-device, VS6), so it's
 * loaded lazily from a pinned CDN the first time a build script calls it —
 * keeping it out of the runtime bundle. In Node tests there's no network, so
 * the CDN load is browser-only; the adapter's shape + pinned version are what
 * the tests assert.
 */

import { cdnImport, CDN_ROLLUP_BROWSER, PINNED_ROLLUP_BROWSER } from "../constants/cdn-urls";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let loaded: any = null;
async function load(): Promise<{ rollup: (options: unknown) => Promise<unknown> }> {
  if (!loaded) loaded = await cdnImport(CDN_ROLLUP_BROWSER);
  return loaded;
}

/** `rollup(options)` → a bundle (loads @rollup/browser on first use). */
export async function rollup(options: unknown): Promise<unknown> {
  return (await load()).rollup(options);
}

export const VERSION = PINNED_ROLLUP_BROWSER;

export default { rollup, VERSION };
