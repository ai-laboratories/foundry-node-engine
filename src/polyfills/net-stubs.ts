/**
 * net-stubs — dns / dgram / tls / http2 for FoundryNodeEngine.
 * =====================================================
 *
 * These Node modules have no browser equivalent. They expose the real API
 * surface (so `require('dns')` etc. and feature-detection work) but:
 *   - `dns` resolves everything to loopback (the only reachable host),
 *   - `dgram`/`tls`/`http2` throw a clear "not available in browser" error on
 *     the operations that genuinely can't work — loud, never a silent no-op
 *     (CR7). Packages that optionally use them catch the throw and degrade.
 *
 * Stateless → registered globally (not per-engine).
 */

function unavailable(module: string): never {
  throw Object.assign(new Error(`${module} is not available in the FoundryNodeEngine browser runtime`), { code: "ERR_NOT_SUPPORTED" });
}

// ---- dns: everything is loopback ---------------------------------------
type DnsCb = (err: Error | null, address?: string, family?: number) => void;
export const dns = {
  lookup: (_hostname: string, optionsOrCb: unknown, cb?: DnsCb): void => {
    const callback = (typeof optionsOrCb === "function" ? optionsOrCb : cb) as DnsCb;
    setTimeout(() => callback(null, "127.0.0.1", 4), 0);
  },
  resolve: (_h: string, cb: (e: Error | null, a: string[]) => void): void => void setTimeout(() => cb(null, ["127.0.0.1"]), 0),
  resolve4: (_h: string, cb: (e: Error | null, a: string[]) => void): void => void setTimeout(() => cb(null, ["127.0.0.1"]), 0),
  promises: {
    lookup: async (): Promise<{ address: string; family: number }> => ({ address: "127.0.0.1", family: 4 }),
    resolve: async (): Promise<string[]> => ["127.0.0.1"],
    resolve4: async (): Promise<string[]> => ["127.0.0.1"],
  },
};

// ---- dgram (UDP): unavailable ------------------------------------------
export const dgram = {
  createSocket: (): never => unavailable("dgram (UDP)"),
};

// ---- tls: unavailable (https terminates as plain http in-browser) ------
export const tls = {
  connect: (): never => unavailable("tls"),
  createServer: (): never => unavailable("tls"),
  createSecureContext: (): Record<string, unknown> => ({}),
  TLSSocket: class TLSSocket {
    constructor() {
      unavailable("tls.TLSSocket");
    }
  },
  DEFAULT_MIN_VERSION: "TLSv1.2",
};

// ---- http2: unavailable -------------------------------------------------
export const http2 = {
  connect: (): never => unavailable("http2"),
  createServer: (): never => unavailable("http2"),
  createSecureServer: (): never => unavailable("http2"),
  constants: { HTTP2_HEADER_STATUS: ":status", HTTP2_HEADER_PATH: ":path", HTTP2_HEADER_METHOD: ":method" },
};
