/**
 * block-device — the main-thread disk: immutable base + copy-on-write overlay.
 * ============================================================================
 *
 * A FoundryOS disk is an **immutable base image** plus a **sparse copy-on-write
 * overlay** of the sectors the guest has written:
 *
 *   read  : overlay sector if present, else the base sector (zeros past the base);
 *   write : goes only to the overlay (the base is never mutated);
 *   persist: the overlay is what `os/snapshot` serialises to IndexedDB.
 *
 * The base is supplied either in-memory (`base`, for tests / small images) or as a
 * **byte-range-served URL** (`url` + `size`). Per the plan (§3.5, the CheerpOS
 * lesson) ranges are requested with BOTH `?s=&e=` query params (SW/CDN-proof — FNE's
 * own preview service worker sits in the fetch path) AND the HTTP `Range` header;
 * fetched base sectors are cached. This object is a `BlockBackend`, served to the
 * worker by `startBlockServer`.
 */

import { OS_SECTOR_SIZE, type OsBlockDeviceSpec } from "./os-engine";
import type { BlockBackend } from "./block-channel";
import { resolveFetch } from "../helpers/fetch";

export interface BlockDeviceInit {
  name: string;
  /** In-memory base image. */
  base?: Uint8Array;
  /** Byte-range-served base image URL. */
  url?: string;
  /** Base image byte length (required with `url`; inferred from `base`). */
  size?: number;
  /** Transport for byte-range fetches (defaults to global `fetch`). */
  fetchImpl?: typeof fetch;
}

export class BlockDevice implements BlockBackend {
  readonly name: string;
  /** Base image byte length (defines `sectorCount`; reads past it are zeros). */
  readonly baseSize: number;
  private base?: Uint8Array;
  private url?: string;
  private fetchImpl?: typeof fetch;
  /** Copy-on-write overlay: sectorIndex → exactly OS_SECTOR_SIZE bytes. */
  private overlay = new Map<number, Uint8Array>();
  /** Fetched immutable base sectors (only used in the `url` path). */
  private baseCache = new Map<number, Uint8Array>();
  private dirty = false;

  constructor(init: BlockDeviceInit) {
    this.name = init.name;
    this.base = init.base;
    this.url = init.url;
    this.fetchImpl = init.fetchImpl;
    this.baseSize = init.size ?? init.base?.length ?? 0;
    if (this.url && !init.size) {
      throw new Error(`BlockDevice("${init.name}"): a byte-range \`url\` base requires \`size\``);
    }
    if (!this.url && !this.base) {
      // A diskless device is legal (pure overlay) — but then nothing defines its
      // extent, so reads only ever see written sectors. Allowed; `baseSize` is 0.
    }
  }

  /** Total addressable sectors (rounded up from the base size). */
  get sectorCount(): number {
    return Math.ceil(this.baseSize / OS_SECTOR_SIZE);
  }

  /** Whether any sector has been written since the last `clearDirty`. */
  get isDirty(): boolean {
    return this.dirty;
  }
  clearDirty(): void {
    this.dirty = false;
  }

  // --- BlockBackend ------------------------------------------------------

  async readSectors(lba: number, count: number): Promise<Uint8Array> {
    const out = new Uint8Array(count * OS_SECTOR_SIZE);
    for (let i = 0; i < count; i++) {
      out.set(await this.readSector(lba + i), i * OS_SECTOR_SIZE);
    }
    return out;
  }

  writeSectors(lba: number, data: Uint8Array): void {
    if (data.length % OS_SECTOR_SIZE !== 0) {
      throw new Error(`BlockDevice: write not sector-aligned (${data.length} bytes)`);
    }
    const count = data.length / OS_SECTOR_SIZE;
    for (let i = 0; i < count; i++) {
      const sector = new Uint8Array(OS_SECTOR_SIZE);
      sector.set(data.subarray(i * OS_SECTOR_SIZE, (i + 1) * OS_SECTOR_SIZE));
      this.overlay.set(lba + i, sector);
    }
    this.dirty = true;
  }

  /** No-op here — durability is via `overlayEntries()` → `os/snapshot`. */
  flush(): void {
    /* persistence is driven by the host (snapshot/kill), not per-write */
  }

  // --- sector resolution -------------------------------------------------

  private async readSector(idx: number): Promise<Uint8Array> {
    const ov = this.overlay.get(idx);
    if (ov) return ov;
    return this.readBaseSector(idx);
  }

  private async readBaseSector(idx: number): Promise<Uint8Array> {
    const start = idx * OS_SECTOR_SIZE;
    if (start >= this.baseSize) return new Uint8Array(OS_SECTOR_SIZE); // past the base → zeros
    if (this.base) {
      const sector = new Uint8Array(OS_SECTOR_SIZE);
      sector.set(this.base.subarray(start, Math.min(start + OS_SECTOR_SIZE, this.base.length)));
      return sector;
    }
    // A `size`-only device (no base, no url) is a BLANK disk — unwritten sectors
    // within its capacity read as zeros, not a (nonexistent) base fetch.
    if (!this.url) return new Uint8Array(OS_SECTOR_SIZE);
    const cached = this.baseCache.get(idx);
    if (cached) return cached;
    const end = Math.min(start + OS_SECTOR_SIZE, this.baseSize) - 1; // inclusive
    const raw = await this.fetchRange(start, end);
    const sector = new Uint8Array(OS_SECTOR_SIZE);
    sector.set(raw.subarray(0, OS_SECTOR_SIZE));
    this.baseCache.set(idx, sector);
    return sector;
  }

  /**
   * Fetch an inclusive byte range of the base image. Encodes the range BOTH as
   * `?s=&e=` query params and the HTTP `Range` header (plan §3.5). Returns the raw
   * bytes (`end - start + 1` on a well-behaved server).
   */
  async fetchRange(start: number, end: number): Promise<Uint8Array> {
    if (!this.url) throw new Error(`BlockDevice("${this.name}"): no base url to fetch from`);
    const f = resolveFetch(this.fetchImpl);
    const sep = this.url.includes("?") ? "&" : "?";
    const url = `${this.url}${sep}s=${start}&e=${end}`;
    const res = await f(url, { headers: { Range: `bytes=${start}-${end}` } });
    if (!res.ok && res.status !== 206) {
      throw new Error(`BlockDevice("${this.name}"): base fetch ${res.status} for bytes ${start}-${end}`);
    }
    return new Uint8Array(await res.arrayBuffer());
  }

  // --- overlay (persistence) ---------------------------------------------

  /** The live copy-on-write overlay as `[sectorIndex, bytes]` pairs. */
  overlayEntries(): Array<[number, Uint8Array]> {
    return [...this.overlay.entries()].map(([idx, bytes]) => [idx, bytes] as [number, Uint8Array]);
  }

  /** Replace the overlay with `entries` (each padded/truncated to a sector). */
  loadOverlay(entries: Iterable<[number, Uint8Array]>): void {
    this.overlay.clear();
    for (const [idx, bytes] of entries) {
      const sector = new Uint8Array(OS_SECTOR_SIZE);
      sector.set(bytes.subarray(0, OS_SECTOR_SIZE));
      this.overlay.set(idx, sector);
    }
    this.dirty = false;
  }

  /** Discard all writes — the disk reverts to its immutable base. */
  reset(): void {
    this.overlay.clear();
    this.dirty = false;
  }
}

/** Build a `BlockDevice` from a declarative `OsBlockDeviceSpec`. */
export function deviceFromSpec(spec: OsBlockDeviceSpec, fetchImpl?: typeof fetch): BlockDevice {
  return new BlockDevice({ name: spec.name, base: spec.base, url: spec.url, size: spec.size, fetchImpl });
}
