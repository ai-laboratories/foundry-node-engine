/**
 * lightningcss — the `lightningcss` module, lazily loaded from
 * `lightningcss-wasm` (CDN).
 * =========================================================================
 *
 * CSS transform/minify used by Tailwind/Vite. The wasm is large + build-time,
 * so it's loaded lazily from a pinned CDN and initialised once. As with rollup,
 * the CDN load is browser-only; tests assert the adapter shape + pinned version.
 */

import { cdnImport, CDN_LIGHTNINGCSS_WASM, PINNED_LIGHTNINGCSS_WASM } from "../constants/cdn-urls";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let mod: any = null;
let inited = false;
async function load(): Promise<unknown> {
  if (!mod) {
    mod = await cdnImport(CDN_LIGHTNINGCSS_WASM);
    if (typeof mod.default === "function" && !inited) {
      await mod.default(); // lightningcss-wasm default export = the init() fn
      inited = true;
    }
  }
  return mod;
}

interface TransformInput {
  filename: string;
  code: Uint8Array;
  minify?: boolean;
}

/** Transform/minify CSS (loads lightningcss-wasm on first use). */
export async function transform(input: TransformInput): Promise<{ code: Uint8Array }> {
  const m = (await load()) as { transform: (i: TransformInput) => { code: Uint8Array } };
  return m.transform(input);
}

export const version = PINNED_LIGHTNINGCSS_WASM;

export default { transform, version };
