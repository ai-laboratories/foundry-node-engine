/**
 * Tests for the commands added on top of the original P10 set:
 * file-ops (stat/du/truncate/cmp/tee/tree), text (nl/base64), and the misc/data
 * group (clear/date/whoami/hostname/seq/help/diff/gzip/gunzip). Driven through a
 * real Shell so quoting/pipes/redirects are exercised end-to-end.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { MemoryVolume } from "@/memory-volume";
import { Shell } from "@/shell/shell";
import { registerShellCommands } from "@/shell/commands";

const dec = (b: Uint8Array) => new TextDecoder().decode(b);

let vol: MemoryVolume;
let sh: Shell;

beforeEach(() => {
  vol = new MemoryVolume();
  vol.mkdirSync("/app/sub", { recursive: true });
  vol.writeFileSync("/app/a.txt", "alpha\nbeta\n"); // 11 bytes
  vol.writeFileSync("/app/b.txt", "alpha\nGAMMA\n"); // 12 bytes
  vol.writeFileSync("/app/sub/c.txt", "gamma\n"); // 6 bytes
  sh = new Shell(vol, { cwd: "/app", env: { USER: "vasile", HOSTNAME: "flowfoundry" } });
  registerShellCommands(sh, { now: () => 1_700_000_000_000 }); // fixed clock for `date`
});

describe("file-ops additions", () => {
  it("stat reports size + type", async () => {
    const r = await sh.exec("stat a.txt");
    expect(r.stdout).toContain("Size: 11");
    expect(r.stdout).toContain("regular file");
    expect(r.exitCode).toBe(0);
  });

  it("du sums a directory tree", async () => {
    expect((await sh.exec("du .")).stdout).toBe("29\t.\n");
  });

  it("truncate sets the file size (cut + zero-extend)", async () => {
    await sh.exec("truncate -s 3 a.txt");
    expect(vol.readFileSync("/app/a.txt").length).toBe(3);
    await sh.exec("truncate -s 5 a.txt");
    expect(vol.readFileSync("/app/a.txt").length).toBe(5);
  });

  it("cmp detects a difference and is silent when identical", async () => {
    const diff = await sh.exec("cmp a.txt b.txt");
    expect(diff.exitCode).toBe(1);
    expect(diff.stderr).toContain("differ");
    await sh.exec("cp a.txt a2.txt");
    const same = await sh.exec("cmp a.txt a2.txt");
    expect(same.exitCode).toBe(0);
    expect(same.stdout).toBe("");
  });

  it("tee writes stdin to a file and passes it through", async () => {
    const r = await sh.exec("echo hello | tee out.txt");
    expect(r.stdout).toBe("hello\n");
    expect(dec(vol.readFileSync("/app/out.txt"))).toBe("hello\n");
  });

  it("tree renders a directory tree + a summary", async () => {
    const r = await sh.exec("tree .");
    expect(r.stdout).toContain("├── a.txt");
    expect(r.stdout).toContain("└── sub");
    expect(r.stdout).toContain("c.txt");
    expect(r.stdout).toContain("1 directory, 3 files");
  });
});

describe("text additions", () => {
  it("nl numbers lines", async () => {
    expect((await sh.exec("nl a.txt")).stdout).toBe("     1\talpha\n     2\tbeta\n");
  });

  it("base64 encodes and decodes (round-trip)", async () => {
    const enc = await sh.exec("echo hi | base64");
    expect(enc.stdout.trim()).toBe("aGkK"); // base64 of "hi\n"
    const back = await sh.exec("echo aGkK | base64 -d");
    expect(back.stdout).toBe("hi\n");
  });
});

describe("misc / data", () => {
  it("seq generates a range, with optional step", async () => {
    expect((await sh.exec("seq 1 3")).stdout).toBe("1\n2\n3\n");
    expect((await sh.exec("seq 0 2 6")).stdout).toBe("0\n2\n4\n6\n");
  });

  it("whoami / hostname read the env", async () => {
    expect((await sh.exec("whoami")).stdout).toBe("vasile\n");
    expect((await sh.exec("hostname")).stdout).toBe("flowfoundry\n");
  });

  it("date uses the injected clock", async () => {
    expect((await sh.exec("date")).stdout).toContain("2023");
  });

  it("clear emits the clear-screen escape", async () => {
    expect((await sh.exec("clear")).stdout).toContain("\x1b[2J");
  });

  it("help lists commands in two columns (builtins merged) with no over-long lines", async () => {
    const r = await sh.exec("help");
    expect(r.stdout).toContain("commands:");
    expect(r.stdout).toContain("gzip");
    expect(r.stdout).toContain("diff");
    expect(r.stdout).toContain("cd"); // builtins are merged in
    expect(r.stdout).toMatch(/\n {2}gzip\s{2,}compress a file/); // name left, description right
    for (const line of r.stdout.split("\n")) expect(line.length).toBeLessThanOrEqual(78); // fits a terminal
  });

  it("diff shows a unified diff (exit 1) and is silent when identical (exit 0)", async () => {
    const d = await sh.exec("diff a.txt b.txt");
    expect(d.exitCode).toBe(1);
    expect(d.stdout).toContain("GAMMA");
    await sh.exec("cp a.txt a3.txt");
    const same = await sh.exec("diff a.txt a3.txt");
    expect(same.exitCode).toBe(0);
    expect(same.stdout).toBe("");
  });

  it("gzip then gunzip round-trips a file", async () => {
    const orig = dec(vol.readFileSync("/app/a.txt"));
    const g = await sh.exec("gzip a.txt");
    expect(g.exitCode).toBe(0);
    expect(vol.existsSync("/app/a.txt")).toBe(false); // removed without -k
    expect(vol.existsSync("/app/a.txt.gz")).toBe(true);
    await sh.exec("gunzip a.txt.gz");
    expect(dec(vol.readFileSync("/app/a.txt"))).toBe(orig);
  });

  it("gzip -k keeps the original", async () => {
    await sh.exec("gzip -k b.txt");
    expect(vol.existsSync("/app/b.txt")).toBe(true);
    expect(vol.existsSync("/app/b.txt.gz")).toBe(true);
  });
});
