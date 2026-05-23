/**
 * git/remote — the smart-HTTP transport (clone / fetch / push).
 * =============================================================
 *
 * Speaks git's smart-HTTP v0 protocol over `fetch`:
 *   - discovery: `GET <url>/info/refs?service=git-<verb>-pack` → pkt-line ref
 *     advertisement + capabilities.
 *   - fetch: `POST <url>/git-upload-pack` with `want` lines → `NAK` then a raw
 *     packfile (no side-band requested, so the body is the bare pack).
 *   - push: `POST <url>/git-receive-pack` with `<old> <new> <ref>` + a packfile
 *     → `report-status` (`unpack ok` / `ok <ref>`).
 *
 * Token auth = HTTP Basic (`x-access-token:<token>`), the GitHub/GitLab way;
 * `user:pass@host` in the URL works too. Original; reuses platform `fetch`.
 */

import { bytesToBase64 } from "../../helpers/byte-encoding";
import { pktLine, PKT_FLUSH, parsePktLines } from "./packfile";

const enc = new TextEncoder();
const dec = new TextDecoder();

export interface RemoteAuth {
  token?: string;
  username?: string;
  password?: string;
}

export interface RemoteRef {
  ref: string;
  sha: string;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

// Strip a trailing `.git` is NOT done — git URLs keep it; we just normalise the
// trailing slash and pull any `user:pass@` userinfo out of the URL into auth.
function splitUrl(rawUrl: string, auth: RemoteAuth): { base: string; auth: RemoteAuth } {
  const u = new URL(rawUrl);
  const merged: RemoteAuth = { ...auth };
  if (u.username) merged.username = decodeURIComponent(u.username);
  if (u.password) merged.password = decodeURIComponent(u.password);
  u.username = "";
  u.password = "";
  return { base: u.toString().replace(/\/$/, ""), auth: merged };
}

function authHeaders(auth: RemoteAuth): Record<string, string> {
  let user = auth.username;
  let pass = auth.password;
  if (auth.token) {
    user = user ?? "x-access-token";
    pass = auth.token;
  }
  if (user === undefined && pass === undefined) return {};
  return { Authorization: "Basic " + bytesToBase64(enc.encode(`${user ?? ""}:${pass ?? ""}`)) };
}

/** Parse a smart-HTTP ref advertisement. */
function parseAdvertisement(body: Uint8Array): { refs: RemoteRef[]; capabilities: string[] } {
  const lines = parsePktLines(body);
  const refs: RemoteRef[] = [];
  let capabilities: string[] = [];
  for (const line of lines) {
    if (!line) continue;
    const text = dec.decode(line).replace(/\n$/, "");
    if (text.startsWith("#")) continue; // "# service=…"
    const nul = text.indexOf("\0");
    const refPart = nul >= 0 ? text.slice(0, nul) : text;
    if (nul >= 0) capabilities = text.slice(nul + 1).split(" ").filter(Boolean);
    const sp = refPart.indexOf(" ");
    if (sp < 0) continue;
    const sha = refPart.slice(0, sp);
    const ref = refPart.slice(sp + 1);
    if (/^[0-9a-f]{40}$/.test(sha)) refs.push({ ref, sha });
  }
  return { refs, capabilities };
}

/** Discover a remote's refs for `service` ("upload-pack" or "receive-pack"). */
export async function discoverRefs(
  rawUrl: string,
  service: "upload-pack" | "receive-pack",
  auth: RemoteAuth,
  fetchImpl: typeof fetch,
): Promise<{ base: string; refs: RemoteRef[]; capabilities: string[]; resolvedAuth: RemoteAuth }> {
  const { base, auth: resolvedAuth } = splitUrl(rawUrl, auth);
  const res = await fetchImpl(`${base}/info/refs?service=git-${service}`, {
    headers: { ...authHeaders(resolvedAuth), "User-Agent": "FoundryNodeEngine-git/1.0" },
  });
  if (!res.ok) throw new Error(`git: remote returned ${res.status} ${res.statusText} for ${base}`);
  const body = new Uint8Array(await res.arrayBuffer());
  return { base, resolvedAuth, ...parseAdvertisement(body) };
}

/** Fetch a packfile for the requested commit shas (clone/pull). */
export async function fetchPack(
  base: string,
  wants: string[],
  auth: RemoteAuth,
  fetchImpl: typeof fetch,
): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  wants.forEach((sha, idx) => {
    // First want carries the capabilities we support.
    const caps = idx === 0 ? " no-progress" : "";
    parts.push(pktLine(`want ${sha}${caps}\n`));
  });
  parts.push(PKT_FLUSH);
  parts.push(pktLine("done\n"));
  const reqBody = concat(parts);

  const res = await fetchImpl(`${base}/git-upload-pack`, {
    method: "POST",
    headers: {
      ...authHeaders(auth),
      "Content-Type": "application/x-git-upload-pack-request",
      Accept: "application/x-git-upload-pack-result",
      "User-Agent": "FoundryNodeEngine-git/1.0",
    },
    body: reqBody as BodyInit,
  });
  if (!res.ok) throw new Error(`git: upload-pack returned ${res.status} ${res.statusText}`);
  const body = new Uint8Array(await res.arrayBuffer());

  // Skip leading ACK/NAK pkt-lines; the packfile begins at "PACK".
  let i = 0;
  while (i + 4 <= body.length) {
    if (dec.decode(body.slice(i, i + 4)) === "PACK") break;
    const len = parseInt(dec.decode(body.slice(i, i + 4)), 16);
    if (len === 0) i += 4;
    else i += len;
  }
  if (i >= body.length) throw new Error("git: no packfile in upload-pack response");
  return body.slice(i);
}

export interface PushUpdate {
  ref: string;
  oldSha: string; // 40 zeros for a new ref
  newSha: string;
}

export interface PushResult {
  unpackOk: boolean;
  refResults: Array<{ ref: string; ok: boolean; reason?: string }>;
}

/** Push a packfile + ref updates (receive-pack). */
export async function sendPack(
  base: string,
  updates: PushUpdate[],
  pack: Uint8Array,
  auth: RemoteAuth,
  fetchImpl: typeof fetch,
): Promise<PushResult> {
  const parts: Uint8Array[] = [];
  updates.forEach((u, idx) => {
    const caps = idx === 0 ? "\0report-status" : "";
    parts.push(pktLine(`${u.oldSha} ${u.newSha} ${u.ref}${caps}\n`));
  });
  parts.push(PKT_FLUSH);
  const reqBody = concat([...parts, pack]);

  const res = await fetchImpl(`${base}/git-receive-pack`, {
    method: "POST",
    headers: {
      ...authHeaders(auth),
      "Content-Type": "application/x-git-receive-pack-request",
      Accept: "application/x-git-receive-pack-result",
      "User-Agent": "FoundryNodeEngine-git/1.0",
    },
    body: reqBody as BodyInit,
  });
  if (!res.ok) throw new Error(`git: receive-pack returned ${res.status} ${res.statusText}`);
  const lines = parsePktLines(new Uint8Array(await res.arrayBuffer()));

  const result: PushResult = { unpackOk: false, refResults: [] };
  for (const line of lines) {
    if (!line) continue;
    const text = dec.decode(line).replace(/\n$/, "");
    if (text === "unpack ok") result.unpackOk = true;
    else if (text.startsWith("unpack ")) result.unpackOk = false;
    else if (text.startsWith("ok ")) result.refResults.push({ ref: text.slice(3), ok: true });
    else if (text.startsWith("ng ")) {
      const rest = text.slice(3);
      const sp = rest.indexOf(" ");
      result.refResults.push({ ref: sp >= 0 ? rest.slice(0, sp) : rest, ok: false, reason: sp >= 0 ? rest.slice(sp + 1) : undefined });
    }
  }
  return result;
}
