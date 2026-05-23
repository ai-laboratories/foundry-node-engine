/**
 * wasm-cache — cache compiled WebAssembly.Module by content hash.
 * ===============================================================
 *
 * Browsers refuse synchronous `new WebAssembly.Module(bytes)` for buffers
 * larger than ~8 KB on the main thread, and recompiling the same module is
 * wasteful. This caches compiled Modules keyed by a fast content hash, and
 * offers an async `compile` (which the engine can call off the main thread)
 * that populates the cache so a later sync lookup hits.
 */

// FNV-1a 32-bit over the bytes (fast, good enough to key identical buffers).
function hashBytes(bytes: Uint8Array): string {
  let h = 0x811c9dc5;
  // Sample large buffers (every Nth byte + length) to keep hashing O(1)-ish.
  const step = bytes.length > 65536 ? Math.floor(bytes.length / 4096) : 1;
  for (let i = 0; i < bytes.length; i += step) {
    h ^= bytes[i];
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16) + ":" + bytes.length;
}

export class WasmCache {
  private cache = new Map<string, WebAssembly.Module>();

  /** Return a cached Module for these bytes, or undefined. */
  get(bytes: Uint8Array): WebAssembly.Module | undefined {
    return this.cache.get(hashBytes(bytes));
  }

  /** Store a compiled Module under its bytes' hash. */
  set(bytes: Uint8Array, mod: WebAssembly.Module): void {
    this.cache.set(hashBytes(bytes), mod);
  }

  /** Async-compile (off the main thread's sync restriction) + cache. Returns
   *  the cached Module if already present. */
  async compile(bytes: Uint8Array): Promise<WebAssembly.Module> {
    const key = hashBytes(bytes);
    const hit = this.cache.get(key);
    if (hit) return hit;
    const mod = await WebAssembly.compile(bytes as BufferSource);
    this.cache.set(key, mod);
    return mod;
  }

  get size(): number {
    return this.cache.size;
  }
  clear(): void {
    this.cache.clear();
  }
}

/** Process-wide cache (the engine's WASM-compile patch consults this). */
export const globalWasmCache = new WasmCache();
