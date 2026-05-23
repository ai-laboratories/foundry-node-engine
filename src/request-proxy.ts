/**
 * request-proxy — route browser/iframe requests into the in-runtime servers.
 * ===========================================================================
 *
 * The runtime-side half of the preview pipeline. A server started inside
 * FoundryNodeEngine registers in a `ServerRegistry` (P6) keyed by port — but the
 * browser has no socket to reach it. The service worker (P12, see
 * `service-worker.ts`) intercepts a preview iframe's requests and forwards each
 * one here as a serialisable `ProxyRequest`; this module classifies it, routes
 * it, and returns a serialisable `ProxyResponse`:
 *
 *   - **preview** (`/__fp__/p/<port>/<path>`) → dispatch to that port's server;
 *     inject the live-preview client script into HTML responses.
 *   - **cors** (`/__fp__/cors?url=…`) → proxy an external fetch the previewed
 *     app made, gated by an `allowedFetchDomains` allowlist (no allowlist ⇒ no
 *     external egress; loud 403, never a silent pass — CR7).
 *
 * Classification lives here (and is unit-tested); the service worker stays thin
 * (it only does client→port affinity, then forwards the raw request).
 */

import type { ServerRegistry, VirtualResponse } from "./polyfills/net/server-registry";
import { resolveFetch } from "./helpers/fetch";

/** URL namespace the service worker + proxy share. */
export const FP_PREFIX = "/__fp__";
export const PREVIEW_PREFIX = `${FP_PREFIX}/p`; // /__fp__/p/<port>/<path>
export const CORS_PREFIX = `${FP_PREFIX}/cors`; // /__fp__/cors?url=<encoded>

/** A request the service worker forwards in (body already collected). */
export interface ProxyRequest {
  method: string;
  /** The full path + query the SW saw (affinity-resolved to the prefix). */
  url: string;
  headers: Record<string, string>;
  body: Uint8Array;
}

/** The response the SW turns back into a `Response`. */
export interface ProxyResponse {
  statusCode: number;
  statusMessage: string;
  headers: Record<string, string>;
  body: Uint8Array;
}

const enc = new TextEncoder();

/** Build a preview URL for `port` (what the iframe `src` points at). */
export function previewUrl(port: number, path = "/"): string {
  return `${PREVIEW_PREFIX}/${port}${path.startsWith("/") ? path : "/" + path}`;
}

/** Build the CORS-proxy URL wrapping an external `target`. */
export function corsProxyUrl(target: string): string {
  return `${CORS_PREFIX}?url=${encodeURIComponent(target)}`;
}

/** Parse `/__fp__/p/<port>/<path>` → `{ port, path }`, else null. */
export function parsePreview(url: string): { port: number; path: string } | null {
  const path = url.split("?")[0];
  if (!path.startsWith(PREVIEW_PREFIX + "/")) return null;
  const rest = path.slice(PREVIEW_PREFIX.length + 1); // "<port>/<path...>"
  const slash = rest.indexOf("/");
  const portStr = slash === -1 ? rest : rest.slice(0, slash);
  const port = Number(portStr);
  if (!Number.isInteger(port) || port <= 0) return null;
  const inner = slash === -1 ? "/" : rest.slice(slash);
  // Preserve the original query string on the inner request.
  const q = url.indexOf("?");
  return { port, path: inner + (q >= 0 ? url.slice(q) : "") };
}

/** Parse `/__fp__/cors?url=<encoded>` → the target URL, else null. */
export function parseCors(url: string): string | null {
  if (!url.split("?")[0].startsWith(CORS_PREFIX)) return null;
  const q = url.indexOf("?");
  if (q === -1) return null;
  const params = new URLSearchParams(url.slice(q + 1));
  const target = params.get("url");
  return target ? decodeURIComponent(target) : null;
}

/** Is `host` permitted by the allowlist? `*` = any; `example.com` matches the
 *  host and its subdomains. */
export function hostAllowed(host: string, allow: string[]): boolean {
  return allow.some((d) => d === "*" || host === d || host.endsWith("." + d));
}

/** Insert the live-preview client `script` into an HTML document. */
export function injectPreviewScript(html: string, script: string): string {
  const tag = `<script data-fp-preview>${script}</script>`;
  if (html.includes("</head>")) return html.replace("</head>", `${tag}</head>`);
  if (html.includes("<body")) return html.replace(/(<body[^>]*>)/, `$1${tag}`);
  return tag + html;
}

/**
 * The default live-preview client script — injected into served HTML so the
 * IDE shell can track navigation/errors/console inside the preview iframe. It
 * posts structured messages to the parent window; the IDE listens for them.
 */
export const PREVIEW_CLIENT_SCRIPT = `(function(){
  function post(m){ try { parent.postMessage(Object.assign({ __fp: true }, m), "*"); } catch(e){} }
  post({ type: "navigation", url: location.href });
  window.addEventListener("error", function(e){ post({ type: "error", message: String(e.message), stack: e.error && e.error.stack }); });
  window.addEventListener("unhandledrejection", function(e){ post({ type: "error", message: "unhandledrejection: " + String(e.reason) }); });
  ["log","warn","error","info"].forEach(function(level){
    var orig = console[level].bind(console);
    console[level] = function(){ post({ type: "console", level: level, args: Array.prototype.map.call(arguments, String) }); orig.apply(null, arguments); };
  });
})();`;

export interface RequestProxyOptions {
  /** Resolve the `ServerRegistry` for a port (the SDK maps port→engine). */
  resolveRegistry: (port: number) => ServerRegistry | undefined;
  /** Hostnames the previewed app may fetch externally (default: none). */
  allowedFetchDomains?: string[];
  /** The script injected into served HTML (default: `PREVIEW_CLIENT_SCRIPT`). */
  previewScript?: string;
  /** Transport for the CORS proxy (default: platform `fetch`). */
  fetchImpl?: typeof fetch;
}

function errorResponse(code: number, message: string): ProxyResponse {
  return { statusCode: code, statusMessage: message, headers: { "content-type": "text/plain" }, body: enc.encode(message) };
}

export class RequestProxy {
  private allow: string[];
  private previewScript: string;

  constructor(private opts: RequestProxyOptions) {
    this.allow = opts.allowedFetchDomains ?? [];
    this.previewScript = opts.previewScript ?? PREVIEW_CLIENT_SCRIPT;
  }

  /** The SDK's `setPreviewScript(src)`: replace the script injected into served
   *  HTML (e.g. a HMR client). Applies to subsequent preview responses. */
  setPreviewScript(script: string): void {
    this.previewScript = script;
  }

  /** The hostnames the previewed app may fetch externally (SDK read-back). */
  get allowedFetchDomains(): readonly string[] {
    return this.allow;
  }

  /** Classify + route one forwarded request. */
  async handle(req: ProxyRequest): Promise<ProxyResponse> {
    const cors = parseCors(req.url);
    if (cors !== null) return this.handleCors(cors, req);
    const preview = parsePreview(req.url);
    if (preview) return this.handlePreview(preview.port, preview.path, req);
    return errorResponse(404, `FoundryNodeEngine proxy: not a preview/cors route: ${req.url}`);
  }

  /** Dispatch to the server on `port`; inject the client script into HTML. */
  private async handlePreview(port: number, path: string, req: ProxyRequest): Promise<ProxyResponse> {
    const registry = this.opts.resolveRegistry(port);
    if (!registry || !registry.hasHttp(port)) {
      return errorResponse(502, `FoundryNodeEngine preview: no server listening on port ${port}`);
    }
    let res: VirtualResponse;
    try {
      res = await registry.dispatch(port, { method: req.method, url: path, headers: req.headers, body: req.body });
    } catch (e) {
      return errorResponse(502, `FoundryNodeEngine preview: ${(e as Error).message}`);
    }
    const headers = { ...res.headers };
    const ct = headers["content-type"] ?? headers["Content-Type"] ?? "";
    let body = res.body;
    if (/text\/html/i.test(ct)) {
      body = enc.encode(injectPreviewScript(new TextDecoder().decode(res.body), this.previewScript));
      headers["content-type"] = ct;
      delete headers["content-length"]; // length changed by the injection
    }
    // The preview iframe is embedded in a cross-origin-isolated document (the
    // studio page — isolation is REQUIRED for SharedArrayBuffer). Under COEP,
    // the browser blocks any embedded frame whose response doesn't itself carry
    // a COEP header. So every proxied preview response declares COEP
    // `require-corp` (making the iframe embeddable + isolatable) and CORP
    // `cross-origin` (so the iframe's own subresources — all served through this
    // proxy — load under that policy). Without these the frame shows a blank
    // "blocked"/"refused to connect" page.
    headers["cross-origin-resource-policy"] = "cross-origin";
    headers["cross-origin-embedder-policy"] = "require-corp";
    return { statusCode: res.statusCode, statusMessage: res.statusMessage, headers, body };
  }

  /** Proxy an external fetch the previewed app made (allowlist-gated). */
  private async handleCors(target: string, req: ProxyRequest): Promise<ProxyResponse> {
    let host: string;
    try {
      host = new URL(target).hostname;
    } catch {
      return errorResponse(400, `FoundryNodeEngine cors: invalid target url '${target}'`);
    }
    if (!hostAllowed(host, this.allow)) {
      return errorResponse(403, `FoundryNodeEngine cors: '${host}' is not in allowedFetchDomains`);
    }
    let fetchImpl: typeof fetch;
    try {
      fetchImpl = resolveFetch(this.opts.fetchImpl); // bound — safe to call detached
    } catch {
      return errorResponse(500, "FoundryNodeEngine cors: no fetch transport available");
    }

    // Drop hop-by-hop / preview headers before the upstream call.
    const upstreamHeaders = { ...req.headers };
    delete upstreamHeaders.host;
    const resp = await fetchImpl(target, {
      method: req.method,
      headers: upstreamHeaders,
      body: req.body.length ? (req.body as unknown as BodyInit) : undefined,
    });
    const buf = new Uint8Array(await resp.arrayBuffer());
    const headers: Record<string, string> = {};
    resp.headers.forEach((v, k) => (headers[k] = v));
    // Make the proxied response embeddable + CORS-readable in the iframe.
    headers["access-control-allow-origin"] = "*";
    headers["cross-origin-resource-policy"] = "cross-origin";
    return { statusCode: resp.status, statusMessage: resp.statusText, headers, body: buf };
  }

  /** The SDK's `request(port, …)`: dispatch directly to a port's server. */
  async request(port: number, init: { method?: string; path?: string; headers?: Record<string, string>; body?: Uint8Array } = {}): Promise<ProxyResponse> {
    return this.handlePreview(port, init.path ?? "/", {
      method: init.method ?? "GET",
      url: previewUrl(port, init.path ?? "/"),
      headers: init.headers ?? {},
      body: init.body ?? new Uint8Array(0),
    });
  }
}

/** Convenience: a proxy backed by a single engine's registry. */
export function proxyForRegistry(registry: ServerRegistry, opts: Omit<RequestProxyOptions, "resolveRegistry"> = {}): RequestProxy {
  return new RequestProxy({ ...opts, resolveRegistry: () => registry });
}
