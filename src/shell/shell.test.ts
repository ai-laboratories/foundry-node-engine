/**
 * Shell core tests (P9b) — builtins, the interpreter, expansion, redirects,
 * pipes, &&/||/;, subshells, command substitution, globbing, and completion.
 * Driven against a real MemoryVolume with a couple of registered test commands.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { MemoryVolume } from "@/memory-volume";
import { Shell } from "@/shell/shell";
import { ok } from "@/shell/shell-types";

function makeShell() {
  const vol = new MemoryVolume();
  const sh = new Shell(vol, { cwd: "/app", env: { HOME: "/home/user" } });
  // Register a couple of external commands so dispatch + pipes are testable.
  sh.registerCommand("cat", (args, ctx) => {
    if (args.length === 0) return ok(ctx.stdin);
    return ok(args.map((p) => new TextDecoder().decode(ctx.readFile(p))).join(""));
  });
  sh.registerCommand("upper", (_args, ctx) => ok(ctx.stdin.toUpperCase()));
  sh.registerCommand("wc-l", (_args, ctx) => ok(String(ctx.stdin.split("\n").filter(Boolean).length) + "\n"));
  return { vol, sh };
}

describe("builtins", () => {
  let vol: MemoryVolume, sh: Shell;
  beforeEach(() => ({ vol, sh } = makeShell()));

  it("echo + pwd + cd", async () => {
    expect((await sh.exec("echo hello world")).stdout).toBe("hello world\n");
    expect((await sh.exec("pwd")).stdout).toBe("/app\n");
    vol.mkdirSync("/app/sub", { recursive: true });
    await sh.exec("cd sub");
    expect(sh.cwd).toBe("/app/sub");
    expect((await sh.exec("cd /nope")).exitCode).not.toBe(0);
  });

  it("export / env / unset", async () => {
    await sh.exec("export FOO=bar");
    expect(sh.env.FOO).toBe("bar");
    expect((await sh.exec("env")).stdout).toContain("FOO=bar");
    await sh.exec("unset FOO");
    expect(sh.env.FOO).toBeUndefined();
  });

  it("true/false set exit code; exit stops the script", async () => {
    expect((await sh.exec("true")).exitCode).toBe(0);
    expect((await sh.exec("false")).exitCode).toBe(1);
    expect((await sh.exec("exit 5")).exitCode).toBe(5);
  });

  it("alias expands the command name", async () => {
    await sh.exec("alias ll='echo aliased'");
    expect((await sh.exec("ll")).stdout).toBe("aliased\n");
  });
});

describe("expansion", () => {
  let sh: Shell;
  beforeEach(() => ({ sh } = makeShell()));

  it("$VAR and ${VAR}", async () => {
    await sh.exec("export NAME=world");
    expect((await sh.exec("echo hi $NAME")).stdout).toBe("hi world\n");
    expect((await sh.exec("echo ${NAME}!")).stdout).toBe("world!\n");
  });
  it("single quotes are literal; double quotes expand", async () => {
    await sh.exec("export X=v");
    expect((await sh.exec("echo '$X'")).stdout).toBe("$X\n");
    expect((await sh.exec('echo "$X"')).stdout).toBe("v\n");
  });
  it("$? reflects the last exit code", async () => {
    await sh.exec("false");
    expect((await sh.exec("echo $?")).stdout).toBe("1\n");
  });
  it("command substitution $(...) and backticks", async () => {
    expect((await sh.exec("echo $(echo nested)")).stdout).toBe("nested\n");
    expect((await sh.exec("echo `echo back`")).stdout).toBe("back\n");
  });
  it("~ expands to HOME", async () => {
    expect((await sh.exec("echo ~/x")).stdout).toBe("/home/user/x\n");
  });
});

describe("pipes / and-or / redirects", () => {
  let vol: MemoryVolume, sh: Shell;
  beforeEach(() => ({ vol, sh } = makeShell()));

  it("pipes stdout into the next command", async () => {
    expect((await sh.exec("echo hi | upper")).stdout).toBe("HI\n");
    expect((await sh.exec("echo 'a\\nb\\nc' | wc-l")).stdout).toBe("1\n"); // literal, one line
  });
  it("&& and || short-circuit on exit code", async () => {
    expect((await sh.exec("true && echo yes")).stdout).toBe("yes\n");
    expect((await sh.exec("false && echo no")).stdout).toBe("");
    expect((await sh.exec("false || echo recovered")).stdout).toBe("recovered\n");
  });
  it("; runs sequentially", async () => {
    expect((await sh.exec("echo a; echo b")).stdout).toBe("b\n"); // last command's stdout
  });
  it("> writes, >> appends, < reads", async () => {
    await sh.exec("echo first > /app/f.txt");
    expect(new TextDecoder().decode(vol.readFileSync("/app/f.txt"))).toBe("first\n");
    await sh.exec("echo second >> /app/f.txt");
    expect(new TextDecoder().decode(vol.readFileSync("/app/f.txt"))).toBe("first\nsecond\n");
    expect((await sh.exec("cat < /app/f.txt")).stdout).toBe("first\nsecond\n");
  });
});

describe("globbing + subshell", () => {
  let vol: MemoryVolume, sh: Shell;
  beforeEach(() => ({ vol, sh } = makeShell()));

  it("* globs files in the cwd", async () => {
    vol.writeFileSync("/app/a.js", "1");
    vol.writeFileSync("/app/b.js", "2");
    vol.writeFileSync("/app/c.txt", "3");
    expect((await sh.exec("echo *.js")).stdout).toBe("a.js b.js\n");
  });
  it("subshell cd does not change the parent cwd", async () => {
    vol.mkdirSync("/app/x", { recursive: true });
    await sh.exec("(cd x)");
    expect(sh.cwd).toBe("/app"); // unchanged
  });
});

describe("completion", () => {
  it("completes command names then paths", async () => {
    const { vol, sh } = makeShell();
    vol.writeFileSync("/app/readme.md", "x");
    vol.mkdirSync("/app/src", { recursive: true });
    expect(sh.complete("ex").candidates).toContain("export");
    const paths = sh.complete("cat re");
    expect(paths.candidates).toContain("readme.md");
    expect(sh.complete("cat s").candidates).toContain("src/");
  });
});
