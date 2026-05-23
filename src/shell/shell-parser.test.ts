/**
 * shell-parser tests (P9a). Asserts tokenization (quotes/escapes/operators)
 * and the AST shape for pipelines, &&/||/;, redirects, assignments, subshells.
 */
import { describe, it, expect } from "vitest";
import { tokenize, parse } from "@/shell/shell-parser";
import type { SimpleCommand } from "@/shell/shell-types";

const raw = (w: { text: string }[]) => w.map((s) => s.text).join("");

describe("tokenize", () => {
  it("splits words + operators", () => {
    const t = tokenize("echo hi | grep h");
    expect(t.map((x) => (x.type === "op" ? x.op : raw(x.word)))).toEqual(["echo", "hi", "|", "grep", "h"]);
  });
  it("handles single + double quotes + escapes", () => {
    const t = tokenize(`echo 'a b' "c $X" d\\ e`);
    const words = t.filter((x) => x.type === "word").map((x) => raw((x as { word: { text: string }[] }).word));
    expect(words).toEqual(["echo", "a b", "c $X", "d e"]);
    // quoting is tracked per segment.
    const second = (t[1] as { word: { quote: string }[] }).word;
    expect(second[0].quote).toBe("single");
  });
  it("recognises >> && || multi-char operators", () => {
    const ops = tokenize("a && b || c >> d").filter((x) => x.type === "op").map((x) => (x as { op: string }).op);
    expect(ops).toEqual(["&&", "||", ">>"]);
  });
  it("throws on unterminated quote", () => {
    expect(() => tokenize("echo 'oops")).toThrow(/unterminated/);
  });
});

describe("parse", () => {
  it("a simple command with args", () => {
    const s = parse("ls -la /tmp");
    const cmd = s.lists[0].list.first.commands[0] as SimpleCommand;
    expect(raw(cmd.name!)).toBe("ls");
    expect(cmd.args.map(raw)).toEqual(["-la", "/tmp"]);
  });
  it("a pipeline", () => {
    const s = parse("cat f | grep x | wc -l");
    expect(s.lists[0].list.first.commands.length).toBe(3);
  });
  it("&& / || chains", () => {
    const s = parse("make && echo ok || echo fail");
    const ao = s.lists[0].list;
    expect(ao.rest.map((r) => r.op)).toEqual(["&&", "||"]);
  });
  it("; separates lists; & marks background", () => {
    const s = parse("a; b &");
    expect(s.lists.length).toBe(2);
    expect(s.lists[1].background).toBe(true);
  });
  it("redirects attach to the command", () => {
    const s = parse("echo hi > out.txt < in.txt >> log");
    const cmd = s.lists[0].list.first.commands[0] as SimpleCommand;
    expect(cmd.redirects.map((r) => r.op)).toEqual([">", "<", ">>"]);
    expect(raw(cmd.redirects[0].target)).toBe("out.txt");
  });
  it("leading VAR=val are assignments", () => {
    const s = parse("FOO=bar BAZ=qux node app.js");
    const cmd = s.lists[0].list.first.commands[0] as SimpleCommand;
    expect(cmd.assignments.map((a) => a.name)).toEqual(["FOO", "BAZ"]);
    expect(raw(cmd.assignments[0].value)).toBe("bar");
    expect(raw(cmd.name!)).toBe("node");
  });
  it("assignment-only command (no name)", () => {
    const s = parse("EXPORTED=1");
    const cmd = s.lists[0].list.first.commands[0] as SimpleCommand;
    expect(cmd.name).toBeNull();
    expect(cmd.assignments[0].name).toBe("EXPORTED");
  });
  it("subshell groups a script", () => {
    const s = parse("(cd /tmp && ls)");
    const cmd = s.lists[0].list.first.commands[0];
    expect(cmd.type).toBe("subshell");
  });
});
