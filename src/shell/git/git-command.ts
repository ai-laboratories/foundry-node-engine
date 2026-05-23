/**
 * git/git-command — the `git` porcelain dispatcher.
 * ==================================================
 *
 * One CommandHandler that routes `git <subcommand>` over a GitRepo. Local
 * plumbing + porcelain (init/add/rm/status/commit/log/diff/branch/checkout/
 * switch/tag/cat-file/hash-object/rev-parse/ls-files/reset/merge/remote/config)
 * and the network verbs (clone/fetch/pull/push) over the smart-HTTP transport.
 * Network needs `deps.fetchImpl`; everything else is pure VFS.
 */

import { type CommandHandler, type ShellContext, type ShellResult, ok, fail, syncAsyncError } from "../shell-types";
import type { CommandDeps } from "../commands/deps";
import { GitRepo } from "./repo";
import { resolveFetch } from "../../helpers/fetch";
import { hashObject } from "./objects";
import { unifiedDiff } from "./diff";
import { encodePack, decodePack } from "./packfile";
import { discoverRefs, fetchPack, sendPack, type RemoteAuth, type PushUpdate } from "./remote";

const ZERO = "0".repeat(40);

// Repo-relative path for a workdir-absolute path.
function relOf(repo: GitRepo, abs: string): string {
  if (repo.workdir === "/") return abs.replace(/^\//, "");
  return abs.startsWith(repo.workdir + "/") ? abs.slice(repo.workdir.length + 1) : abs;
}

function needRepo(ctx: ShellContext): GitRepo | ShellResult {
  const repo = GitRepo.find(ctx.vol, ctx.resolve("."));
  if (!repo) return fail("fatal: not a git repository (or any of the parent directories): .git\n", 128);
  return repo;
}

function authFromDeps(args: string[]): RemoteAuth {
  // `--token <t>` is our addition for browser auth (git uses a credential
  // helper / URL userinfo; both still work via the URL form).
  const auth: RemoteAuth = {};
  const ti = args.indexOf("--token");
  if (ti >= 0) auth.token = args[ti + 1];
  return auth;
}

export function makeGit(deps: CommandDeps): CommandHandler {
  const now = () => (deps.now ? deps.now() : Date.now());

  // ---- local subcommands ---------------------------------------------------

  function gitInit(args: string[], ctx: ShellContext): ShellResult {
    const dir = args.find((a) => !a.startsWith("-"));
    const workdir = dir ? ctx.resolve(dir) : ctx.resolve(".");
    if (GitRepo.isRepo(ctx.vol, workdir)) return ok(`Reinitialized existing Git repository in ${workdir}/.git/\n`);
    const branch = args[args.indexOf("-b") + 1] && args.includes("-b") ? args[args.indexOf("-b") + 1] : "main";
    GitRepo.init(ctx.vol, workdir, branch);
    return ok(`Initialized empty Git repository in ${workdir}/.git/\n`);
  }

  function gitAdd(args: string[], repo: GitRepo, ctx: ShellContext): ShellResult {
    const specs = args.filter((a) => !a.startsWith("-"));
    const all = args.includes("-A") || args.includes("--all") || specs.includes(".");
    let toStage: string[];
    if (all) {
      toStage = [...new Set([...repo.listWorkdirFiles(), ...Object.keys(repo.readIndex())])];
    } else {
      toStage = [];
      for (const spec of specs) {
        const abs = ctx.resolve(spec);
        const rel = relOf(repo, abs);
        if (ctx.vol.existsSync(abs) && ctx.vol.statSync(abs).isDirectory()) {
          toStage.push(...repo.listWorkdirFiles().filter((f) => f === rel || f.startsWith(rel + "/")));
        } else {
          toStage.push(rel);
        }
      }
    }
    for (const rel of toStage) repo.stage(rel);
    return ok();
  }

  function gitRm(args: string[], repo: GitRepo, ctx: ShellContext): ShellResult {
    const cached = args.includes("--cached");
    const specs = args.filter((a) => !a.startsWith("-"));
    const index = repo.readIndex();
    for (const spec of specs) {
      const rel = relOf(repo, ctx.resolve(spec));
      if (!index[rel]) return fail(`fatal: pathspec '${spec}' did not match any files\n`, 128);
      delete index[rel];
      if (!cached && ctx.vol.existsSync(ctx.resolve(spec))) ctx.vol.unlinkSync(ctx.resolve(spec));
    }
    repo.writeIndex(index);
    return ok();
  }

  function gitStatus(args: string[], repo: GitRepo): ShellResult {
    const short = args.includes("-s") || args.includes("--short");
    const st = repo.status();
    if (short) {
      let out = "";
      for (const s of st.staged) out += `${s.status}  ${s.path}\n`;
      for (const s of st.unstaged) out += ` ${s.status} ${s.path}\n`;
      for (const p of st.untracked) out += `?? ${p}\n`;
      return ok(out);
    }
    let out = `On branch ${st.branch}\n`;
    if (st.staged.length) {
      out += "\nChanges to be committed:\n";
      const label = { A: "new file", M: "modified", D: "deleted" } as const;
      for (const s of st.staged) out += `\t${label[s.status]}:   ${s.path}\n`;
    }
    if (st.unstaged.length) {
      out += "\nChanges not staged for commit:\n";
      const label = { M: "modified", D: "deleted" } as const;
      for (const s of st.unstaged) out += `\t${label[s.status]}:   ${s.path}\n`;
    }
    if (st.untracked.length) {
      out += "\nUntracked files:\n";
      for (const p of st.untracked) out += `\t${p}\n`;
    }
    if (!st.staged.length && !st.unstaged.length && !st.untracked.length) out += "nothing to commit, working tree clean\n";
    return ok(out);
  }

  function gitCommit(args: string[], repo: GitRepo): ShellResult {
    const mIdx = args.findIndex((a) => a === "-m" || a === "--message");
    if (mIdx < 0) return fail("fatal: no commit message (-m) provided\n", 128);
    const message = args[mIdx + 1] ?? "";
    if (args.includes("-a") || args.includes("--all")) {
      // Stage modifications/deletions of already-tracked files.
      for (const path of Object.keys(repo.readIndex())) repo.stage(path);
      const st = repo.status();
      for (const u of st.unstaged) repo.stage(u.path);
    }
    const st = repo.status();
    if (st.staged.length === 0) return fail(`On branch ${st.branch}\nnothing to commit, working tree clean\n`, 1);
    const sha = repo.createCommit(message, now());
    const branch = repo.currentBranch() ?? "HEAD";
    return ok(`[${branch} ${sha.slice(0, 7)}] ${message.split("\n")[0]}\n ${st.staged.length} file(s) changed\n`);
  }

  function gitLog(args: string[], repo: GitRepo): ShellResult {
    const head = repo.resolveRef("HEAD");
    if (!head) return fail("fatal: your current branch does not have any commits yet\n", 128);
    const oneline = args.includes("--oneline");
    const nIdx = args.findIndex((a) => a === "-n");
    const limit = nIdx >= 0 ? parseInt(args[nIdx + 1] ?? "0", 10) : Infinity;
    let out = "";
    for (const { sha, commit } of repo.history(head, limit)) {
      if (oneline) {
        out += `${sha.slice(0, 7)} ${commit.message.split("\n")[0]}\n`;
      } else {
        out += `commit ${sha}\nAuthor: ${commit.author.replace(/ \d+ [+-]\d+$/, "")}\n\n    ${commit.message.trimEnd()}\n\n`;
      }
    }
    return ok(out);
  }

  function gitDiff(args: string[], repo: GitRepo): ShellResult {
    const cached = args.includes("--cached") || args.includes("--staged");
    const index = repo.readIndex();
    let out = "";
    if (cached) {
      const head = repo.headTree();
      for (const path of new Set([...Object.keys(index), ...Object.keys(head)])) {
        const oldText = head[path] ? repo.blobText(head[path].sha) : "";
        const newText = index[path] ? repo.blobText(index[path].sha) : "";
        if (oldText !== newText) out += unifiedDiff(oldText, newText, path, path);
      }
    } else {
      const work = new Set(repo.listWorkdirFiles());
      for (const path of new Set([...Object.keys(index), ...work])) {
        const oldText = index[path] ? repo.blobText(index[path].sha) : "";
        const newText = work.has(path) ? repo.workText(path) : "";
        if (oldText !== newText) out += unifiedDiff(oldText, newText, path, path);
      }
    }
    return ok(out);
  }

  function gitBranch(args: string[], repo: GitRepo): ShellResult {
    const del = args.includes("-d") || args.includes("-D");
    const names = args.filter((a) => !a.startsWith("-"));
    if (del) {
      for (const name of names) repo.deleteRef(`refs/heads/${name}`);
      return ok();
    }
    if (names.length === 0) {
      const cur = repo.currentBranch();
      const heads = repo.listRefs("refs/heads").map((r) => r.ref.replace("refs/heads/", "")).sort();
      return ok(heads.map((h) => (h === cur ? `* ${h}` : `  ${h}`)).join("\n") + (heads.length ? "\n" : ""));
    }
    // Create a branch at HEAD (or at the given start point).
    const start = names[1] ? repo.resolveRef(names[1]) : repo.resolveRef("HEAD");
    if (!start) return fail("fatal: not a valid object name\n", 128);
    repo.updateRef(`refs/heads/${names[0]}`, start);
    return ok();
  }

  function gitCheckout(args: string[], repo: GitRepo): ShellResult {
    const create = args.includes("-b");
    const names = args.filter((a) => !a.startsWith("-"));
    const target = create ? names[0] : names[0];
    if (!target) return fail("fatal: missing branch/commit\n", 128);
    if (create) {
      const start = repo.resolveRef("HEAD");
      if (start) repo.updateRef(`refs/heads/${target}`, start);
      repo.setHEADToBranch(target);
      if (start) repo.checkoutCommit(start);
      return ok(`Switched to a new branch '${target}'\n`);
    }
    // Existing branch?
    if (repo.readRef(`refs/heads/${target}`)) {
      const sha = repo.readRef(`refs/heads/${target}`)!;
      repo.setHEADToBranch(target);
      repo.checkoutCommit(sha);
      return ok(`Switched to branch '${target}'\n`);
    }
    // Detached checkout of a commit.
    const sha = repo.resolveRef(target);
    if (!sha) return fail(`error: pathspec '${target}' did not match any file(s) known to git\n`, 1);
    repo.setHEADDetached(sha);
    repo.checkoutCommit(sha);
    return ok(`HEAD is now at ${sha.slice(0, 7)}\n`);
  }

  function gitTag(args: string[], repo: GitRepo): ShellResult {
    const names = args.filter((a) => !a.startsWith("-"));
    if (names.length === 0) {
      return ok(repo.listRefs("refs/tags").map((r) => r.ref.replace("refs/tags/", "")).sort().join("\n") + "\n");
    }
    const target = names[1] ? repo.resolveRef(names[1]) : repo.resolveRef("HEAD");
    if (!target) return fail("fatal: failed to resolve 'HEAD' as a valid ref.\n", 128);
    repo.updateRef(`refs/tags/${names[0]}`, target);
    return ok();
  }

  function gitCatFile(args: string[], repo: GitRepo): ShellResult {
    const showType = args.includes("-t");
    const showContent = args.includes("-p");
    const sha = args.filter((a) => !a.startsWith("-")).pop();
    if (!sha) return fail("fatal: missing object\n", 128);
    const resolved = repo.resolveRef(sha) ?? sha;
    if (!repo.store.has(resolved)) return fail(`fatal: Not a valid object name ${sha}\n`, 128);
    const obj = repo.store.read(resolved);
    if (showType) return ok(obj.type + "\n");
    if (showContent) return ok(new TextDecoder().decode(obj.content));
    return ok(String(obj.content.length) + "\n");
  }

  function gitHashObject(args: string[], repo: GitRepo, ctx: ShellContext): ShellResult {
    const write = args.includes("-w");
    const file = args.filter((a) => !a.startsWith("-")).pop();
    if (!file) return fail("fatal: missing file\n", 128);
    const content = ctx.vol.readFileSync(ctx.resolve(file));
    const sha = write ? repo.store.write("blob", content) : hashObject("blob", content);
    return ok(sha + "\n");
  }

  function gitRevParse(args: string[], repo: GitRepo): ShellResult {
    if (args.includes("--abbrev-ref")) {
      return ok((repo.currentBranch() ?? "HEAD") + "\n");
    }
    const out: string[] = [];
    for (const a of args.filter((x) => !x.startsWith("-"))) {
      const sha = repo.resolveRef(a);
      if (!sha) return fail(`fatal: ambiguous argument '${a}': unknown revision\n`, 128);
      out.push(sha);
    }
    return ok(out.join("\n") + (out.length ? "\n" : ""));
  }

  function gitLsFiles(repo: GitRepo): ShellResult {
    return ok(Object.keys(repo.readIndex()).sort().join("\n") + "\n");
  }

  function gitReset(args: string[], repo: GitRepo): ShellResult {
    const hard = args.includes("--hard");
    const soft = args.includes("--soft");
    const target = args.filter((a) => !a.startsWith("-"))[0] ?? "HEAD";
    const sha = repo.resolveRef(target);
    if (!sha) return fail(`fatal: ambiguous argument '${target}'\n`, 128);
    const branch = repo.currentBranch();
    if (branch) repo.updateRef(`refs/heads/${branch}`, sha);
    else repo.setHEADDetached(sha);
    if (!soft) repo.writeIndex(repo.readTree(repo.commit(sha).tree)); // mixed/hard reset the index
    if (hard) repo.checkoutCommit(sha); // hard also resets the working tree
    return ok(`HEAD is now at ${sha.slice(0, 7)}\n`);
  }

  function gitMerge(args: string[], repo: GitRepo): ShellResult {
    const name = args.filter((a) => !a.startsWith("-"))[0];
    if (!name) return fail("fatal: no merge target\n", 128);
    const other = repo.resolveRef(name);
    const head = repo.resolveRef("HEAD");
    if (!other) return fail(`merge: ${name} - not something we can merge\n`, 1);
    if (!head) return fail("fatal: no HEAD commit\n", 128);
    // Fast-forward only: if HEAD is an ancestor of `other`, advance.
    const ancestors = new Set(repo.history(other).map((h) => h.sha));
    if (head === other) return ok("Already up to date.\n");
    if (ancestors.has(head)) {
      const branch = repo.currentBranch();
      if (branch) repo.updateRef(`refs/heads/${branch}`, other);
      repo.checkoutCommit(other);
      repo.writeIndex(repo.readTree(repo.commit(other).tree));
      return ok(`Updating ${head.slice(0, 7)}..${other.slice(0, 7)}\nFast-forward\n`);
    }
    return fail("merge: only fast-forward merges are supported (no three-way merge)\n", 1);
  }

  function gitConfig(args: string[], repo: GitRepo): ShellResult {
    if (args.includes("--list") || args.includes("-l")) {
      const cfg = repo.configList();
      return ok(Object.entries(cfg).map(([k, v]) => `${k}=${v}`).join("\n") + (Object.keys(cfg).length ? "\n" : ""));
    }
    const positional = args.filter((a) => !a.startsWith("-"));
    if (args.includes("--get")) {
      const v = repo.configGet(positional[0]);
      return v === undefined ? fail("", 1) : ok(v + "\n");
    }
    if (args.includes("--unset")) {
      repo.configUnset(positional[0]);
      return ok();
    }
    if (positional.length >= 2) {
      repo.configSet(positional[0], positional.slice(1).join(" "));
      return ok();
    }
    if (positional.length === 1) {
      const v = repo.configGet(positional[0]);
      return v === undefined ? fail("", 1) : ok(v + "\n");
    }
    return ok();
  }

  function gitRemote(args: string[], repo: GitRepo): ShellResult {
    const sub = args[0];
    if (!sub || sub === "-v" || sub === "--verbose") {
      const cfg = repo.configList();
      const names = new Set<string>();
      for (const k of Object.keys(cfg)) {
        const m = /^remote\.([^.]+)\.url$/.exec(k);
        if (m) names.add(m[1]);
      }
      if (sub === "-v" || sub === "--verbose") {
        let out = "";
        for (const n of names) {
          const url = cfg[`remote.${n}.url`];
          out += `${n}\t${url} (fetch)\n${n}\t${url} (push)\n`;
        }
        return ok(out);
      }
      return ok([...names].join("\n") + (names.size ? "\n" : ""));
    }
    if (sub === "add") {
      repo.configSet(`remote.${args[1]}.url`, args[2]);
      return ok();
    }
    if (sub === "remove" || sub === "rm") {
      repo.configUnset(`remote.${args[1]}.url`);
      return ok();
    }
    return fail(`git remote: unknown subcommand '${sub}'\n`, 1);
  }

  // ---- network subcommands -------------------------------------------------

  // Bound transport (safe to call detached — see helpers/fetch).
  function fetchImpl(): typeof fetch {
    return resolveFetch(deps.fetchImpl);
  }

  async function gitClone(args: string[], ctx: ShellContext): Promise<ShellResult> {
    const positional = args.filter((a, idx) => !a.startsWith("-") && args[idx - 1] !== "--token");
    const url = positional[0];
    if (!url) return fail("fatal: You must specify a repository to clone.\n", 128);
    const repoName = url.replace(/\.git$/, "").replace(/\/$/, "").split("/").pop() || "repo";
    const targetDir = positional[1] ? ctx.resolve(positional[1]) : ctx.resolve(repoName);
    if (ctx.vol.existsSync(targetDir) && ctx.vol.readdirSync(targetDir).length) {
      return fail(`fatal: destination path '${positional[1] ?? repoName}' already exists and is not an empty directory.\n`, 128);
    }
    ctx.vol.mkdirSync(targetDir, { recursive: true });

    const auth = authFromDeps(args);
    const disc = await discoverRefs(url, "upload-pack", auth, fetchImpl());
    // Default branch from the symref=HEAD capability, else "main".
    const symref = disc.capabilities.find((c) => c.startsWith("symref=HEAD:"));
    const defaultBranch = symref ? symref.slice("symref=HEAD:refs/heads/".length) : "main";
    const headRef = disc.refs.find((r) => r.ref === "HEAD") ?? disc.refs.find((r) => r.ref === `refs/heads/${defaultBranch}`);
    if (!headRef) return fail("fatal: remote has no HEAD / default branch\n", 128);

    const repo = GitRepo.init(ctx.vol, targetDir, defaultBranch);
    const pack = await fetchPack(disc.base, [headRef.sha], disc.resolvedAuth, fetchImpl());
    decodePack(pack, repo.store);

    // Set up refs: local branch + remote-tracking + origin url, then checkout.
    repo.updateRef(`refs/heads/${defaultBranch}`, headRef.sha);
    for (const r of disc.refs.filter((x) => x.ref.startsWith("refs/heads/"))) {
      repo.updateRef(`refs/remotes/origin/${r.ref.replace("refs/heads/", "")}`, r.sha);
    }
    repo.setHEADToBranch(defaultBranch);
    repo.configSet("remote.origin.url", url);
    repo.checkoutCommit(headRef.sha);
    return ok(`Cloning into '${positional[1] ?? repoName}'...\n`);
  }

  async function gitFetch(args: string[], repo: GitRepo): Promise<ShellResult> {
    const remoteName = args.find((a) => !a.startsWith("-")) ?? "origin";
    const url = repo.configGet(`remote.${remoteName}.url`);
    if (!url) return fail(`fatal: '${remoteName}' does not appear to be a git repository\n`, 128);
    const auth = authFromDeps(args);
    const disc = await discoverRefs(url, "upload-pack", auth, fetchImpl());
    const heads = disc.refs.filter((r) => r.ref.startsWith("refs/heads/"));
    const wants = heads.map((h) => h.sha).filter((sha) => !repo.store.has(sha));
    if (wants.length) {
      const pack = await fetchPack(disc.base, wants, disc.resolvedAuth, fetchImpl());
      decodePack(pack, repo.store);
    }
    for (const h of heads) repo.updateRef(`refs/remotes/${remoteName}/${h.ref.replace("refs/heads/", "")}`, h.sha);
    return ok(`From ${url}\n${heads.map((h) => ` * branch  ${h.ref.replace("refs/heads/", "")}`).join("\n")}\n`);
  }

  async function gitPull(args: string[], repo: GitRepo): Promise<ShellResult> {
    const fetchRes = await gitFetch(args, repo);
    if (fetchRes.exitCode !== 0) return fetchRes;
    const branch = repo.currentBranch();
    if (!branch) return fail("fatal: not on a branch\n", 128);
    const remoteName = args.find((a) => !a.startsWith("-")) ?? "origin";
    const remoteSha = repo.readRef(`refs/remotes/${remoteName}/${branch}`);
    if (!remoteSha) return ok(fetchRes.stdout + "Already up to date.\n");
    const mergeRes = gitMerge([`refs/remotes/${remoteName}/${branch}`], repo);
    return { stdout: fetchRes.stdout + mergeRes.stdout, stderr: mergeRes.stderr, exitCode: mergeRes.exitCode };
  }

  async function gitPush(args: string[], repo: GitRepo): Promise<ShellResult> {
    const positional = args.filter((a, idx) => !a.startsWith("-") && args[idx - 1] !== "--token");
    const remoteName = positional[0] ?? "origin";
    const branch = positional[1] ?? repo.currentBranch();
    if (!branch) return fail("fatal: no branch to push\n", 128);
    const url = repo.configGet(`remote.${remoteName}.url`);
    if (!url) return fail(`fatal: '${remoteName}' does not appear to be a git repository\n`, 128);
    const localSha = repo.readRef(`refs/heads/${branch}`);
    if (!localSha) return fail(`error: src refspec ${branch} does not match any\n`, 1);

    const auth = authFromDeps(args);
    const disc = await discoverRefs(url, "receive-pack", auth, fetchImpl());
    const remoteRef = disc.refs.find((r) => r.ref === `refs/heads/${branch}`);
    const oldSha = remoteRef?.sha ?? ZERO;
    if (oldSha === localSha) return ok("Everything up-to-date\n");

    // Build a pack of everything reachable from the new commit (the server
    // dedupes against what it has — a valid, non-thin pack).
    const objects = [...repo.reachableObjects(localSha)];
    const pack = encodePack(objects, repo.store);
    const update: PushUpdate = { ref: `refs/heads/${branch}`, oldSha, newSha: localSha };
    const result = await sendPack(disc.base, [update], pack, disc.resolvedAuth, fetchImpl());

    if (!result.unpackOk || result.refResults.some((r) => !r.ok)) {
      const reason = result.refResults.find((r) => !r.ok)?.reason ?? "unpack failed";
      return fail(`error: failed to push to ${url}: ${reason}\n`, 1);
    }
    // Update our remote-tracking ref to match.
    repo.updateRef(`refs/remotes/${remoteName}/${branch}`, localSha);
    return ok(`To ${url}\n   ${oldSha.slice(0, 7)}..${localSha.slice(0, 7)}  ${branch} -> ${branch}\n`);
  }

  // ---- dispatch ------------------------------------------------------------

  // Not `async`: local subcommands return synchronously (so `execSync('git
  // rev-parse …')` works), while the network verbs (clone/fetch/pull/push)
  // return a Promise — the async `exec` path awaits either transparently, and
  // `execSync` throws ERR_SYNC_ASYNC if it hits one of the network verbs.
  return (args, ctx) => {
    const [sub, ...rest] = args;
    if (!sub) return fail("usage: git <command> [<args>]\n", 1);

    // On the tier-1 sync path (`execSync`), the network verbs can't be awaited —
    // fail fast BEFORE touching the transport, so no orphaned fetch is started
    // (a discarded fetch promise would leak an unhandled rejection — CR7).
    if (ctx.sync && (sub === "clone" || sub === "fetch" || sub === "pull" || sub === "push")) {
      throw syncAsyncError(`git ${sub}`);
    }

    // init/clone don't need an existing repo.
    if (sub === "init") return gitInit(rest, ctx);
    if (sub === "clone") return gitClone(rest, ctx);

    const repoOrErr = needRepo(ctx);
    if ("exitCode" in repoOrErr) return repoOrErr;
    const repo = repoOrErr;

    switch (sub) {
      case "add": return gitAdd(rest, repo, ctx);
      case "rm": return gitRm(rest, repo, ctx);
      case "status": return gitStatus(rest, repo);
      case "commit": return gitCommit(rest, repo);
      case "log": return gitLog(rest, repo);
      case "diff": return gitDiff(rest, repo);
      case "branch": return gitBranch(rest, repo);
      case "checkout": return gitCheckout(rest, repo);
      case "switch": return gitCheckout(rest.includes("-c") ? ["-b", ...rest.filter((a) => a !== "-c")] : rest, repo);
      case "tag": return gitTag(rest, repo);
      case "cat-file": return gitCatFile(rest, repo);
      case "hash-object": return gitHashObject(rest, repo, ctx);
      case "rev-parse": return gitRevParse(rest, repo);
      case "ls-files": return gitLsFiles(repo);
      case "reset": return gitReset(rest, repo);
      case "merge": return gitMerge(rest, repo);
      case "config": return gitConfig(rest, repo);
      case "remote": return gitRemote(rest, repo);
      case "fetch": return gitFetch(rest, repo);
      case "pull": return gitPull(rest, repo);
      case "push": return gitPush(rest, repo);
      default:
        return fail(`git: '${sub}' is not a git command. See 'git --help'.\n`, 1);
    }
  };
}
