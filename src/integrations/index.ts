/**
 * integrations — host-framework wiring for FoundryNodeEngine.
 * ====================================================
 *
 * The pieces that connect the runtime to a host page: the cross-origin
 * isolation + service-worker header policy (one source of truth), a
 * framework-agnostic `Request`→`Response` handler, and a Vite plugin. The Next
 * `/__sw__.js` route lives at `src/app/__sw__.js/route.ts` and delegates here.
 */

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
} from "./headers";
export { serveFoundryNodeEngine } from "./fetch-server";
export { foundryNodeEngineVite } from "./vite-plugin";
export type { VitePluginLike } from "./vite-plugin";
