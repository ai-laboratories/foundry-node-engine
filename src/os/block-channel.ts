/**
 * block-channel — synchronous disk I/O across the worker boundary (SAB).
 * ======================================================================
 *
 * The OS backend runs in a worker but the disk (immutable base image + writable
 * copy-on-write overlay) lives on the MAIN thread. So the backend's virtio-blk
 * needs *synchronous* sector reads/writes against that remote device — the exact
 * shape as `vfs-bridge`, one runtime-category over:
 *
 *   - `startBlockServer` (main thread): serves sector ops against the real device
 *     using the ASYNC channel server (`Atomics.waitAsync`) — the main thread never
 *     blocks, so a fetch/IndexedDB-backed read is legal here.
 *   - `BlockClient` (worker): `readSectors`/`writeSectors`/`flush`, each sending a
 *     binary op over the channel and blocking (`Atomics.wait`, legal in a worker)
 *     until the main thread answers. The CPU blocks on a cache miss exactly like a
 *     real disk — async overlap is a v2 optimisation (plan §3.5, decision #14).
 *
 * Wire format (binary, little-endian) — request:
 *   READ : [op=1][lba u32][count u32]                       → resp [status u8][sectorBytes…]
 *   WRITE: [op=2][lba u32][count u32][sectorBytes…]         → resp [status u8]
 *   FLUSH: [op=3]                                           → resp [status u8]
 * status: 0 = ok, non-zero = error.
 */

import { SyncChannelController, serveSyncChannelAsync, type SyncChannelHandle } from "../threading/sync-channel";
import { OS_SECTOR_SIZE } from "./os-engine";

const OP_READ = 1;
const OP_WRITE = 2;
const OP_FLUSH = 3;
const STATUS_OK = 0;
const STATUS_ERR = 1;
const HEADER = 9; // op(1) + lba(4) + count(4)

/** The main-thread disk a `startBlockServer` serves. `BlockDevice` implements it;
 *  reads may be async (byte-range fetch / IndexedDB), writes update the overlay. */
export interface BlockBackend {
  readSectors(lba: number, count: number): Uint8Array | Promise<Uint8Array>;
  writeSectors(lba: number, data: Uint8Array): void | Promise<void>;
  flush(): void | Promise<void>;
}

/**
 * Serve block ops from the real device to a worker. Returns a stop fn. Runs on
 * the async channel server, so the main thread stays responsive while a read
 * fetches from the network or merges the overlay.
 */
export function startBlockServer(backend: BlockBackend, handle: SyncChannelHandle): () => void {
  return serveSyncChannelAsync(handle, async (req) => {
    const view = new DataView(req.buffer, req.byteOffset, req.byteLength);
    const op = view.getUint8(0);
    try {
      if (op === OP_READ) {
        const lba = view.getUint32(1, true);
        const count = view.getUint32(5, true);
        const data = await backend.readSectors(lba, count);
        const out = new Uint8Array(1 + data.length);
        out[0] = STATUS_OK;
        out.set(data, 1);
        return out;
      }
      if (op === OP_WRITE) {
        const lba = view.getUint32(1, true);
        const count = view.getUint32(5, true);
        // Copy out of the (shared) request buffer before handing it on.
        const data = req.slice(HEADER, HEADER + count * OS_SECTOR_SIZE);
        await backend.writeSectors(lba, data);
        return Uint8Array.of(STATUS_OK);
      }
      if (op === OP_FLUSH) {
        await backend.flush();
        return Uint8Array.of(STATUS_OK);
      }
      return Uint8Array.of(STATUS_ERR);
    } catch {
      // A backend error becomes a non-zero status; the worker throws on it. (The
      // detail is intentionally not marshalled — a disk error is a disk error.)
      return Uint8Array.of(STATUS_ERR);
    }
  });
}

/**
 * Worker-side synchronous disk client. Each method blocks the worker thread until
 * the main thread answers. Cast/used by the `MachineHost` the backend talks to.
 */
export class BlockClient {
  private ctrl: SyncChannelController;
  constructor(handle: SyncChannelHandle) {
    this.ctrl = new SyncChannelController(handle);
  }

  /** Read `count` sectors at `lba` → `count * OS_SECTOR_SIZE` bytes (blocking). */
  readSectors(lba: number, count: number): Uint8Array {
    const req = new Uint8Array(HEADER);
    const v = new DataView(req.buffer);
    v.setUint8(0, OP_READ);
    v.setUint32(1, lba, true);
    v.setUint32(5, count, true);
    const res = this.ctrl.request(req);
    if (res[0] !== STATUS_OK) throw new Error(`block: read failed (lba=${lba}, count=${count})`);
    // res is a fresh copy from the channel; a view past the status byte is stable.
    return res.subarray(1);
  }

  /** Write whole sectors at `lba` (data length must be a multiple of the sector
   *  size). Blocking. */
  writeSectors(lba: number, data: Uint8Array): void {
    if (data.length === 0 || data.length % OS_SECTOR_SIZE !== 0) {
      throw new Error(`block: write must be sector-aligned (got ${data.length} bytes)`);
    }
    const count = data.length / OS_SECTOR_SIZE;
    const req = new Uint8Array(HEADER + data.length);
    const v = new DataView(req.buffer);
    v.setUint8(0, OP_WRITE);
    v.setUint32(1, lba, true);
    v.setUint32(5, count, true);
    req.set(data, HEADER);
    const res = this.ctrl.request(req);
    if (res[0] !== STATUS_OK) throw new Error(`block: write failed (lba=${lba}, count=${count})`);
  }

  /** Ask the main side to flush the overlay (blocking). */
  flush(): void {
    const res = this.ctrl.request(Uint8Array.of(OP_FLUSH));
    if (res[0] !== STATUS_OK) throw new Error("block: flush failed");
  }
}
