/**
 * file-ops tests (P10a) — ls/cat/cp/mv/rm/mkdir/touch/ln/chmod through a Shell.
 * Drives the real parser+interpreter so quoting/redirects/globs are exercised.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { MemoryVolume } from "@/memory-volume";
import { Shell } from "@/shell/shell";
import { FILE_OPS } from "@/shell/commands/file-ops";

let vol: MemoryVolume;
let sh: Shell;

beforeEach(() => {
  vol = new MemoryVolume();
  vol.mkdirSync("/app", { recursive: true });
  vol.writeFileSync("/app/a.txt", "alpha\n");
  vol.writeFileSync("/app/b.txt", "beta\n");
  vol.mkdirSync("/app/sub", { recursive: true });
  vol.writeFileSync("/app/sub/c.txt", "gamma\n");
  sh = new Shell(vol, { cwd: "/app" });
  sh.registerCommands(FILE_OPS);
});

describe("ls", () => {
  it("lists a directory sorted", async () => {
    const r = await sh.exec("ls");
    expect(r.stdout).toBe("a.txt\nb.txt\nsub\n");
    expect(r.exitCode).toBe(0);
  });
  it("-a shows dotfiles + . ..", async () => {
    vol.writeFileSync("/app/.hidden", "x");
    const r = await sh.exec("ls -a");
    expect(r.stdout).toContain(".hidden");
    expect(r.stdout).toContain(".\n");
  });
  it("-l shows a permission column + size", async () => {
    const r = await sh.exec("ls -l");
    expect(r.stdout).toMatch(/-rw.+a\.txt/);
    expect(r.stdout).toMatch(/d.+sub/);
  });
  it("errors on a missing path (exit 2)", async () => {
    const r = await sh.exec("ls nope");
    expect(r.exitCode).toBe(2);
    expect(r.stderr).toContain("No such file");
  });
});

describe("cat / redirects", () => {
  it("concatenates files", async () => {
    const r = await sh.exec("cat a.txt b.txt");
    expect(r.stdout).toBe("alpha\nbeta\n");
  });
  it("reads stdin when no args (pipeline)", async () => {
    const r = await sh.exec("cat a.txt | cat");
    expect(r.stdout).toBe("alpha\n");
  });
  it("> writes and >> appends over the VFS", async () => {
    await sh.exec("cat a.txt > out.txt");
    await sh.exec("cat b.txt >> out.txt");
    expect(vol.readFileSync("/app/out.txt", "utf8")).toBe("alpha\nbeta\n");
  });
});

describe("mkdir / touch / rm / rmdir", () => {
  it("mkdir -p creates nested dirs", async () => {
    await sh.exec("mkdir -p x/y/z");
    expect(vol.statSync("/app/x/y/z").isDirectory()).toBe(true);
  });
  it("touch creates an empty file", async () => {
    await sh.exec("touch new.txt");
    expect(vol.readFileSync("/app/new.txt", "utf8")).toBe("");
  });
  it("rm removes a file; -r removes a tree", async () => {
    await sh.exec("rm a.txt");
    expect(vol.existsSync("/app/a.txt")).toBe(false);
    const dir = await sh.exec("rm sub");
    expect(dir.exitCode).toBe(1); // refuses a dir without -r
    await sh.exec("rm -r sub");
    expect(vol.existsSync("/app/sub")).toBe(false);
  });
  it("rm -f on a missing file is silent success", async () => {
    const r = await sh.exec("rm -f ghost");
    expect(r.exitCode).toBe(0);
    expect(r.stderr).toBe("");
  });
});

describe("cp / mv / ln / chmod", () => {
  it("cp copies a file", async () => {
    await sh.exec("cp a.txt copy.txt");
    expect(vol.readFileSync("/app/copy.txt", "utf8")).toBe("alpha\n");
  });
  it("cp -r copies a tree into a dir", async () => {
    await sh.exec("mkdir dest");
    await sh.exec("cp -r sub dest");
    expect(vol.readFileSync("/app/dest/sub/c.txt", "utf8")).toBe("gamma\n");
  });
  it("mv renames", async () => {
    await sh.exec("mv a.txt renamed.txt");
    expect(vol.existsSync("/app/a.txt")).toBe(false);
    expect(vol.readFileSync("/app/renamed.txt", "utf8")).toBe("alpha\n");
  });
  it("ln -s creates a symlink", async () => {
    await sh.exec("ln -s a.txt link.txt");
    expect(vol.lstatSync("/app/link.txt").isSymbolicLink()).toBe(true);
  });
  it("chmod sets the executable bit (observable in stat)", async () => {
    await sh.exec("chmod 755 a.txt");
    expect(vol.statSync("/app/a.txt").mode & 0o111).toBeTruthy();
  });
});
