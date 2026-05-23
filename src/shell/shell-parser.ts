/**
 * shell-parser — tokenize a command line + parse it into the Script AST.
 * ======================================================================
 *
 * Tokenizer: quote-/escape-aware word scanning (single = literal, double =
 * $-expandable, backslash escapes) + the operators `| || && & ; < > >> ( )`.
 * Words keep their segments (quote-tagged) so the interpreter applies
 * expansion + globbing correctly later.
 *
 * Parser: recursive descent — Script → AndOrList(`&&`/`||`) → Pipeline(`|`) →
 * Command (simple with assignments/args/redirects, or a `( … )` subshell).
 * Throws on malformed input (CR7 — no silent recovery).
 */

import type { Word, WordSegment, Script, AndOrList, Pipeline, Command, SimpleCommand, Redirect, RedirectOp } from "./shell-types";

type Token = { type: "word"; word: Word } | { type: "op"; op: string };

const OPERATOR_CHARS = new Set(["|", "&", ";", "<", ">", "(", ")"]);

/** Split a line into word + operator tokens. */
export function tokenize(line: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const n = line.length;

  while (i < n) {
    const c = line[i];
    if (c === " " || c === "\t" || c === "\n") {
      i++;
      continue;
    }
    if (c === "#") break; // comment to end of line
    // Multi/single char operators.
    if (OPERATOR_CHARS.has(c)) {
      const two = line.slice(i, i + 2);
      if (two === "&&" || two === "||" || two === ">>") {
        tokens.push({ type: "op", op: two });
        i += 2;
      } else {
        tokens.push({ type: "op", op: c });
        i++;
      }
      continue;
    }
    // A word: accumulate quoted/unquoted segments until an unquoted boundary.
    const segments: WordSegment[] = [];
    while (i < n) {
      const ch = line[i];
      if (ch === " " || ch === "\t" || ch === "\n" || OPERATOR_CHARS.has(ch) || ch === "#") break;
      if (ch === "'") {
        const end = line.indexOf("'", i + 1);
        if (end === -1) throw new Error("shell: unterminated single quote");
        segments.push({ text: line.slice(i + 1, end), quote: "single" });
        i = end + 1;
      } else if (ch === '"') {
        let j = i + 1;
        let buf = "";
        while (j < n && line[j] !== '"') {
          if (line[j] === "\\" && (line[j + 1] === '"' || line[j + 1] === "\\" || line[j + 1] === "$")) {
            buf += line[j + 1];
            j += 2;
          } else {
            buf += line[j];
            j++;
          }
        }
        if (j >= n) throw new Error("shell: unterminated double quote");
        segments.push({ text: buf, quote: "double" });
        i = j + 1;
      } else if (ch === "\\") {
        segments.push({ text: line[i + 1] ?? "", quote: "single" }); // escaped char is literal
        i += 2;
      } else if (ch === "`") {
        // Backtick command substitution — consumed whole (spaces/operators
        // inside don't end the word); the interpreter runs it.
        const end = line.indexOf("`", i + 1);
        if (end === -1) throw new Error("shell: unterminated backtick");
        segments.push({ text: line.slice(i, end + 1), quote: "none" });
        i = end + 1;
      } else if (ch === "$" && line[i + 1] === "(") {
        // $(...) — balanced-paren command substitution, consumed whole.
        const end = matchParenInLine(line, i + 1);
        segments.push({ text: line.slice(i, end + 1), quote: "none" });
        i = end + 1;
      } else if (ch === "$" && line[i + 1] === "{") {
        // ${VAR} — consumed whole.
        const end = line.indexOf("}", i + 2);
        if (end === -1) throw new Error("shell: unterminated ${");
        segments.push({ text: line.slice(i, end + 1), quote: "none" });
        i = end + 1;
      } else {
        // Run of normal chars, stopping before any boundary OR a `$(`/`${`/
        // backtick group (handled above) so substitutions stay intact.
        let j = i;
        while (j < n) {
          const cj = line[j];
          if (cj === " " || cj === "\t" || cj === "\n" || OPERATOR_CHARS.has(cj) || cj === "'" || cj === '"' || cj === "\\" || cj === "`" || cj === "#") break;
          if (cj === "$" && (line[j + 1] === "(" || line[j + 1] === "{")) break;
          j++;
        }
        segments.push({ text: line.slice(i, j), quote: "none" });
        i = j;
      }
    }
    tokens.push({ type: "word", word: segments });
  }
  return tokens;
}

// Index of the ')' matching the '(' at `open` (balanced) — for `$( … )`.
function matchParenInLine(line: string, open: number): number {
  let depth = 0;
  for (let i = open; i < line.length; i++) {
    if (line[i] === "(") depth++;
    else if (line[i] === ")" && --depth === 0) return i;
  }
  throw new Error("shell: unterminated $(");
}

// The flat literal text of a word (concatenated segments) — used to detect
// assignments + the bare operator/keyword cases.
function wordRaw(word: Word): string {
  return word.map((s) => s.text).join("");
}
const ASSIGNMENT_RE = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/;

class Parser {
  private pos = 0;
  constructor(private tokens: Token[]) {}

  private peek(): Token | undefined {
    return this.tokens[this.pos];
  }
  private isOp(op: string): boolean {
    const t = this.peek();
    return t?.type === "op" && t.op === op;
  }

  parseScript(stopAt: string[] = []): Script {
    const lists: Script["lists"] = [];
    while (this.pos < this.tokens.length) {
      const t = this.peek();
      if (t?.type === "op" && stopAt.includes(t.op)) break;
      const list = this.parseAndOr();
      let background = false;
      if (this.isOp("&")) {
        background = true;
        this.pos++;
      } else if (this.isOp(";")) {
        this.pos++;
      }
      lists.push({ list, background });
    }
    return { lists };
  }

  private parseAndOr(): AndOrList {
    const first = this.parsePipeline();
    const rest: AndOrList["rest"] = [];
    while (this.isOp("&&") || this.isOp("||")) {
      const op = (this.peek() as { op: "&&" | "||" }).op;
      this.pos++;
      rest.push({ op, pipeline: this.parsePipeline() });
    }
    return { first, rest };
  }

  private parsePipeline(): Pipeline {
    const commands: Command[] = [this.parseCommand()];
    while (this.isOp("|")) {
      this.pos++;
      commands.push(this.parseCommand());
    }
    return { commands };
  }

  private parseCommand(): Command {
    if (this.isOp("(")) {
      this.pos++;
      const body = this.parseScript([")"]);
      if (!this.isOp(")")) throw new Error("shell: expected ')'");
      this.pos++;
      return { type: "subshell", body, redirects: this.parseRedirects() };
    }
    const cmd: SimpleCommand = { type: "command", assignments: [], name: null, args: [], redirects: [] };
    let sawName = false;
    for (;;) {
      const t = this.peek();
      if (!t) break;
      if (t.type === "op") {
        if (t.op === ">" || t.op === ">>" || t.op === "<") {
          this.pos++;
          const target = this.peek();
          if (target?.type !== "word") throw new Error(`shell: expected redirect target after '${t.op}'`);
          this.pos++;
          cmd.redirects.push({ op: t.op as RedirectOp, target: target.word });
          continue;
        }
        break; // pipeline/list operator → command ends
      }
      // A word: leading NAME=val (before the command name) is an assignment.
      const raw = wordRaw(t.word);
      const m = !sawName && t.word[0]?.quote === "none" ? ASSIGNMENT_RE.exec(raw) : null;
      if (m && !cmd.name) {
        cmd.assignments.push({ name: m[1], value: assignmentValueWord(t.word, m[1].length + 1) });
        this.pos++;
        continue;
      }
      if (!cmd.name) {
        cmd.name = t.word;
        sawName = true;
      } else {
        cmd.args.push(t.word);
      }
      this.pos++;
    }
    return cmd;
  }

  private parseRedirects(): Redirect[] {
    const redirects: Redirect[] = [];
    while (this.isOp(">") || this.isOp(">>") || this.isOp("<")) {
      const op = (this.peek() as { op: RedirectOp }).op;
      this.pos++;
      const target = this.peek();
      if (target?.type !== "word") throw new Error(`shell: expected redirect target after '${op}'`);
      this.pos++;
      redirects.push({ op, target: target.word });
    }
    return redirects;
  }
}

// Build the value Word of an assignment, dropping the leading `NAME=` from the
// first segment (so quoting of the value is preserved).
function assignmentValueWord(word: Word, prefixLen: number): Word {
  const out: Word = [];
  let dropped = 0;
  for (const seg of word) {
    if (dropped < prefixLen) {
      const take = prefixLen - dropped;
      if (seg.text.length <= take) {
        dropped += seg.text.length;
        continue;
      }
      out.push({ text: seg.text.slice(take), quote: seg.quote });
      dropped = prefixLen;
    } else {
      out.push(seg);
    }
  }
  return out;
}

/** Parse a command line into the Script AST. */
export function parse(line: string): Script {
  return new Parser(tokenize(line)).parseScript();
}
