/**
 * readdirp — recursive directory scanner, over the VFS.
 * =====================================================
 *
 * Used by globbing / build tooling. `readdirp(root, opts)` returns a Readable
 * stream of entries; `readdirp.promise(root, opts)` returns them as an array.
 * Each entry has `{ path, fullPath, basename, dirent }`. Volume-specific →
 * factory. `type` filters files/directories; `depth` caps recursion.
 */

import type { MemoryVolume } from "../memory-volume";
import { Readable } from "./stream";
import * as posixPath from "./path";

interface ReaddirpOptions {
  type?: "files" | "directories" | "files_directories" | "all";
  depth?: number;
}
interface ReaddirpEntry {
  path: string;
  fullPath: string;
  basename: string;
  dirent: { name: string; isFile(): boolean; isDirectory(): boolean };
}

export function createReaddirp(vol: MemoryVolume) {
  // Walk `root` recursively, yielding entries that match the type filter.
  function* walk(root: string, opts: ReaddirpOptions): Generator<ReaddirpEntry> {
    const type = opts.type ?? "files";
    const maxDepth = opts.depth ?? Infinity;
    const rootNorm = vol.normalize(root);
    const recurse = function* (dir: string, depth: number): Generator<ReaddirpEntry> {
      if (depth > maxDepth) return;
      for (const name of vol.readdirSync(dir)) {
        const fullPath = posixPath.join(dir, name);
        const st = vol.lstatSync(fullPath);
        const isDir = st.isDirectory();
        const entry: ReaddirpEntry = {
          path: fullPath.slice(rootNorm === "/" ? 1 : rootNorm.length + 1),
          fullPath,
          basename: name,
          dirent: { name, isFile: () => st.isFile(), isDirectory: () => isDir },
        };
        const wantFiles = type === "files" || type === "files_directories" || type === "all";
        const wantDirs = type === "directories" || type === "files_directories" || type === "all";
        if (isDir ? wantDirs : wantFiles) yield entry;
        if (isDir) yield* recurse(fullPath, depth + 1);
      }
    };
    yield* recurse(rootNorm, 1);
  }

  const readdirp = (root: string, opts: ReaddirpOptions = {}): Readable => {
    const stream = new Readable({ objectMode: true });
    queueMicrotask(() => {
      try {
        for (const entry of walk(root, opts)) stream.push(entry);
        stream.push(null);
      } catch (err) {
        stream.destroy(err as Error);
      }
    });
    return stream;
  };
  // readdirp.promise(root, opts) — collect all entries into an array.
  readdirp.promise = async (root: string, opts: ReaddirpOptions = {}): Promise<ReaddirpEntry[]> => [...walk(root, opts)];

  return readdirp;
}

export type FoundryReaddirp = ReturnType<typeof createReaddirp>;
