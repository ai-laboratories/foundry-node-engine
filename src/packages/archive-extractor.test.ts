/**
 * archive-extractor tests (P11c) — pack→gzip→gunzip→untar round-trip + the
 * `package/`-strip extraction into the VFS (incl. the exec bit).
 */
import { describe, it, expect } from "vitest";
import { MemoryVolume } from "@/memory-volume";
import { packTar, packTarball, gunzip, untar, extractTarball } from "@/packages/archive-extractor";

const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b: Uint8Array) => new TextDecoder().decode(b);

describe("pack/untar round-trip", () => {
  it("preserves paths + bytes + mode", () => {
    const tar = packTar([
      { path: "package/index.js", bytes: enc("console.log(1)\n") },
      { path: "package/bin/cli.js", bytes: enc("#!/usr/bin/env node\n"), mode: 0o755 },
      { path: "package/lib", type: "directory" },
    ]);
    const entries = untar(tar);
    const file = entries.find((e) => e.path === "package/index.js")!;
    expect(dec(file.bytes)).toBe("console.log(1)\n");
    const cli = entries.find((e) => e.path === "package/bin/cli.js")!;
    expect(cli.mode & 0o111).toBeTruthy();
    expect(entries.some((e) => e.type === "directory" && e.path === "package/lib")).toBe(true);
  });

  it("gzip round-trips through gunzip", () => {
    const tgz = packTarball([{ path: "package/a.txt", bytes: enc("hello") }]);
    const entries = untar(gunzip(tgz));
    expect(dec(entries[0].bytes)).toBe("hello");
  });
});

describe("extractTarball", () => {
  it("strips the leading package/ dir and writes into the VFS", () => {
    const vol = new MemoryVolume();
    const tgz = packTarball([
      { path: "package/package.json", bytes: enc('{"name":"x","version":"1.0.0"}') },
      { path: "package/src/index.js", bytes: enc("module.exports = 42;\n") },
      { path: "package/bin/run.js", bytes: enc("#!/usr/bin/env node\n"), mode: 0o755 },
    ]);
    const written = extractTarball(tgz, "/app/node_modules/x", vol);
    expect(written).toContain("/app/node_modules/x/package.json");
    expect(vol.readFileSync("/app/node_modules/x/src/index.js", "utf8")).toBe("module.exports = 42;\n");
    expect(JSON.parse(vol.readFileSync("/app/node_modules/x/package.json", "utf8")).version).toBe("1.0.0");
    // the exec bit is preserved.
    expect(vol.statSync("/app/node_modules/x/bin/run.js").mode & 0o111).toBeTruthy();
  });

  it("handles a pax `path=` long-name header", () => {
    // Build a tar by hand-prepending a pax extended header for the next entry.
    const longName = "package/" + "n".repeat(120) + ".js";
    const body = enc("module.exports = 'long';\n");
    // pax record: "<len> path=<name>\n" where len counts itself.
    const rec = (kv: string) => {
      for (let len = kv.length + 4; ; len++) {
        const s = `${len} ${kv}\n`;
        if (s.length === len) return s;
      }
    };
    const paxData = enc(rec(`path=${longName}`));
    // pack a placeholder-named entry; the pax header overrides its path.
    const inner = packTar([{ path: "package/SHORT.js", bytes: body }]);
    // Prepend a pax 'x' header block + its data ahead of the inner archive's
    // first entry by re-packing: simplest is to assemble via untar+repack isn't
    // possible, so assert pax parsing via a crafted buffer.
    const BLOCK = 512;
    const header = new Uint8Array(BLOCK);
    header.set(enc("paxheader"), 0);
    // mode/size fields
    const writeOctal = (off: number, len: number, v: number) => header.set(enc(v.toString(8).padStart(len - 1, "0") + "\0"), off);
    writeOctal(100, 8, 0o644);
    writeOctal(124, 12, paxData.length);
    header[156] = "x".charCodeAt(0);
    header.set(enc("ustar\0"), 257);
    header.set(enc("00"), 263);
    header.set(enc("        "), 148);
    let sum = 0;
    for (const b of header) sum += b;
    header.set(enc(sum.toString(8).padStart(6, "0") + "\0 "), 148);
    const paxBlock = new Uint8Array(BLOCK);
    paxBlock.set(paxData);
    const crafted = new Uint8Array(header.length + paxBlock.length + inner.length);
    crafted.set(header, 0);
    crafted.set(paxBlock, BLOCK);
    crafted.set(inner, BLOCK * 2);

    const entries = untar(crafted);
    const file = entries.find((e) => e.type === "file")!;
    expect(file.path).toBe(longName); // pax path= overrode the SHORT.js name
    expect(dec(file.bytes)).toBe("module.exports = 'long';\n");
  });
});
