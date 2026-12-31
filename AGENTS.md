# AGENTS.md: Coding Guidelines for AI Assistants

This file is the **only** repo-owned, tool-agnostic instruction bundle for coding assistants (Cursor, Claude Code, Copilot, Windsurf, etc.). **Subsystem detail** lives in [`docs/development/index.md`](docs/development/index.md) — open the matching guide when a task touches that area. [ARCHITECTURE.md](ARCHITECTURE.md) and [CONTRIBUTING.md](CONTRIBUTING.md) are human references; read them when you need layout or contribution process beyond what's here.

## 1. Scope & Workflow

- Only change what was asked. No drive-by refactors, reformatting, or types/comments outside scope.
- **Credits ↔ package.json:** When adding or renaming a person under **Authors** or **Contributors** in [`docs/credits.md`](docs/credits.md), also add/update the matching entry in root `package.json` `contributors` (same order as credits). Format: `"DisplayName https://github.com/handle"` when a GitHub URL exists, otherwise the credits display name/callsign only (e.g. `"megabear - KD5IHC"`). Do **not** put Colorado Mesh org thanks, Acknowledgements projects, or dependency/binary attribution tables into `contributors`. npm license tables live in [`docs/third-party-licenses.md`](docs/third-party-licenses.md) (`pnpm run docs:licenses`); do not hand-edit them or put them in credits.
- **Testing:** Ship a passing test for behavioral changes; do not call the task done without it.
- **Stateful/I/O code:** Preserve integrity on failure; document failure point, fallback, and logging where it matters.
- **Pre-commit patience:** Pre-commit runs staged-related Vitest, staged ESLint/oxlint, `fallow audit --type-aware --staged`, full typecheck, and path-gated `check:*` scripts. Be patient — do not interrupt or force-skip. Green pre-commit ≠ green CI or release. Full hook order: [Git hooks](docs/development-environment.md#6-git-hooks-and-pre-commit-behavior). **PR CI** ([`tests.yaml`](.github/workflows/tests.yaml)) uses merge-base-related Vitest and fails closed to the full suite when scoping is unsafe; `merge_group` / `main` push / manual runs always run full Vitest with coverage. Use **`pnpm run check:pr`** before opening/updating a PR; **`pnpm run release`** runs full Vitest plus ungated `check:*` (including `check:i18n`).
- **Fresh clone (humans and AIs):** Follow [First run](docs/development-environment.md#first-run-humans-and-ais): `check-environment` → `setup:dev` / install → `check:environment` exit 0 → optional `pnpm run dev` → confirm `core.hooksPath` is `.githooks` and run `pnpm run check:changed` before push.
- **Bundle CI / main size budget:** [bundle-size.yaml](.github/workflows/bundle-size.yaml) runs the production main bundle regression on every PR. Budget: `MAIN_BUNDLE_SIZE_BUDGET_BYTES` in [`scripts/esbuild-main-build.test.mjs`](scripts/esbuild-main-build.test.mjs) (`pnpm run check:main-bundle`). **Never raise** that budget unless the developer explicitly asks. Prefer sibling esbuild entries, externals, and metafile analysis. If still over budget, **stop and prompt** with measured size, remediation tried, and whether a bump is acceptable. See [CI/CD](docs/ci-cd.md#bundle-size-bundle-sizeyaml).
- **Semgrep × ESLint (do not thrash):** Semgrep and ESLint are separate tools with separate suppressions. Green Semgrep ≠ green lint. After Semgrep-driven edits (or before `git commit`), run `pnpm exec eslint --cache <paths>` and fix fallout. Dual suppress for `new RegExp(...)`: nosemgrep on the line above **and** eslint-disable on the `new RegExp` line — do not replace one with the other. Prefer real fixes (`joinUnderRoot`, argv-only `spawn`, `authTagLength: 16`) over suppressions. Full FP policy: [`scripts/check-semgrep.mjs`](scripts/check-semgrep.mjs).
- **Before staging a large logging/security edit:** Prefer `logCaughtDebug` / catch helpers; then `pnpm exec eslint --cache --fix <touched>`; `pnpm run check:log-injection && pnpm run check:silent-catches && pnpm run check:log-ids`; if `src/main/` or esbuild main-build scripts touched: `pnpm run check:main-bundle` (sibling entry first; never bump budget); `pnpm exec vitest related <touched paths> --coverage.enabled=false` plus contract tests that grep changed log strings.

### Platform parity

- **Default:** behavioral fixes and UI lifecycle changes apply to **linux, darwin, and win32** unless there is a documented, justified OS-specific exception.
- A reporter platform does **not** by itself narrow scope — reason about other platforms before splitting code paths.
- Branch on `getPlatform()` / `process.platform` only at the OS API boundary; prefer shared state machines elsewhere.
- **Document exceptions** with `// OS-specific: …` and, when non-obvious, a PR note.
- **Tests:** `it.each(['linux', 'darwin', 'win32'])` when behavior is shared.

### Protocol parity

- **Default:** feature and UI changes — especially **chat panel** and other shared UI — apply to **all registered protocols** in `REGISTERED_MESH_PROTOCOLS` (**Meshtastic, MeshCore, Reticulum, MeshCom**) unless there is a documented, justified protocol-specific exception.
- Gate with `ProtocolCapabilities` / `useRadioProvider(protocol)` — never `protocol === 'meshcore'` (or any other id) as the primary feature switch.
- **Document exceptions** inline or in the PR for genuinely protocol-specific features (MeshCom is opt-in / often capability-off for MT-only modules).
- **Tests:** cover all registered protocols when behavior is shared (`it.each([...REGISTERED_MESH_PROTOCOLS])` or an explicit four-id list). Capability-gated features may omit protocols that advertise the capability as false.

## 2. Architecture & Domain

Electron: `src/main/` (Node, SQLite, BLE, MQTT), `src/preload/` (bridge), `src/renderer/` (React 19, Vite, Zustand). **Multi-protocol:** Meshtastic, MeshCore, Reticulum, and MeshCom (opt-in); gate UI with `ProtocolCapabilities` and `useRadioProvider(protocol)`. **pnpm** only. **Never** add cryptocurrency tech or dependencies.

**Colors:** Tailwind utilities; neutrals are the **ink** scale (`--color-ink-*`; `slate-*` / `zinc-*` / `gray-*` rejected by source-policy); protocol scales emerald / cyan / yellow (`lib/protocolTheme.ts`); status green / orange / red / indigo. Theme tokens via CSS custom properties in `styles.css`. Avoid inline hex in JSX. Shell/copy rules: [`docs/style-guide.md`](docs/style-guide.md).

**Layout & IPC:** Path alias `@/*` → `src/*`. Entry points: `src/main/index.ts`, `src/preload/index.ts`, `src/renderer/main.tsx`, `src/renderer/App.tsx`. Full boundary table, hooks vs runtime vs lib, App wiring, and IPC checklist: [ARCHITECTURE.md](ARCHITECTURE.md) and [renderer-hooks.md](docs/development/renderer-hooks.md).

**Code style and testing:** [CONTRIBUTING.md](CONTRIBUTING.md#code-style--standards).

### Multi-protocol

```typescript
import { useRadioProvider } from '@/lib/radio/providerFactory';
const capabilities = useRadioProvider(protocol);
```

## 3. Security & Error Handling

- Catches must log (`logCaughtDebug` / `console.debug` / warn / error), rethrow, or (rarely) `// catch-no-log-ok <reason>` when even debug would be harmful. Prefer `logCaughtDebug(tag, err)` from `src/main/caughtErrorPolicy.ts` — it sanitizes. Soft catches must **not** rethrow. Avoid raw `console.debug(tag, e)` in `src/main` (passes silent-catches but fails `check:log-injection`). Serious unexpected main failures may use `reportCaughtSeriousError` (consent-gated crash dialog; still no rethrow). Prefer Result types over deep nesting.
- **Logging:** `console.debug` / `warn` / `error` as appropriate; no bare `console.log`. **`mcL####` only on warn/error** (allocate in [`src/shared/logMessageIds.ts`](src/shared/logMessageIds.ts); never reuse; enforced by `pnpm run check:log-ids`). **Never add IDs to debug/info.** When changing warn/error text or adding IDs, update matching `toHaveBeenCalledWith` / `index.contract.test.ts` / source-contract regexes in the **same change**.
- **Verbose logging:** By default only warn/error are written to the on-disk log (and Log panel stream). Users enable debug/info via **App → Log panel → Write debug and info to the log file** (`verboseLogging`). Agents diagnosing locally may set `MESH_CLIENT_VERBOSE_LOG=1`.
- **Log injection:** Call `sanitizeLogMessage()` on user-controlled strings before `appendLine()` or loggers. **Applies to `console.debug` / `info` / `warn` / `error` in main** (recursive `src/main/**`), not only `appendLine`. Never pass raw `e`/`err` as a console arg; use `sanitizeLogMessage(...)` or the catch helpers (`logCaughtDebug`).
- **Injected Chromium scripts:** Do not run catch/log-id/sanitize rewrites inside `webContents.executeJavaScript` template literals. Keep browser-safe JS only; sanitize on the main side after return.
- **IPC:** Namespaced channels (`db:*`, `mqtt:*`, etc.); expose only via `contextBridge` in preload; **never** expose `ipcRenderer` directly.
- **System boundaries:** Follow repo security rules for subprocess APIs, DOM/HTML sinks, and dynamic code. Validate external inputs; do not over-validate internal code.
- **CodeQL — insecure temp files (`js/insecure-temporary-file`):** Never write to a predictable path under `os.tmpdir()` / `tmpdir()`. Always `fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-…-'))` (or `fs.promises.mkdtemp`) and write **inside** that unique directory. String-only tmpdir joins for mocks (no disk write) are OK. Enforced by `pnpm run check:insecure-temp-files`. See `.github/codeql/README.md`.

## 4. Code Style

- **Prettier:** Semi always, single quotes, trailing commas, print width 100, tab 2, LF.
- **TypeScript:** Strict; avoid `any`; prefer `unknown` + guards; export types; prefer interfaces over type aliases.
- **Shared validation:** Reuse helpers instead of inline clamps/parsers. TCP ports → `clampTcpPort()` in `src/shared/tcpPort.ts`; time units in `src/shared/timeConstants.ts` must derive from `MS_PER_SECOND`.
- **Domain error tags:** Use `markPairingRelatedError()` / `isPairingRelatedError()` from `src/shared/blePairingError.ts` — do not attach ad-hoc properties to `Error`.
- **RF connect APIs:** Discriminated unions in `src/renderer/lib/rfConnectionTypes.ts` (`RfConnectionTransportOpts`, `RfConnectFn`, `RfConnectAutomaticFn`).
- **React:** Function components only; `exhaustive-deps` is errors; `?.` in JSX; every interactive control needs `aria-label`.
- **Zustand:** Module-level defaults for stable refs; prefer `useStore(s => s.field)` over broad subscriptions; for `connectionStore`, never bare `useConnectionStore()` — use an identity-scoped selector; `persist` for low-stakes localStorage, typed IPC for SQLite durables (see [renderer-storage.md](docs/development/renderer-storage.md)); extract time constants to `src/renderer/lib/timeConstants.ts`.
- **Performance:** No hot-path O(n); lazy cleanup when collections grow large.

### UI copy (i18n)

Never hardcode user-visible English. All UI copy goes through i18next.

1. Add the key to `src/renderer/locales/en/translation.json` (English is source of truth).
2. Use nested dot keys that match nearby strings (e.g. `chatPanel.sendFailed`, `aria.closeDialog`).
3. In React: `const { t } = useTranslation()` then `t('your.key')`.
4. Outside React: `import i18n from '../lib/i18n'` (adjust path) and `i18n.t('your.key')`.

Translate labels, buttons, headings, tooltips, placeholders, toasts, errors, empty states, confirmations, and `aria-label` / `title`. Use interpolation for dynamic values: `t('app.nodeLabel', { name })`.

**English OK:** test descriptions/fixtures; dev-only `console.debug` / `warn` / `error`; protocol wire payloads, log tags, IPC channel names, internal enums; third-party/firmware strings passed through; headless remote-control HTML in `src/main/headless/remote-control-page.ts` (English-only by design).

Before finishing UI work: grep changed files for new quoted English in JSX/props/toasts; run `pnpm run check:i18n` for new keys. Depth: [docs/localization.md#maintainer-workflow](docs/localization.md#maintainer-workflow).

## 5. Testing

- Renderer: jsdom (`src/renderer/**/*.test.{ts,tsx}`). Main: node (`src/main/**/*.test.ts`, `src/architecture/**/*.test.ts`, `src/shared` / preload / scripts).
- **Source policy (Vitest registry):** [`src/architecture/sourcePolicyRules.ts`](src/architecture/sourcePolicyRules.ts) + [`sourcePolicy.ts`](src/architecture/sourcePolicy.ts) — prefer a rule there over a new `scripts/check-*.mjs`. Suppress with `// source-policy-ok <rule-id> <reason>`. Pre-commit always appends `src/architecture/sourcePolicy.test.ts` when any TypeScript under `src/` is staged.
- **Reticulum sidecar (Rust):** `pnpm run check:reticulum-sidecar` (full-feature fmt + Clippy + test when `cargo` on `PATH` and sidecar paths staged). Coverage threshold only in `tests.yaml` when sidecar paths change.
- **Temp dirs in tests:** `mkdtempSync(path.join(os.tmpdir(), 'prefix-'))` — never a fixed name under `os.tmpdir()`.
- Prefer `mockConsoleWarn` / `withMockedConsoleWarn` from `src/renderer/lib/vitestConsoleMock.ts` over ad-hoc `vi.spyOn(console, 'warn')`.
- Monolithic runtimes may use **source contract tests** when full integration mocking is impractical — see [development-environment.md](docs/development-environment.md#vitest-projects-and-worker-allocation). Runtime contract tests that load `use*Runtime.ts` must use `loadRuntimeSource()`.
- Mock console before spying logged errors in `beforeEach` when shared.
- Update `src/main/index.contract.test.ts` when CSP, build config, IPC limits, log filters, warn/error message literals, or `mcL####` prefixes change.

### Accessibility / axe

- **Dev:** `@axe-core/react` in `pnpm run dev`; treat `serious` axe console output as a bug.
- **CI:** `vitest-axe` + `toHaveNoViolations()` on the rendered subtree.
- **Do not mock `themeColors` in component axe tests** — call `hydrateAxeThemeColors()` from `src/renderer/lib/a11yTestHelpers.ts` (source-policy `axe-tests-hydrate-theme-colors`).
- **When to add tests:** New or changed UI with custom foreground/background pairs—especially `text-2xs` / `text-xs` on saturated fills. Font sizes are rem tokens (`text-2xs` … `text-title`), never `text-[Npx]` (source-policy `renderer-font-size-in-rem`).
- **Theme tokens:** one accent (default Sky `#38bdf8`, `DEFAULT_THEME_COLORS.brandGreen`); primary fills `bg-brand-green` with **`text-app-bg`**; accent text `text-bright-green`; never `text-white` on the accent or `text-readable-green` on dark surfaces. Success/online uses Tailwind green, not the accent. `readable-green` is for white-text fills (must pass 4.5:1 with white). Readable text ≥ `text-label`; `text-2xs` / `text-3xs` for badges only. Radius: `rounded-badge|control|card|modal|container`; shadows: `--shadow-level-1` … `--shadow-level-4`.
- **`animate-pulse`:** Never on the same element as small text with strict contrast fills — use a separate `aria-hidden` decorative layer (connection-status header pulses are the documented exception).
- **Badge patterns:** Rail/section-tab/launcher unread: `bg-red-600 text-white` (pending rncp offers `bg-orange-800`); protocol-switcher: protocol 700 step + white text.
- **Manual:** [`docs/accessibility-checklist.md`](docs/accessibility-checklist.md).

## 6. Commands & CI Checks

**Key commands:** `pnpm run dev`, `pnpm run lint`, `pnpm run typecheck`, `pnpm run test:run`, `pnpm run check:pr`, `pnpm run ast:scan`, `pnpm run ast:test`, `pnpm run check:semgrep`, `pnpm run update`. Electron E2E: `pnpm run test:e2e:build` (or `test:e2e` after `build`); [`.github/workflows/e2e.yaml`](.github/workflows/e2e.yaml). Reticulum sidecar: `pnpm run check:reticulum-sidecar`, `pnpm run reticulum:sidecar:clippy:full`, `pnpm run reticulum:sidecar:test`.

- **Local gates run in pre-commit and CI:** Semgrep (staged files) and ast-grep (`rules/`) both run in `.githooks/pre-commit`; `check:changed` and `check:pr` add ast-grep, and `check:pr` also runs `format:check`, `check:semgrep`, and `check:semgrep-rules` (fixtures in `scripts/semgrep-tests/`). CI runs `ast:scan` + `ast:test`; Semgrep is local-only by policy (`scripts/requirements-semgrep.txt`).

- **Linux sidecar packaging (glibc):** Release Linux sidecars use `cargo zigbuild` targeting **glibc 2.35** — do **not** ship from plain `cargo build` on latest host glibc. See [docs/ci-cd.md#linux-sidecar-glibc](docs/ci-cd.md#linux-sidecar-glibc).
- **ESLint type-aware scopes:** production `src/**` enables `no-unsafe-*`; tests keep those off. `no-unnecessary-condition` is error only for `src/shared/**` and `src/renderer/lib/**`.
- **Local Linux CI (optional):** `act:ci` / `act:tests` / … — see [docs/ci-cd.md](docs/ci-cd.md). **`dist:mac`** / **`dist:mac:publish`** always run `scripts/verify-mac-packaging.mjs`.

### Update script sync

After `pnpm run update` (or finishing a deps-update branch):

- Process **every** upstream watch warning in the **same** change/PR — do not skip or defer Ratspeak / MECP / MeshCom / new-org-repo warnings.
- Re-vendor, bump `reviewed-ref`, or add known org repos until a re-check is quiet (or document a genuine intent conflict for the user).
- Prefer the **latest** resolvable published versions the tree can install/build; do not hold below latest for “deliberate” or “large” bumps alone. Hard blockers (peer conflict, broken native binding, overlay that will not apply) belong in the PR body.
- Keep `scripts/update.sh` watch/overlay entry lists in sync when adding/removing patched deps or Ratspeak overlays.

Full enumerations (WATCH_ENTRIES, Ratspeak/MECP/MeshCom pins, flake.nix, overlays): [Update upstream watches](docs/development-environment.md#update-upstream-watches).

### Before committing/pushing in agent VMs

- Set **`git config core.hooksPath .githooks`** in the repo root before the first commit (Cloud VMs often override this). Semgrep runs locally via pre-commit only — `pnpm run setup:semgrep` when missing.
- Run **`pnpm run check:changed`** before every push.
- Use **`set -o pipefail`** when chaining validation; never hide lint/test failures with `tail`/`head`.
- Treat ESLint/typecheck **OOM or signal exit** as failure even if a subshell reports `0`.

**Manifest-only fast path:** when the staged set is only `package.json`, `pnpm-lock.yaml`, `org.coloradomesh.MeshClient.yml`, and/or `flatpak/org.coloradomesh.MeshClient.metainfo.xml`, pre-commit skips repo-wide source scanners and Vitest (`typecheck`, flatpak, licenses, audit still run). Mixed manifest + source keeps the full path. Hook detail: [Git hooks](docs/development-environment.md#6-git-hooks-and-pre-commit-behavior).

Before PR: `pnpm run check:pr`. Before push on a feature branch: `pnpm run check:changed` (or the pre-push hook). Release pre-flight (`pnpm run release`) always uses `test:run` + full `check:*`.

## 7. Git & PR Workflow

Conventional Commits (`feat:`, `fix:`, `docs:`, `chore:`, `refactor:`, `test:`). Remote: `Colorado-Mesh/mesh-client`. Pre-PR: refresh `README`/version metadata as needed; `gh pr create` descriptions must cover **all** commits on the branch (`git log origin/main..HEAD --oneline`), not only the last one.

### Agent git / branch policy

- Stay on the current non-`main` feature branch; **do not** create or switch to a new branch unless the user explicitly asks.
- On someone else's / contributor PR branch: **merge** the PR base (`git merge origin/main`); do **not** rebase, squash-rewrite, or force-push their commits.
- Prefer merge over rebase when unsure. Rebase a contributor's branch only if they explicitly ask for their **own** branch.

### Agent worktree / checkout isolation

- Prefer the workspace the user already opened. Do not create a new branch unless the user asks, or a parallel write-capable agent needs isolation.
- Normal branch work (create branch, edit, build, test, commit) stays in the current checkout, including the primary `/Users/joey/repos/mesh-client` checkout. Create the branch there with `git checkout -b <branch>` / `git switch -c <branch>` when no other write-capable agent is using that working tree.
- Use `git worktree add -b <branch> <path> <start-point>` only when the user explicitly asks for a worktree, or when a parallel write-capable agent needs a separate working tree for isolation. In that case do all subsequent edits, builds, and commits in that worktree path.
- Never move a shared dirty checkout’s branch out from under the user: do not `git switch` / `git checkout <branch>` or create a new branch there while another agent is using it. Use a linked worktree for that isolation instead.
- Base `<start-point>` on the user’s current branch or an explicit base they named — not silently `main`, unless they asked for main.
- Read-only sub-agents may share the current workspace. Parallel agents that edit, build, or commit must not share one dirty working directory.
- A new worktree does not install deps for you; run setup in that tree before typecheck/tests.

### After a branch is merged

When the user confirms the PR/branch is merged (or asks to clean up after merge):

1. If the merged branch lived in a **linked worktree** (not the primary checkout): remove **only** that path with `git worktree remove <path>`. Never remove other agents’ worktree paths.
2. If the merged branch is still checked out in the **primary** repository checkout, `git switch main` (or `git checkout main`) **before** deleting the branch — Git cannot delete a branch that is currently checked out.
3. Delete the merged local branch (`git branch -d <branch>`; `-D` only if the user confirms it is fully merged / disposable).
4. In the **primary** checkout: `git pull` on `main`.
5. Do **not** `git switch` / remove / reset any other linked worktree. Leave siblings listed by `git worktree list` untouched.
6. Do not prune remote-tracking branches globally unless the user asks; optional `git fetch --prune` is fine when cleaning the merged branch’s remote ref.

## 8. Subsystem Quick Reference

Deep subsystem notes load **on demand** — do not expect them in always-on context. Open [`docs/development/index.md`](docs/development/index.md) (and the linked guide) when a task touches that area.

**Always-remember invariants** (details in the linked files):

- Gate features with `ProtocolCapabilities` / `useRadioProvider(protocol)` — never `protocol === 'meshcore'`; apply changes to all protocols by default (§1 Protocol parity).
- Mount protocol runtimes **once** from `App.tsx`; do not remount in children. New protocol logic goes in `lib/` + thin runtime wiring, not monolithic runtimes.
- Prefer `useProtocolFacade` and identity-scoped stores (`identityStore` / `nodeStore` / `messageStore` / `connectionStore`, keyed by `identityId`); SQLite→UI via `hydrateIdentityStoresFromDb`.
- MeshCore zero-hop Status/Telemetry/Neighbors are pubkey-framed (no contact-list gate); multi-hop ping needs a hash-segment path (≥2 bytes), never the full destination pubkey. Do not change behavior guarded by `meshcoreZeroHopRepeaterWorkingState.test.ts` without explicit user request — see [`docs/development/meshcore-repeaters.md`](docs/development/meshcore-repeaters.md).
- Reticulum connect = sidecar start (not `ConnectionDriver` RF); no MQTT for Reticulum's own stack; sidecar owns BLE RNode/Peer and LoRa GATT via `btleplug` — see [`docs/development/ble-serial.md`](docs/development/ble-serial.md) and [`docs/reticulum-development.md#code-map`](docs/reticulum-development.md#code-map).
- Reticulum automation ownership: do **not** reimplement RNS pathfinding/announce flood in UI or sidecar; **do** own lxmd-parity LXMF client/PN loops in the sidecar; treat Auto demotion / multi-PN cascade / path-medium / DM probe as **product policy** — see [`docs/reticulum-development.md#ownership-rns-vs-lxmf-client-vs-mesh-client-policy`](docs/reticulum-development.md#ownership-rns-vs-lxmf-client-vs-mesh-client-policy).
- LoRa BLE reconnect is single-owner via `rfReconnectController`; manual disconnect must not auto-reconnect. Dual-radio BLE wake/startup stagger is wired from `App.tsx` `useLayoutEffect` — see [`docs/development/ble-serial.md`](docs/development/ble-serial.md).

## 9. AI indexing & ignore files

Keep build artifacts, dependencies, and IDE debug noise out of default index/context. Optional local ignore files (`.cursorignore`, `.claudeignore`, `.geminiignore` — listed in `.gitignore`; any given one may not exist in a working tree) should **mirror the same globs** for tools that read them. They are syntax wrappers for indexing exclude lists — **not** a Claude Code (or other IDE) access-control mechanism; do not treat `.claudeignore` as enforcing Claude exclusions.

- Build / deps: `dist/`, `dist-electron/`, `release/`, `coverage/`, `node_modules/`, `reticulum-sidecar/target/`, `test-results/`
- IDE noise: `.cursor/debug*.log`, `.cursor/plans/`, `.claude/`, `*.db`
- Local indexes: `.codegraph/`, `graphify-out/`
- Other: `.DS_Store`, `.aider*`, `.next/`

Paste excerpts of ignored paths directly into chat when needed. `@` file attachments may still be excluded by tool-specific ignore files (e.g. `.geminiignore`) — adjust that ignore configuration when you need to attach an excluded file. Do **not** duplicate always-on policy in IDE rule files — AGENTS.md is canonical. Never run `graphify install --platform …` for any AI/IDE (writes duplicate always-on rules).

## 10. Code Intelligence, LSP & Search Policy

- **Read/Glob Hygiene:** When reading files larger than 100 lines or performing wide directory globs, provide a concise summary of findings.
- **Cold Storage Transition:** After 10 turns, if a previously read file is not the current focus, refer to it by summary or path; do not re-read unless a specific logic change is required.
- **Prefer graphs first:** For architecture, callers, IPC boundaries, or blast radius across main / preload / renderer / sidecar, prefer **codegraph** and **graphify** before plain Grep / multi-file Read.
- **Prefer ast-grep for structure:** Use `pnpm exec ast-grep` / `pnpm ast:scan` (and `ast-grep lsp` diagnostics) for AST-shaped search and codemods over regex find-replace. After non-trivial structural edits, run `pnpm ast:scan` alongside oxlint / fallow / Semgrep expectations.
- **Grep/Read remain OK** for exact strings (log IDs, config keys, error text) and when graph tools are unavailable — say so, then fall back.
- **Install source of truth:** Project CLIs (`@ast-grep/cli`, `@colbymchenry/codegraph`) are lockfile-pinned. If missing or wrong version → `pnpm install` (not more Homebrew packages). Prefer `pnpm exec …` / `pnpm ast:*` / `pnpm graph:*` over global binaries. Graphify is optional and **manual only** (`uv tool install "graphifyy[mcp]"`) — never network-installed from `prepare` / CI lifecycle scripts.
- **Index lifecycle:** `.codegraph/` is gitignored per-checkout local state and is **not** shared across worktrees — never commit the index. Do **not** full-reindex every turn or every pull. After pulls, run `pnpm graph:sync` when `.codegraph/codegraph.db` exists (explicit; no post-merge/post-checkout auto-exec). In a fresh checkout or linked worktree with no `.codegraph/codegraph.db`, run `pnpm graph:index` once before graph queries (continue with grep/read while it builds). Run `pnpm graph:index` when the CLI warns the index was built by an older engine or when the user asks. Same for optional `pnpm graphify:build`. Never auto-run full `codegraph index` from prepare or git hooks.
- **Tooling layers:** `prepare` → soft `scripts/setup-dev-tools.mjs` (hooksPath in Node; optional Bash warn helper; no PyPI installs). `pnpm run setup:dev` installs required contributor tools and calls that helper, then `check:environment`. `pnpm run check:environment` is read-only (optional warn-only code-intel checks; never required for exit 0).
- **Rule edits:** Change `rules/<id>.yml` + `rule-tests/<id>-test.yml`, then `pnpm ast:test` → `pnpm ast:scan`.

## 11. Pre-push self-review

Review bots (CodeRabbit, Codex, CodeQL) re-report the same classes when a finding is only discovered after push. Run this pass on the diff **before** the first push; it is free and needs no extra install.

**Deterministic (already gated — just run them):** `pnpm run check:changed` (Prettier, ESLint, oxlint, ast-grep, typecheck, Vitest related), plus `pnpm run ast:scan` and `pnpm run check:semgrep`.

**Semantic classes no gate fully sees — read your diff for each:**

1. **Persist / ack as success.** Never delete a queue slice or report `ok: true` before the write is acknowledged. `{ changes: 0 }` can mean "skipped because the DB is closed"; propagate failure explicitly.
2. **Captured identity.** An async continuation must use the `identityId` / profile / radio captured when it started, not the focused one at resume. Pending sends, logins, and reconnects must not follow a later switch.
3. **Supersede guard.** A late cleanup or failure handler must check that it still owns the session before tearing anything down. Compare the token/handle you captured, not module state.
4. **Input bounds.** Every accumulator fed by RF, MQTT, a file, or an archive needs a cap and a work budget. Zip / DFU / KMZ readers must enforce entry counts while streaming, not after.
5. **Redaction across lines.** Credentials can span lines (`Authorization: Basic …`, quoted JSON keys, wrapped stack frames). Redact before splitting.
6. **Filesystem TOCTOU.** `existsSync()` then read/write is a race; handle `ENOENT` from the operation instead.
7. **Secret storage.** A failed delete or rotate must be reported, never treated as success.
8. **Cross-protocol parity.** Meshtastic / MeshCore / Reticulum / MeshCom: capability-gate instead of comparing a protocol id.

**When fixing a PR quality/security finding** (CodeQL, CodeRabbit, Codex, Semgrep, or the same class found locally after push): do not stop at the one-line fix. Also add the earliest appropriate local gate for that **class** — Semgrep (`.semgrep.yml` + fixture under `scripts/semgrep-tests/`), ast-grep (`rules/<id>.yml` + `rule-tests/<id>-test.yml`, then `pnpm ast:test` → `pnpm ast:scan`), and/or Vitest / source-contract / `check:*` tests. Prefer a gate that runs in pre-commit / `check:changed`. Some findings are **test-only** (behavioral, stateful, protocol/session-scoped); do not force a weak static rule. Some are **rule-only** with a tiny fixture. Many need **both**. Prefer a real fix over suppressions; keep scope tied to the finding class.

**Process:** `.coderabbit.yaml` sets `auto_review.drafts: false`, so draft PRs are not reviewed automatically — open ready, or trigger `@coderabbitai review` on a draft. Split diffs above ~2,000 lines — large PRs are where the push → findings → fix loop starts.

Details: [`docs/development/review-loop.md`](docs/development/review-loop.md).
