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

  it("← moves the cursor so typing inserts mid-line", async () => {
    const { term, output } = session();
    term.write("echo abd"); // want "abcd"
    term.write("\x1b[D"); // ← cursor before 'd'
    term.write("c"); // insert → "echo abcd"
    await typeLine(term, "");
    expect(output()).toContain("abcd\r\n");
  });

  it("Delete (forward) removes the character at the cursor", async () => {
    const { term, output } = session();
    term.write("echo hzi"); // stray 'z'
    term.write("\x1b[D"); // ← before 'i'
    term.write("\x1b[D"); // ← before 'z'
    term.write("\x1b[3~"); // Delete → removes 'z' → "echo hi"
    await typeLine(term, "");
    expect(output()).toContain("hi\r\n");
  });

  it("Home then End reposition the cursor (Ctrl-A / Ctrl-E)", async () => {
    const { term, output } = session();
    term.write("echo hi");
    term.write("\x01"); // Ctrl-A → start of line
    term.write("\x05"); // Ctrl-E → end of line
    term.write("!"); // appends at the end → "echo hi!"
    await typeLine(term, "");
    expect(output()).toContain("hi!\r\n"); // proves End put the cursor back at the end
  });

  it("Ctrl-U kills the line before it runs", async () => {
    const { term, output } = session();
    term.write("rm -rf /"); // dangerous typo
    term.write("\x15"); // Ctrl-U → clears the line
    await typeLine(term, "echo ok");
    expect(output()).toContain("ok\r\n");
    expect(vol.existsSync("/app")).toBe(true); // the abandoned command never ran
  });

  it("registerCommand adds a (sync) command the session can run", async () => {
    const { term, output } = session();
    term.registerCommand("greet", (args) => ({ stdout: `hi ${args[0]}\n`, stderr: "", exitCode: 0 }));
    await typeLine(term, "greet world");
    expect(output()).toContain("hi world\r\n");
  });

  it("registerCommand supports an ASYNC handler (e.g. a network ping) + pipes", async () => {
    const { term, output } = session();
    // async handler: resolves after a tick, like a real fetch/fp.request would.
    term.registerCommand("ping", async (args) => {
      await new Promise((r) => setTimeout(r, 0));
      return { stdout: `pong ${args[0]} 12ms\n`, stderr: "", exitCode: 0 };
    });
    term.write("ping host | wc -l\r"); // composes with a built-in via a pipe
    // Poll: an async stage + pipe needs several ticks to settle.
    for (let i = 0; i < 50 && !output().includes("1\r\n"); i++) await new Promise((r) => setTimeout(r, 1));
    expect(output()).toContain("1\r\n"); // one line of output piped into wc -l
  });

  it("registerCommands registers several at once", async () => {
    const { term, output } = session();
    term.registerCommands({
      a: () => ({ stdout: "A\n", stderr: "", exitCode: 0 }),
      b: () => ({ stdout: "B\n", stderr: "", exitCode: 0 }),
    });
    await typeLine(term, "a");
    await typeLine(term, "b");
    expect(output()).toContain("A\r\n");
    expect(output()).toContain("B\r\n");
  });
});
