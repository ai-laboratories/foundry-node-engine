/**
 * FoundryNodeEngine — browser-native Node.js runtime (clean-room, proprietary).
 * =====================================================================
 *
 * This is FlowFoundry's own original implementation of an in-browser
 * Node.js runtime. It is the engine under the vibecode studio
 * IDE and the preview runtime for the vibecode-studio `app` resource.
 *
 *
 * WHAT LIVES HERE (filled in bottom-up across phases P1–P14):
 *   - memory-volume      the in-memory virtual filesystem (P1)
 *   - script-engine      CJS/ESM module system on top of `acorn` (P2)
 *   - polyfills/*        the Node API surface as adapters (P3–P8)
 *   - threading/*        worker-based processes + SharedArrayBuffer (P5)
 *   - shell/*            shell + git/npm command set (P9–P10)
 *   - packages/*         in-browser npm installer (P11)
 *   - request-proxy      service-worker preview routing (P12)
 *   - sdk/*              the public `FoundryNodeEngine.boot()` API (P14)
 *
 * This barrel re-exports each subsystem's public surface as it lands. It
 * is intentionally minimal at P0 — the package compiles + is test-reachable
 * before any runtime code exists, so every later phase has a stable home.
 */

/**
 * Package version. Bumped when the public SDK surface changes. Independent
 * of the platform UI version — FoundryNodeEngine is a self-contained library.
 */
export const FOUNDRY_NODE_ENGINE_VERSION = "0.0.0" as const;

// --- Public surface (extended per phase) --------------------------------

// P1 — the in-memory virtual filesystem + its snapshot format (CR9).
export { MemoryVolume, FSWatcher, makeSystemError } from "./memory-volume";
export type {
  VolumeNode,
  FileStat,
  SystemError,
  WatchEventKind,
  WatchCallback,
  VolumeSnapshot,
  VolumeSnapshotEntry,
} from "./memory-volume";
export { bytesToBase64, base64ToBytes } from "./helpers/byte-encoding";
// P14a — Web-Streams helpers for the streaming HTTP body (a `fp.request()`
// caller that wants the buffered bytes uses `collectStream`).
export { streamFromBytes, emptyStream, collectStream } from "./helpers/web-stream";

// P2 — the module system: script engine, transforms, transformer, path, the
// core-module registry, and the SAB sync-channel.
export { ScriptEngine, executeCode, splitBareSpecifier } from "./script-engine";
export type { ModuleRecord, EngineOptions } from "./script-engine";
export { esmToCjs, isEsModule, hasTopLevelAwait, collectEsmCjsPatches } from "./syntax-transforms";
export { transform, transformSync, loaderForFile, needsTransform, configureBrowserTransform } from "./transformer";
export type { Loader, TransformOptions, TransformResult } from "./transformer";
export * as path from "./polyfills/path";

// P3 — core polyfills (also reachable inside the runtime via require()).
export { EventEmitter } from "./polyfills/events";
export { Buffer } from "./polyfills/buffer";
export { Readable, Writable, Duplex, Transform, PassThrough, pipeline, finished } from "./polyfills/stream";
export { StringDecoder } from "./polyfills/string_decoder";
export * as util from "./polyfills/util";
export * as os from "./polyfills/os";
export * as querystring from "./polyfills/querystring";
export { createProcess } from "./polyfills/process";
export type { FoundryProcess } from "./polyfills/process";

// P4 — the filesystem surface + watch shims, all bound to a MemoryVolume.
export { createFs } from "./polyfills/fs";
export type { FoundryFs } from "./polyfills/fs";
export { createChokidar } from "./polyfills/chokidar";
export { createFsevents } from "./polyfills/fsevents";
export { createReaddirp } from "./polyfills/readdirp";
export {
  registerCoreModule,
  getCoreModule,
  hasCoreModule,
  coreModuleNames,
} from "./polyfills/registry";
export { registerBuiltins } from "./polyfills/register-builtins";
export {
  createSyncChannel,
  SyncChannelController,
  serveSyncChannel,
  serveSyncChannelAsync,
  DEFAULT_SPIN,
} from "./threading/sync-channel";
export type { SyncChannelHandle } from "./threading/sync-channel";

// P5 — threading: process manager + handle + pool + VFS bridge + inline worker.
export { ProcessManager } from "./threading/process-manager";
export type { EngineWorkerFactory, SpawnOptions } from "./threading/process-manager";
export { ProcessHandle } from "./threading/process-handle";
export type { ProcessState } from "./threading/process-handle";
export { WorkerPool } from "./threading/worker-pool";
export { startVfsServer, VfsClient } from "./threading/vfs-bridge";
export { createInlineWorker, WORKER_BOOTSTRAP } from "./threading/inline-worker";
export type { InlineWorkerHandle } from "./threading/inline-worker";
export { createConsole } from "./polyfills/console";

// P6 — networking: the server registry + the per-engine net/http/https/ws.
export { ServerRegistry } from "./polyfills/net/server-registry";
export type { VirtualRequest, VirtualResponse } from "./polyfills/net/server-registry";
export { createHttp } from "./polyfills/http";
export { createHttps } from "./polyfills/https";
export { createNet } from "./polyfills/net";
export { createWs } from "./polyfills/ws";
export { dns, dgram, tls, http2 } from "./polyfills/net-stubs";

// P7 — system polyfills (crypto/zlib/perf_hooks/async_hooks/worker_threads/vm
// are stateless globals; child_process is per-engine, bound to ProcessManager).
export { default as crypto } from "./polyfills/crypto";
export { default as zlib } from "./polyfills/zlib";
export { default as perf_hooks } from "./polyfills/perf_hooks";
export { AsyncLocalStorage, AsyncResource } from "./polyfills/async_hooks";
export { default as vm } from "./polyfills/vm";
export { createChildProcess } from "./polyfills/child_process";
export type { ShellRunner, FoundryChildProcess } from "./polyfills/child_process";

// P8 — remaining builtins + native tier + bundler adapters.
export { createInterface } from "./polyfills/readline";
export { createModule } from "./polyfills/module";
export { createWasi, WasiExit } from "./polyfills/wasi";
export { createNapiHost } from "./polyfills/napi-wasm";
export type { NapiInstance, FoundryNapiHost } from "./polyfills/napi-wasm";
export { WasmCache, globalWasmCache } from "./helpers/wasm-cache";
export { default as esbuild } from "./polyfills/esbuild";
// P14c — Rollup's `parseAst` over acorn (native-free), so Vite's dev server
// parses modules without Rollup's missing wasm32 native binding.
export { parseAst as rollupParseAst, parseAstAsync as rollupParseAstAsync } from "./polyfills/rollup-parse-ast";
export { diagnostics_channel, v8 } from "./polyfills/system-stubs";

// P9 — the shell core (parser + interpreter + builtins + completions).
export { Shell } from "./shell/shell";
export type { ShellOptions } from "./shell/shell";
export { parse as parseShell, tokenize } from "./shell/shell-parser";
export { BUILTINS, BUILTIN_NAMES, ShellExit } from "./shell/shell-builtins";
export type { ShellResult, ShellContext, CommandHandler } from "./shell/shell-types";

// P10 — the command set (file-ops/text/search/node/npm/git) + the registrar.
export {
  registerShellCommands,
  FILE_OPS,
  TEXT,
  searchCommands,
  miscCommands,
  makeNode,
  NODE_VERSION,
  packageManagers,
  makePackageManager,
} from "./shell/commands";
export type { CommandDeps, PackageInstaller as PackageInstallerSeam, NodeRunner } from "./shell/commands";
export { parseArgs } from "./shell/commands/arg-parse";
export type { ParsedArgs } from "./shell/commands/arg-parse";
// git engine (clean-room) — object store, repo, packfile, remote, porcelain.
export { GitRepo } from "./shell/git/repo";
export { GitObjectStore, hashObject, bytesToHex, hexToBytes } from "./shell/git/objects";
export type { TreeEntry, CommitObject, GitObjectType } from "./shell/git/objects";
export { encodePack, decodePack, pktLine, parsePktLines } from "./shell/git/packfile";
export { discoverRefs, fetchPack, sendPack } from "./shell/git/remote";
export type { RemoteRef, RemoteAuth, PushUpdate, PushResult } from "./shell/git/remote";
export { makeGit } from "./shell/git/git-command";
export { unifiedDiff } from "./shell/git/diff";

// P11 — Packages: the in-browser npm installer (registry + semver + archive +
// bundler) that fills the shell's installer seam.
export { PackageInstaller } from "./packages/installer";
export { RegistryClient } from "./packages/registry-client";
export type { Packument, VersionManifest, RegistryOptions } from "./packages/registry-client";
export { parse as parseSemver, compare as compareSemver, satisfies, maxSatisfying, parseRange, validRange } from "./packages/semver";
export type { SemVer } from "./packages/semver";
export { gunzip, untar, extractTarball, packTar, packTarball } from "./packages/archive-extractor";
export type { TarEntry } from "./packages/archive-extractor";
export { bundle } from "./packages/browser-bundler";
export type { BundleOptions, BundleResult, BundleResolve, BundleResolution } from "./packages/browser-bundler";

// P12 — preview pipeline: the request proxy (runtime side) + the service-worker
// source/routing/bridge (browser side).
export {
  RequestProxy,
  proxyForRegistry,
  previewUrl,
  corsProxyUrl,
  parsePreview,
  parseCors,
  hostAllowed,
  injectPreviewScript,
  PREVIEW_CLIENT_SCRIPT,
  WEBSOCKET_SHIM,
  FP_PREFIX,
  PREVIEW_PREFIX,
  CORS_PREFIX,
} from "./request-proxy";
export type { ProxyRequest, ProxyResponse, RequestProxyOptions } from "./request-proxy";
export { buildServiceWorker, resolveFetchTarget, parsePortFromNavigation, resolveWsPort, createProxyBridge } from "./service-worker";
export type { ProxyBridgeMessage } from "./service-worker";
// P14b — the WebSocket bridge (page-side): tunnels a previewed iframe's
// window.WebSocket through the SW to the in-engine `ws` server.
export { createWsBridge } from "./ws-bridge";
export type { WsBridgeMessage } from "./ws-bridge";

// P13 — host integrations: isolation/SW header policy, the framework-agnostic
// fetch-server, and the Vite plugin. (The Next `/__sw__.js` route lives at
// src/app/__sw__.js/route.ts and delegates to these.)
export {
  SW_PATH,
  ISOLATION_HEADERS,
  SERVICE_WORKER_HEADERS,
  CORP_CROSS_ORIGIN,
  isolationHeaders,
  isolationHeadersConfig,
  sharedArrayBufferAvailable,
  crossOriginIsolationActive,
  canUseSyncChannel,
  studioHeaderRules,
  vibecodeSegmentHeaders,
  VIBECODE_CSP,
  VIBECODE_PATH,
  serveFoundryNodeEngine,
  foundryNodeEngineVite,
} from "./integrations";
export type { VitePluginLike } from "./integrations";

// P14 — the public SDK: FoundryNodeEngine.boot() + terminal + snapshot persistence.
export { FoundryNodeEngine } from "./sdk/foundry-node-engine";
export type { FoundryNodeEngineBootOptions, FoundryNodeEngineEvent } from "./sdk/foundry-node-engine";
export { TerminalSession } from "./sdk/terminal";
export type { TerminalOptions } from "./sdk/terminal";
export {
  MemorySnapshotStore,
  IndexedDbSnapshotStore,
  LruCache,
  cachedSnapshotStore,
  defaultSnapshotStore,
} from "./sdk/persistence";
export type { SnapshotStore } from "./sdk/persistence";

// --- FoundryOS — the OS-in-a-worker engine (clean-room; see docs/os-engine-plan.md)
// M0: the backend-agnostic glue (host + SAB block-channel + COW disk + console +
// overlay persistence), proven against a throwaway "stub" backend. The clean-room
// RV64 Linux VM plugs into the same seam at M1.
export { FoundryOsEngine } from "./sdk/foundry-os-engine";
export { OsVmHost } from "./os/os-vm-host";
export { BlockDevice, deviceFromSpec } from "./os/block-device";
export { BlockClient, startBlockServer } from "./os/block-channel";
export type { BlockBackend } from "./os/block-channel";
export { ConsoleSink } from "./os/console-bridge";
export { OS_SECTOR_SIZE } from "./os/os-engine";
// The clean-room RV64 WASM core (boots stock riscv64 Linux to a shell) + its
// loader and the worker-backend adapter.
export { WasmRv64, bootLinuxWasm, createWasmMachine } from "./os/machines/rv64/wasm-cpu";
export type { WasmBootOptions, WasmLinuxMachine, VmSnapshot } from "./os/machines/rv64/wasm-cpu";
export { bootLinux } from "./os/machines/rv64/boot"; // TS reference boot
export { buildDtb } from "./os/machines/rv64/dtb";
export { Slirp } from "./os/machines/rv64/net-slirp"; // user-space NAT (HTTP-over-fetch)
export type { SlirpOptions } from "./os/machines/rv64/net-slirp";
export { P9Server } from "./os/machines/rv64/p9-server"; // 9P2000.L server (MemoryVolume mount)
export { VirtualRouter } from "./os/machines/rv64/net-router"; // NAT router/gateway for a multi-VM LAN
export type { VirtualRouterOptions } from "./os/machines/rv64/net-router";
// The dual model: multiplex one xterm between the FNE Node runtime and FoundryOS.
export { DualTerminal, registerOsCommand } from "./sdk/dual-terminal";
export type { DualTerminalOptions, ShellLike, OsLike } from "./sdk/dual-terminal";
export type {
  OsBootOptions,
  OsHandle,
  OsFault,
  OsFaultKind,
  OsBlockDeviceSpec,
  OsMountSpec,
  TerminalLike,
  Machine,
  MachineHost,
  MachineConfig,
  MachineFactory,
} from "./os/os-engine";
export {
  MemoryOsSnapshotStore,
  IndexedDbOsSnapshotStore,
  defaultOsSnapshotStore,
  makeSnapshot,
  serializeOverlay,
  deserializeOverlay,
} from "./os/snapshot";
export type { OsSnapshot, OsSnapshotStore, OsDeviceOverlay } from "./os/snapshot";
