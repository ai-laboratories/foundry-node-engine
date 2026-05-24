/**
 * ws-upgrade-socket — a WebSocket-framing duplex for in-engine `upgrade` (P14e).
 * =============================================================================
 *
 * Vite (and tools that bundle the real `ws` package) don't use the engine's `ws`
 * polyfill for their HMR server — `ws` is INLINED into their dist, so its
 * `WebSocketServer.handleUpgrade(req, socket, head, cb)` does the actual RFC-6455
 * handshake + frame protocol over `socket`. To let that real `ws` server talk to
 * our loopback client, we hand it THIS object as the `socket`: a minimal
 * `net.Socket`-shaped duplex that
 *   - swallows the HTTP/1.1 101 handshake `ws` writes (→ the client "opens"),
 *   - DECODES server→client frames `ws` writes (unmasked) → `client.emit('message')`,
 *   - ENCODES the client's `send()` as masked client→server frames → `'data'` for
 *     `ws` to decode,
 *   - auto-pongs server pings and relays close.
 * No real network — pure in-process framing translation. Reused on BOTH the page
 * (loopback) and worker side of the cross-thread ws bridge.
 */

import { EventEmitter } from "./events";

const enc = new TextEncoder();
const dec = new TextDecoder();

/** The in-engine ws client this socket drives (the subset we touch). */
export interface UpgradeClient {
  readyState: number;
  protocol: string;
  emit(event: string, ...args: unknown[]): unknown;
}

function toBytes(chunk: unknown): Uint8Array {
  if (typeof chunk === "string") return enc.encode(chunk);
  if (chunk instanceof Uint8Array) return chunk;
  if (chunk && typeof chunk === "object" && "buffer" in (chunk as ArrayBufferView)) {
    const v = chunk as ArrayBufferView;
    return new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
  }
  return new Uint8Array(0);
}
function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

/** Build an RFC-6455 frame. Client→server frames MUST be masked. */
export function encodeFrame(opcode: number, payload: Uint8Array, masked: boolean): Uint8Array {
  const len = payload.length;
  const header: number[] = [0x80 | opcode]; // FIN + opcode
  const maskBit = masked ? 0x80 : 0;
  if (len < 126) header.push(maskBit | len);
  else if (len < 65536) header.push(maskBit | 126, (len >> 8) & 0xff, len & 0xff);
  else header.push(maskBit | 127, 0, 0, 0, 0, (len >>> 24) & 0xff, (len >>> 16) & 0xff, (len >>> 8) & 0xff, len & 0xff);
  let body = payload;
  if (masked) {
    const key = [rnd(), rnd(), rnd(), rnd()];
    header.push(...key);
    body = new Uint8Array(len);
    for (let i = 0; i < len; i++) body[i] = payload[i] ^ key[i % 4];
  }
  return concat(new Uint8Array(header), body);
}
const rnd = (): number => Math.floor(Math.random() * 256);

/** A streaming RFC-6455 frame parser (handles partial/coalesced writes). */
class FrameParser {
  private buf: Uint8Array = new Uint8Array(0);
  push(chunk: Uint8Array): Array<{ opcode: number; payload: Uint8Array }> {
    this.buf = concat(this.buf, chunk);
    const frames: Array<{ opcode: number; payload: Uint8Array }> = [];
    for (;;) {
      if (this.buf.length < 2) break;
      const opcode = this.buf[0] & 0x0f;
      const masked = (this.buf[1] & 0x80) !== 0;
      let len = this.buf[1] & 0x7f;
      let off = 2;
      if (len === 126) {
        if (this.buf.length < 4) break;
        len = (this.buf[2] << 8) | this.buf[3];
        off = 4;
      } else if (len === 127) {
        if (this.buf.length < 10) break;
        // 64-bit length; assume < 2^32 (HMR payloads are small).
        len = this.buf[6] * 0x1000000 + (this.buf[7] << 16) + (this.buf[8] << 8) + this.buf[9];
        off = 10;
      }
      let key: Uint8Array | null = null;
      if (masked) {
        if (this.buf.length < off + 4) break;
        key = this.buf.slice(off, off + 4);
        off += 4;
      }
      if (this.buf.length < off + len) break; // frame not fully arrived yet
      const payload = this.buf.slice(off, off + len);
      if (key) for (let i = 0; i < len; i++) payload[i] ^= key[i % 4];
      frames.push({ opcode, payload });
      this.buf = this.buf.slice(off + len);
    }
    return frames;
  }
}

/** A random 16-byte base64 Sec-WebSocket-Key (only presence/shape matters to `ws`). */
export function randomWebSocketKey(): string {
  let s = "";
  for (let i = 0; i < 16; i++) s += String.fromCharCode(rnd());
  return btoa(s);
}

/**
 * The `socket` handed to a real-`ws` `handleUpgrade`. `client` is the in-engine ws
 * client whose `send()`/`close()` route here (set `client._sink = this`) and whose
 * `open`/`message`/`close` this fires.
 */
export class WsUpgradeSocket extends EventEmitter {
  // Exposed so the ENGINE's own ws `handleUpgrade` (loopback) can recognize an
  // in-engine peer and link directly instead of framing. A bundled real `ws`
  // server ignores this and drives the socket via write/'data' (framing).
  readonly __fpClient: UpgradeClient;
  private client: UpgradeClient;
  private parser = new FrameParser();
  private handshake: Uint8Array = new Uint8Array(0);
  private handshakeDone = false;
  destroyed = false;
  // `ws` checks these before completing the upgrade (it needs a live duplex).
  readable = true;
  writable = true;
  // `ws`'s socketOnClose reads `socket._readableState.endEmitted` + may `socket.read()`.
  // `endEmitted: true` makes it skip the drain read; `read()` returns null regardless.
  readonly _readableState = { endEmitted: true };
  readonly remoteAddress = "127.0.0.1";
  readonly remotePort = 0;
  read(): null {
    return null;
  }

  constructor(client: UpgradeClient) {
    super();
    this.client = client;
    this.__fpClient = client;
  }

  // `ws` writes the HTTP 101 handshake then server→client frames here.
  write(chunk: unknown, encOrCb?: unknown, cb?: unknown): boolean {
    let bytes = toBytes(chunk);
    if (!this.handshakeDone) {
      this.handshake = concat(this.handshake, bytes);
      const sep = findCrlfCrlf(this.handshake);
      if (sep < 0) return done(encOrCb, cb), true; // handshake still arriving
      // Handshake complete → the client is open; any bytes after it are frames.
      const rest = this.handshake.slice(sep + 4);
      this.handshake = new Uint8Array(0);
      this.handshakeDone = true;
      this.client.readyState = 1; // OPEN
      this.client.emit("open");
      bytes = rest;
    }
    if (bytes.length) this.feed(bytes);
    return done(encOrCb, cb), true;
  }

  private feed(bytes: Uint8Array): void {
    for (const { opcode, payload } of this.parser.push(bytes)) {
      if (opcode === 1) this.client.emit("message", dec.decode(payload)); // text
      else if (opcode === 2) this.client.emit("message", payload); // binary
      else if (opcode === 8) {
        // close frame: optional 2-byte code + reason.
        const code = payload.length >= 2 ? (payload[0] << 8) | payload[1] : 1005;
        const reason = payload.length > 2 ? dec.decode(payload.slice(2)) : "";
        this.client.emit("close", code, reason);
        this.emit("close");
      } else if (opcode === 9) {
        this.emit("data", encodeFrame(10, payload, true)); // ping → masked pong
      }
      // opcode 10 (pong) ignored.
    }
  }

  /** The client sent a frame → mask + hand it to `ws` as inbound `data`. */
  sendFromClient(data: string | Uint8Array): void {
    const isText = typeof data === "string";
    this.emit("data", encodeFrame(isText ? 1 : 2, toBytes(data), true));
  }
  /** The client closed → send a masked close frame to `ws`. */
  closeFromClient(code = 1000, reason = ""): void {
    const r = enc.encode(reason);
    const payload = new Uint8Array(2 + r.length);
    payload[0] = (code >> 8) & 0xff;
    payload[1] = code & 0xff;
    payload.set(r, 2);
    this.emit("data", encodeFrame(8, payload, true));
  }

  // --- net.Socket surface `ws` touches (no-ops / trivial) -----------------
  setNoDelay(): this {
    return this;
  }
  setKeepAlive(): this {
    return this;
  }
  setTimeout(): this {
    return this;
  }
  cork(): void {}
  uncork(): void {}
  pause(): this {
    return this;
  }
  resume(): this {
    return this;
  }
  ref(): this {
    return this;
  }
  unref(): this {
    return this;
  }
  end(): void {
    this.destroy();
  }
  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.emit("close");
  }
}

function done(encOrCb: unknown, cb: unknown): void {
  if (typeof encOrCb === "function") (encOrCb as () => void)();
  else if (typeof cb === "function") (cb as () => void)();
}
function findCrlfCrlf(buf: Uint8Array): number {
  for (let i = 0; i + 3 < buf.length; i++) {
    if (buf[i] === 13 && buf[i + 1] === 10 && buf[i + 2] === 13 && buf[i + 3] === 10) return i;
  }
  return -1;
}
