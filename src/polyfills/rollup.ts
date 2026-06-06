/**
 * rollup — the `rollup` module, lazily loaded from `@rollup/browser` (CDN).
 * =========================================================================
 *
 * Rollup is build-only (the production bundle is built on-device, VS6), so it's
 * loaded lazily from a pinned CDN the first time a build script calls it —
 * keeping it out of the runtime bundle. In Node tests there's no network, so
 * the CDN load is browser-only; the adapter's shape + pinned version are what
 * the tests assert.
 *
 * `@rollup/browser` has NO filesystem — `bundle.write()` throws "Cannot access
 * the file system (via fs.mkdir)". But the engine HAS a VFS, so `createRollup`
 * (PER-ENGINE, like `createEsbuild`) wraps the bundle so `write()` runs the
 * in-memory `generate()` and persists the chunks/assets to the volume itself —
 * the standard rollup-in-browser pattern, and what Vite/Nitro's build needs.
 */

import * as posixPath from "./path";
import type { MemoryVolume } from "../memory-volume";
import type { KeepAlive } from "./esbuild";
import { cdnImport, CDN_ROLLUP_BROWSER, PINNED_ROLLUP_BROWSER } from "../constants/cdn-urls";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let loaded: any = null;
async function load(): Promise<{ rollup: (options: unknown) => Promise<unknown> }> {
  if (!loaded) loaded = await cdnImport(CDN_ROLLUP_BROWSER);
  return loaded;
}

/** `rollup(options)` → a bundle (loads @rollup/browser on first use). The static
 *  export (used where no VFS is wired) — `bundle.write()` will throw fs errors,
 *  same as raw @rollup/browser. Prefer the per-engine `createRollup`. */
export async function rollup(options: unknown): Promise<unknown> {
  return (await load()).rollup(options);
}

export const VERSION = PINNED_ROLLUP_BROWSER;

export default { rollup, VERSION };

// ---- Per-engine, VFS-aware adapter --------------------------------------

/* eslint-disable @typescript-eslint/no-explicit-any */
interface RollupOutputItem {
  type: "chunk" | "asset";
  fileName: string;
  code?: string;
  source?: string | Uint8Array;
  map?: { toString(): string } | null;
}

/** Persist a rollup `generate()` result to the VFS — mirrors esbuild's
 *  persistOutputs (the browser bundler emits nothing to disk on its own). */
function persistOutputs(vol: MemoryVolume, getCwd: () => string, outputOptions: any, result: { output: RollupOutputItem[] }): void {
  const baseDir = outputOptions?.dir
    ? posixPath.resolve(getCwd(), outputOptions.dir)
    : outputOptions?.file
      ? posixPath.dirname(posixPath.resolve(getCwd(), outputOptions.file))
      : getCwd();
  for (const item of result.output ?? []) {
    const abs = posixPath.resolve(baseDir, item.fileName);
    try {
      vol.mkdirSync(posixPath.dirname(abs), { recursive: true });
    } catch {
      /* dir exists */
    }
    vol.writeFileSync(abs, item.type === "asset" ? (item.source as string | Uint8Array) : (item.code as string));
    // A separate sourcemap file (outputOptions.sourcemap === true, not 'inline').
    if (item.type === "chunk" && item.map) vol.writeFileSync(abs + ".map", item.map.toString());
  }
}

type VfsResolve = (specifier: string, fromDir: string) => string | null;

/** A Rollup plugin that resolves + loads from the engine's VFS. `@rollup/browser`
 *  has no host fs, so without this every `resolveId`/`load` Nitro/Vite doesn't
 *  handle itself falls through to the browser build's fs stub → "Cannot access the
 *  file system (via fs.readFile)" (and a corrupted `path,[object Object]`). */
function vfsPlugin(vol: MemoryVolume, getCwd: () => string, resolveModule: VfsResolve): any {
  return {
    name: "foundry-vfs",
    resolveId(source: string, importer: string | undefined) {
      if (!source || source[0] === "\0" || /^(data:|https?:|node:)/.test(source)) return null;
      const fromDir = importer && importer[0] !== "\0" ? posixPath.dirname(importer) : getCwd();
      let resolved: string | null = null;
      try {
        resolved = resolveModule(source, fromDir);
      } catch {
        resolved = null;
      }
      if (!resolved) return null; // let Rollup / other plugins try
      if (resolved.startsWith("core:")) return { id: source, external: true }; // Node builtin
      return resolved;
    },
    load(id: string) {
      if (!id || id[0] === "\0") return null;
      const clean = id.split("?")[0]; // strip a `?query` suffix (Vite-style ids)
      return vol.existsSync(clean) ? (vol.readFileSync(clean, "utf8") as string) : null;
    },
  };
}

/** A rollup adapter bound to a volume: input is resolved/read from the VFS and
 *  `bundle.write()` persists to it — the wasm/browser build can't touch fs. */
export function createRollup(vol: MemoryVolume, getCwd: () => string, resolveModule: VfsResolve, keepAlive?: KeepAlive) {
  const ref = keepAlive?.ref ?? (() => {});
  const unref = keepAlive?.unref ?? (() => {});
  const keptAlive = async <T>(fn: () => Promise<T>): Promise<T> => {
    ref();
    try {
      return await fn();
    } finally {
      unref();
    }
  };
  return {
    VERSION: PINNED_ROLLUP_BROWSER,
    async rollup(inputOptions: any): Promise<unknown> {
      // Append the VFS plugin so Nitro/Vite's own plugins run first; ours is the
      // fallback that gives the browser build the fs I/O it otherwise lacks.
      const opts = { ...(inputOptions ?? {}), plugins: [...((inputOptions?.plugins as unknown[]) ?? []), vfsPlugin(vol, getCwd, resolveModule)] };
      const bundle = (await keptAlive(async () => (await load()).rollup(opts))) as any;
      // Delegate everything to the real bundle, but route write() through the VFS.
      return {
        cache: bundle.cache,
        watchFiles: bundle.watchFiles,
        closed: bundle.closed,
        close: () => bundle.close?.(),
        generate: (outputOptions: unknown) => keptAlive(() => bundle.generate(outputOptions)),
        write: async (outputOptions: any) => {
          const result = await keptAlive(() => bundle.generate(outputOptions));
          persistOutputs(vol, getCwd, outputOptions, result as { output: RollupOutputItem[] });
          return result;
        },
      };
    },
  };
}
