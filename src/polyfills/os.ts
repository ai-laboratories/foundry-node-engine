/**
 * os — Node's `os` for FoundryNodeEngine.
 * ================================
 *
 * In-browser there's no real OS, so this reports a stable virtual Linux box
 * (the same environment the production build container runs). Values are
 * sensible constants; functions match Node's shapes so packages that read
 * `os.platform()`, `os.EOL`, `os.tmpdir()`, `os.cpus()`, etc. work.
 */

export const EOL = "\n";
export function platform(): string {
  return "linux";
}
export function arch(): string {
  return "wasm32";
}
export function type(): string {
  return "Linux";
}
export function release(): string {
  return "6.0.0-foundry-node-engine";
}
export function version(): string {
  return "#1 FoundryNodeEngine";
}
export function hostname(): string {
  return "foundry-node-engine";
}
export function tmpdir(): string {
  return "/tmp";
}
export function homedir(): string {
  return "/home/user";
}
export function endianness(): "LE" | "BE" {
  // Detect at runtime; browsers/wasm are little-endian in practice.
  return new Uint8Array(new Uint32Array([1]).buffer)[0] === 1 ? "LE" : "BE";
}
export function cpus(): Array<{ model: string; speed: number; times: Record<string, number> }> {
  const n = globalThis.navigator?.hardwareConcurrency ?? 4;
  return Array.from({ length: n }, () => ({
    model: "FoundryNodeEngine Virtual CPU",
    speed: 2400,
    times: { user: 0, nice: 0, sys: 0, idle: 0, irq: 0 },
  }));
}
export function totalmem(): number {
  return 4 * 1024 * 1024 * 1024;
}
export function freemem(): number {
  return 2 * 1024 * 1024 * 1024;
}
export function loadavg(): number[] {
  return [0, 0, 0];
}
export function uptime(): number {
  return (globalThis.performance?.now?.() ?? 0) / 1000;
}
export function networkInterfaces(): Record<string, unknown[]> {
  return {};
}
export function userInfo(): { username: string; uid: number; gid: number; shell: string; homedir: string } {
  return { username: "user", uid: 1000, gid: 1000, shell: "/bin/sh", homedir: "/home/user" };
}

export const constants = {
  signals: { SIGINT: 2, SIGTERM: 15, SIGKILL: 9, SIGHUP: 1 },
  errno: {},
  priority: { PRIORITY_NORMAL: 0 },
};
export const devNull = "/dev/null";

export default {
  EOL,
  platform,
  arch,
  type,
  release,
  version,
  hostname,
  tmpdir,
  homedir,
  endianness,
  cpus,
  totalmem,
  freemem,
  loadavg,
  uptime,
  networkInterfaces,
  userInfo,
  constants,
  devNull,
};
