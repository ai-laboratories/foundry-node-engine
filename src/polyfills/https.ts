/**
 * https — Node's `https` for FoundryNodeEngine.
 * ======================================
 *
 * In-browser there's no TLS to terminate, so https is http with a server
 * factory that accepts (and ignores) the TLS `options` argument. Same registry,
 * same dispatch. Engine-specific (wraps the engine's http).
 */

import type { FoundryHttp } from "./http";

export function createHttps(http: FoundryHttp) {
  return {
    ...http,
    // https.createServer([options], listener) — drop the TLS options.
    createServer: (
      optionsOrListener?: Record<string, unknown> | ((req: unknown, res: unknown) => void),
      listener?: (req: unknown, res: unknown) => void,
    ) => http.createServer((typeof optionsOrListener === "function" ? optionsOrListener : listener) as never),
    // https.request/get accept the same shapes as http's.
    request: http.request,
    get: http.get,
  };
}

export type FoundryHttps = ReturnType<typeof createHttps>;
