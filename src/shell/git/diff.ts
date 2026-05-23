/**
 * git/diff — a minimal line-level unified diff (LCS-based).
 * =========================================================
 *
 * Produces `git diff`-shaped hunks (`@@ -a,b +c,d @@` + `+`/`-`/` ` lines) for a
 * pair of texts. Original Myers-free LCS (good enough for the porcelain `diff`
 * output; not byte-identical to git's hunk grouping, which git itself doesn't
 * guarantee stable across versions).
 */

function splitLines(text: string): string[] {
  if (text === "") return [];
  const parts = text.split("\n");
  if (parts[parts.length - 1] === "") parts.pop();
  return parts;
}

// Longest-common-subsequence table → an edit script of {eq|add|del}.
type Edit = { kind: "eq" | "add" | "del"; line: string };

function editScript(a: string[], b: string[]): Edit[] {
  const m = a.length;
  const n = b.length;
  const lcs: number[][] = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }
  const out: Edit[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      out.push({ kind: "eq", line: a[i] });
      i++;
      j++;
    } else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
      out.push({ kind: "del", line: a[i++] });
    } else {
      out.push({ kind: "add", line: b[j++] });
    }
  }
  while (i < m) out.push({ kind: "del", line: a[i++] });
  while (j < n) out.push({ kind: "add", line: b[j++] });
  return out;
}

/** Unified diff for one file (empty string when identical). */
export function unifiedDiff(oldText: string, newText: string, oldPath: string, newPath: string): string {
  const a = splitLines(oldText);
  const b = splitLines(newText);
  const edits = editScript(a, b);
  if (edits.every((e) => e.kind === "eq")) return "";

  let out = `diff --git a/${oldPath} b/${newPath}\n--- a/${oldPath}\n+++ b/${newPath}\n`;
  // One hunk spanning everything (simple + correct; no context trimming).
  let oldStart = 1;
  let newStart = 1;
  const oldCount = a.length;
  const newCount = b.length;
  if (oldCount === 0) oldStart = 0;
  if (newCount === 0) newStart = 0;
  out += `@@ -${oldStart},${oldCount} +${newStart},${newCount} @@\n`;
  for (const e of edits) {
    out += (e.kind === "add" ? "+" : e.kind === "del" ? "-" : " ") + e.line + "\n";
  }
  return out;
}
