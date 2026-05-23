/**
 * chokidar — file-watching for FoundryNodeEngine, over the VFS change feed.
 * ==================================================================
 *
 * Tons of dev tooling (Vite, Tailwind, Next) watch files via chokidar. It's
 * volume-specific, so this is a factory: `createChokidar(vol)` returns a module
 * whose `watch()` subscribes to `MemoryVolume.onGlobalChange` and re-emits the
 * chokidar event surface (`add`/`change`/`unlink`/`addDir`/`unlinkDir`/`all`/
 * `ready`). Watched paths match by exact path or directory-prefix.
 */

import type { MemoryVolume } from "../memory-volume";
import { EventEmitter } from "./events";
import * as posixPath from "./path";

export function createChokidar(vol: MemoryVolume) {
  class FSWatcher extends EventEmitter {
    watched: string[];
    stop: () => void;
    closed = false;

    constructor(paths: string | string[]) {
      super();
      this.watched = (Array.isArray(paths) ? paths : [paths]).map((p) => vol.normalize(p));
      // Subscribe to every VFS mutation and forward the ones under a watched
      // path, translated to chokidar's event names.
      this.stop = vol.onGlobalChange((path, event) => {
        if (this.closed || !this.matches(path)) return;
        const isDir = event !== "unlink" && vol.existsSync(path) && vol.statSync(path).isDirectory();
        const name = event === "add" ? (isDir ? "addDir" : "add") : event === "unlink" ? "unlink" : "change";
        this.emit(name, path);
        this.emit("all", name, path);
      });
      // chokidar emits 'ready' once the initial scan completes — async tick.
      queueMicrotask(() => !this.closed && this.emit("ready"));
    }

    // A change matches if it equals a watched path or sits under a watched dir.
    matches(path: string): boolean {
      return this.watched.some((w) => path === w || path.startsWith(w === "/" ? "/" : w + "/"));
    }

    add(paths: string | string[]): this {
      for (const p of Array.isArray(paths) ? paths : [paths]) this.watched.push(vol.normalize(p));
      return this;
    }
    unwatch(paths: string | string[]): this {
      const remove = (Array.isArray(paths) ? paths : [paths]).map((p) => vol.normalize(p));
      this.watched = this.watched.filter((w) => !remove.includes(w));
      return this;
    }
    getWatched(): Record<string, string[]> {
      const out: Record<string, string[]> = {};
      for (const w of this.watched) {
        if (vol.existsSync(w) && vol.statSync(w).isDirectory()) out[w] = vol.readdirSync(w);
      }
      return out;
    }
    close(): Promise<void> {
      this.closed = true;
      this.stop();
      return Promise.resolve();
    }
  }

  return {
    watch: (paths: string | string[]): FSWatcher => new FSWatcher(paths),
    FSWatcher,
  };
}

export type FoundryChokidar = ReturnType<typeof createChokidar>;
