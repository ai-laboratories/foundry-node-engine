/**
 * createRollup: @rollup/browser has no fs, so bundle.write() must persist the
 * generated chunks to the VFS (else Vite/Nitro's build throws "Cannot access the
 * file system (via fs.mkdir)"). We stub the CDN bundle to assert the write path.
 */
import { describe, it, expect, vi } from "vitest";
import { MemoryVolume } from "@/memory-volume";
import { createRollup } from "@/polyfills/rollup";

// Stub the lazy CDN import so the test is offline and deterministic.
vi.mock("@/constants/cdn-urls", async (orig) => {
  const real = (await orig()) as Record<string, unknown>;
  return {
    ...real,
    cdnImport: async () => ({
      rollup: async () => ({
        cache: null, watchFiles: [], closed: false, close: () => {},
        generate: async (o: { dir?: string; file?: string }) => ({
          output: [
            { type: "chunk", fileName: "entry.js", code: "console.log(1)", map: { toString: () => "{}" } },
            { type: "asset", fileName: "style.css", source: "a{}" },
          ],
        }),
      }),
    }),
  };
});

describe("createRollup VFS write", () => {
  it("bundle.write({dir}) persists chunks + assets + maps to the volume", async () => {
    const vol = new MemoryVolume();
    vol.mkdirSync("/app", { recursive: true });
    const r = createRollup(vol, () => "/app", () => null);
    const bundle = (await r.rollup({ input: "/app/main.js" })) as { write: (o: unknown) => Promise<unknown> };
    await bundle.write({ dir: "dist" });
    expect(new TextDecoder().decode(vol.readFileSync("/app/dist/entry.js") as Uint8Array)).toBe("console.log(1)");
    expect(new TextDecoder().decode(vol.readFileSync("/app/dist/entry.js.map") as Uint8Array)).toBe("{}");
    expect(new TextDecoder().decode(vol.readFileSync("/app/dist/style.css") as Uint8Array)).toBe("a{}");
  });
});
