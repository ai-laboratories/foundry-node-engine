/**
 * arg-parse — a tiny getopt for the shell commands.
 * =================================================
 *
 * Splits argv into boolean flags, value options, and positional operands.
 * Supports `-abc` clustering (each char a boolean unless it takes a value),
 * `--long`, `--long=value`, `-n5`/`-n 5` value forms, and `--` end-of-options.
 * Unknown short flags are kept as booleans (commands decide what they accept) —
 * this is a parser, not a validator.
 */

export interface ParsedArgs {
  /** Boolean flags present (short char or long name, no leading dashes). */
  flags: Set<string>;
  /** Value options (`-n 5`, `--name=x`) keyed by name → last value. */
  options: Map<string, string>;
  /** Everything that isn't a flag/option, in order. */
  positionals: string[];
}

/**
 * @param argv      the command's args (no command name)
 * @param valueKeys flag names (short char or long) that consume a value
 */
export function parseArgs(argv: string[], valueKeys: string[] = []): ParsedArgs {
  const value = new Set(valueKeys);
  const flags = new Set<string>();
  const options = new Map<string, string>();
  const positionals: string[] = [];
  let onlyPositional = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (onlyPositional || arg === "-" || arg[0] !== "-") {
      positionals.push(arg);
      continue;
    }
    if (arg === "--") {
      onlyPositional = true;
      continue;
    }
    if (arg.startsWith("--")) {
      const body = arg.slice(2);
      const eq = body.indexOf("=");
      if (eq >= 0) {
        options.set(body.slice(0, eq), body.slice(eq + 1));
      } else if (value.has(body)) {
        options.set(body, argv[++i] ?? "");
      } else {
        flags.add(body);
      }
      continue;
    }
    // Short cluster: `-abc` or `-n5` / `-n 5`.
    const chars = arg.slice(1);
    for (let c = 0; c < chars.length; c++) {
      const ch = chars[c];
      if (value.has(ch)) {
        const inline = chars.slice(c + 1);
        options.set(ch, inline.length ? inline : (argv[++i] ?? ""));
        break; // the rest of the cluster was the value
      }
      flags.add(ch);
    }
  }
  return { flags, options, positionals };
}
