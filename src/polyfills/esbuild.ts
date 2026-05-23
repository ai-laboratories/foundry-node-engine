/**
 * esbuild — the `esbuild` module for code that bundles in-runtime (Vite, etc.).
 * =============================================================================
 *
 * A thin adapter over the SAME bundled esbuild-wasm the engine's transformer
 * uses (one instance, one `initialize`). `transform`/`build` are async;
 * `transformSync` routes through the engine's worker-backed synchronous
 * transform (the SAB sync-channel) so a synchronous esbuild caller still works.
 */

import { getEsbuild, transformSync as workerTransformSync, loaderForFile, type Loader } from "../transformer";

interface EsbuildTransformOptions {
  loader?: Loader;
  format?: "cjs" | "esm" | "iife";
  sourcefile?: string;
  jsx?: "transform" | "automatic" | "preserve";
  target?: string;
}

export async function initialize(): Promise<void> {
  await getEsbuild();
}

export async function transform(input: string, options: EsbuildTransformOptions = {}): Promise<{ code: string; map: string; warnings: unknown[] }> {
  const esbuild = await getEsbuild();
  return esbuild.transform(input, options);
}

/** Synchronous transform via the worker sync-channel (the engine's path). */
export function transformSync(input: string, options: EsbuildTransformOptions = {}): { code: string; map: string; warnings: unknown[] } {
  const loader = options.loader ?? (options.sourcefile ? loaderForFile(options.sourcefile) : "ts");
  const { code } = workerTransformSync(input, { loader, format: (options.format as "cjs" | "esm") ?? "esm", sourcefile: options.sourcefile, jsx: options.jsx === "automatic" ? "automatic" : "transform" });
  return { code, map: "", warnings: [] };
}

export async function build(options: Record<string, unknown>): Promise<unknown> {
  const esbuild = await getEsbuild();
  return esbuild.build(options);
}

export async function formatMessages(messages: unknown[], options: Record<string, unknown>): Promise<string[]> {
  const esbuild = await getEsbuild();
  return esbuild.formatMessages(messages, options);
}

export const version = "0.28.0";

export default { initialize, transform, transformSync, build, formatMessages, version };
