/**
 * Ambient declarations for the untyped (but battle-tested, MIT) browser
 * libraries FoundryNodeEngine reuses for crypto + compression (§1.5). These ship no
 * own types; we declare only the surface we call.
 */

declare module "create-hash" {
  interface Hash {
    update(data: string | Uint8Array, inputEncoding?: string): Hash;
    digest(): Uint8Array;
    digest(encoding: string): string;
  }
  function createHash(algorithm: string): Hash;
  export = createHash;
}

declare module "create-hmac" {
  interface Hmac {
    update(data: string | Uint8Array, inputEncoding?: string): Hmac;
    digest(): Uint8Array;
    digest(encoding: string): string;
  }
  function createHmac(algorithm: string, key: string | Uint8Array): Hmac;
  export = createHmac;
}

declare module "randombytes" {
  function randomBytes(size: number): Uint8Array;
  export = randomBytes;
}

declare module "pbkdf2" {
  export function pbkdf2Sync(
    password: string | Uint8Array,
    salt: string | Uint8Array,
    iterations: number,
    keylen: number,
    digest: string,
  ): Uint8Array;
  export function pbkdf2(
    password: string | Uint8Array,
    salt: string | Uint8Array,
    iterations: number,
    keylen: number,
    digest: string,
    callback: (err: Error | null, derivedKey: Uint8Array) => void,
  ): void;
}

declare module "pako" {
  type Data = Uint8Array | string;
  export function gzip(data: Data, options?: Record<string, unknown>): Uint8Array;
  export function ungzip(data: Data, options?: { to?: "string" }): Uint8Array;
  export function deflate(data: Data, options?: Record<string, unknown>): Uint8Array;
  export function inflate(data: Data, options?: { to?: "string" }): Uint8Array;
  export function deflateRaw(data: Data, options?: Record<string, unknown>): Uint8Array;
  export function inflateRaw(data: Data, options?: Record<string, unknown>): Uint8Array;
  // Streaming inflate — used by the git packfile decoder to read one zlib
  // stream from a concatenated buffer and learn how many bytes it consumed
  // (`strm.total_in`), so it can advance to the next packed object.
  export class Inflate {
    constructor(options?: Record<string, unknown>);
    push(data: Uint8Array, end?: boolean | number): boolean;
    onData(chunk: Uint8Array): void;
    onEnd(status: number): void;
    result: Uint8Array;
    err: number;
    msg: string;
    ended: boolean;
    strm: { total_in: number; total_out: number };
  }
  const pako: {
    gzip: typeof gzip; ungzip: typeof ungzip;
    deflate: typeof deflate; inflate: typeof inflate;
    deflateRaw: typeof deflateRaw; inflateRaw: typeof inflateRaw;
    Inflate: typeof Inflate;
  };
  export default pako;
}

declare module "brotli" {
  export function compress(buffer: Uint8Array, options?: Record<string, unknown>): Uint8Array | null;
  export function decompress(buffer: Uint8Array, outputSize?: number): Uint8Array;
}
declare module "brotli/compress" {
  function compress(buffer: Uint8Array, options?: Record<string, unknown>): Uint8Array | null;
  export = compress;
}
declare module "brotli/decompress" {
  function decompress(buffer: Uint8Array, outputSize?: number): Uint8Array;
  export = decompress;
}
