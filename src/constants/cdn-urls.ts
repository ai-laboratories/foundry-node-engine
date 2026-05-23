/**
 * cdn-urls — pinned runtime-loaded WASM bundlers + the bundler-blind import.
 * ==========================================================================
 *
 * esbuild-wasm is bundled (P2c — offline, single-way). `@rollup/browser` and
 * `lightningcss-wasm` are large, build-only, and rarely needed in the browser
 * preview, so they're loaded lazily from a CDN at runtime (pinned versions),
 * exactly as the reference does. `cdnImport` hides the dynamic `import()` from
 * the static bundler so these URLs resolve at runtime, not build time.
 */

export const PINNED_ROLLUP_BROWSER = "4.44.0";
export const PINNED_LIGHTNINGCSS_WASM = "1.31.1";

export const CDN_ROLLUP_BROWSER = `https://esm.sh/@rollup/browser@${PINNED_ROLLUP_BROWSER}`;
export const CDN_LIGHTNINGCSS_WASM = `https://esm.sh/lightningcss-wasm@${PINNED_LIGHTNINGCSS_WASM}`;

// `new Function('return import(url)')` keeps the bundler from trying to resolve
// these CDN specifiers at build time — they're fetched at runtime in-browser.
// eslint-disable-next-line @typescript-eslint/no-implied-eval
const dynamicImport = new Function("url", "return import(url)") as (url: string) => Promise<unknown>;
export { dynamicImport as cdnImport };
