/**
 * P14d — WebContainer API-surface parity.
 * =======================================
 *
 * Each public surface method + event, 1:1:
 *   - `export({ format })` in json / binary / zip (binary round-trips; zip is a
 *     real PKZIP archive — PK headers + EOCD + the file names present)
 *   - `reloadPreview(iframe)` (contentWindow.location.reload, else re-assign src)
 *   - events: `server-ready` (port, url) · `port` (open|close, url) · `preview-message`
 */
import { describe, it, expect } from "vitest";
import { inflate } from "pako";
import { FoundryNodeEngine } from "@/sdk/foundry-node-engine";

// Find a little-endian 4-byte signature anywhere in a buffer (zip record check).
function hasSig(buf: Uint8Array, sig: number): boolean {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  for (let i = 0; i + 4 <= buf.length; i++) if (dv.getUint32(i, true) === sig) return true;
  return false;
}

describe("P14d — WebContainer API-surface parity", () => {
  it("export() — json, binary (round-trips), and a real zip", async () => {
    const fp = await FoundryNodeEngine.boot({ files: { "/app/index.js": "console.log(1)", "/app/readme.md": "# hi" } });

    const json = fp.export({ format: "json" }) as string;
    expect(typeof json).toBe("string");
    expect(JSON.parse(json).entries.some((e: { path: string }) => e.path === "/app/index.js")).toBe(true);

    const bin = fp.export({ format: "binary" }) as Uint8Array;
    expect(bin).toBeInstanceOf(Uint8Array);
    const round = JSON.parse(new TextDecoder().decode(inflate(bin))); // pako round-trip
    expect(round.entries.some((e: { path: string }) => e.path === "/app/readme.md")).toBe(true);

    const zip = fp.export({ format: "zip" }) as Uint8Array;
    expect(zip[0]).toBe(0x50); // 'P'
    expect(zip[1]).toBe(0x4b); // 'K'
    expect(hasSig(zip, 0x04034b50)).toBe(true); // a local file header
    expect(hasSig(zip, 0x02014b50)).toBe(true); // central directory
    expect(hasSig(zip, 0x06054b50)).toBe(true); // end of central directory
    expect(new TextDecoder().decode(zip)).toContain("app/index.js"); // name in the archive

    // default format is json
    expect(typeof fp.export()).toBe("string");
    fp.dispose();
  });

  it("export() excludes node_modules by default", async () => {
    const fp = await FoundryNodeEngine.boot({ files: { "/app/a.js": "1", "/app/node_modules/x/index.js": "2" } });
    const snap = JSON.parse(fp.export({ format: "json" }) as string);
    expect(snap.entries.some((e: { path: string }) => e.path === "/app/a.js")).toBe(true);
    expect(snap.entries.some((e: { path: string }) => e.path.includes("node_modules"))).toBe(false);
    fp.dispose();
  });

  it("reloadPreview() — reloads via contentWindow, else re-assigns src", async () => {
    const fp = await FoundryNodeEngine.boot({});
    let reloaded = false;
    fp.reloadPreview({ contentWindow: { location: { reload: () => (reloaded = true) } } });
    expect(reloaded).toBe(true);
    const iframe = { contentWindow: null, src: "http://x/__fp__/p/3000/" };
    fp.reloadPreview(iframe); // no reachable contentWindow → re-assign src (no throw)
    expect(iframe.src).toBe("http://x/__fp__/p/3000/");
    fp.dispose();
  });

  it("emits server-ready(port,url) + port(open) + port(close)", async () => {
    const fp = await FoundryNodeEngine.boot({
      files: { "/app/s.js": `const http=require('http'); const s=http.createServer((_q,r)=>r.end('ok')); s.listen(4321); setTimeout(()=>s.close(), 40);` },
    });
    const ready: Array<[number, string]> = [];
    const ports: Array<[number, string]> = [];
    fp.on("server-ready", (p: number, url: string) => ready.push([p, url]));
    fp.on("port", (p: number, type: string) => ports.push([p, type]));
    fp.run("/app/s.js");
    await new Promise((r) => setTimeout(r, 200));

    expect(ready[0][0]).toBe(4321);
    expect(ready[0][1]).toContain("/__fp__/p/4321/"); // server-ready carries the preview url
    expect(ports.some(([p, t]) => p === 4321 && t === "open")).toBe(true);
    expect(ports.some(([p, t]) => p === 4321 && t === "close")).toBe(true);
    fp.dispose();
  });

  it("preview-message — deliverPreviewMessage re-emits iframe postMessages", async () => {
    const fp = await FoundryNodeEngine.boot({});
    const msgs: Array<{ type?: string }> = [];
    fp.on("preview-message", (d: { type?: string }) => msgs.push(d));
    fp.deliverPreviewMessage({ __fp: true, type: "console", level: "log", args: ["hi"] });
    expect(msgs.length).toBe(1);
    expect(msgs[0].type).toBe("console");
    fp.dispose();
  });
});
