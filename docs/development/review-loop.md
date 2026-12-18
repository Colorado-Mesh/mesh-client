# Review-loop: catching bot findings before the push

CodeRabbit, Codex, and CodeQL review every pull request. When a finding is only
discovered after push, the fix commit creates new code, which produces new
findings — the `push → findings → fix → push` loop. This page maps the recurring
findings to the local gate that should have caught them, and lists the classes
no gate can fully see.

## Gate map

| Gate                                                  | Runs                                        | Cost            | Covers                                                                  |
| ----------------------------------------------------- | ------------------------------------------- | --------------- | ----------------------------------------------------------------------- |
| Prettier / markdownlint / `sort-package-json --check` | pre-commit                                  | seconds         | formatting, manifest ordering                                           |
| ESLint / oxlint / fallow                              | pre-commit, `check:changed`                 | seconds–minutes | type-aware lint, unused code                                            |
| Semgrep (`.semgrep.yml` + packs)                      | pre-commit (staged), `check:pr`             | ~1 min          | security rules, `existsSync` TOCTOU, electron/child_process/AES rules   |
| Semgrep rule self-test                                | pre-commit, `check:pr`                      | ~2 s            | `.semgrep.yml` fixtures (`scripts/semgrep-tests/`)                      |
| ast-grep (`rules/`)                                   | pre-commit, `check:changed`, `check:pr`, CI | <1 s            | structural rules, `postMessage` origin, protocol string gates           |
| Source-policy + `check:*` scripts                     | pre-commit, CI                              | seconds         | repo invariants (i18n, log IDs, XSS, temp files, IPC, bundle budget)    |
| `check:changed`                                       | pre-push                                    | minutes         | Prettier, ESLint, oxlint, ast-grep, typecheck, Vitest related           |
| `check:pr`                                            | before opening a PR                         | minutes         | `format:check`, `ast:scan`, `check:semgrep`, full lint/typecheck/Vitest |

Semgrep stays local-only by policy (`scripts/requirements-semgrep.txt`); CI runs
`ast:scan` and `ast:test`. A developer without Semgrep still receives the
ast-grep and `check:*` gates, and CI backstops both on the PR.

## Scan roots

`scripts/lib/scan-roots.mjs` is the single source of truth for the policy
scanners that opt into it (`collectPolicyFiles` / `collectSourceFiles`):
`src/`, `scripts/`, `mobile/`, plus root-level `vite` / `vitest` /
`playwright` / `esbuild` configs. Add new source areas there.

Two scanners keep their own directory lists because they need a narrower set:
`check-log-injection.mjs` (`src/main`, `mobile`) and `check-silent-catches.mjs`
(`src/main`, `src/renderer`, `mobile`). Update those lists too when adding a
source area.

This exists because CodeQL scans `mobile/` and root configs while the local
checks did not, so alerts landed after push with no local counterpart.

## CodeQL parity

| CodeQL query                               | Local gate                                                                                  |
| ------------------------------------------ | ------------------------------------------------------------------------------------------- |
| `js/file-system-race`                      | `check:codeql-extensions` (stat→read/open TOCTOU) + Semgrep `mesh-client-fs-check-then-use` |
| `js/post-message-missing-origin-check`     | ast-grep `postmessage-origin-check`                                                         |
| `js/log-injection`                         | `check:log-injection` (now includes `mobile/`)                                              |
| `js/incomplete-url-substring-sanitization` | `check:url-hostname-sanitization`                                                           |
| `js/regex/missing-regexp-anchor`           | not gated — the query is noisy on Rollup `test:` patterns; fix or dismiss per alert         |

## The eight semantic classes

No linter sees these reliably. Check each against the diff before pushing
(the same list lives in `AGENTS.md` §11):

1. **Persist / ack as success** — never report `ok: true` or drop a queue slice
   before the write is acknowledged; `{ changes: 0 }` can mean "DB closed".
2. **Captured identity** — async continuations use the identity/profile captured
   at start, not the focused one at resume.
3. **Supersede guard** — late cleanup compares the captured session token before
   tearing down a newer session.
4. **Input bounds** — every accumulator fed by RF, MQTT, a file, or an archive
   needs a cap and a work budget; stream archive entry limits.
5. **Redaction across lines** — credentials can span lines and quoted keys.
6. **Filesystem TOCTOU** — `existsSync()` then read/write races the filesystem.
7. **Secret storage** — a failed delete or rotate must be reported.
8. **Cross-protocol parity** — capability-gate, never compare a protocol id.

## Workflow

1. Implement.
2. `pnpm run check:changed` (this runs automatically on `git push`).
3. Self-review the diff against the eight classes above.
4. `pnpm run check:pr` before opening or updating the PR.
5. Open the PR when the local gates are green. `.coderabbit.yaml` sets
   `auto_review.drafts: false`, so draft PRs are **not** reviewed automatically —
   if you work in a draft, trigger `@coderabbitai review` yourself.
6. Split diffs above ~2,000 lines; large PRs are where the loop starts.
7. When fixing a bot/CodeQL/Semgrep finding on a PR, also land the earliest
   fitting local gate for that class (Semgrep, ast-grep, and/or tests) — see
   `AGENTS.md` §11. Prefer gates that fail in pre-commit before the next PR.

## Measuring

Bot findings per PR can be pulled with `gh` to confirm a class is trending to
zero:

```sh
PR=1694
gh pr view "$PR" --json reviews,comments \
  --jq '[.reviews[].author.login, .comments[].author.login] | unique'
gh api "repos/Colorado-Mesh/mesh-client/pulls/$PR/comments?per_page=100" \
  --jq '.[] | select(.user.login|test("coderabbitai|chatgpt-codex-connector|github-advanced-security")) | [.path, .body[0:160]]'
```
