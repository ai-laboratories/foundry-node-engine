/**
 * git remote tests (P10d) — clone / fetch / push over a FAKE smart-HTTP server.
 *
 * The fake server is itself backed by a real GitRepo + packfile codec on a
 * second volume, so this exercises the whole stack end-to-end: ref
 * advertisement, want/done negotiation, packfile encode on the server →
 * decode on the client (clone), and the reverse for push (client encodes a
 * pack, server decodes it and updates its ref).
 */
import { describe, it, expect, beforeEach } from "vitest";
import { MemoryVolume } from "@/memory-volume";
import { Shell } from "@/shell/shell";
import { FILE_OPS } from "@/shell/commands/file-ops";
import { makeGit } from "@/shell/git/git-command";
import { GitRepo } from "@/shell/git/repo";
import { encodePack, decodePack, pktLine, parsePktLines, PKT_FLUSH } from "@/shell/git/packfile";

const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b: Uint8Array) => new TextDecoder().decode(b);

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

// A fake `fetch` implementing git smart-HTTP for `server` (a GitRepo). Records
// the auth header it saw so the test can assert token auth was sent.
function makeServer(server: GitRepo, seenAuth: { value?: string }) {
  return async (url: string | URL, init?: RequestInit): Promise<Response> => {
    const u = new URL(String(url));
    seenAuth.value = (init?.headers as Record<string, string> | undefined)?.Authorization;

    if (u.pathname.endsWith("/info/refs")) {
      const service = u.searchParams.get("service")!; // git-upload-pack | git-receive-pack
      const heads = server.listRefs("refs/heads");
      const headSha = server.resolveRef("HEAD");
      const parts: Uint8Array[] = [pktLine(`# service=${service}\n`), PKT_FLUSH];
      const caps = service === "git-upload-pack" ? "\0symref=HEAD:refs/heads/main no-progress" : "\0report-status";
      // First advertised ref carries the capability list (after a NUL).
      if (headSha) parts.push(pktLine(`${headSha} HEAD${caps}\n`));
      heads.forEach((h, i) => parts.push(pktLine(`${h.sha} ${h.ref}${headSha || i ? "" : caps}\n`)));
      parts.push(PKT_FLUSH);
      return new Response(concat(parts) as BodyInit, { status: 200 });
    }

    const bodyBuf = new Uint8Array(init!.body as ArrayBuffer);

    if (u.pathname.endsWith("/git-upload-pack")) {
      // Parse `want <sha>` lines, gather reachable objects, send NAK + pack.
      const wants: string[] = [];
      for (const line of parsePktLines(bodyBuf)) {
        if (line && dec(line).startsWith("want ")) wants.push(dec(line).slice(5, 45));
      }
      const objs = new Set<string>();
      for (const w of wants) for (const o of server.reachableObjects(w)) objs.add(o);
      const pack = encodePack([...objs], server.store);
      return new Response(concat([pktLine("NAK\n"), pack]) as BodyInit, { status: 200 });
    }

    if (u.pathname.endsWith("/git-receive-pack")) {
      // Split command pkt-lines (up to flush) from the trailing packfile.
      let i = 0;
      const updates: Array<{ oldSha: string; newSha: string; ref: string }> = [];
      while (i + 4 <= bodyBuf.length) {
        const len = parseInt(dec(bodyBuf.slice(i, i + 4)), 16);
        if (len === 0) { i += 4; break; }
        const text = dec(bodyBuf.slice(i + 4, i + len)).replace(/\0[\s\S]*$/, "").trim();
        const [oldSha, newSha, ref] = text.split(" ");
        updates.push({ oldSha, newSha, ref });
        i += len;
      }
      const pack = bodyBuf.slice(i);
      decodePack(pack, server.store);
      for (const up of updates) server.updateRef(up.ref, up.newSha);
      const resp = concat([pktLine("unpack ok\n"), ...updates.map((u2) => pktLine(`ok ${u2.ref}\n`)), PKT_FLUSH]);
      return new Response(resp as BodyInit, { status: 200 });
    }

    return new Response("not found", { status: 404 });
  };
}

let serverVol: MemoryVolume;
let server: GitRepo;
let seenAuth: { value?: string };
let fakeFetch: typeof fetch;
let clientVol: MemoryVolume;

beforeEach(async () => {
  // Build a server repo with two commits via its own Shell.
  serverVol = new MemoryVolume();
  serverVol.mkdirSync("/srv", { recursive: true });
  const ssh = new Shell(serverVol, { cwd: "/srv" });
  let clk = 1_700_000_000_000;
  ssh.registerCommands(FILE_OPS);
  ssh.registerCommand("git", makeGit({ now: () => (clk += 1000) }));
  await ssh.exec("git init");
  await ssh.exec('git config user.name "Srv"');
  await ssh.exec('git config user.email "s@x.io"');
  serverVol.writeFileSync("/srv/README.md", "# hello\n");
  serverVol.writeFileSync("/srv/src.js", "console.log(1)\n");
  await ssh.exec("git add .");
  await ssh.exec('git commit -m "initial"');
  serverVol.writeFileSync("/srv/README.md", "# hello\nmore\n");
  await ssh.exec("git add README.md");
  await ssh.exec('git commit -m "second"');

  server = new GitRepo(serverVol, "/srv");
  seenAuth = {};
  fakeFetch = makeServer(server, seenAuth) as unknown as typeof fetch;
  clientVol = new MemoryVolume();
  clientVol.mkdirSync("/work", { recursive: true });
});

function clientShell() {
  const sh = new Shell(clientVol, { cwd: "/work" });
  let clk = 1_800_000_000_000;
  sh.registerCommands(FILE_OPS);
  sh.registerCommand("git", makeGit({ now: () => (clk += 1000), fetchImpl: fakeFetch }));
  return sh;
}

describe("clone", () => {
  it("materialises the working tree + history from the remote", async () => {
    const sh = clientShell();
    const r = await sh.exec("git clone https://git.example/repo.git proj --token SECRET");
    expect(r.exitCode).toBe(0);
    // Files arrived with the latest content.
    expect(clientVol.readFileSync("/work/proj/README.md", "utf8")).toBe("# hello\nmore\n");
    expect(clientVol.readFileSync("/work/proj/src.js", "utf8")).toBe("console.log(1)\n");
    // Token auth was sent as HTTP Basic.
    expect(seenAuth.value).toMatch(/^Basic /);
    // History is present (2 commits).
    const cloned = new Shell(clientVol, { cwd: "/work/proj" });
    cloned.registerCommand("git", makeGit({ fetchImpl: fakeFetch }));
    const log = await cloned.exec("git log --oneline");
    expect(log.stdout.trim().split("\n").length).toBe(2);
    expect(log.stdout).toContain("second");
    // origin remote recorded.
    expect((await cloned.exec("git remote -v")).stdout).toContain("https://git.example/repo.git");
  });
});

describe("push", () => {
  it("encodes + uploads a new commit the server can read back", async () => {
    // Clone, make a local commit, push it.
    const sh = clientShell();
    await sh.exec("git clone https://git.example/repo.git proj");
    const proj = new Shell(clientVol, { cwd: "/work/proj" });
    let clk = 1_900_000_000_000;
    proj.registerCommands(FILE_OPS);
    proj.registerCommand("git", makeGit({ now: () => (clk += 1000), fetchImpl: fakeFetch }));
    await proj.exec('git config user.name "Client"');
    await proj.exec('git config user.email "c@x.io"');
    clientVol.writeFileSync("/work/proj/new.txt", "from client\n");
    await proj.exec("git add new.txt");
    await proj.exec('git commit -m "client commit"');
    const localSha = (await proj.exec("git rev-parse HEAD")).stdout.trim();

    const push = await proj.exec("git push origin main --token TKN");
    expect(push.exitCode).toBe(0);

    // The server now has the pushed commit + its new blob.
    expect(server.readRef("refs/heads/main")).toBe(localSha);
    const serverTree = server.readTree(server.commit(localSha).tree);
    expect(serverTree["new.txt"]).toBeTruthy();
    expect(server.blobText(serverTree["new.txt"].sha)).toBe("from client\n");
  });

  it("reports up-to-date when nothing changed", async () => {
    const sh = clientShell();
    await sh.exec("git clone https://git.example/repo.git proj");
    const proj = new Shell(clientVol, { cwd: "/work/proj" });
    proj.registerCommand("git", makeGit({ fetchImpl: fakeFetch }));
    const push = await proj.exec("git push origin main");
    expect(push.stdout).toContain("up-to-date");
  });
});

describe("fetch + pull", () => {
  it("fetch updates remote-tracking refs; pull fast-forwards", async () => {
    const sh = clientShell();
    await sh.exec("git clone https://git.example/repo.git proj");

    // Advance the server with a third commit.
    const ssh = new Shell(serverVol, { cwd: "/srv" });
    let clk = 1_750_000_000_000;
    ssh.registerCommands(FILE_OPS);
    ssh.registerCommand("git", makeGit({ now: () => (clk += 1000), fetchImpl: fakeFetch }));
    serverVol.writeFileSync("/srv/third.txt", "third\n");
    await ssh.exec("git add third.txt");
    await ssh.exec('git commit -m "third"');

    const proj = new Shell(clientVol, { cwd: "/work/proj" });
    proj.registerCommands(FILE_OPS);
    proj.registerCommand("git", makeGit({ fetchImpl: fakeFetch }));
    const pull = await proj.exec("git pull origin");
    expect(pull.exitCode).toBe(0);
    expect(clientVol.existsSync("/work/proj/third.txt")).toBe(true);
    expect(clientVol.readFileSync("/work/proj/third.txt", "utf8")).toBe("third\n");
  });
});
