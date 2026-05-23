/**
 * napi-wasm host tests (P8e). Uses hand-assembled WASM fixtures (no napi-rs
 * package in the repo) to exercise the host's real mechanism:
 *   - instantiate a module with the host's shared memory + WASI imports + run _start;
 *   - a threaded module whose `_start` calls `wasi_thread_spawn` → the host
 *     spawns a worker (sharing the memory) that runs + exits.
 */
import { describe, it, expect, afterAll } from "vitest";
import { MemoryVolume } from "@/memory-volume";
import { createNapiHost } from "@/polyfills/napi-wasm";
import { waitFor } from "@/testing/wait-for";

// (module (memory (export "memory") 1) (func (export "_start")))
const SIMPLE_WASM = new Uint8Array([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
  0x01, 0x04, 0x01, 0x60, 0x00, 0x00,
  0x03, 0x02, 0x01, 0x00,
  0x05, 0x03, 0x01, 0x00, 0x01,
  0x07, 0x13, 0x02, 0x06, 0x6d, 0x65, 0x6d, 0x6f, 0x72, 0x79, 0x02, 0x00, 0x06, 0x5f, 0x73, 0x74, 0x61, 0x72, 0x74, 0x00, 0x00,
  0x0a, 0x04, 0x01, 0x02, 0x00, 0x0b,
]);

// (module
//   (import "env" "memory" (memory 1 1 shared))
//   (import "env" "wasi_thread_spawn" (func $spawn (param i32) (result i32)))
//   (func (export "_start") (call $spawn (i32.const 0)) drop))
const SPAWN_WASM = new Uint8Array([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
  // types: (i32)->(i32) ; ()->()  [section payload = 9 bytes]
  0x01, 0x09, 0x02, 0x60, 0x01, 0x7f, 0x01, 0x7f, 0x60, 0x00, 0x00,
  // imports: env.memory (shared 1,1) ; env.wasi_thread_spawn (func type0)  [payload = 40 bytes]
  0x02, 0x28, 0x02,
  0x03, 0x65, 0x6e, 0x76, 0x06, 0x6d, 0x65, 0x6d, 0x6f, 0x72, 0x79, 0x02, 0x03, 0x01, 0x01,
  0x03, 0x65, 0x6e, 0x76, 0x11, 0x77, 0x61, 0x73, 0x69, 0x5f, 0x74, 0x68, 0x72, 0x65, 0x61, 0x64, 0x5f, 0x73, 0x70, 0x61, 0x77, 0x6e, 0x00, 0x00,
  // function: _start = type1
  0x03, 0x02, 0x01, 0x01,
  // export: "_start" -> func 1
  0x07, 0x0a, 0x01, 0x06, 0x5f, 0x73, 0x74, 0x61, 0x72, 0x74, 0x00, 0x01,
  // code: _start { i32.const 0; call 0; drop }
  0x0a, 0x09, 0x01, 0x07, 0x00, 0x41, 0x00, 0x10, 0x00, 0x1a, 0x0b,
]);

function host() {
  const vol = new MemoryVolume();
  const out: string[] = [];
  return { ...createNapiHost(vol, (s) => out.push(s), () => {}), out, vol };
}

describe("napi-wasm host", () => {
  it("instantiates a module with shared memory + WASI imports and runs _start", async () => {
    const h = host();
    const napi = await h.instantiateNapiModule(SIMPLE_WASM);
    expect(napi.instance).toBeInstanceOf(WebAssembly.Instance);
    expect(napi.memory).toBeInstanceOf(WebAssembly.Memory);
    expect(napi.start()).toBe(0); // _start ran cleanly
  });

  it("provides a shared WebAssembly.Memory to threaded modules", async () => {
    const h = host();
    const napi = await h.instantiateNapiModule(SPAWN_WASM, { initialPages: 1, maximumPages: 1 });
    // The shared memory backs the env.memory import.
    expect(napi.memory.buffer).toBeInstanceOf(SharedArrayBuffer);
  });

  it("wasi_thread_spawn spawns a worker thread that runs + exits", async () => {
    const h = host();
    const napi = await h.instantiateNapiModule(SPAWN_WASM, { initialPages: 1, maximumPages: 1 });
    napi.start(); // _start → wasi_thread_spawn(0) → host spawns a worker
    expect(h._threadCount()).toBe(1); // worker live immediately after spawn (sync)
    // Deterministically wait for the worker's real round-trip (boot → run → post
    // thread-exit → main-thread delete) instead of a fixed sleep that races a
    // CPU-saturated suite — resolves the instant the count drains to 0.
    await waitFor(() => h._threadCount() === 0, { message: "spawned thread never posted thread-exit" });
    expect(h._threadCount()).toBe(0); // worker ran + posted thread-exit
    h.disposeThreads();
  });
});
