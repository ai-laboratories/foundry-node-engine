/**
 * sync-channel tests (P2c). Exercises the SharedArrayBuffer request/response
 * protocol end-to-end against a REAL Node worker_thread (Node allows
 * Atomics.wait on the test thread). Proves: synchronous round-trip, large
 * payloads that grow the buffer, sequential requests, and error propagation.
 *
 * The worker is spawned from an inline JS source string (eval:true) — the
 * same shape FoundryNodeEngine uses to ship a worker that runs in both Node and the
 * browser without a separate build artifact.
 */
import { describe, it, expect } from "vitest";
import { Worker } from "node:worker_threads";
import {
  createSyncChannel,
  SyncChannelController,
  encodeText,
  decodeText,
  type SyncChannelHandle,
} from "@/threading/sync-channel";

// A worker that echoes the request UPPER-CASED, or errors on the literal
// "BOOM". Implements the same Atomics protocol as serveSyncChannel (kept
// inline here so the test has no build dependency on a worker bundle).
const WORKER_SRC = `
const { parentPort, workerData } = require("node:worker_threads");
const ctrl = new Int32Array(workerData.control);
const dec = new TextDecoder();
const enc = new TextEncoder();
const REQ = 0, RES = 1, LEN = 2, STATUS = 3;
let lastReq = 0;
function view() { return new Uint8Array(workerData.data); }
parentPort.postMessage("ready");
(async () => {
  for (;;) {
    while (Atomics.load(ctrl, REQ) === lastReq) Atomics.wait(ctrl, REQ, lastReq);
    lastReq = Atomics.load(ctrl, REQ);
    const len = Atomics.load(ctrl, LEN);
    const req = view().slice(0, len);
    const text = dec.decode(req);
    let out, status = 0;
    if (text === "BOOM") { out = enc.encode("worker exploded"); status = 1; }
    else { out = enc.encode(text.toUpperCase()); }
    if (out.length > workerData.data.byteLength) workerData.data.grow(out.length);
    view().set(out);
    Atomics.store(ctrl, LEN, out.length);
    Atomics.store(ctrl, STATUS, status);
    Atomics.add(ctrl, RES, 1);
    Atomics.notify(ctrl, RES);
  }
})();
`;

async function withWorker(fn: (c: SyncChannelController) => void, opts: { spin?: number } = {}): Promise<void> {
  const handle: SyncChannelHandle = createSyncChannel(64, 1 << 20); // tiny initial -> forces growth
  const worker = new Worker(WORKER_SRC, { eval: true, workerData: handle });
  await new Promise<void>((res) => worker.once("message", () => res()));
  try {
    fn(new SyncChannelController(handle, opts));
  } finally {
    await worker.terminate();
  }
}

describe("sync-channel (real worker)", () => {
  it("round-trips a request synchronously", async () => {
    await withWorker((c) => {
      const res = decodeText(c.request(encodeText("hello")));
      expect(res).toBe("HELLO");
    });
  });

  it("handles sequential requests in order", async () => {
    await withWorker((c) => {
      expect(decodeText(c.request(encodeText("a")))).toBe("A");
      expect(decodeText(c.request(encodeText("bc")))).toBe("BC");
      expect(decodeText(c.request(encodeText("def")))).toBe("DEF");
    });
  });

  it("grows the data buffer for large payloads", async () => {
    await withWorker((c) => {
      const big = "x".repeat(500_000); // far exceeds the 64-byte initial buffer
      const res = decodeText(c.request(encodeText(big)));
      expect(res.length).toBe(500_000);
      expect(res).toBe("X".repeat(500_000));
    });
  });

  it("propagates worker errors as a thrown exception", async () => {
    await withWorker((c) => {
      expect(() => c.request(encodeText("BOOM"))).toThrow("worker exploded");
      // channel still usable after an error
      expect(decodeText(c.request(encodeText("ok")))).toBe("OK");
    });
  });

  describe("adaptive spin-then-block fast path (latency)", () => {
    it("spin=0 (pure futex) round-trips correctly", async () => {
      await withWorker((c) => {
        expect(decodeText(c.request(encodeText("a")))).toBe("A");
        expect(decodeText(c.request(encodeText("bcd")))).toBe("BCD");
      }, { spin: 0 });
    });

    it("a large spin budget round-trips correctly (fast response caught while spinning)", async () => {
      await withWorker((c) => {
        // The echo worker answers within microseconds, so a generous spin budget
        // exercises the spin-caught path; correctness must be identical to futex.
        for (let i = 0; i < 50; i++) {
          expect(decodeText(c.request(encodeText("k" + i)))).toBe(("k" + i).toUpperCase());
        }
      }, { spin: 100_000 });
    });

    it("rapid back-to-back requests stay correctly ordered under spinning", async () => {
      await withWorker((c) => {
        const out: string[] = [];
        for (let i = 0; i < 200; i++) out.push(decodeText(c.request(encodeText("v" + i))));
        expect(out).toEqual(Array.from({ length: 200 }, (_, i) => ("v" + i).toUpperCase()));
      });
    });
  });
});
