# Architecture — agent-receipt-check

Zero-dependency Node.js (`>=22`) CLI that locks pre-run JSON acceptance criteria inside `.git/agent-receipt/` and re-evaluates actual project state into a canonical SHA-256-sealed receipt.

## Component Map

```mermaid
flowchart TD
  CLI["src/cli.ts + src/args.ts"] --> LOCK["src/commands/lock.ts"]
  CLI --> VERIFY["src/commands/verify.ts"]
  CLI --> SHOW["src/commands/show.ts"]

  LOCK --> SCHEMA["src/criteria/schema.ts"]
  LOCK --> LOCKFILE["src/criteria/lock.ts\n(.git/agent-receipt/lock.json)"]

  VERIFY --> LOAD["src/criteria/load.ts\n(4-rule base resolution)"]
  LOAD --> LOCKFILE
  VERIFY --> SCHEMA
  VERIFY --> GIT["src/git.ts\n(changedSet + headInfo + anti-hiding)"]
  VERIFY --> CHECKS["src/checks/{index,test,file,diff,http,count,json}.ts"]
  CHECKS --> EXEC["src/exec.ts\n(child_process boundary)"]
  VERIFY --> RECEIPT["src/receipt/{build,write}.ts\n+ src/redact.ts + src/canonical.ts"]
  VERIFY --> REPORT["src/report/human.ts"]

  SHOW --> RSHOW["src/receipt/show.ts + src/canonical.ts"]
```

## Module & Security Boundaries

1. **Zero runtime dependencies (`test/policy/package.test.ts`):**
   - `dependencies`, `optionalDependencies`, `peerDependencies`, and install-lifecycle scripts (`preinstall`, `install`, `postinstall`, `prepare`) are forbidden.
   - `devDependencies` are strictly `typescript` and `@types/node` (pinned to the `22.x` line so `tsc` catches APIs absent from the `engines.node >= 22` floor).

2. **Network & subprocess isolation (`test/policy/network-imports.test.ts`):**
   - Only `src/checks/http.ts` may import `node:http` / `node:https` (`GET` only, no redirects, 1 MiB byte cap, total deadline timer, proxies ignored). `fetch`, `undici`, `node:net`, `node:tls`, `node:dgram`, `node:http2`, `node:dns`, and `WebSocket` are forbidden across `src/`.
   - Only `src/exec.ts` may import `node:child_process`. `git()` always uses `execFile` without a shell (`core.quotepath=off`, `GIT_OPTIONAL_LOCKS=0`, `GIT_TERMINAL_PROMPT=0`). `runCommand()` strips `NODE_TEST_CONTEXT` so nested `node --test` runs execute for real, runs detached process groups on POSIX, and reaps/escalates (`SIGTERM` → `SIGKILL`) on timeout or `SIGINT`/`SIGTERM`.

3. **Root containment (`src/paths.ts`, `src/root.ts`):**
   - Inside a git repository, `--root` must match `git rev-parse --show-toplevel`.
   - `resolveInRoot` rejects NUL bytes, POSIX/Windows absolute paths, and `..` escapes.
   - `checkRootContainment` walks path segments with `lstat` (including intermediate and dangling symlinks) before `file`, `json`, or `count` reads disk, returning `UNVERIFIED` (`symlink points outside root` or `not a regular file` on FIFOs/devices).

4. **Redaction & path scrubbing (`src/redact.ts`, `src/receipt/build.ts`):**
   - Every outgoing string (`claim`, `spec`, `evidence`, `reason`, `findings`) runs `redact` → `scrubPaths` → `excerpt` in that exact order so secrets are never sliced across truncation boundaries.
   - `redactUrl` strips URL userinfo, masks sensitive query keys, and scrubs known env/header `SecretRef` values in both raw and percent/query-encoded forms.
   - `scrubPaths` replaces logical, `realpath`, forward-slash (Windows), and `file://` forms of `root` (`<root>`) and `os.homedir()` (`~`).

5. **Canonical JSON seal (`src/canonical.ts`, `src/criteria/schema.ts`):**
   - All numbers in criteria and receipts must be safe integers (`Number.isSafeInteger`); object keys sort by Unicode code point (`byCodePoint`) so SHA-256 seals match Python's `json.dumps(d, sort_keys=True, separators=(',', ':'), ensure_ascii=False)` byte-for-byte.
   - Both `writeLock` and `writeReceipt` write atomically via `<file>.tmp` + `rename`.

6. **Hermetic test suite (`test/helpers/net-guard.ts`):**
   - Preloaded via `--import` in `npm test` and propagated via `NODE_OPTIONS` into CLI child processes; blocks any socket connect outside `127.0.0.1` / `localhost` / `::1`.
