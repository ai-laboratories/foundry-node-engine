/**
 * DualTerminal — the M3 dual-model I/O mux (FNE shell ↔ FoundryOS), with fakes.
 */
import { describe, it, expect } from "vitest";
import { DualTerminal, registerOsCommand } from "@/sdk/dual-terminal";

function fakeShell() {
  const writes: string[] = [];
  const commands: Record<string, (a: string[]) => unknown> = {};
  let emit: (s: string) => void = () => {};
  return {
    writes,
    commands,
    emitOutput: (s: string) => emit(s),
    write: (d: string) => writes.push(d),
    onData: (cb: (s: string) => void) => void (emit = cb),
    registerCommand: (n: string, h: (a: string[]) => unknown) => void (commands[n] = h),
  };
}
function fakeOs() {
  const stdin: Array<string | Uint8Array> = [];
  let onOut: (c: Uint8Array) => void = () => {};
  let onEx: (c: number) => void = () => {};
  return {
    stdin,
    emitStdout: (s: string) => onOut(new TextEncoder().encode(s)),
    fireExit: () => onEx(0),
    writeStdin: (d: string | Uint8Array) => void stdin.push(d),
    onStdout: (cb: (c: Uint8Array) => void) => ((onOut = cb), () => void (onOut = () => {})),
    onExit: (cb: (c: number) => void) => void (onEx = cb),
    kill: () => {},
  };
}

describe("DualTerminal (dual model)", () => {
  it("routes I/O to the FNE shell by default", () => {
    const out: string[] = [];
    const shell = fakeShell();
    const dual = new DualTerminal({ out: (s) => out.push(s), shell });
    expect(dual.active).toBe("shell");
    dual.input("ls\n");
    expect(shell.writes).toEqual(["ls\n"]);
    shell.emitOutput("file1 file2");
    expect(out.join("")).toContain("file1 file2");
  });

  it("attachOs routes keystrokes to the OS and OS stdout to the screen", () => {
    const out: string[] = [];
    const shell = fakeShell();
    const os = fakeOs();
    const dual = new DualTerminal({ out: (s) => out.push(s), shell });
    dual.attachOs(os);
    expect(dual.active).toBe("os");
    dual.input("uname -a\n");
    expect(os.stdin).toEqual(["uname -a\n"]);
    expect(shell.writes).toEqual([]); // the shell did NOT receive it
    os.emitStdout("riscv64");
    expect(out.join("")).toContain("riscv64");
    // the shell's output is suppressed while the OS is active
    out.length = 0;
    shell.emitOutput("ghost");
    expect(out.join("")).not.toContain("ghost");
  });

  it("Ctrl-] detaches back to the shell", () => {
    const shell = fakeShell();
    const os = fakeOs();
    const dual = new DualTerminal({ out: () => {}, shell });
    dual.attachOs(os);
    dual.input("\x1d"); // Ctrl-]
    expect(dual.active).toBe("shell");
    dual.input("echo hi\n");
    expect(shell.writes).toContain("echo hi\n");
    expect(os.stdin).not.toContain("echo hi\n");
  });

  it("the OS halting returns control to the shell", () => {
    const shell = fakeShell();
    const os = fakeOs();
    const dual = new DualTerminal({ out: () => {}, shell });
    dual.attachOs(os);
    os.fireExit();
    expect(dual.active).toBe("shell");
  });

  it("registerOsCommand wires an `os`/`linux` command that boots + attaches", async () => {
    const shell = fakeShell();
    const os = fakeOs();
    const dual = new DualTerminal({ out: () => {}, shell });
    let booted = 0;
    registerOsCommand(dual, shell, async () => ((booted++), os));
    expect(typeof shell.commands.os).toBe("function");
    expect(typeof shell.commands.linux).toBe("function");
    await shell.commands.os([]);
    expect(booted).toBe(1);
    expect(dual.active).toBe("os");
  });
});
