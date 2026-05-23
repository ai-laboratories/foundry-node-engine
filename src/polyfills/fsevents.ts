/**
 * fsevents — the macOS native watcher, emulated over the VFS feed.
 * ================================================================
 *
 * `fsevents` is an optional native dependency chokidar uses on macOS; many
 * packages `require('fsevents')` guarded by try/catch. Rather than make it
 * unavailable (which forces slower polling), we provide the same API backed by
 * `MemoryVolume.onGlobalChange`. Volume-specific → a factory.
 *
 * `watch(path, handler)` returns a stop function; `handler(path, flags, id)`.
 */

import type { MemoryVolume } from "../memory-volume";

// fsevents flag bits the handler receives (subset that matters).
const FLAGS = {
  ItemCreated: 0x100,
  ItemRemoved: 0x200,
  ItemModified: 0x1000,
  ItemIsFile: 0x10000,
  ItemIsDir: 0x20000,
};

export function createFsevents(vol: MemoryVolume) {
  let nextId = 1;
  const watch = (path: string, handler: (path: string, flags: number, id: number) => void): (() => Promise<void>) => {
    const root = vol.normalize(path);
    const stop = vol.onGlobalChange((changed, event) => {
      if (changed !== root && !changed.startsWith(root === "/" ? "/" : root + "/")) return;
      const isDir = event !== "unlink" && vol.existsSync(changed) && vol.statSync(changed).isDirectory();
      let flags = isDir ? FLAGS.ItemIsDir : FLAGS.ItemIsFile;
      if (event === "add") flags |= FLAGS.ItemCreated;
      else if (event === "unlink") flags |= FLAGS.ItemRemoved;
      else flags |= FLAGS.ItemModified;
      handler(changed, flags, nextId++);
    });
    return () => (stop(), Promise.resolve());
  };

  return {
    watch,
    constants: FLAGS,
    getInfo: (path: string, flags: number, id: number) => ({ path, flags, id, event: "modified" }),
  };
}

export type FoundryFsevents = ReturnType<typeof createFsevents>;
