/**
 * os-worker — the entry that runs a FoundryOS machine inside a Worker.
 * ====================================================================
 *
 * The OS analog of `engine-worker.ts`. Each `FoundryOsEngine.boot()` boots this
 * module in a Web Worker (browser) / worker_thread (Node tests). It:
 *   1. receives the SAB block-channel handle (`__fpInit`) and builds a `BlockClient`
 *      so the machine reads/writes the MAIN thread's disk synchronously;
 *   2. on `start`, instantiates the configured backend (the M0 "stub" oracle; the
 *      RV64 CPU plugs into `makeMachine` at M1) over a `MachineHost` that bridges
 *      block I/O to the channel and console/ready/halt/fault to `postMessage`;
 *   3. pumps console input (`stdin`) into the machine and reports `exit`.
 *
 * Environment-neutral (Node `parentPort` / browser `self`), exactly like
 * `engine-worker.ts`. In production tsup builds this into a worker chunk; in tests
 * it's esbuild-bundled and run as an inline worker.
 */

import { BlockClient } from "./block-channel";
import { createStubMachine } from "./machines/stub-machine";
import { createRv64Machine } from "./machines/rv64/machine";
import { createWasmMachine } from "./machines/rv64/wasm-cpu";
import type { Machine, MachineHost, MachineConfig, OsMainToWorker, OsWorkerToMain, OsWorkerInit } from "./os-engine";

// --- environment-neutral messaging (mirrors engine-worker.ts) ------------
const isNode = typeof (globalThis as { self?: unknown }).self === "undefined";
// eslint-disable-next-line @typescript-eslint/no-require-imports
const port = isNode ? (require("node:worker_threads") as typeof import("node:worker_threads")).parentPort : null;
const post = (m: OsWorkerToMain): void => (isNode ? port!.postMessage(m) : (globalThis as unknown as Worker).postMessage(m));
// Like `post`, but transfers the listed ArrayBuffers (VM snapshots are huge).
const postT = (m: OsWorkerToMain, transfer: ArrayBuffer[]): void =>
  isNode ? port!.postMessage(m, transfer) : (globalThis as unknown as Worker).postMessage(m, transfer);

let blockClient: BlockClient | null = null;
let machine: Machine | null = null;
let exited = false;

/** Select a backend by name. The RV64 core lands here at M1; nothing else changes. */
function makeMachine(host: MachineHost, config: MachineConfig): Machine {
  switch (config.backend) {
    case "stub":
      return createStubMachine(host, config);
    case "rv64":
      return createRv64Machine(host, config);
    case "rv64-wasm":
      return createWasmMachine(host, config); // the production WASM core (boots real Linux)
    default:
      throw new Error(`os-worker: unknown backend '${config.backend}'`);
  }
}

function exit(code: number): void {
  if (exited) return;
  exited = true;
  try {
    machine?.dispose?.();
  } catch {
    /* dispose best-effort */
  }
  post({ type: "exit", code });
}

function start(config: MachineConfig): void {
  if (!blockClient) {
    post({ type: "fault", kind: "core-panic", detail: "os-worker: start before block-channel init" });
    return;
  }
  const bc = blockClient;
  const host: MachineHost = {
    readSectors: (lba, count) => bc.readSectors(lba, count),
    writeSectors: (lba, data) => bc.writeSectors(lba, data),
    flushBlocks: () => bc.flush(),
    netTx: (frame) => postT({ type: "net-tx", frame }, [frame.buffer as ArrayBuffer]),
    writeConsole: (bytes) => post({ type: "console", data: bytes }),
    ready: () => post({ type: "os-ready" }),
    halt: (code) => exit(code),
    fault: (kind, detail) => post({ type: "fault", kind, detail }),
    config,
  };
  try {
    machine = makeMachine(host, config);
    machine.boot();
  } catch (e) {
    post({ type: "fault", kind: "core-panic", detail: String((e as Error)?.stack ?? e) });
    exit(1);
  }
}

function onMessage(raw: unknown): void {
  const m = raw as { __fpInit?: OsWorkerInit } & OsMainToWorker;
  if (m && m.__fpInit) {
    blockClient = new BlockClient(m.__fpInit.blockChannel);
    post({ type: "worker-ready" });
    return;
  }
  if (m.type === "start") start(m.config);
  else if (m.type === "stdin") {
    try {
      machine?.writeStdin(m.data);
    } catch (e) {
      post({ type: "fault", kind: "core-panic", detail: String((e as Error)?.stack ?? e) });
      exit(1);
    }
  } else if (m.type === "snapshot-request") {
    try {
      const snapshot = machine?.snapshotVm?.();
      if (snapshot) postT({ type: "snapshot-response", id: m.id, snapshot }, [snapshot.ram.buffer as ArrayBuffer, snapshot.cpu.buffer as ArrayBuffer]);
      else post({ type: "fault", kind: "core-panic", detail: "os-worker: backend has no snapshot support" });
    } catch (e) {
      post({ type: "fault", kind: "core-panic", detail: String((e as Error)?.stack ?? e) });
    }
  } else if (m.type === "restore") {
    try {
      machine?.restoreVm?.(m.snapshot);
      post({ type: "restore-done", id: m.id });
    } catch (e) {
      post({ type: "fault", kind: "core-panic", detail: String((e as Error)?.stack ?? e) });
    }
  } else if (m.type === "net-rx") {
    machine?.pushNetFrame?.(m.frame);
  }
}

if (isNode) port!.on("message", onMessage);
else (globalThis as unknown as Worker).addEventListener("message", (e) => onMessage((e as MessageEvent).data));
