/**
 * git/objects tests (P10c) — real SHA-1 ids + blob/tree/commit encode/decode.
 * The blob id is asserted against the known git hash of "hello\n".
 */
import { describe, it, expect } from "vitest";
import { MemoryVolume } from "@/memory-volume";
import {
  GitObjectStore,
  hashObject,
  encodeTree,
  decodeTree,
  encodeCommit,
  decodeCommit,
  bytesToHex,
  hexToBytes,
} from "@/shell/git/objects";

const enc = (s: string) => new TextEncoder().encode(s);

describe("hashObject", () => {
  it("matches git's blob hash for 'hello\\n'", () => {
    // `printf 'hello\n' | git hash-object --stdin` → ce013625…
    expect(hashObject("blob", enc("hello\n"))).toBe("ce013625030ba8dba906f756967f9e9ca394464a");
  });
  it("is content-addressed (stable)", () => {
    expect(hashObject("blob", enc("x"))).toBe(hashObject("blob", enc("x")));
  });
});

describe("hex helpers", () => {
  it("round-trips", () => {
    const sha = "ce013625030ba8dba906f756967f9e9ca394464a";
    expect(bytesToHex(hexToBytes(sha))).toBe(sha);
  });
});

describe("tree encode/decode", () => {
  it("round-trips entries (sorted)", () => {
    const entries = [
      { mode: "100644", name: "b.txt", sha: hashObject("blob", enc("b")) },
      { mode: "100644", name: "a.txt", sha: hashObject("blob", enc("a")) },
      { mode: "40000", name: "dir", sha: hashObject("tree", new Uint8Array()) },
    ];
    const decoded = decodeTree(encodeTree(entries));
    expect(decoded.map((e) => e.name)).toEqual(["a.txt", "b.txt", "dir"]);
    expect(decoded[0].sha).toBe(entries[1].sha);
  });
});

describe("commit encode/decode", () => {
  it("round-trips headers + message + parents", () => {
    const c = {
      tree: "0".repeat(40),
      parents: ["1".repeat(40), "2".repeat(40)],
      author: "A <a@x> 100 +0000",
      committer: "C <c@x> 200 +0000",
      message: "hello\n",
    };
    const decoded = decodeCommit(encodeCommit(c));
    expect(decoded).toEqual(c);
  });
});

describe("GitObjectStore", () => {
  it("writes + reads loose objects through the VFS", () => {
    const vol = new MemoryVolume();
    const store = new GitObjectStore(vol, "/repo/.git");
    const sha = store.write("blob", enc("payload"));
    expect(store.has(sha)).toBe(true);
    const { type, content } = store.read(sha);
    expect(type).toBe("blob");
    expect(new TextDecoder().decode(content)).toBe("payload");
    // loose object lives at objects/ab/cdef…
    expect(vol.existsSync(`/repo/.git/objects/${sha.slice(0, 2)}/${sha.slice(2)}`)).toBe(true);
  });
});
