/**
 * integrations/headers — cross-origin isolation + service-worker headers.
 * =======================================================================
 *
 * FoundryNodeEngine's threading uses `SharedArrayBuffer`, which the browser only hands
 * out to a **cross-origin-isolated** document — one served with
 * `Cross-Origin-Embedder-Policy: require-corp` + `Cross-Origin-Opener-Policy:
 * same-origin`. Applying those globally would break the rest of the platform UI
 * (cross-origin images/scripts), so CR4 says scope them to the studio segment.
 * This module is the single source of those header values + small predicates
 * the SDK uses to know whether the sync-channel can run.
 *
 * The Next `/__sw__.js` route, the framework-agnostic fetch-server, and the Vite
 * plugin all read these constants — so the policy is defined in exactly one
 * place.
 */

/** The path the service worker is served from (broad scope via the header). */
export const SW_PATH = "/__sw__.js";

/** COEP/COOP — required for `crossOriginIsolated` (⇒ SharedArrayBuffer). */
export const ISOLATION_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  "Cross-Origin-Embedder-Policy": "require-corp",
  "Cross-Origin-Opener-Policy": "same-origin",
});

/** Headers for serving the SW script: JS type, broad scope, never cached. */
export const SERVICE_WORKER_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  "Content-Type": "text/javascript; charset=utf-8",
  "Service-Worker-Allowed": "/",
  "Cache-Control": "no-cache, no-store, must-revalidate",
});

/** CORP for subresources so they load inside a `require-corp` document. */
export const CORP_CROSS_ORIGIN: Readonly<Record<string, string>> = Object.freeze({
  "Cross-Origin-Resource-Policy": "cross-origin",
});

/** Isolation headers merged with any extras (caller wins on conflicts). */
export function isolationHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return { ...ISOLATION_HEADERS, ...extra };
}

/** True if `SharedArrayBuffer` exists in this environment. */
export function sharedArrayBufferAvailable(): boolean {
  return typeof SharedArrayBuffer !== "undefined";
}

/** True if the document is cross-origin isolated (browser). In Node there is no
 *  `crossOriginIsolated`, so this is `false` there — use `canUseSyncChannel`. */
export function crossOriginIsolationActive(): boolean {
  return (globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated === true;
}

/**
 * Can the SAB sync-channel run here? SAB must be available, and — when the
 * runtime is in a browser that reports isolation — it must be isolated. (Node,
 * which has no `crossOriginIsolated`, just needs SAB.) The SDK branches on this:
 * the no-SAB single-worker fallback (CR4) is deferred per the P5 written
 * agreement, so a `false` here is a hard, loud error until that lands.
 */
export function canUseSyncChannel(): boolean {
  if (!sharedArrayBufferAvailable()) return false;
  const coi = (globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated;
  return coi !== false; // undefined (Node) or true (isolated browser) ⇒ ok
}

/**
 * A Next.js `headers()` config entry that applies COEP/COOP to `source` (a path
 * pattern like `/studio/:path*`). P15 wires this for the `(studio)` segment so
 * isolation is scoped, not global (CR4).
 */
export function isolationHeadersConfig(source: string): { source: string; headers: Array<{ key: string; value: string }> } {
  return {
    source,
    headers: Object.entries(ISOLATION_HEADERS).map(([key, value]) => ({ key, value })),
  };
}

/** The URL segment the studio (FlowFoundry Studio / FoundryNodeEngine preview) runs at. */
export const VIBECODE_PATH = "/vibecode";

/**
 * The studio segment's CSP — deliberately more permissive than the platform's
 * global CSP, because the in-browser runtime needs: blob: Web Workers (the
 * engine + transform workers), WASM eval (esbuild/wasi/napi), framing the
 * same-origin preview iframe, and connecting to the npm registry + CDNs. It
 * drops the global `frame-ancestors 'none'` so the studio can host the preview.
 */
export const VIBECODE_CSP: string = [
  "default-src 'self'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
  "script-src 'self' 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' blob:",
  "worker-src 'self' blob:",
  "child-src 'self' blob:",
  "frame-src 'self' blob:",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  "connect-src 'self' https: wss: blob: data:",
].join("; ");

/**
 * The full header set for the studio segment: COEP/COOP isolation (⇒ SAB — this
 * is the switch that turns SharedArrayBuffer ON, giving full like-for-like
 * NodePod behaviour) + the preview-friendly CSP + the safe baseline headers.
 * Wired into `next.config.ts` scoped to `${VIBECODE_PATH}/:path*` so the global
 * security headers (which set `frame-ancestors 'none'` + `X-Frame-Options:
 * DENY`) never apply to it.
 */
export function vibecodeSegmentHeaders(): Array<{ key: string; value: string }> {
  return [
    ...Object.entries(ISOLATION_HEADERS).map(([key, value]) => ({ key, value })),
    { key: "Content-Security-Policy", value: VIBECODE_CSP },
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  ];
}

/**
 * Build the platform UI's `next.config` header rules with the studio segment
 * scoped (CR4). The `/vibecode` segment always gets the isolation + preview CSP
 * (even in dev, so SAB works while developing). In production the caller's
 * global security headers apply to everything EXCEPT `/vibecode` (a negative
 * lookahead) — its strict `frame-ancestors 'none'` would block the preview
 * iframe and it lacks the blob:/wasm CSP the runtime needs.
 */
export function studioHeaderRules(
  isProd: boolean,
  globalSecurityHeaders: Array<{ key: string; value: string }>,
): Array<{ source: string; headers: Array<{ key: string; value: string }> }> {
  const vibecode = { source: `${VIBECODE_PATH}/:path*`, headers: vibecodeSegmentHeaders() };
  if (!isProd) return [vibecode];
  return [
    { source: "/((?!vibecode(?:/|$)).*)", headers: globalSecurityHeaders },
    vibecode,
  ];
}
