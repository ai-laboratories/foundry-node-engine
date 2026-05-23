/**
 * git/repo — the on-VFS repository: refs, index, config, trees, commits.
 * ======================================================================
 *
 * Lays out a real `.git` (objects via GitObjectStore, `HEAD`, `refs/…`) plus a
 * pragmatic JSON index + JSON config (local-only state — never shipped to a
 * remote, so the binary on-disk format isn't needed; the object/packfile wire
 * format IS real, see objects.ts + packfile.ts). Provides the operations the
 * porcelain commands compose: stage, write-tree-from-index, commit, status,
 * checkout, ref/branch management.
 */

import { GitObjectStore, decodeTree, encodeTree, decodeCommit, encodeCommit, type TreeEntry, type CommitObject } from "./objects";
import type { MemoryVolume } from "../../memory-volume";

const enc = new TextEncoder();
const dec = new TextDecoder();

export interface IndexEntry {
  mode: string;
  sha: string;
}
export type GitIndex = Record<string, IndexEntry>; // path (relative to workdir) → entry

export interface StatusReport {
  branch: string;
  staged: Array<{ path: string; status: "A" | "M" | "D" }>;
  unstaged: Array<{ path: string; status: "M" | "D" }>;
  untracked: string[];
}

export class GitRepo {
  readonly gitDir: string;
  readonly store: GitObjectStore;

  constructor(
    private vol: MemoryVolume,
    readonly workdir: string,
  ) {
    this.gitDir = workdir === "/" ? "/.git" : `${workdir}/.git`;
    this.store = new GitObjectStore(vol, this.gitDir);
  }

  static isRepo(vol: MemoryVolume, workdir: string): boolean {
    const g = workdir === "/" ? "/.git" : `${workdir}/.git`;
    return vol.existsSync(`${g}/HEAD`);
  }

  /** Walk up from `dir` to find the repo root (the dir containing `.git`). */
  static find(vol: MemoryVolume, dir: string): GitRepo | null {
    let cur = dir;
    for (;;) {
      if (GitRepo.isRepo(vol, cur)) return new GitRepo(vol, cur);
      if (cur === "/") return null;
      cur = cur.slice(0, cur.lastIndexOf("/")) || "/";
    }
  }

  static init(vol: MemoryVolume, workdir: string, defaultBranch = "main"): GitRepo {
    const repo = new GitRepo(vol, workdir);
    vol.mkdirSync(`${repo.gitDir}/objects`, { recursive: true });
    vol.mkdirSync(`${repo.gitDir}/refs/heads`, { recursive: true });
    vol.mkdirSync(`${repo.gitDir}/refs/tags`, { recursive: true });
    vol.writeFileSync(`${repo.gitDir}/HEAD`, `ref: refs/heads/${defaultBranch}\n`);
    vol.writeFileSync(`${repo.gitDir}/config.json`, "{}");
    repo.writeIndex({});
    return repo;
  }

  // ---- HEAD + refs ---------------------------------------------------------

  readHEAD(): string {
    return dec.decode(this.vol.readFileSync(`${this.gitDir}/HEAD`)).trim();
  }

  /** The current branch name, or null when HEAD is detached. */
  currentBranch(): string | null {
    const head = this.readHEAD();
    return head.startsWith("ref: refs/heads/") ? head.slice("ref: refs/heads/".length) : null;
  }

  setHEADToBranch(branch: string): void {
    this.vol.writeFileSync(`${this.gitDir}/HEAD`, `ref: refs/heads/${branch}\n`);
  }
  setHEADDetached(sha: string): void {
    this.vol.writeFileSync(`${this.gitDir}/HEAD`, sha + "\n");
  }

  readRef(ref: string): string | null {
    const path = `${this.gitDir}/${ref}`;
    return this.vol.existsSync(path) ? dec.decode(this.vol.readFileSync(path)).trim() : null;
  }
  updateRef(ref: string, sha: string): void {
    const path = `${this.gitDir}/${ref}`;
    this.vol.mkdirSync(path.slice(0, path.lastIndexOf("/")), { recursive: true });
    this.vol.writeFileSync(path, sha + "\n");
  }
  deleteRef(ref: string): void {
    const path = `${this.gitDir}/${ref}`;
    if (this.vol.existsSync(path)) this.vol.unlinkSync(path);
  }

  /** Resolve HEAD / a branch / a tag / a full ref / a sha to a commit sha. */
  resolveRef(ref: string): string | null {
    if (ref === "HEAD") {
      const head = this.readHEAD();
      if (head.startsWith("ref: ")) return this.readRef(head.slice(5));
      return head;
    }
    for (const candidate of [ref, `refs/heads/${ref}`, `refs/tags/${ref}`, `refs/remotes/${ref}`]) {
      const got = this.readRef(candidate);
      if (got) return got;
    }
    if (/^[0-9a-f]{40}$/.test(ref) && this.store.has(ref)) return ref;
    return null;
  }

  listRefs(prefix: string): Array<{ ref: string; sha: string }> {
    const base = `${this.gitDir}/${prefix}`;
    const out: Array<{ ref: string; sha: string }> = [];
    const walk = (abs: string, rel: string) => {
      if (!this.vol.existsSync(abs)) return;
      for (const name of this.vol.readdirSync(abs)) {
        const childAbs = `${abs}/${name}`;
        const childRel = `${rel}/${name}`;
        if (this.vol.statSync(childAbs).isDirectory()) walk(childAbs, childRel);
        else out.push({ ref: childRel, sha: dec.decode(this.vol.readFileSync(childAbs)).trim() });
      }
    };
    walk(base, prefix.replace(/\/$/, ""));
    return out;
  }

  // ---- config (path "section.key" → value) --------------------------------

  private readConfig(): Record<string, string> {
    const path = `${this.gitDir}/config.json`;
    if (!this.vol.existsSync(path)) return {};
    try {
      return JSON.parse(dec.decode(this.vol.readFileSync(path))) as Record<string, string>;
    } catch {
      return {};
    }
  }
  configGet(key: string): string | undefined {
    return this.readConfig()[key];
  }
  configSet(key: string, value: string): void {
    const cfg = this.readConfig();
    cfg[key] = value;
    this.vol.writeFileSync(`${this.gitDir}/config.json`, JSON.stringify(cfg, null, 2));
  }
  configUnset(key: string): void {
    const cfg = this.readConfig();
    delete cfg[key];
    this.vol.writeFileSync(`${this.gitDir}/config.json`, JSON.stringify(cfg, null, 2));
  }
  configList(): Record<string, string> {
    return this.readConfig();
  }

  // ---- index ---------------------------------------------------------------

  readIndex(): GitIndex {
    const path = `${this.gitDir}/index.json`;
    if (!this.vol.existsSync(path)) return {};
    try {
      return JSON.parse(dec.decode(this.vol.readFileSync(path))) as GitIndex;
    } catch {
      return {};
    }
  }
  writeIndex(index: GitIndex): void {
    this.vol.writeFileSync(`${this.gitDir}/index.json`, JSON.stringify(index, null, 2));
  }

  // ---- working tree helpers ------------------------------------------------

  private abs(rel: string): string {
    return this.workdir === "/" ? "/" + rel : `${this.workdir}/${rel}`;
  }

  /** Every tracked-or-untracked file path relative to the workdir (skips .git). */
  listWorkdirFiles(): string[] {
    const out: string[] = [];
    const walk = (absDir: string, rel: string) => {
      for (const name of this.vol.readdirSync(absDir)) {
        if (rel === "" && name === ".git") continue;
        const childAbs = `${absDir}/${name}`;
        const childRel = rel === "" ? name : `${rel}/${name}`;
        if (this.vol.statSync(childAbs).isDirectory()) walk(childAbs, childRel);
        else out.push(childRel);
      }
    };
    walk(this.workdir, "");
    return out.sort();
  }

  fileMode(rel: string): string {
    const st = this.vol.statSync(this.abs(rel));
    if (st.isSymbolicLink()) return "120000";
    return st.mode & 0o111 ? "100755" : "100644";
  }

  /** Hash a workdir file into the object store, return its blob sha. */
  blobForFile(rel: string): string {
    return this.store.write("blob", this.vol.readFileSync(this.abs(rel)));
  }

  // ---- stage / unstage -----------------------------------------------------

  stage(rel: string): void {
    const index = this.readIndex();
    if (this.vol.existsSync(this.abs(rel))) {
      index[rel] = { mode: this.fileMode(rel), sha: this.blobForFile(rel) };
    } else {
      delete index[rel]; // staging a deleted path removes it
    }
    this.writeIndex(index);
  }

  // ---- tree <-> index ------------------------------------------------------

  /** Build nested tree objects from the flat index; return the root tree sha. */
  writeTreeFromIndex(): string {
    const index = this.readIndex();
    return this.buildTree(index, "");
  }

  private buildTree(index: GitIndex, prefix: string): string {
    // Group entries by their first path segment under `prefix`.
    const files: TreeEntry[] = [];
    const subdirs = new Map<string, true>();
    const plen = prefix ? prefix.length + 1 : 0;
    for (const path of Object.keys(index)) {
      if (prefix && !path.startsWith(prefix + "/")) continue;
      const rest = path.slice(plen);
      const slash = rest.indexOf("/");
      if (slash === -1) {
        files.push({ mode: index[path].mode, name: rest, sha: index[path].sha });
      } else {
        subdirs.set(rest.slice(0, slash), true);
      }
    }
    for (const dir of subdirs.keys()) {
      const sub = prefix ? `${prefix}/${dir}` : dir;
      files.push({ mode: "40000", name: dir, sha: this.buildTree(index, sub) });
    }
    return this.store.write("tree", encodeTree(files));
  }

  /** Flatten a tree (recursively) into a path→entry map. */
  readTree(treeSha: string, prefix = ""): GitIndex {
    const out: GitIndex = {};
    const { type, content } = this.store.read(treeSha);
    if (type !== "tree") throw new Error(`${treeSha} is not a tree`);
    for (const e of decodeTree(content)) {
      const path = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.mode === "40000") Object.assign(out, this.readTree(e.sha, path));
      else out[path] = { mode: e.mode, sha: e.sha };
    }
    return out;
  }

  /** The tree map of the commit HEAD points at (empty if no commits yet). */
  headTree(): GitIndex {
    const head = this.resolveRef("HEAD");
    if (!head || !this.store.has(head)) return {};
    return this.readTree(this.commit(head).tree);
  }

  commit(sha: string): CommitObject {
    const { type, content } = this.store.read(sha);
    if (type !== "commit") throw new Error(`${sha} is not a commit`);
    return decodeCommit(content);
  }

  // ---- create a commit -----------------------------------------------------

  identity(now: number): { author: string; committer: string } {
    const name = this.configGet("user.name") ?? "FoundryNodeEngine User";
    const email = this.configGet("user.email") ?? "user@foundry-node-engine.local";
    const epoch = Math.floor(now / 1000);
    const who = `${name} <${email}> ${epoch} +0000`;
    return { author: who, committer: who };
  }

  /** Commit the current index; advance the current branch (or detached HEAD). */
  createCommit(message: string, now: number, extraParents: string[] = []): string {
    const tree = this.writeTreeFromIndex();
    const branch = this.currentBranch();
    const parentSha = this.resolveRef("HEAD");
    const parents = [...(parentSha ? [parentSha] : []), ...extraParents];
    const { author, committer } = this.identity(now);
    const commitSha = this.store.write("commit", encodeCommit({ tree, parents, author, committer, message }));
    if (branch) this.updateRef(`refs/heads/${branch}`, commitSha);
    else this.setHEADDetached(commitSha);
    return commitSha;
  }

  // ---- status --------------------------------------------------------------

  status(): StatusReport {
    const index = this.readIndex();
    const head = this.headTree();
    const work = this.listWorkdirFiles();
    const workSet = new Set(work);

    const staged: StatusReport["staged"] = [];
    for (const path of new Set([...Object.keys(index), ...Object.keys(head)])) {
      const inIdx = index[path];
      const inHead = head[path];
      if (inIdx && !inHead) staged.push({ path, status: "A" });
      else if (!inIdx && inHead) staged.push({ path, status: "D" });
      else if (inIdx && inHead && inIdx.sha !== inHead.sha) staged.push({ path, status: "M" });
    }

    const unstaged: StatusReport["unstaged"] = [];
    const untracked: string[] = [];
    for (const path of work) {
      const inIdx = index[path];
      if (!inIdx) {
        untracked.push(path);
        continue;
      }
      const sha = this.store.write("blob", this.vol.readFileSync(this.abs(path)));
      if (sha !== inIdx.sha) unstaged.push({ path, status: "M" });
    }
    for (const path of Object.keys(index)) {
      if (!workSet.has(path)) unstaged.push({ path, status: "D" });
    }

    return {
      branch: this.currentBranch() ?? "HEAD (detached)",
      staged: staged.sort((a, b) => a.path.localeCompare(b.path)),
      unstaged: unstaged.sort((a, b) => a.path.localeCompare(b.path)),
      untracked: untracked.sort(),
    };
  }

  // ---- checkout (materialise a commit into index + working tree) -----------

  /** Replace index + working tree with the contents of `commitSha`. */
  checkoutCommit(commitSha: string): void {
    const target = this.readTree(this.commit(commitSha).tree);
    const current = this.readIndex();
    // Remove files that are tracked now but absent in the target.
    for (const path of Object.keys(current)) {
      if (!target[path] && this.vol.existsSync(this.abs(path))) this.vol.unlinkSync(this.abs(path));
    }
    // Write the target's files.
    for (const [path, entry] of Object.entries(target)) {
      const abs = this.abs(path);
      const dir = abs.slice(0, abs.lastIndexOf("/"));
      if (dir) this.vol.mkdirSync(dir, { recursive: true });
      this.vol.writeFileSync(abs, this.store.read(entry.sha).content);
    }
    this.writeIndex(target);
  }

  /** Walk first-parent history from `sha`, oldest-last. */
  history(sha: string, limit = Infinity): Array<{ sha: string; commit: CommitObject }> {
    const out: Array<{ sha: string; commit: CommitObject }> = [];
    let cur: string | null = sha;
    while (cur && this.store.has(cur) && out.length < limit) {
      const commit = this.commit(cur);
      out.push({ sha: cur, commit });
      cur = commit.parents[0] ?? null;
    }
    return out;
  }

  /** Every object reachable from a commit (for building a push pack). */
  reachableObjects(commitSha: string): Set<string> {
    const objs = new Set<string>();
    const visitTree = (treeSha: string) => {
      if (objs.has(treeSha)) return;
      objs.add(treeSha);
      for (const e of decodeTree(this.store.read(treeSha).content)) {
        if (e.mode === "40000") visitTree(e.sha);
        else objs.add(e.sha);
      }
    };
    let cur: string | null = commitSha;
    while (cur && this.store.has(cur)) {
      if (objs.has(cur)) break;
      objs.add(cur);
      const c = this.commit(cur);
      visitTree(c.tree);
      cur = c.parents[0] ?? null;
    }
    return objs;
  }

  /** Read a workdir file's bytes as text (helper for diff). */
  workText(rel: string): string {
    return dec.decode(this.vol.readFileSync(this.abs(rel)));
  }
  blobText(sha: string): string {
    return dec.decode(this.store.read(sha).content);
  }
  encodeText(s: string): Uint8Array {
    return enc.encode(s);
  }
}
