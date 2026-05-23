/**
 * constants — Node's `constants` module (legacy aggregate of fs/os/crypto/
 * signal constants). Pure data. Packages still read `require('constants').O_RDONLY`
 * etc., and the `fs` polyfill (P4) re-exports the file-open flags from here so
 * there's a single source of truth.
 */

// File open flags (fcntl.h values Node uses on Linux).
export const O_RDONLY = 0;
export const O_WRONLY = 1;
export const O_RDWR = 2;
export const O_CREAT = 64;
export const O_EXCL = 128;
export const O_TRUNC = 512;
export const O_APPEND = 1024;
export const O_DIRECTORY = 65536;
export const O_NOFOLLOW = 131072;
export const O_SYNC = 1052672;

// File mode/type bits (stat.st_mode).
export const S_IFMT = 61440;
export const S_IFREG = 32768;
export const S_IFDIR = 16384;
export const S_IFLNK = 40960;
export const S_IRUSR = 256;
export const S_IWUSR = 128;
export const S_IXUSR = 64;

// Access mode flags (access()).
export const F_OK = 0;
export const X_OK = 1;
export const W_OK = 2;
export const R_OK = 4;

// Common signal numbers.
export const SIGINT = 2;
export const SIGTERM = 15;
export const SIGKILL = 9;
export const SIGHUP = 1;

// errno values (subset most code branches on).
export const ENOENT = -2;
export const EEXIST = -17;
export const EACCES = -13;
export const EISDIR = -21;
export const ENOTDIR = -20;

export default {
  O_RDONLY, O_WRONLY, O_RDWR, O_CREAT, O_EXCL, O_TRUNC, O_APPEND, O_DIRECTORY, O_NOFOLLOW, O_SYNC,
  S_IFMT, S_IFREG, S_IFDIR, S_IFLNK, S_IRUSR, S_IWUSR, S_IXUSR,
  F_OK, X_OK, W_OK, R_OK,
  SIGINT, SIGTERM, SIGKILL, SIGHUP,
  ENOENT, EEXIST, EACCES, EISDIR, ENOTDIR,
};
