# Decisions

Judgment calls made while implementing `IMPLEMENTATION.md` v0.1.0. Newest last.

## Toolchain

- **TypeScript version:** 7.0.2 was installed by `npm install` and compiles the project with the
  exact §6 config. A 5.9 fallback was not needed and is not used.
- **Node for development:** `.node-version` is `26` per §6 Phase 0. Local checks also run on
  22 and 24 (the `engines` floor). `@types/node` stays on the 22.x line on purpose (§3.1).

## Spec interpretations

- **`CheckContext.secrets`** (§5.2) is typed as `string[]`, but §4.10 step 1 replaces a known
  secret with `[REDACTED:env:NAME]`, which needs the variable name. The implementation uses
  `SecretRef = { name: string; value: string }[]` instead, so the replacement can name the
  variable. This does not change any observable behaviour required by §4.10.
- **`file` size cap message** — §4.5 says `too large for matches`, §4.6.2's table says
  `too large to inspect`. Both are §4. §4.6.2 is the criterion's own exact semantics table, so
  that message wins; recorded here as the resolution of a §4-internal conflict.
- **`receipt show` seal line** — §4.12's example shortens the hash to 12 hex, but the bullet
  right below it says the receipt/criteria SHA-256 is always printed in full (64 hex) because a
  shortened hash cannot prove a receipt was not swapped (C10). The bullet wins in both `verify`
  and `receipt show`.
- **`receipt show --json` `expected`/`actual`** — `expected` is the seal stored in the receipt
  and `actual` is the seal computed from its contents (matching `verifySeal`'s return values).
- **`BASE-NOT-ANCESTOR` message** — §4.8 names the id but not the text. Used:
  `lock base <sha7> is not an ancestor of HEAD — the branch was switched or history rewritten`.
- **RUNNER-CHANGED within a run** — hidden skip-worktree / assume-unchanged paths are checked
  directly (§4.6.3) and therefore also count as changed for RUNNER-CHANGED.
- **`NODE_TEST_CONTEXT` is deleted from the child env** — §4.6.1 requires it. Recorded because the
  failure mode is silent: under a test runner, `NODE_TEST_CONTEXT` makes a nested `node --test`
  print nothing and exit 0 even when its tests fail. The Phase 3 test proves the stripped env
  reports the nested failure (`# fail 1`, exit 1) instead.
- **`receipt show` accepts reformatted JSON** — the seal is computed over the canonical form
  (§4.10 step 4), so whitespace and key order are not part of it. Re-indenting a receipt keeps
  `SEAL OK`; only a change to a value (or to the canonical key set) breaks it. This is required
  behaviour, not an accident of the parser.
- **What `receipt show` calls "not a receipt"** — a file is rejected with exit `1` when it is not
  JSON, is not an object, has `schema !== 1`, has `tool !== "agent-receipt-check"`, or has no
  non-empty `sha256`. Only a well-formed receipt reaches the seal check, so a random JSON file can
  never produce a misleading `SEAL BROKEN` (which would be exit `2`).
- **`<root>` visibility in the path-leak test** — §4.10 truncates a stream tail to its last 200
  characters, and Node 26's TAP failure block ends with `node:internal/...` frames, so the earlier
  absolute `location:` lines are cut before they can be shown. The leak test still runs a failing
  nested `node --test` (real TAP with absolute paths), then echoes the suite's own absolute path as
  the last output before `exit 1`; that guarantees the receipt proves both halves — no raw temp
  path, `<root>` present. The scrubbing itself is unchanged.
- **Hermetic run needs loopback** — `unshare -rn` without raising `lo` makes every localhost stub
  fail (10 failures), because there is no loopback interface inside the new netns. The documented
  hermetic command is `unshare -rn sh -c 'ip link set lo up && npm test'`; that is still
  network-isolated (only loopback exists) and it is the run recorded in Phase 6.
- **Two tests skip under `unshare -r`** — `unshare -r` maps the user to root, and root ignores
  `chmod 000`. The two permission-denied tests therefore skip in the hermetic run only; on a
  normal host they run and pass. The skip is reported, never hidden.
- **Pre-`verify` snapshot consistency (`diff` and `head.dirty`)** — `headInfo` is sampled before
  running criteria alongside `computeChangedSet`, and includes `git ls-files --others
  --exclude-per-directory=.gitignore` so untracked files hidden via `.git/info/exclude` also mark
  `receipt.head.dirty = true` without triggering false `GIT-HIDING` warnings on global excludes.
- **Prominent `LOCK-IGNORED` on criteria path mismatch** — when `.git/agent-receipt/lock.json`
  exists for a different `criteriaPath`, `LOCK-IGNORED` uses `severity: "warn"` so `! LOCK-IGNORED`
  prints before criteria lines; an explicit `--base` override keeps `LOCK-IGNORED` as `info`.
- **`receipt show` defaults to latest receipt** — omitting `<receipt-file>` in `receipt show
  [<receipt-file>] [--json]` inspects the newest `*.json` receipt in `receiptDirectory(root)` (or
  exits `1` if none exist).
