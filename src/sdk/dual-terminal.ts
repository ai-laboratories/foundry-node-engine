/**
 * dual-terminal — multiplex ONE xterm between the FNE Node runtime and a
 * FoundryOS Linux VM. This is the M3 "dual model": *js-in-worker* (FoundryNodeEngine)
 * **+** *os-in-worker* (FoundryOsEngine) coexisting in a single tab / terminal.
 *
 * The FNE shell is active by default; an `os` command (see `registerOsCommand`)
 * boots/attaches the OS and routes all terminal I/O to it until the guest halts or
 * the user presses the detach key (Ctrl-], 0x1d), which returns control to the shell.
 *
 * Framework-free + unit-testable: feed `input(data)` for keystrokes, give it an
 * `out` sink for output — xterm just wires `xterm.onData → input` and `out → xterm.write`.
 */

export type Sink = (data: string) => void;

/** The FNE `TerminalSession` surface the mux needs. */
export interface ShellLike {
  write(data: string): void;
  onData(cb: Sink): void;
  registerCommand?(name: string, handler: (args: string[]) => unknown): void;
}

/** The FoundryOS `OsHandle` surface the mux needs. */
export interface OsLike {
  writeStdin(data: string | Uint8Array): void;
  onStdout(cb: (chunk: Uint8Array) => void): () => void;
  onExit(cb: (code: number) => void): void;
  kill(): void;
}

export interface DualTerminalOptions {
  /** Output sink — `xterm.write`. */
  out: Sink;
  /** The FNE shell session (active by default). */
  shell: ShellLike;
  /** Byte that detaches the OS and returns to the shell (default Ctrl-], `0x1d`). */
  detachByte?: number;
  /** Notified whenever the active target switches. */
  onSwitch?: (active: "shell" | "os") => void;
}

export class DualTerminal {
  private _active: "shell" | "os" = "shell";
  private os: OsLike | null = null;
  private unsub: (() => void) | null = null;
  private readonly detach: number;
  private readonly dec = new TextDecoder();

  constructor(private opts: DualTerminalOptions) {
    this.detach = opts.detachByte ?? 0x1d; // Ctrl-]
    // The shell's output reaches the screen only while it's the active target.
    opts.shell.onData((d) => {
      if (this._active === "shell") this.opts.out(d);
    });
  }

  /** Which runtime currently owns the terminal. */
  get active(): "shell" | "os" {
    return this._active;
  }

  /** A keystroke / paste from the terminal (`xterm.onData`). Routed to the active target. */
  input(data: string): void {
    if (this._active === "os" && this.os) {
      if (data.indexOf(String.fromCharCode(this.detach)) >= 0) {
        this.toShell("detached");
        return;
      }
      this.os.writeStdin(data);
    } else {
      this.opts.shell.write(data);
    }
  }

  /** Switch to a (booted) OS handle: route I/O to it until it halts or Ctrl-]. */
  attachOs(os: OsLike): void {
    this.os = os;
    this._active = "os";
    this.unsub = os.onStdout((c) => {
      if (this._active === "os") this.opts.out(this.dec.decode(c, { stream: true }));
    });
    os.onExit(() => {
      if (this.os === os) this.toShell("the OS halted");
    });
    this.opts.out("\r\n\x1b[36m[attached to the OS — Ctrl-] to detach]\x1b[0m\r\n");
    this.opts.onSwitch?.("os");
  }

  private toShell(why: string): void {
    this.unsub?.();
    this.unsub = null;
    this.os = null;
    this._active = "shell";
    this.opts.out(`\r\n\x1b[36m[${why} — back to the FNE shell]\x1b[0m\r\n`);
    this.opts.shell.write("\r"); // nudge the shell to emit a fresh prompt
    this.opts.onSwitch?.("shell");
  }
}

/**
 * Register an `os` (alias `linux`) command on the FNE shell that boots the OS and
 * hands the terminal to it. `bootOs` is called on first invocation (lazy boot).
 */
export function registerOsCommand(
  dual: DualTerminal,
  shell: ShellLike,
  bootOs: () => Promise<OsLike>,
  name = "os",
): void {
  if (!shell.registerCommand) throw new Error("registerOsCommand: shell has no registerCommand");
  const handler = async () => {
    const os = await bootOs();
    dual.attachOs(os);
    return { stdout: "", stderr: "", exitCode: 0 };
  };
  shell.registerCommand(name, handler);
  shell.registerCommand("linux", handler);
}
