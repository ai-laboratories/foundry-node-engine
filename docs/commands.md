# Shell commands

The in-engine shell — reached via `fp.createTerminal()`, `Shell.exec()`, or the
[`terminal`](../examples/terminal/) example — ships a coreutils-style command set
plus `node`, the package managers, and `git`. The parser supports **pipes `|`**,
**redirects `> >> <`**, **globs `*` / `src/**`**, **`$VAR` / `${VAR}` / `$(command)`**
expansion, **`&&` / `||`**, and **`( subshells )`**.

Run **`help`** inside any terminal to print this list. Commands are pure handlers
over the VFS — see [src/shell/commands/](../src/shell/commands/); register your own
with `shell.registerCommand(name, handler)`.

## Builtins

| Command | Description |
|---|---|
| `cd` | change the working directory |
| `pwd` | print the working directory |
| `echo` | print arguments (`-n` to omit the newline) |
| `printf` | format and print (`%s`, `\n`, `\t`) |
| `export` | set an environment variable |
| `unset` | remove an environment variable |
| `env` / `printenv` | print the environment |
| `set` | print the environment / accept option flags |
| `alias` / `unalias` | define, list, or remove aliases |
| `type` | show how a name resolves |
| `source` / `.` | run a script file in the current shell |
| `exit` | exit the shell with a status code |
| `true` / `false` / `:` | succeed / fail / no-op |

## Files

| Command | Description |
|---|---|
| `ls` | list directory contents (`-l`, `-a`) |
| `cat` | print file(s) or stdin |
| `touch` | create a file or bump its mtime |
| `mkdir` | create directories (`-p`) |
| `rmdir` | remove empty directories |
| `rm` | remove files/dirs (`-r`, `-f`) |
| `cp` | copy files/dirs (`-r`) |
| `mv` | move or rename files |
| `ln` | create links (`-s` for symlink) |
| `chmod` | change file mode bits (octal) |
| `realpath` | resolve a path to its absolute form |
| `stat` | show a file's size, type, and mode |
| `du` | disk usage of a tree (`-h` human-readable) |
| `truncate` | set a file's size (`-s SIZE`, cut or zero-extend) |
| `cmp` | compare two files byte-by-byte |
| `tee` | write stdin to file(s) and stdout (`-a` append) |
| `tree` | print a directory tree with a summary |

## Text & data

| Command | Description |
|---|---|
| `grep` | search lines by pattern (`-i`, `-v`, `-n`, `-r`, `-c`, `-l`, `-F`) |
| `head` / `tail` | first / last N lines (`-n`) |
| `wc` | count lines/words/bytes (`-l`, `-w`, `-c`) |
| `sort` | sort lines (`-n`, `-r`, `-u`) |
| `uniq` | drop adjacent duplicate lines (`-c`) |
| `tr` | translate or delete characters (`-d`) |
| `cut` | select columns/fields (`-c`, `-f`, `-d`) |
| `sed` | stream edit — `s/re/repl/flags` |
| `rev` | reverse the characters of each line |
| `tac` | reverse the order of lines |
| `nl` | number lines |
| `base64` | encode / decode base64 (`-d`) |
| `diff` | unified diff of two files (via the git engine) |
| `gzip` / `gunzip` | compress / decompress a file (`-k` to keep the source) |
| `seq` | print a sequence of numbers (`START STEP END`) |

## Search

| Command | Description |
|---|---|
| `find` | find files in a tree |
| `which` | locate a command |
| `basename` | strip the directory (and an optional suffix) |
| `dirname` | strip the last path component |

## System

| Command | Description |
|---|---|
| `clear` | clear the screen + scrollback |
| `date` | print the current date and time |
| `whoami` | print the current user (`$USER`) |
| `hostname` | print the hostname |
| `help` | list every command (two columns) |

## Runtime & packages

| Command | Description |
|---|---|
| `node` | run a JavaScript or TypeScript file |
| `npm` / `pnpm` / `yarn` / `bun` | install or run packages (in-browser installer) |
| `git` | clean-room git: `init`, `add`, `commit`, `status`, `log`, `diff`, `branch`, `checkout`, `tag`, `reset`, `merge`, `clone`/`fetch`/`push` over HTTP |

---

See [api.md](./api.md) for the SDK, [how-it-works.md](./how-it-works.md) for the
architecture, and [CHANGELOG.md](./CHANGELOG.md) for recent additions.
