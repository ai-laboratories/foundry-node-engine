/**
 * ws-upgrade-socket — verified against the REAL `ws` package (P14e).
 * =================================================================
 *
 * The whole point of this adapter is that a BUNDLED real `ws` server (Vite HMR)
 * can do its RFC-6455 handshake + framing against our in-process loopback. So we
 * test it against the actual `ws` package (a devDependency): drive a real
 * `WebSocketServer.handleUpgrade` with our socket, then prove frames round-trip
 * both directions (masked client→server, unmasked server→client) + close.
 */
import { describe, it, expect } from "vitest";
import { WebSocketServer } from "ws";
import { WsUpgradeSocket, randomWebSocketKey, encodeFrame } from "@/polyfills/ws-upgrade-socket";

// A stand-in for the in-engine ws client: records the events the socket fires.
function fakeClient() {
  const events: Array<{ ev: string; data?: unknown }> = [];
  return {
    readyState: 0,
    protocol: "vite-hmr",
    emit(ev: string, ...a: unknown[]) {
      events.push({ ev, data: a[0] });
      return true;
    },
    events,
  };
}
const tick = () => new Promise((r) => setTimeout(r, 10));

describe("WsUpgradeSocket against the real `ws` package", () => {
  it("completes the handshake + round-trips text frames both directions", async () => {
    const client = fakeClient();
    const sock = new WsUpgradeSocket(client);
    const wss = new WebSocketServer({ noServer: true });
    let serverGot = "";
    let serverProtocol = "";
    const req = {
      method: "GET",
      url: "/?token=abc",
      headers: { upgrade: "websocket", connection: "Upgrade", "sec-websocket-version": "13", "sec-websocket-key": randomWebSocketKey(), "sec-websocket-protocol": "vite-hmr" },
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    wss.handleUpgrade(req as any, sock as any, Buffer.alloc(0), (ws: any) => {
      serverProtocol = ws.protocol;
      ws.on("message", (m: unknown) => {
        serverGot = String(m);
        ws.send("echo:" + m);
      });
    });

    await tick(); // handshake written → client open
    expect(client.events.some((e) => e.ev === "open")).toBe(true);
    expect(serverProtocol).toBe("vite-hmr"); // real ws negotiated the offered subprotocol

    sock.sendFromClient("hello"); // masked client→server frame
    await tick();
    expect(serverGot).toBe("hello"); // real ws decoded our masked frame

    // the server's echo (unmasked server→client frame) decoded → client 'message'
    expect(client.events.some((e) => e.ev === "message" && e.data === "echo:hello")).toBe(true);

    wss.close();
  });

  it("relays a server-initiated close to the client", async () => {
    const client = fakeClient();
    const sock = new WsUpgradeSocket(client);
    const wss = new WebSocketServer({ noServer: true });
    const req = {
      method: "GET",
      url: "/",
      headers: { upgrade: "websocket", connection: "Upgrade", "sec-websocket-version": "13", "sec-websocket-key": randomWebSocketKey() },
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    wss.handleUpgrade(req as any, sock as any, Buffer.alloc(0), (ws: any) => {
      ws.on("message", () => ws.close(1000, "bye"));
    });
    await tick();
    sock.sendFromClient("x");
    await tick();
    expect(client.events.some((e) => e.ev === "close")).toBe(true);
    wss.close();
  });

  it("encodeFrame masks client→server frames (mask bit set)", () => {
    const frame = encodeFrame(1, new TextEncoder().encode("hi"), true);
    expect((frame[1] & 0x80) !== 0).toBe(true); // mask bit
    expect(frame[0] & 0x0f).toBe(1); // text opcode
  });
});
