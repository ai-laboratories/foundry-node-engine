/**
 * git porcelain tests (P10c) — init/config/add/commit/status/log/diff/branch/
 * checkout/tag/cat-file/rev-parse/ls-files/reset/merge, driven through a Shell.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { MemoryVolume } from "@/memory-volume";
import { Shell } from "@/shell/shell";
import { FILE_OPS } from "@/shell/commands/file-ops";
import { makeGit } from "@/shell/git/git-command";

let vol: MemoryVolume;
let sh: Shell;
let clock: number;

async function commitFile(name: string, content: string, msg: string) {
  vol.writeFileSync(`/repo/${name}`, content);
  await sh.exec(`git add ${name}`);
  return sh.exec(`git commit -m "${msg}"`);
}

beforeEach(async () => {
  vol = new MemoryVolume();
  vol.mkdirSync("/repo", { recursive: true });
  clock = 1_700_000_000_000;
  sh = new Shell(vol, { cwd: "/repo" });
  sh.registerCommands(FILE_OPS);
  sh.registerCommand("git", makeGit({ now: () => (clock += 1000) }));
  await sh.exec("git init");
  await sh.exec('git config user.name "Tester"');
  await sh.exec('git config user.email "t@x.io"');
});

describe("init + config", () => {
  it("creates .git and a default main branch", async () => {
    expect(vol.existsSync("/repo/.git/HEAD")).toBe(true);
    expect((await sh.exec("git rev-parse --abbrev-ref HEAD")).stdout.trim()).toBe("main");
  });
  it("config get/list", async () => {
    expect((await sh.exec("git config user.name")).stdout.trim()).toBe("Tester");
    expect((await sh.exec("git config --list")).stdout).toContain("user.email=t@x.io");
  });
});

describe("add + status + commit", () => {
  it("untracked → staged → committed", async () => {
    vol.writeFileSync("/repo/a.txt", "alpha\n");
    expect((await sh.exec("git status -s")).stdout).toBe("?? a.txt\n");
    await sh.exec("git add a.txt");
    expect((await sh.exec("git status -s")).stdout).toBe("A  a.txt\n");
    const c = await sh.exec('git commit -m "first"');
    expect(c.stdout).toMatch(/\[main [0-9a-f]{7}\] first/);
    expect((await sh.exec("git status")).stdout).toContain("working tree clean");
  });
  it("commit with nothing staged fails", async () => {
    expect((await sh.exec('git commit -m "x"')).exitCode).toBe(1);
  });
  it("ls-files lists the index", async () => {
    await commitFile("a.txt", "a\n", "a");
    await commitFile("b.txt", "b\n", "b");
    expect((await sh.exec("git ls-files")).stdout.trim().split("\n").sort()).toEqual(["a.txt", "b.txt"]);
  });
});

describe("log", () => {
  it("shows commits newest-first", async () => {
    await commitFile("a.txt", "a\n", "first");
    await commitFile("b.txt", "b\n", "second");
    const log = await sh.exec("git log --oneline");
    const lines = log.stdout.trim().split("\n");
    expect(lines[0]).toContain("second");
    expect(lines[1]).toContain("first");
  });
});

describe("diff", () => {
  it("--cached shows staged changes vs HEAD", async () => {
    await commitFile("a.txt", "one\n", "init");
    vol.writeFileSync("/repo/a.txt", "one\ntwo\n");
    await sh.exec("git add a.txt");
    const d = await sh.exec("git diff --cached");
    expect(d.stdout).toContain("+two");
    expect(d.stdout).toContain("diff --git a/a.txt b/a.txt");
  });
  it("worktree diff shows unstaged edits", async () => {
    await commitFile("a.txt", "one\n", "init");
    vol.writeFileSync("/repo/a.txt", "ONE\n");
    expect((await sh.exec("git diff")).stdout).toContain("+ONE");
  });
});

describe("branch + checkout + tag", () => {
  it("creates, lists, switches branches and isolates commits", async () => {
    await commitFile("a.txt", "a\n", "base");
    await sh.exec("git checkout -b feature");
    expect((await sh.exec("git branch")).stdout).toContain("* feature");
    await commitFile("f.txt", "f\n", "feature work");
    expect(vol.existsSync("/repo/f.txt")).toBe(true);

    await sh.exec("git checkout main");
    // f.txt only exists on the feature branch.
    expect(vol.existsSync("/repo/f.txt")).toBe(false);
    await sh.exec("git checkout feature");
    expect(vol.existsSync("/repo/f.txt")).toBe(true);
  });
  it("tag creates + lists", async () => {
    await commitFile("a.txt", "a\n", "base");
    await sh.exec("git tag v1.0");
    expect((await sh.exec("git tag")).stdout).toContain("v1.0");
  });
});

describe("cat-file + hash-object + rev-parse", () => {
  it("hash-object -w stores a blob; cat-file -p reads it", async () => {
    vol.writeFileSync("/repo/x.txt", "content\n");
    const sha = (await sh.exec("git hash-object -w x.txt")).stdout.trim();
    expect((await sh.exec(`git cat-file -t ${sha}`)).stdout.trim()).toBe("blob");
    expect((await sh.exec(`git cat-file -p ${sha}`)).stdout).toBe("content\n");
  });
  it("rev-parse HEAD resolves the tip", async () => {
    await commitFile("a.txt", "a\n", "c");
    expect((await sh.exec("git rev-parse HEAD")).stdout.trim()).toMatch(/^[0-9a-f]{40}$/);
  });
});

describe("reset + merge (fast-forward)", () => {
  it("reset --hard restores the working tree", async () => {
    await commitFile("a.txt", "first\n", "c1");
    const firstSha = (await sh.exec("git rev-parse HEAD")).stdout.trim();
    await commitFile("a.txt", "second\n", "c2");
    await sh.exec(`git reset --hard ${firstSha}`);
    expect(vol.readFileSync("/repo/a.txt", "utf8")).toBe("first\n");
    expect((await sh.exec("git log --oneline")).stdout.trim().split("\n").length).toBe(1);
  });
  it("fast-forward merge advances main to the feature tip", async () => {
    await commitFile("a.txt", "a\n", "base");
    await sh.exec("git checkout -b feature");
    await commitFile("b.txt", "b\n", "feat");
    const featSha = (await sh.exec("git rev-parse HEAD")).stdout.trim();
    await sh.exec("git checkout main");
    const m = await sh.exec("git merge feature");
    expect(m.stdout).toContain("Fast-forward");
    expect((await sh.exec("git rev-parse HEAD")).stdout.trim()).toBe(featSha);
    expect(vol.existsSync("/repo/b.txt")).toBe(true);
  });
});

describe("rm", () => {
  it("removes a tracked file from index + worktree", async () => {
    await commitFile("a.txt", "a\n", "c");
    await sh.exec("git rm a.txt");
    expect(vol.existsSync("/repo/a.txt")).toBe(false);
    expect((await sh.exec("git status -s")).stdout).toContain("D  a.txt");
  });
});
