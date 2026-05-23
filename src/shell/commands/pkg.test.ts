/**
 * pkg tests (P10b) — npm/pnpm/yarn/bun front-ends + the installer seam.
 * `run`/`init`/`ls`/version work without a registry; `install` delegates to
 * the (late-bound) installer and fails loudly until one is set.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { MemoryVolume } from "@/memory-volume";
import { Shell } from "@/shell/shell";
import { packageManagers } from "@/shell/commands/pkg";
import type { CommandDeps } from "@/shell/commands/deps";

let vol: MemoryVolume;
let sh: Shell;
let deps: CommandDeps;

beforeEach(() => {
  vol = new MemoryVolume();
  vol.mkdirSync("/app", { recursive: true });
  vol.writeFileSync(
    "/app/package.json",
    JSON.stringify({ name: "demo", version: "1.0.0", scripts: { build: "echo built", prebuild: "echo pre", test: "echo tested" }, dependencies: { left: "1.0.0" } }, null, 2),
  );
  deps = {};
  sh = new Shell(vol, { cwd: "/app" });
  sh.registerCommands(packageManagers(deps));
});

describe("version + init + ls", () => {
  it("reports a version", async () => {
    expect((await sh.exec("npm --version")).stdout).toMatch(/^\d+\.\d+\.\d+/);
    expect((await sh.exec("pnpm --version")).stdout).toMatch(/^\d+\./);
  });
  it("init creates a package.json", async () => {
    vol.mkdirSync("/fresh", { recursive: true });
    const fresh = new Shell(vol, { cwd: "/fresh" });
    fresh.registerCommands(packageManagers(deps));
    await fresh.exec("npm init");
    expect(JSON.parse(vol.readFileSync("/fresh/package.json", "utf8")).name).toBe("fresh");
  });
  it("ls lists dependencies", async () => {
    const r = await sh.exec("npm ls");
    expect(r.stdout).toContain("demo@1.0.0");
    expect(r.stdout).toContain("left@1.0.0");
  });
});

describe("run scripts", () => {
  it("npm run build runs pre+main hooks via the shell", async () => {
    const r = await sh.exec("npm run build");
    expect(r.stdout).toBe("pre\nbuilt\n");
  });
  it("pnpm <script> runs without the run verb", async () => {
    expect((await sh.exec("pnpm test")).stdout).toBe("tested\n");
  });
  it("npm test (lifecycle alias) works", async () => {
    expect((await sh.exec("npm test")).stdout).toBe("tested\n");
  });
  it("missing script fails", async () => {
    expect((await sh.exec("npm run nope")).exitCode).toBe(1);
  });
});

describe("install seam", () => {
  it("fails loudly with no installer (P11 not loaded)", async () => {
    const r = await sh.exec("npm install lodash");
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain("installer not available");
  });
  it("delegates to a late-bound installer", async () => {
    const calls: Array<{ packages: string[]; dev: boolean }> = [];
    deps.installer = {
      install: async ({ packages, dev, onLog }) => {
        calls.push({ packages, dev });
        onLog(`added ${packages.length} package(s)`);
      },
    };
    const r = await sh.exec("npm install lodash -D");
    expect(r.exitCode).toBe(0);
    expect(calls).toEqual([{ packages: ["lodash"], dev: true }]);
    expect(r.stdout).toContain("added 1 package(s)");
  });
  it("yarn add maps to install", async () => {
    const seen: string[][] = [];
    deps.installer = { install: async ({ packages, onLog }) => { seen.push(packages); onLog("ok"); } };
    await sh.exec("yarn add react react-dom");
    expect(seen).toEqual([["react", "react-dom"]]);
  });
});
