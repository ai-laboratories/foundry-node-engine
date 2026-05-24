/**
 * esbuild — the `esbuild` module for code that bundles in-runtime (Vite, etc.).
 * =============================================================================
 *
 * A thin adapter over the SAME bundled esbuild-wasm the engine's transformer
 * uses (one instance, one `initialize`). `transform`/`build` are async;
 * `transformSync` routes through the engine's worker-backed synchronous
 * transform (the SAB sync-channel) so a synchronous esbuild caller still works.
 *
 * PER-ENGINE (P14c): `createEsbuild(vol, getCwd)` returns an adapter whose
 * `build()` feeds esbuild from the engine's **VFS** — esbuild has no real
 * filesystem in the browser (and even in Node the app's files live in the
 * MemoryVolume, not on disk), so a resolver/loader plugin serves every
 * relative/absolute path from `vol`. This is what lets Vite's config bundling
 * (`esbuild.build({ entryPoints: ['/app/vite.config.js'] })`) actually read the
 * config + its relative imports. Bare specifiers are left to the caller's own
 * plugins (Vite externalises node_modules, requiring them at runtime). The
 * plain `default` export keeps the VFS-less `build` for non-engine callers.
 */

import { getEsbuild, transformSync as workerTransformSync, loaderForFile, type Loader } from "../transformer";
import type { MemoryVolume } from "../memory-volume";
import * as posixPath from "./path";

interface EsbuildTransformOptions {
  loader?: Loader;
  format?: "cjs" | "esm" | "iife";
  sourcefile?: string;
  jsx?: "transform" | "automatic" | "preserve";
  target?: string;
}

// esbuild loader for a VFS file by extension.
function loaderForExt(file: string): string {
  if (file.endsWith(".json")) return "json";
  if (file.endsWith(".css")) return "css";
  if (file.endsWith(".tsx")) return "tsx";
  if (file.endsWith(".ts")) return "ts";
  if (file.endsWith(".jsx")) return "jsx";
  return "js";
}

/** Resolve a specifier against the VFS (the engine's full Node resolver), or
 *  null. May return a `core:<name>` marker for a Node builtin. */
export type VfsResolve = (specifier: string, fromDir: string) => string | null;

// Read a VFS file as a string for code/JSON/CSS, bytes otherwise (esbuild loaders).
function readVfs(vol: MemoryVolume, p: string): string | Uint8Array {
  if (/\.(jsx?|tsx?|mjs|cjs|json|css)$/i.test(p)) return vol.readFileSync(p, "utf8") as string;
  return new Uint8Array(vol.readFileSync(p) as Uint8Array);
}

// An esbuild plugin that resolves + loads EVERYTHING from the engine's VFS.
// esbuild has no host filesystem in the browser (and even in Node the app lives
// in the MemoryVolume), so every resolve + load must come through here — incl.
// node_modules deps when Vite's optimizer pre-bundles them. `resolveModule` is
// the engine's own resolver (relative + bare node_modules + exports/imports);
// a `core:` result is a Node builtin → marked external.
function vfsPlugin(vol: MemoryVolume, getCwd: () => string, resolveModule: VfsResolve): unknown {
  const NS = "fp-vfs";
  return {
    name: "foundry-vfs",
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    setup(build: any) {
      build.onResolve({ filter: /.*/ }, (args: { path: string; importer?: string; resolveDir?: string; namespace?: string }) => {
        if (args.namespace && args.namespace !== "file" && args.namespace !== NS) return undefined; // virtual — not ours
        if (/^(data:|https?:|node:)/.test(args.path)) return undefined;
        const fromDir = args.resolveDir || (args.importer ? posixPath.dirname(args.importer) : getCwd());
        let resolved: string | null = null;
        try {
          resolved = resolveModule(args.path, fromDir);
        } catch {
          resolved = null;
        }
        if (!resolved) return undefined; // let esbuild / other plugins try
        if (resolved.startsWith("core:")) return { path: args.path, external: true }; // Node builtin
        return { path: resolved, namespace: NS };
      });
      const load = (args: { path: string }) =>
        vol.existsSync(args.path)
          ? { contents: readVfs(vol, args.path), loader: loaderForExt(args.path), resolveDir: posixPath.dirname(args.path) }
          : undefined;
      build.onLoad({ filter: /.*/, namespace: NS }, load);
      // Fallback: a path another plugin (e.g. Vite's optimizer) resolved into the
      // default `file` namespace is still read from the VFS.
      build.onLoad({ filter: /.*/, namespace: "file" }, load);
    },
  };
}

// Shared transform helpers (no fs needed — pure string in/out).
async function transform(input: string, options: EsbuildTransformOptions = {}): Promise<{ code: string; map: string; warnings: unknown[] }> {
  const esbuild = await getEsbuild();
  return esbuild.transform(input, options);
}
function transformSync(input: string, options: EsbuildTransformOptions = {}): { code: string; map: string; warnings: unknown[] } {
  const loader = options.loader ?? (options.sourcefile ? loaderForFile(options.sourcefile) : "ts");
  const { code } = workerTransformSync(input, { loader, format: (options.format as "cjs" | "esm") ?? "esm", sourcefile: options.sourcefile, jsx: options.jsx === "automatic" ? "automatic" : "transform" });
  return { code, map: "", warnings: [] };
}
async function formatMessages(messages: unknown[], options: Record<string, unknown>): Promise<string[]> {
  const esbuild = await getEsbuild();
  return esbuild.formatMessages(messages, options);
}

/** Per-engine esbuild bound to a VFS — `build()`/`context()` resolve + read
 *  files from `vol` via the engine's resolver, so esbuild bundles entirely from
 *  the volume (it has no host fs in the browser). */
export function createEsbuild(vol: MemoryVolume, getCwd: () => string, resolveModule: VfsResolve) {
  return {
    initialize: async (): Promise<void> => void (await getEsbuild()),
    transform,
    transformSync,
    formatMessages,
    version: "0.28.0",
    async build(options: Record<string, unknown> = {}): Promise<unknown> {
      const esbuild = await getEsbuild();
      const plugins = [...((options.plugins as unknown[]) ?? []), vfsPlugin(vol, getCwd, resolveModule)];
      return esbuild.build({ ...options, plugins });
    },
    // Incremental build context (Vite's dep-optimizer + scanner use
    // `esbuild.context(...).rebuild()`). Same VFS plugin so it reads the volume.
    async context(options: Record<string, unknown> = {}): Promise<unknown> {
      const esbuild = await getEsbuild();
      const plugins = [...((options.plugins as unknown[]) ?? []), vfsPlugin(vol, getCwd, resolveModule)];
      return esbuild.context({ ...options, plugins });
    },
  };
}

// VFS-less default (the transformer path + direct importers/tests). `build`
// delegates straight to esbuild (host fs), with no VFS plugin.
async function buildPlain(options: Record<string, unknown>): Promise<unknown> {
  const esbuild = await getEsbuild();
  return esbuild.build(options);
}
export const version = "0.28.0";
export { transform, transformSync, formatMessages };
export async function initialize(): Promise<void> {
  await getEsbuild();
}
export async function build(options: Record<string, unknown>): Promise<unknown> {
  return buildPlain(options);
}
export default { initialize, transform, transformSync, build, formatMessages, version };
