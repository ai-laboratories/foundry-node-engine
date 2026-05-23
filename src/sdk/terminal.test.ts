/**
 * sdk/terminal (P14) — headless terminal session over the shell.
 * ==============================================================
 *
 * Drives a real `Shell` (file-ops + text commands) through the terminal's line
 * discipline by feeding xterm-style input bytes and asserting the emitted
 * output: echo, backspace, Enter→run, prompt redraw, Ctrl-C, ↑-history, `exit`.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { MemoryVolume } from "@/memory-volume";
import { Shell } from "@/shell/shell";
import { FILE_OPS } from "@/shell/commands/file-ops";
import { TEXT } from "@/shell/commands/text";
import { TerminalSession } from "@/sdk/terminal";

let vol: MemoryVolume;
let shell: Shell;

beforeEach(() => {
  vol = new MemoryVolume();
  vol.mkdirSync("/app", { recursive: true });
  shell = new Shell(vol, { cwd: "/app" });
  shell.registerCommands({ ...FILE_OPS, ...TEXT });
});

// Collect all output a session emits; type a string then a carriage return.
function session(history?: string[]) {
  const term = new TerminalSession(shell, { history });
  let out = "";
  term.onData((d) => (out += d));
  return { term, output: () => out };
}

async function typeLine(term: TerminalSession, line: string) {
  term.write(line);
  term.write("\r");
  // Commands run async; let the microtask/IO settle.
  await new Promise((r) => setTimeout(r, 0));
}

describe("TerminalSession", () => {
  it("emits a prompt, echoes input, and runs a command on Enter", async () => {
    const { term, output } = session();
    expect(output()).toBe("$ "); // initial prompt
    await typeLine(term, "echo hello");
    expect(output()).toContain("echo hello"); // echoed keystrokes
    expect(output()).toContain("hello\r\n"); // command stdout (CRLF)
    expect(output().endsWith("$ ")).toBe(true); // prompt redrawn after
  });

  it("backspace erases the last character before running", async () => {
    const { term, output } = session();
    term.write("echo x"); // typo: trailing "x"
    term.write("\b"); // erase "x" → "echo "
    term.write("hi"); // → "echo hi"
    term.write("\r");
    await new Promise((r) => setTimeout(r, 0));
    expect(output()).toContain("hi\r\n");
    expect(output()).not.toContain("command not found");
  });

  it("runs real file commands and reflects the VFS", async () => {
    const { term, output } = session();
    await typeLine(term, "echo saved > note.txt");
    expect(vol.readFileSync("/app/note.txt", "utf8")).toBe("saved\n");
    await typeLine(term, "cat note.txt");
    expect(output()).toContain("saved\r\n");
  });

  it("Ctrl-C abandons the current line", () => {
    const { term, output } = session();
    term.write("rm -rf /");
    term.write("\x03"); // Ctrl-C
    expect(output()).toContain("^C\r\n");
    expect(output().endsWith("$ ")).toBe(true);
    // The abandoned command never ran (the file tree is intact).
    expect(vol.existsSync("/app")).toBe(true);
  });

  it("↑ recalls the previous command from history", () => {
    const { term, output } = session(["ls -a"]);
    term.write("\x1b[A"); // ↑
    expect(output()).toContain("$ ls -a");
    expect(term.getHistory()).toEqual(["ls -a"]);
  });

  it("`exit` fires onExit", async () => {
    const { term } = session();
    let exited = false;
    term.onExit(() => (exited = true));
    await typeLine(term, "exit");
    expect(exited).toBe(true);
  });
});
