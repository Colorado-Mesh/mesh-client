# CI/CD Workflows

Mesh-Client uses GitHub Actions for continuous integration and deployment.

---

## Workflows

| Workflow                      | Trigger                                                        | Purpose                                                                                        |
| ----------------------------- | -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `ci.yaml`                     | Push/PR/`merge_group`/`workflow_dispatch`                      | Lint, typecheck, build, policy scanners, Flatpak manifest validation                           |
| `tests.yaml`                  | Push/PR/`merge_group`/`workflow_dispatch`                      | Vitest coverage + merge; Reticulum sidecar `llvm-cov` when sidecar paths change                |
| `bundle-size.yaml`            | All PRs; main push/`merge_group`/manual                        | Independent production main bundle size regression                                             |
| `codeql.yaml`                 | PR/manual validation; push/merge queue/weekly after activation | Six-language CodeQL; Swift PR input scoping; see [activation](../.github/codeql/README.md)     |
| `buttonmash.yaml`             | PR/`merge_group`/`workflow_dispatch`                           | Browser-based chaos testing of the Vite renderer                                               |
| `e2e.yaml`                    | Daily on `main` + manual `workflow_dispatch`                   | Playwright Electron E2E (unpackaged build, 3-OS) + Release preflight; no PR gate               |
| `e2e-meshcore-repeaters.yaml` | Path-filtered PR to `main` + manual `workflow_dispatch`        | MeshCore repeater ping/admin Electron E2E (Linux) against the fake radio; not required         |
| `e2e-panels.yaml`             | Path-filtered PR to `main` + manual `workflow_dispatch`        | Per-protocol panel matrix Electron E2E (Linux); not required                                   |
| `build.yaml`                  | Manual `workflow_dispatch`                                     | Native 3-OS packaging smoke build (+ schema compare vs last official)                          |
| `reticulum-sidecar.yaml`      | Path-filtered push/PR to `main`                                | Sidecar fmt + Clippy (ubuntu); multi-OS matrix build/test                                      |
| `release.yaml`                | Version tags (`v*`)                                            | Build & publish macOS, Windows, and Linux release artifacts                                    |
| `flatpak.yaml`                | Version tags (`v*`), manual                                    | Build Flatpak (+ schema compare vs last official); publish to release on tags                  |
| `cut-release.yaml`            | Manual `workflow_dispatch` on `main`                           | **Primary** release cut via protected `release-cut` / `RELEASE_CUT_TOKEN`                      |
| `docs.yml`                    | Push to `main`                                                 | Deploy MkDocs to GitHub Pages                                                                  |
| `third-party-licenses.yaml`   | Path-filtered push to `main`                                   | Regenerate licenses and open a documentation PR using license-only automation                  |
| `dependency-submission.yaml`  | Push to `main`; manual dispatch only on `main`                 | Submit the resolved pnpm graph to GitHub's dependency graph (keeps Dependabot alerts accurate) |
| `scorecard.yaml`              | Push to `main`; weekly; `branch_protection_rule`               | OSSF Scorecard supply-chain posture; publishes results and uploads SARIF to code scanning      |

---

## CI Build (`ci.yaml`)

Runs on every push, pull request, and merge-queue `merge_group` for `main` (and `workflow_dispatch`). Independent lanes start concurrently; only Flatpak waits for change detection:

- **DCO sign-off:** on pull requests and merge groups, `DCO sign-off` checks every contributed non-merge commit in the range for a valid `Signed-off-by` line; bot-like author metadata is not an exemption, and automation PRs must sign off. Its result is folded into the required `Build & Test` aggregate check. See [CONTRIBUTING.md](../CONTRIBUTING.md).
- **Code quality:** format, markdownlint, license allowlist, actionlint (from the `github-actionlint` devDependency), dependency audit, and yamllint
- **ESLint:** full repository lint, split over four parallel shards (`ESLint (1/4)` to `ESLint (4/4)`). `scripts/ci-eslint-shard.mjs` deals every Git-visible file to exactly one shard and runs ESLint on that list with two workers and an 8 GB heap, using `eslint.ci.config.mjs` to avoid running Prettier again for extensions already covered by the required Code quality job. All type-aware rules and the zero-warning gate remain enabled on every shard. Local development uses the default ESLint config via `pnpm run lint` (single process, raised heap). CI runs the sharded `eslint.ci.config.mjs` pass; release preflight runs `pnpm run lint --concurrency 2 --config eslint.ci.config.mjs` from `scripts/release.sh`. To change the shard count, edit the `shard` list in `ci.yaml`.
- **Typecheck:** `pnpm run typecheck`
- **Application build:** `pnpm run build`
- **Flatpak checks:** only when Flatpak inputs change; runs `check:flatpak`, `check:flatpak-offline-pnpm`, `desktop-file-validate`, and `appstreamcli validate`
- **Policy scanners:** cheap always-on `check:*` set aligned with pre-commit/release (`check:electron-security`, log/XSS/console/IPC/protocol-string gates, and the matching cheap scanners) — **not** `check:semgrep` (Semgrep is local pre-commit only; see [development-environment.md](development-environment.md#8-helper-scripts-auto-install-where-possible))

Each Node lane uses the same pinned Node 24/pnpm setup action and frozen install. Actionlint is downloaded from a fixed release URL and verified against a reviewed per-platform SHA-256 digest before extraction. Yamllint and its transitive dependencies install from exact wheel hashes in `scripts/requirements-yamllint.txt`. The final `Build & Test` job aggregates every lane so the existing required check name remains stable. Superseded runs for the same pull request or ref are cancelled.

### Workflow token permissions

Every workflow declares top-level read-only or empty `permissions`; any write scope is granted only on the job that needs it. `scripts/workflow-permissions.test.mjs` enforces this policy across `.github/workflows/` and is selected by pre-commit whenever a workflow YAML changes. Scorecard's `Token-Permissions` check follows the same model.

---

## Scorecard supply-chain security (`scorecard.yaml`)

Runs on pushes to `main`, weekly on a schedule, and when the default-branch protection rule changes. It uses the official `ossf/scorecard-action` v2.6.0 template with pinned actions, top-level `permissions: {}`, and job-scoped `security-events: write` plus `id-token: write`; no top-level env/defaults are set because the Scorecard publishing API enforces workflow restrictions. Results are published to `api.scorecard.dev` (`publish_results: true`); with `fail_on_publish_error: true`, non-retryable publishing API rejections fail the step, while retryable network/408/429/5xx failures only warn. Check the job summary for scan and publication status. Results are also uploaded as SARIF to GitHub code scanning, with the raw SARIF artifact retained for 5 days.

`Code-Review`, `Branch-Protection`, and `Packaging` remain visible but are intentionally not remediation targets: review/branch policy is owned by the maintainers and repository rulesets, and an Electron desktop app distributed via GitHub Releases/Flatpak has no supported package-registry workflow for Scorecard's Packaging check. `Token-Permissions` is kept at 10 by the workflow permission policy above; `Fuzzing` is satisfied by the `fast-check` property tests below.

---

## Buttonmash (`buttonmash.yaml`)

Runs a bounded, deterministic Buttonmash crawl on pull requests, merge-queue refs, and manual
dispatches. The job starts the Vite renderer in plain-browser development mode, which installs the
repository's no-op `electronAPI` stub. This exercises the UI shell and browser-safe panel behavior
without accessing radios, native dialogs, SQLite, MQTT, or other Electron-only services.

The workflow pins Buttonmash's action commit and npm version, refuses live billing, fails on `high`
or `critical` findings, and uploads both the Buttonmash report and the Vite server log when a run
fails. The detector config ignores the browser stub's expected no-peripheral BLE rejection and two
exact third-party teardown races from `lucide-react-motion` and Leaflet. Native BLE behavior remains
covered outside this stubbed lane, while all other high-severity browser errors remain blocking.
Maps draw without a basemap here: the Electron main process serves the `mesh-tiles:` scheme, so the
renderer skips tiles on the browser bridge instead of logging a failed request for each. The
destructive guard may click the notification-sound **Reset** buttons (`guardrails.destructive.safeNames`), which
only restore that sound's default; every other Reset and Delete control stays blocked.
`guardrails.blockMedia` is off so the run draws text in the bundled IBM Plex fonts the app serves
from its own origin; Buttonmash blocks font and media requests by default. The action and time
budgets live in
[`buttonmash.config.json`](../buttonmash.config.json).

---

## Tests (`tests.yaml`)

Runs on every push, pull request, and merge-queue `merge_group` for `main`:

1. **Detect scope:** compare a pull request head with its true merge base and reuse the local staged-test planner to select related paths and Vitest projects.
2. **Pull requests:** run `vitest related` without coverage for the affected project lanes. Shared contracts select all projects. Any Vitest test that names a changed file by its whole repo path (for example `scripts/bundle-size-workflow.test.mjs`, which copies `scripts/esbuild-main-build.mjs`, or a workflow test that reads its YAML) is added with its project, because `vitest related` follows imports only and cannot reach it. Docs-only changes skip Vitest unless such a test names one of the changed files. Paths a test builds from segments are not found; protected events still run the full suite.
3. **Safe fallback:** test infrastructure, dependency manifests, deleted/renamed paths, oversized output, or detector failures run the full matrix.
4. **Protected events:** `merge_group`, pushes to `main`, and manual runs always run full coverage across `renderer-ui`, `renderer-logic`, and `main`.
5. **Sharding:** `renderer-ui` runs in four shards; `renderer-logic` and `main` each run once. This applies to both related tests and full coverage. Full runs upload blob reports; related runs write JUnit reports named `junit-<project>-<shard>-<total>.xml` and print results in each shard's log. The existing `Coverage (...)` required checks verify that detection and every shard succeeded.
6. **Merge job:** collect related JUnit reports without checkout, Node/pnpm setup, or dependency installation. Full runs (protected events and PRs that cannot be safely scoped) still run `pnpm run test:coverage:merge` to enforce global thresholds, then append a coverage hotspot summary (`pnpm run coverage:hotspots --md`) to the job step summary.
7. **`reticulum-sidecar-coverage`:** when sidecar paths change, clone the `.rsstack/` workspace, run `cargo llvm-cov --fail-under-lines 45`, and upload `lcov.info`.
8. Upload the `vitest-report` artifact (retained 7 days): separate JUnit files for related shards, including empty shards and available reports from failed runs; one merged `junit.xml` for full runs.

The three `Coverage (...)` job names and `Merge coverage` remain stable for the repository ruleset, including when a project or the whole test matrix has no relevant PR work. Superseded runs for the same pull request or ref are cancelled.

Coverage thresholds are enforced on the merged full run (statements, branches, functions, and lines). The Electron entry-point wiring (`src/main/index.ts` and `src/preload/index.ts`) is excluded from that percentage because it runs only inside Electron and is guarded by the static security/contract suites (`src/main/index.contract.test.ts`, `src/main/index.ipc-security.test.ts`, and `src/preload/index.contract.test.ts`); this matches the untestable-entry exclusions in `scripts/coverage-hotspots.mjs`.

Static analysis on PRs is **CodeQL** (security) plus ESLint, Clippy, and pre-commit `check:*` scanners. AI PR review is **CodeRabbit** (see [CodeRabbit](#coderabbit) below). SonarQube Cloud is not used.

Dynamic analysis includes Electron E2E, Buttonmash browser chaos runs, sidecar Cargo tests, and `fast-check` property-based fuzzing for the MeshCore RF packet/path parsers (`src/shared/meshcoreRfPacketParse.fuzz.test.ts`). The fuzz tests live in the normal `main` Vitest project and run with `pnpm run test:run`/`test:coverage` and related PR selection; failures print the fast-check seed and counterexample so a deterministic regression test can be added.

Test results are available as a downloadable artifact from the workflow run.

### Bundle size (`bundle-size.yaml`)

The independent **Main bundle size** check runs on every pull request, including docs-only,
draft, fork and stacked PRs targeting any branch. It runs on opening, new commits, reopening,
edits (including retargeting), and draft/ready transitions, plus main pushes, merge queues
and manual dispatches. It has no path filter or dependency on related-test selection.

It uses the shared pinned Node/pnpm setup and frozen install, then runs
`pnpm exec vitest run --project main scripts/esbuild-main-build.test.mjs --coverage.enabled=false --reporter=default`.
The job sets `MESHTASTIC_SKIP_ELECTRON_REBUILD=1`, so the frozen install skips the lazy Electron
binary download and `install-app-deps` probe: the check only bundles the main process with esbuild
(`electron` stays external), and a flaky Electron release CDN (e.g. HTTP 504) must not fail it.
This explicitly selects the existing esbuild regression because its string entrypoint is invisible
to Vitest's import-based related selection. The test builds the production minified main process,
checks worker/license artifacts and enforces the strict `MAIN_BUNDLE_SIZE_BUDGET_BYTES` budget
defined in that test. Locally and in pre-commit, the same suite runs via `pnpm run check:main-bundle`
when `src/main/` or the esbuild main-build scripts are staged. An over-budget failure prints
AI-friendly remediation (prefer sibling esbuild entries / externals / metafile analysis).
Agents must **not** raise `MAIN_BUNDLE_SIZE_BUDGET_BYTES` unless the developer explicitly asks —
see [AGENTS.md](../AGENTS.md) Bundle CI.
An oversized bundle or missing test suite fails; the job writes no coverage/blob/JUnit reports.
The default checkout validates the PR merge ref, with credentials disabled and a read-only token;
it uses no repository secrets or privileged `pull_request_target` execution.

Making this new check required is a separate repository-admin ruleset/branch-protection decision.
The workflow does not change repository security settings. Existing global coverage gates remain.

### Electron E2E (`e2e.yaml`)

Not a PR gate. Runs on a **daily schedule** (default branch only) and on **manual** `workflow_dispatch`:

1. Checkout (`persist-credentials: false`), setup pnpm + Node 24, install Rust (clippy) + yamllint, `node scripts/check-environment.mjs --skip-node-modules`, `pnpm install --frozen-lockfile`, then `pnpm run check:environment` (`PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1`)
2. Linux (`ubuntu-24.04`): install Electron runtime libraries (`libatk-bridge2.0-0t64`, `libgtk-3-0t64`, `libasound2t64`, …) + `xvfb`
3. `pnpm run build` (unpackaged `dist-electron` + renderer)
4. `pnpm run test:e2e` (Linux under `xvfb-run -a`; macOS/Windows plain) — Playwright launches the local Electron binary via `resolveLocalElectronBin()` with an isolated `--user-data-dir`
5. On failure, upload `test-results/` + `playwright-report/` (7-day retention)

A separate **Release preflight** job (`ubuntu-latest`) runs `pnpm run release -- --preflight-only` with the same `setup-node-pnpm` + `setup-release-toolchain` composites as `cut-release.yaml`, stopping before any bump, tag, or push. `release.sh` skips `check:semgrep` on GitHub Actions (Semgrep runs locally via pre-commit). Its ESLint step matches the CI lint job (`--concurrency 2 --config eslint.ci.config.mjs`) after `format:check`, so type-aware lint does not OOM on the runner. Check it is green before cutting a release.

Local: `pnpm run test:e2e:build`. See [development-environment.md](development-environment.md#playwright-electron-e2e).

### MeshCore repeater E2E (`e2e-meshcore-repeaters.yaml`)

Runs `e2e/meshcore-repeater-admin.spec.ts` (repeater Ping, Status, Neighbors and login against the fake MeshCore radio in `e2e/fixtures/meshcore-repeater-radio.ts`) on pull requests to `main` that touch MeshCore ping or repeater code, so a change that breaks pings fails on its own PR instead of in the next daily run.

- **Paths:** `useMeshcoreRuntime.ts`, `src/renderer/lib/meshcore*.ts`, `src/renderer/lib/meshcore/**`, `src/renderer/hooks/meshcore/**`, `RepeatersPanel.tsx`, `src/shared/meshcorePathHash.ts`, the meshcore.js patch, the spec, its fixture, `e2e/electronApp.ts`, `playwright.config.ts` and the workflow. Changes to unit test files alone do not trigger it.
- **Steps:** Linux only (`ubuntu-24.04`): the shared `setup-node-pnpm` action, the same Electron runtime libraries as the Linux leg of `e2e.yaml`, `pnpm run build`, then the spec under `xvfb-run -a`. Playwright artifacts are uploaded on failure.
- **Not required:** it skips on other PRs and does not run on `merge_group`, so it must not be added to the ruleset.
- `scripts/e2e-meshcore-repeaters-workflow.test.mjs` checks that every path pattern matches a file, that the files earlier ping fixes changed are covered, and that the Electron library list matches `e2e.yaml`.

### Panel matrix E2E (`e2e-panels.yaml`)

Runs `e2e/panelMatrix.spec.ts` (every rail section and sub-tab for Meshtastic, MeshCore and Reticulum, plus a connected MeshCore leg) on pull requests to `main` that touch renderer shell or panel wiring, so a panel that throws on mount fails on its own PR instead of in the next daily run.

- **Paths:** `App.tsx`, lazy panel registries, `src/renderer/components/**`, `appTabMappings.ts` / `navSections.ts` / `panelLauncher.ts` / `tabSlotIds.ts`, the matrix spec and anchors, `e2e/electronApp.ts`, the MeshCore radio fixture, `playwright.config.ts` and the workflow. Changes to unit test files alone do not trigger it.
- **Steps:** Linux only (`ubuntu-24.04`): same setup and Electron libraries as the repeater workflow, `pnpm run build`, then the matrix under `xvfb-run -a`. Playwright artifacts are uploaded on failure.
- **Not required:** it skips on other PRs and does not run on `merge_group`, so it must not be added to the ruleset.
- `scripts/e2e-panels-workflow.test.mjs` checks that every path pattern matches a file and that the Electron library list matches `e2e.yaml`.

### Reticulum sidecar (`reticulum-sidecar.yaml`)

Path-filtered on `reticulum-sidecar/**` and related scripts:

1. **`lint` job (ubuntu-latest)** — `cargo fmt --check` + `cargo clippy` with `rns-stack,rns-ble,rns-rnode-tcp` (`-D warnings`)
2. **Build matrix** — stub + full-stack `cargo test` and release builds on Linux, macOS, and Windows. The WoA arm64 jobs cross-compile release binaries on Windows x64 runners; the Windows x64 matrix jobs run the corresponding host tests once.

The full-stack matrix and the two WoA jobs cache Cargo downloads and compiled dependencies with `Swatinem/rust-cache`, separately by job, target triple, and Rust toolchain. The cache is restored after cloning the current Ratspeak sources, applying overlays, and selecting the toolchain. The sidecar workspace crate is excluded, so every run still invokes Cargo to rebuild changed path dependencies and the executable. Host tests run on cache hits as well as misses; a cache miss performs a normal build. Release optimization and linking still run, so warm jobs retain some compilation cost.

CI, local **dev**, and release packaging clone the `.rsstack/` workspace through `scripts/clone-ratspeak-stack.sh` at the reviewed full SHAs in `reticulum-sidecar/ratspeak-stack-pins.env`. The script verifies each fetched commit and clean checkout before overlays or Cargo run; CI and release-channel builds reject ref overrides. A local bisect requires both the relevant `RS_*_REF` and `MESH_CLIENT_ALLOW_RATSPEAK_REF_OVERRIDE=1`. Open upstream feature PRs needed before they land on `main` (e.g. [rsReticulum#26](https://github.com/ratspeak/rsReticulum/pull/26) ReplyFile, [rsLXMF#7](https://github.com/ratspeak/rsLXMF/pull/7) multi-file attachments) are carried as overlays under `reticulum-sidecar/patches/` and tracked by `RATSPEAK_PATCH_ENTRIES` in `scripts/update.sh`. Packaging also records the verified SHAs in `.rsstack/RESOLVED_SHAS.txt` beside each artifact. The repo-root `flake.nix` fetches the same pins with `builtins.fetchTree` and applies overlays from `scripts/lib/ratspeak-overlay-apply-list.sh`. `scripts/flake-stack-pins.test.mjs`, selected by `scripts/precommit-tests.mjs` whenever those inputs change, keeps the flake from drifting. No workflow evaluates or builds the flake. See [development-environment.md](development-environment.md#nix-nixos-and-macos).

Local parity: `pnpm run reticulum:sidecar:clippy:full`, `pnpm run check:reticulum-sidecar` (pre-commit full-feature). See [development-environment.md](development-environment.md#reticulum-sidecar-optional).

---

## CodeRabbit

PR review comments come from [CodeRabbit](https://docs.coderabbit.ai/) via [`.coderabbit.yaml`](../.coderabbit.yaml) (quiet profile, path filters, auto-pause after two reviewed commits).

- Prefer opening as a **draft** until the feature diff is ready, then mark ready for review.
- Free plan: about **1 PR review per developer per hour**; each auto-incremental push counts. After auto-pause, request another pass with `@coderabbitai review`.
- Batch actionable findings via the **Prompt for AI Agents** block into one local commit (Autofix requires Pro).
- Check remaining allowance with `@coderabbitai rate limit`.

---

## Release (`release.yaml`)

### Build targets

What release CI actually produces, and how much of it is exercised:

| Target        | Artifacts                           | Architectures                                       | Runner                               | Cross-built                       | Verified by                                                                                  |
| ------------- | ----------------------------------- | --------------------------------------------------- | ------------------------------------ | --------------------------------- | -------------------------------------------------------------------------------------------- |
| macOS 13+     | `.dmg`, `.zip`                      | x64 + arm64, separate bundles (no universal binary) | `macos-latest` (arm64 host)          | x64                               | `verify-mac-packaging.mjs`; signed-bundle launch smoke                                       |
| Windows       | NSIS `Setup.exe`, `.zip` per arch   | x64 + arm64 (WoA)                                   | `windows-latest` (x64 host)          | arm64 (`nsis.useZip: true`)       | `verify-win-packaging.mjs`; install + launch on `windows-latest` and `windows-11-vs2026-arm` |
| Linux         | `.zip`, `.AppImage`, `.deb`, `.rpm` | x86_64 + aarch64                                    | `ubuntu-latest` (x64 host)           | aarch64 (`gcc-aarch64-linux-gnu`) | `verify-linux-packaging.mjs`; headless AppImage launch smoke is x64 only                     |
| Linux Flatpak | `.flatpak`                          | x86_64 + aarch64                                    | `ubuntu-latest` + `ubuntu-24.04-arm` | neither — native on each runner   | in-sandbox install plus 20 s launch smoke, both arches                                       |
| Nix           | none published                      | `x86_64-linux`, `aarch64-linux`, `aarch64-darwin`   | —                                    | local source build only           | `flake-stack-pins.test.mjs` checks toolchain majors only; no CI job builds the flake         |

- **Nothing else ships.** No 32-bit x86, no universal macOS binary, no Snap, no Linux `.tar.gz`, and no macOS `x86_64-darwin` Nix build. Portable Linux downloads are the `-linux-x64.zip` / `-linux-arm64.zip` archives. The in-app updater still uses AppImage via `latest-linux.yml` / `latest-linux-arm64.yml`. No-install Windows downloads are the `-win-x64.zip` / `-win-arm64.zip` archives; `rename-win-zip-artifacts.mjs` renames the default electron-builder names, and `latest.yml` still lists only the NSIS installers. The Arch AUR `mesh-client` package is third-party and not built here.
- **Windows 10 version 1809+ is Electron's floor, not an `electron-builder.yml` setting** — the `win:` block declares no minimum version. CI never installs on Windows 10: the packaging runners are `windows-latest` (Windows Server) and `windows-11-vs2026-arm`. Treat Win10 as a documented claim, not a gated target.
- **macOS x64 and Linux aarch64 are cross-built** on the opposite-architecture runner. Flatpak aarch64 is the only target built _and_ launched natively on the same host.
- Keep this table in sync with [`electron-builder.yml`](../electron-builder.yml) `mac`/`win`/`linux` targets, [`scripts/resolve-release-matrix.mjs`](../scripts/resolve-release-matrix.mjs), and the three `verify-*-packaging.mjs` scripts.

Triggered by pushing a version tag (e.g., `v1.2.3`):

1. **`schema-release-compare`** — first job; compares this SHA’s `CURRENT_SCHEMA_VERSION` to the last **published** GitHub Release (paginated Releases API; highest semver among non-draft/non-prerelease rows; recovers `vX.Y.Z` from release **name** only when `tag_name` is missing or `untagged-*`), writes the Actions step summary, and uploads a schema readme artifact. Job outputs feed installer notices and the draft release body.
2. **`prepare-github-release`** — **sole** creator of the draft GitHub release for the protected tag (`MESH_CLIENT_ALLOW_DRAFT_CREATE=1`), exports `release_id` (reconstructed from validated digits before `GITHUB_OUTPUT` — CodeQL `js/http-to-file-access`), then prepends the **Downloads** guide and one-line schema note (via `RELEASE_ID`, not List Releases). `scripts/release-downloads-note.mjs` builds the download links from the validated tag; update it whenever a release artifact is renamed. Reruns replace the marked block and drop the older separate schema and macOS blocks. The tag is resolved in the workflow from `package.json` and passed as `RELEASE_TAG` (not read inside the release API script — avoids CodeQL `js/file-access-to-http`). The schema note is rebuilt from `schema-release-compare` job outputs (`MESH_CLIENT_SCHEMA_*`), not from a downloaded markdown artifact (same CodeQL rule).
3. Installs Linux build dependencies (`libudev-dev`, `rpm`, …) on `ubuntu-latest` runners
4. Rebuilds native dependencies (`pnpm run rebuild`)
5. **Stamp CI build info** — `scripts/ci-write-build-info-env.mjs` writes `MESH_CLIENT_BUILD_INFO` (`buildChannel=release` + tag + Actions `runUrl`) into `$GITHUB_ENV` before `dist:*` so support-bundle `manifest.json` and startup logs identify an official release build (see [Build channel stamp](#build-channel-stamp-test-vs-release)).
6. Builds for all three platforms in parallel with **`--publish never`**:
   - `macos-latest` → `pnpm run dist:mac`
   - `ubuntu-latest` → `pnpm run dist:linux`
   - `windows-latest` → `pnpm run dist:win`
7. **`ci-upload-release-assets.mjs`** attaches installers / update metadata to the prepare `release_id` (never `POST /releases`) via `gh api --input` path uploads (avoids CodeQL `js/file-access-to-http` from `readFile` → `fetch`). `finalize-github-release` still consolidates if anything external forked drafts.
8. After `packaging-smoke` passes, **`sign-update-manifest`** runs in the protected **`release-manifest`** environment. It downloads the smoke-tested artifact digests, downloads the draft Electron installers to hash their final bytes and reject any smoke/draft mismatch, signs `update-manifest.json` with the `UPDATE_MANIFEST_SIGNING_KEY` Ed25519 key, uploads `update-manifest.json` + `update-manifest.json.sig`, and re-downloads both to verify exact draft coverage and digests. The key is never exposed to build jobs, PR workflows, or `build.yaml`. See [Signed update manifests](release-process.md#signed-update-manifests).
9. **`attest-release-assets`** also runs after `packaging-smoke` in its own protected **`release`** environment job. It downloads the draft Electron installers, verifies their exact size and SHA-256 against the smoke-tested digests, mints SLSA build provenance with the pinned `actions/attest` action, verifies the returned statement with `gh attestation verify` against this repository, workflow, tag ref, and source SHA, and attaches `mesh-client-electron-attestation.sigstore.json` to the draft. Only this job receives `artifact-metadata: write`, `attestations: write`, and `id-token: write`; the build matrix and manifest-signing job do not. Drafts are not locked after attestation, so replacing an installer requires restoring the verified bytes or regenerating/verifying provenance before publishing. See [Verify a release](verifying-releases.md).

Linux packaging smoke (`verify-linux-packaging.mjs`) asserts `.deb` **Description** metadata is ASCII-only. See [Release Process](release-process.md).

See [Release Process](release-process.md) for the maintainer workflow.

---

## Flatpak (`flatpak.yaml`)

Builds Flatpak bundles using [`flatpak/flatpak-github-actions`](https://github.com/flatpak/flatpak-github-actions).

**Triggers:** version tags (`v*`) and manual `workflow_dispatch` (**Build Flatpak (no release)**).

A matrix builds **x86_64** and **aarch64** in parallel. Both use the same privileged `ghcr.io/flathub-infra/flatpak-github-actions:freedesktop-26.08@sha256:4af4be9319276c61228212d1c712c8492e8825def18db7bdd5a88af51bb78e60` multi-architecture OCI index (Flathub remote, `flatpak-builder`, and system-scope runtime installs). **x86_64** runs on `ubuntu-latest`; **aarch64** runs on `ubuntu-24.04-arm` (native ARM runners — not QEMU on bare Ubuntu). Update that digest only after reviewing the upstream image and confirming the replacement index contains both `linux/amd64` and `linux/arm64`; keep the workflow, `scripts/flatpak-builder-provenance.mjs`, and `scripts/run-act.mjs` in sync.

1. **`schema-release-compare`** — same compare as Build Binaries / Release; uploads `READ-ME-FIRST-flatpak.md` and feeds `write-schema-upgrade-notice.mjs` so bumped schemas embed `SCHEMA-UPGRADE.txt` under Flatpak `resources/`
2. Builds the Reticulum sidecar on bare Ubuntu runners, then generates `flatpak/generated-sources.json` via `flatpak-node-generator`
3. Stamps CI build info (`test` on dispatch / `release` on tag), then **copies the image’s Flatpak runtimes into a writable overlay layer** so Sdk/Platform updates do not fail with overlayfs `EXDEV` (`Invalid cross-device link`) when Flathub is ahead of the pinned builder image
4. Builds from `org.coloradomesh.MeshClient.yml` with offline pnpm sources
5. Smoke-installs the unstamped local bundle, then launches it under `dbus-run-session xvfb-run` for a 20s window; on **dispatch only**, renames the **intermediate** smoke-install basename to `org.coloradomesh.MeshClient-run{N}.flatpak` (repo-root intermediate — not the Actions artifact name). The builder container runs as **uid 0**, where Chromium cannot create its sandbox; the wrapper **refuses** a root launch rather than silently dropping the renderer sandbox (the renderer loads peer-controlled content), so this smoke is the one explicit opt-in — `flatpak run --env=MESH_CLIENT_NO_SANDBOX=1 …`, the same switch documented in [troubleshooting.md](troubleshooting.md). The pass/fail rule lives in [`scripts/flatpak-smoke-verdict.mjs`](../scripts/flatpak-smoke-verdict.mjs) (exit 124 = app stayed alive; any other exit code, or a known fatal in the output, fails closed), and `check:flatpak` unit-tests it plus the explicit opt-in in pre-commit.
6. Uploads each arch as an **`archive: false`** artifact whose **final** basename is `org.coloradomesh.MeshClient.flatpak-{arch}.flatpak` (test dispatch: `org.coloradomesh.MeshClient.flatpak-{arch}-run{N}.flatpak`) plus per-arch `flatpak-schema-warning-*`

On **version tag pushes**, a bare `publish` job signs a custom Sigstore attestation that binds both final bundle SHA-256 digests to the source commit and reviewed builder image. It independently verifies the signer workflow, source SHA/ref, predicate, and both digests before waiting for the Electron `prepare-github-release` draft (`ci-wait-github-draft-release.mjs`) and attaching the **clean-named** bundles plus attestation with `ci-upload-release-assets.mjs` (never creates a release). Both ARM Linux routes ship: `dist:linux` produces native aarch64 `.zip`/AppImage/`.deb`/`.rpm`, and aarch64 Flatpak is the additional sandboxed path for Flatpak/Flathub users.

`flatpak/generated-sources.json` is generated automatically in CI by `flatpak-node-generator` before each build — it does not need to be committed to the repo. For local builds, generate it manually; see [development-environment.md](development-environment.md) for steps. If submitting to Flathub's dedicated submission repo, the file must be committed there.

---

## Third-party licenses (`third-party-licenses.yaml`)

After merges to `main` that change `package.json`, `pnpm-lock.yaml`, the generator script, or this workflow:

1. Checkout with `persist-credentials: false` (avoids Duplicate Authorization with create-pull-request)
2. Setup pnpm + Node 24
3. Install dependencies (`pnpm install --frozen-lockfile`)
4. Audit licenses (`pnpm run check:licenses`)
5. Regenerate `docs/third-party-licenses.md` (`pnpm run docs:licenses`)
6. Open a PR via `peter-evans/create-pull-request` when the file changed (branch `chore/third-party-licenses-<run_id>`)
7. Admin-merge that docs-only PR with `LICENSE_PR_TOKEN` (no maintainer review)

**Authority:** the `license-automation` environment accepts only `main` and has no required reviewers. It has no release, signing, or release-cut credentials. Direct pushes to `main` remain blocked by the merge-queue ruleset, so the job opens a PR restricted to `docs/third-party-licenses.md` and admin-merges it. Environment secret **`LICENSE_PR_TOKEN` is required** for that path: a repo-admin fine-grained PAT (Contents + Pull requests write). Falling back to `GITHUB_TOKEN` leaves PRs stuck on the merge-queue review / unattributed-change gate (see #1311). The file is already validated in-job (`check:licenses`, `docs:licenses`, Rust stub refuse) before merge.

---

## Docs (`docs.yml`)

Builds the documentation site with `mkdocs build --strict` on pull requests that touch `docs/**`, `README.md`, `CONTRIBUTING.md`, `mkdocs.yml`, or the MkDocs scripts. On every push to `main` it builds the site the same way and deploys it to GitHub Pages:

1. Check out the code with full history (`fetch-depth: 0`) so the git-revision-date plugin can show "last updated" dates
2. Set up Node 24 and Python `3.x` (hash-locked `docs/requirements.txt` installs with `--only-binary`)
3. Install MkDocs dependencies (`docs/requirements.txt`)
4. Run `node scripts/prepare-mkdocs.mjs`, which generates `docs/contributing.md` from `CONTRIBUTING.md`, plus `docs/install.md` and `docs/features.md` from the `<!-- docs-site:… -->` markers in `README.md`. It also rewrites repository-relative links for the site. These generated pages are gitignored.
5. Run `mkdocs build --strict`
6. Deploy with `mkdocs gh-deploy --force` (push to `main` only)

The landing page `docs/index.md` is written by hand and is not copied from the README. Locally, `pnpm run docs:build` and `pnpm run docs:serve` run the same prepare step first.

---

## Dependabot

Automated dependency updates are configured in `.github/dependabot.yml`:

- **Schedule:** Weekly on Saturdays
- **npm dependencies:** Grouped PRs (Electron separate, all other deps together)
- **GitHub Actions:** Grouped into one PR
- **Open PRs:** `open-pull-requests-limit: 0` — Dependabot scans but does **not** open PRs.
  Dependency bumps are applied manually via `pnpm run update` (`scripts/update.sh`), which
  also runs dedupe, Ratspeak overlay PR checks
  ([rsReticulum#26](https://github.com/ratspeak/rsReticulum/pull/26) ReplyFile and
  [rsLXMF#7](https://github.com/ratspeak/rsLXMF/pull/7) multi-file attachments are overlays
  on the reviewed pins — see `reticulum-sidecar/patches/README.md`), and an upstream
  release / new-org-repo watch (rsLXST, lrgp-rs, Ratspeak Games-parity when a newer published
  release exists, LXMFace `js/lxmface.js` commit). Sibling **rsReticulum** /
  **rsLXMF** / **rsNomad** / **rsLXST** / **lrgp-rs** use the committed full SHAs in
  `reticulum-sidecar/ratspeak-stack-pins.env`; dependency updates require a reviewed pin change.
- **Electron / pnpm / Node.js major bumps** also require the matching nixpkgs attribute
  (`electron_<major>`, `pnpm_<major>`, `nodejs_<major>`) in `flake.nix`, plus
  `nix flake update` when the locked nixpkgs lacks it. Otherwise
  `scripts/flake-stack-pins.test.mjs` fails the full suite.

### Dependency graph submission (`dependency-submission.yaml`)

Dependabot alerts are evaluated against GitHub's dependency graph for `main`. GitHub's
native pnpm parser can stall — in late November 2026 its SBOM kept serving pre-Nov-25
versions (`electron 40.8.5`, `protobufs 2.7.20`, no `fallow`/`oxlint`) while `main` moved
on, so newly published advisories were matched against retired versions and produced
false-positive alerts.

`dependency-submission.yaml` makes the graph authoritative from the lockfile:

- Runs on every push to `main`. Manual `workflow_dispatch` runs only when
  `github.ref == refs/heads/main`. It never runs on `pull_request`.
- The job permission is `contents: write`, which is what the Dependency submission API
  requires of `GITHUB_TOKEN`. The snapshot is not bound by an OIDC identity token
  (`id-token`); the request is the token plus the commit SHA and ref in the body.
- `scripts/submit-pnpm-dependency-snapshot.mjs` reads `pnpm-lock.yaml` in the runner and
  submits that snapshot under the correlator `pnpm-lockfile`. It does not download or
  execute a detector binary. An empty parse fails before the upload.

To check the graph after a run:

```bash
gh run list --workflow dependency-submission.yaml --limit 3
gh api repos/Colorado-Mesh/mesh-client/dependency-graph/sbom \
  --jq '.sbom.packages[] | select(.name=="node-forge") | .versionInfo'
```

If a Dependabot alert names a version that is absent from `pnpm-lock.yaml`, read the SBOM
first: a stale graph, not a real finding, is the usual cause. Dismiss the alert as
inaccurate only after confirming the resolved version against the lockfile and
`pnpm audit`.

### Testing Dependabot PRs locally

Use **pnpm** (not npm) to test dependabot PRs:

```bash
git checkout <dependabot-branch>
pnpm install --frozen-lockfile
pnpm run build
pnpm run test:run
```

Do not use `npm install`; it will create a `package-lock.json` and may not respect pnpm's lockfile format.

---

## Running CI Locally with `act`

**Optional tooling:** You can run local CI in two ways:

| Mode                    | Command prefix                                           | Requires                                                        | What it does                                                                  |
| ----------------------- | -------------------------------------------------------- | --------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| **Container** (default) | `pnpm run act:ci`, `pnpm run act:tests`, …               | Docker-compatible engine + [act](https://github.com/nektos/act) | Runs GitHub Actions jobs inside Linux containers (closest to CI)              |
| **Host / native**       | `pnpm run act:ci:native`, `pnpm run act:tests:native`, … | Node/pnpm only                                                  | Runs the same pnpm/cargo steps directly on your machine (no container engine) |

Container mode runs GitHub Actions jobs inside Linux containers using a Docker-compatible engine (Podman preferred). Host mode runs the same pnpm/cargo steps directly — use this when no container engine is available or act cannot reach the daemon. `pnpm run check:environment` warns if no container engine or act is missing but does not block commits. Use **native** scripts when no Docker-compatible engine is available or act cannot reach the daemon.

Docker `pnpm run act:ci` runs the real `ci.yaml` work jobs (`quality`, `lint`, `typecheck`, `app-build`, `policy-scanners`) in sequence. It does **not** invoke the `Build & Test` aggregator (`build`) — that job only checks sibling results on GitHub so the required check name stays stable. Path-filtered Flatpak checks are not part of container `act:ci` (native `act:ci:native` still runs them; or change Flatpak inputs and use the `flatpak` job / `act:flatpak`).

**macOS note:** [Podman Desktop](https://podman.io/) is the preferred Docker-compatible engine for local CI. When Docker compatibility is enabled, Podman exposes a Docker-compatible socket at `/var/run/docker.sock`; pass that path to `act` via `ACT_DOCKER_SOCKET`, or let `act` detect it automatically if Podman created the symlink. If you use Docker Desktop instead, its socket is typically under `~/.docker/run/docker.sock`.

Install act (container mode only):

```bash
# macOS
brew install act

# Linux / Windows
# https://github.com/nektos/act/releases
```

On Windows, Podman Desktop with Docker compatibility is preferred. If you use Docker Desktop instead, use the WSL2 backend. On Apple Silicon, `act` uses `--container-architecture linux/amd64` automatically for x86_64 CI parity.

**Podman:** `scripts/run-act.mjs` passes `--container-daemon-socket` to `act` (auto-detects `/var/run/docker.sock` on macOS). If `act` still cannot connect, set `ACT_DOCKER_SOCKET` to your socket path or use native mode. If you use Docker Desktop instead, its socket is typically under `~/.docker/run/docker.sock`.

### Package scripts

```bash
# One-time (container mode)
pnpm run act:pull-images

# List targets
pnpm run act:list

# PR parity — container (act + Podman/Docker)
# act:ci runs quality / lint / typecheck / app-build / policy-scanners
# (not the GitHub-only Build & Test aggregator job)
pnpm run act:ci
pnpm run act:tests
pnpm run act:pr

# PR parity — host (no container engine)
pnpm run act:ci:native
pnpm run act:tests:native
pnpm run act:pr:native

# Linux packaging
pnpm run act:build:linux        # container
pnpm run act:build:linux:native # host (best on Linux)

# Heavier workflows (container only unless noted)
pnpm run act:reticulum
pnpm run act:reticulum:native # stub sidecar cargo test/build on host
pnpm run act:flatpak          # docker only

# Override mode on one invocation
node scripts/run-act.mjs ci --native
node scripts/run-act.mjs ci --docker
MESH_CLIENT_ACT_MODE=native pnpm run act:ci

# Dry-run passthrough (container mode)
node scripts/run-act.mjs ci -- -n
```

### What runs locally vs native OS only

| Goal                                    | Container (`act:*`)    | Host (`act:*:native`)       | macOS host only        | Windows host only      |
| --------------------------------------- | ---------------------- | --------------------------- | ---------------------- | ---------------------- |
| PR checks (lint / test / build)         | `act:ci` + `act:tests` | `act:ci:native` + `:native` | same                   | same                   |
| Linux installers (AppImage / deb / rpm) | `act:build:linux`      | `act:build:linux:native`    | cross-build may differ | cross-build may differ |
| macOS `.dmg` / `.zip`                   | —                      | —                           | `pnpm run dist:mac`    | —                      |
| Windows `.exe` / `.zip`                 | —                      | —                           | —                      | `pnpm run dist:win`    |
| Flatpak x86_64                          | `act:flatpak`          | use local Flatpak docs      | same                   | same                   |

**Not run locally via act:** `docs.yml` (`mkdocs gh-deploy`), release publish legs, `macos-latest` / `windows-latest` / `windows-11-vs2026-arm` matrix jobs, and `ubuntu-24.04-arm` Flatpak builds (no faithful local emulation).

Note: The test results artifact upload step is automatically skipped when running under `act` (detected by actor `nektos/act` in [`tests.yaml`](../.github/workflows/tests.yaml)).

---

## Pipeline status (issue #378)

| Area                                             | Status                                                                               |
| ------------------------------------------------ | ------------------------------------------------------------------------------------ |
| PR lint / typecheck / build / tests              | Done (`ci.yaml`, `tests.yaml`)                                                       |
| CodeQL / CodeRabbit                              | Done (CodeQL default setup until [advanced activation](../.github/codeql/README.md)) |
| Tag → draft multi-OS + Flatpak + packaging smoke | Done (`release.yaml`, `flatpak.yaml`, `build.yaml`)                                  |
| `pnpm run release` preflight + bump/tag          | Done (`scripts/release.sh`; `--yes` for non-interactive)                             |
| Manual draft **Publish** on GitHub               | Intentional (human review of artifacts)                                              |
| Dep bumps                                        | Manual (`pnpm run update`; Dependabot PRs disabled)                                  |
| Merge queue + required status checks             | Done (ruleset **20821455** on `main`; see below)                                     |
| E2E                                              | Daily / `workflow_dispatch` only — **not** a merge gate                              |

---

## Merge queue and rulesets

`main` is protected by a **repository ruleset** (not classic branch protection) that:

1. Requires a pull request before merging
2. Requires **at least one approving review** before the merge queue
3. Requires a **merge queue**
4. Requires **strict** status checks (must pass on the merge group / up-to-date tip)
5. Blocks force-pushes and branch deletion on `main`

### Required check names (always-on)

Only checks that report on every PR and every `merge_group` run are required:

| Check name                  | Workflow     |
| --------------------------- | ------------ |
| `Build & Test`              | `ci.yaml`    |
| `Coverage (renderer-ui)`    | `tests.yaml` |
| `Coverage (renderer-logic)` | `tests.yaml` |
| `Coverage (main)`           | `tests.yaml` |
| `Merge coverage`            | `tests.yaml` |

Each required check is pinned with `integration_id` **15368** (GitHub Actions) in [`.github/rulesets/main-merge-queue.json`](../.github/rulesets/main-merge-queue.json).

**Do not** add these as required (they skip or are not PR/`merge_group` gates and would stall the queue):

- `Reticulum sidecar coverage` (path-filtered)
- `fmt + clippy` / sidecar build matrix (`reticulum-sidecar.yaml`, path-filtered) — Clippy runs on both default/stub and full `rns-stack,rns-ble,rns-rnode-tcp` features with `-D warnings`.
- CI Linux dependency installs use `scripts/ci-apt-install.sh`, which updates/installs only from official Ubuntu sources so unrelated third-party runner repositories cannot break builds or Release preflight. `scripts/ci-setup-linux-arm64-apt.sh` is not that installer: arm64 cross-builds need `ports.ubuntu.com`.
- CodeQL `Analyze (*)` — **default setup does not run on `merge_group`**. The advanced workflow supports merge groups after [activation](../.github/codeql/README.md), but no CodeQL ruleset requirement is added by that migration. `Analyze (swift)` in particular is path-filtered on pull requests: when no Swift input changes, `codeql.yaml` leaves Swift out of the matrix, so that check never reports on the PR. `scripts/main-merge-queue-ruleset.test.mjs` fails if any `Analyze (...)` context is added to the ruleset JSON.
- E2E, packaging smoke, Flatpak, release jobs (including the path-filtered `Repeater E2E (Linux)` and `Panel matrix E2E (Linux)`)

`ci.yaml` and `tests.yaml` both listen for `merge_group` so the queue’s temporary ref re-runs the same gates.

### Bypass actors

- **Repository admins** (`RepositoryRole` id 5) — emergency hotfixes and local `pnpm run release` (direct push of bump commit + tag to `main`)

GitHub Actions **cannot** be added as a bypass actor on this organization (“must be part of the ruleset source or owner organization”). [`third-party-licenses.yaml`](../.github/workflows/third-party-licenses.yaml) therefore opens a documentation PR through the separate, main-only `license-automation` environment instead of pushing to `main` or using release credentials.

**Pull request gate:** one approving review, **dismiss stale reviews on push**, and **require last push approval** so an approved PR cannot enter the merge queue after unreviewed follow-up commits.

### Applying / updating the ruleset

Canonical JSON lives at [`.github/rulesets/main-merge-queue.json`](../.github/rulesets/main-merge-queue.json) (live ruleset id **20821455**). Vitest contract: `scripts/main-merge-queue-ruleset.test.mjs` (pinned checks + review gates). After changing the JSON, **PUT the live ruleset** or drift will remain until someone syncs:

```bash
# Update live ruleset from canonical JSON
gh api repos/Colorado-Mesh/mesh-client/rulesets/20821455 \
  --method PUT \
  --input .github/rulesets/main-merge-queue.json
```

`gh api --input` can hit HTTP/2 content-length issues on create; if that fails, POST the JSON body with Python `urllib` (same payload).

The ruleset is already **active** with `merge_group` triggers on `ci.yaml` / `tests.yaml`. Keep those triggers if you ever recreate the ruleset — enabling the queue without them leaves required checks pending forever.

Release tags have a separate active **`release tags`** ruleset. Its canonical JSON is [`.github/rulesets/release-tags.json`](../.github/rulesets/release-tags.json): only repository administrators may create, update, or delete `v*` tags, and `release.yaml` rejects any tag whose ref is not protected. Keep the live ruleset synchronized after editing the JSON:

```bash
RULESET_ID="$(gh api repos/Colorado-Mesh/mesh-client/rulesets \
  --jq '.[] | select(.name == "release tags" and .target == "tag") | .id')"
gh api "repos/Colorado-Mesh/mesh-client/rulesets/${RULESET_ID}" \
  --method PUT \
  --input .github/rulesets/release-tags.json
```

Privileged workflows are additionally restricted by protected environments: `release` accepts only protected `v*` tags (the release tags ruleset limits tag creation to admins, so the approved cut is the human gate); `release-manifest` accepts only protected `v*` tags and requires reviewer approval before the post-smoke manifest-signing job can use `UPDATE_MANIFEST_SIGNING_KEY`; `release-cut` accepts `main`, requires maintainer approval, and contains `RELEASE_CUT_TOKEN`; `release-publish` gates the manual `workflow_dispatch` publish job (maintainer approval) and uses job-scoped `GITHUB_TOKEN` with `contents: write`. Published releases are immutable; there is no post-publish repair path. Release credentials live only in these environments; none are repository-scoped.

---

## Required Status Checks

All PRs (and merge-queue groups) for `main` must pass the **required check names** listed above. Those jobs cover:

- Lint, format, markdown, licenses, actionlint (`pnpm exec github-actionlint`, no separate install), yamllint (`pnpm run lint` and related steps in `ci.yaml`)
- Cheap always-on policy scanners (`check:electron-security`, log/XSS/console/IPC/protocol-string gates, and the matching cheap `check:*` set; Semgrep is not in CI — use `core.hooksPath=.githooks` locally)
- Typecheck and build (`pnpm run typecheck`, `pnpm run build`)
- Affected Vitest tests on pull requests; full Vitest with global coverage thresholds on `merge_group`, `main`, and manual runs

---

## Pre-commit Hook

The pre-commit hook (`.githooks/pre-commit`) runs checks beyond what GitHub Actions runs directly:

- **Staged-file** Prettier + markdownlint (not a full-tree `pnpm run format` / `lint:md`)
- `pnpm dedupe` when dependency manifests are staged
- `pnpm run i18n:auto-translate` when `en/translation.json` is staged (fills new English keys vs `HEAD`) + re-stages locales
- Staged ESLint (`--cache --concurrency 2`, 8 GB heap, one process) + staged oxlint + full `typecheck` (parallel renderer/main/e2e via `scripts/run-typecheck.mjs`); path-gated `typecheck:strict-shared` when shared paths staged; always-on cheap `check:*` scanners in a bounded parallel wave (`scripts/run-precommit-checks.mjs`) after typecheck; path-gated flatpak / DB / IPC / reticulum catalog / full-feature sidecar checks; local Semgrep (one argv pass) + ast-grep; `fallow audit --type-aware --staged`; `check:i18n` when English locale staged, else `check:i18n:branch`
- Before PR: `pnpm run check:pr` (full lint + typecheck + strict-shared + `test:run` + path-aware sidecar)
- `pnpm audit` only when dependency manifests staged; `pnpm exec github-actionlint` / `yamllint` only when relevant files are staged
- `pnpm run test:staged` (`scripts/precommit-tests.mjs`: staged-only `vitest related`; full suite when vitest config/setup mocks or dependency manifests change; skip when no source/test staged)

**PR CI** ([`tests.yaml`](../.github/workflows/tests.yaml)) selects merge-base-related Vitest work and fails closed to the full suite when scoping is unsafe. The merge queue and **`pnpm run release`** always run full Vitest; green pre-commit does not replace those gates.

CI focuses on lint, typecheck, build, cheap always-on policy scanners, Flatpak metadata validation, and coverage tests. i18n quality is enforced locally via pre-commit and indirectly in CI through Vitest (`locale-quality.test.ts`).

---

## Troubleshooting

### CI fails but passes locally

- Ensure you're using Node 24 (same as CI)
- Run `pnpm install --frozen-lockfile` to match CI's exact dependency versions
- Check for platform-specific differences (paths, case sensitivity)

### Release workflow fails

- Verify the tag follows semantic versioning (`v1.2.3`)
- Release jobs run in the protected `release` environment and use the job-scoped `GITHUB_TOKEN` as `GH_TOKEN` for `ci-upload-release-assets.mjs`; do **not** add a repository-scoped `GH_TOKEN` secret. Confirm the job has `contents: write` and `RELEASE_ID` from `prepare-github-release` (see [Release Process — upload to draft release fails](release-process.md#upload-to-draft-release-fails))
- Check that `dist:*` / `dist:*:publish` scripts exist in `package.json` (tag release CI uses `dist:*` + `ci-upload-release-assets.mjs`)

### Docs deployment fails

- Verify `docs/requirements.txt` dependencies are valid
- Check MkDocs configuration in `mkdocs.yml`
- Ensure all referenced doc files exist

---

## Packaging smoke builds (`build.yaml` / `flatpak.yaml` / `release.yaml`)

`build.yaml` and `release.yaml` call `packaging-sidecars.yaml` to build the x64 and ARM64 Reticulum sidecars in parallel on separate runners (job UI: **Stage Reticulum**). Each OS runs the full-feature host tests once in its native architecture job. Release platform selection applies to both the sidecar and Electron matrices. Packaging starts after the selected sidecars succeed, so a failed build or test blocks the installers.

The sidecars reach the packaging jobs as tar archives from the same workflow run (`ci-reticulum-staged-{platform}-{arch}` — internal handoff only; not installer downloads). Tar preserves Unix executable permissions; each architecture also carries its own `RESOLVED_SHAS.txt` for the freshly cloned Ratspeak sources. The download action verifies that both platform binaries are staged before Electron packaging. Installer names, signing, updater metadata, and the four packaging smoke jobs remain the same. The existing `reticulum-sidecar.yaml` checks remain independent.

On Linux, `build.yaml` also runs the packaged connection smoke right after `dist:linux`: [`e2e/packaged-artifact.spec.ts`](../e2e/packaged-artifact.spec.ts) (`--grep 'connects to a fake TCP radio'`) launches the unpacked x64 bundle under `xvfb`, connects to a fake TCP radio, drops it, restarts it on the same port, and checks a manual disconnect stays down. Run it locally against any packaged app with `MESH_PACKAGED_EXECUTABLE=<path to executable>`.

**Actions artifact names (installer downloads):**

| Surface                        | Artifact name                                                   | Notes                                                                                                                        |
| ------------------------------ | --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Release Electron macOS/Linux   | `mesh-client-{macos,linux}-{sha}`                               | Multi-file zip (installers + updater yml)                                                                                    |
| Release Electron Windows Setup | `Mesh-client-Setup-{version}.exe` / `…-arm64.exe`               | **`archive: false`** — direct-download NSIS installers per arch                                                              |
| Release Electron Windows meta  | `mesh-client-windows-meta-{sha}`                                | Multi-file zip: `latest.yml` + no-install Windows zips                                                                       |
| Build Binaries macOS / Linux   | `test-mesh-client-{macos,linux}-{sha}`                          | Multi-file zip; filenames inside stamped `-run{N}`                                                                           |
| Build Binaries Windows Setup   | `Mesh-client-Setup-{version}-run{N}.exe` / `…-run{N}-arm64.exe` | **`archive: false`** — click downloads the NSIS `.exe` directly (unsigned test builds: SmartScreen → More info → Run anyway) |
| Build Binaries Windows meta    | `test-mesh-client-windows-meta-{sha}`                           | Multi-file zip: `latest.yml` + no-install Windows zips + `READ-ME-FIRST-test-build.md`                                       |
| Build Flatpak                  | `org.coloradomesh.MeshClient.flatpak-{arch}[-run{N}].flatpak`   | **`archive: false`** — click downloads the `.flatpak` directly                                                               |

**Build Binaries** Package jobs (macOS, Linux, and Windows) each write job-summary **artifact-url** download links. Prefer those (or the Actions Artifacts UI). Do **not** use `gh run download` for `archive: false` Windows Setup / Flatpak uploads — current `gh` always tries to unzip and fails with `zip: not a valid zip file` ([cli/cli#13012](https://github.com/cli/cli/issues/13012)). Zipped artifacts (Release Electron, Build Binaries macOS/Linux, Windows meta) still work with `gh run download`. CLI that saves raw unarchived bytes:

```bash
id=$(gh api "repos/Colorado-Mesh/mesh-client/actions/runs/<run-id>/artifacts" \
  --jq '
    [.artifacts[] | select(.name == "<artifact-name>")]
    | sort_by(.created_at) | reverse | .[0].id // empty
  ')
if [ -z "${id}" ]; then
  echo "no artifact named <artifact-name> for that run" >&2
  exit 1
fi
gh api "repos/Colorado-Mesh/mesh-client/actions/artifacts/${id}/zip" > "<artifact-name>"
```

(The Actions API path still ends in `/zip`; for unarchived uploads the body is the raw file. Reruns can leave duplicate names — the jq picks the newest.)

Local `node scripts/build-reticulum-sidecar-release.mjs --platform win32|linux|darwin` still runs host tests and builds both architectures. `--arch x64|arm64` selects one target; CI uses `--skip-tests` only for the cross-build whose host tests run in the native job. Parallel jobs reduce elapsed build time but need more concurrent runners; queue delays can reduce the gain.

Packaging sidecars cache Cargo dependencies with `Swatinem/rust-cache`, separately by target triple, runner OS/architecture, and Rust toolchain. The packaging key is separate from validation jobs. The sidecar workspace crate and Cargo-installed tools are excluded. Every run still clones the current Ratspeak sources, applies overlays, runs the native host tests, and builds/stages the selected target; a cache hit never skips those steps. Missing caches fall back to a normal build.

To test sidecar staging or compare cold and warm cache timings without building installers or publishing a release, run **Packaging sidecars** manually and select `all`, `mac`, `linux`, or `win`. It uses the same jobs as Build Binaries and Release and uploads only the staged sidecar artifacts.

### Linux Reticulum sidecar glibc floor {#linux-sidecar-glibc}

**Why this exists:** The 6.9.0 x64 AppImage bundled a `mesh-client-reticulum` that needed **`GLIBC_2.43`**. Pop!\_OS / Ubuntu 24.04 only ship **glibc 2.39**, so the dynamic linker aborted before the HTTP shell listened. Meshtastic/MeshCore BLE (`gatt:start-scan`) and Reticulum then failed with undici **`fetch failed`** (the child had already exited). Electron packaging may keep floating **`ubuntu-latest`**; the sidecar ELF is **host-libc linked**, so using the runner’s native glibc as the _link_ ABI regresses users whenever GitHub moves the image forward.

**Policy:** Keep **one** Linux sidecar binary with ABI floor **GLIBC 2.35** (Ubuntu / Pop 22.04+ and 24.04). Build it on **`ubuntu-latest`** with current Rust (`dtolnay/rust-toolchain`) via **`cargo zigbuild --target …-gnu.2.35`** — not by pinning the packaging runner to ubuntu-22.04 forever. Zig replaces the linker/glibc targeting; host `libdbus-1` headers/libs stay on the runner for btleplug.

**CI wiring:**

- `packaging-sidecars.yaml` installs a **pinned** Zig (`0.15.1` via [`mlugg/setup-zig`](https://github.com/mlugg/setup-zig)) and **pinned** `cargo-zigbuild` (`0.25.1`, `cargo install … --version … --locked`; 0.25.1 filters rustc 1.101's `-mfix-cortex-a53-843419` linker arg that Zig cc rejects) on Linux jobs, then `scripts/build-reticulum-sidecar-release.mjs` runs `cargo zigbuild` for `platform === 'linux'` (macOS/Windows stay on plain `cargo build`; host `cargo test` stays plain). Do **not** float `version: latest` / unversioned `cargo install` on this release path — bump pins deliberately after review. The action still _declares_ Node 20 (CI annotation) until upstream ships node24; `FORCE_JAVASCRIPT_ACTIONS_TO_NODE24` already runs it on Node 24.
- `flatpak.yaml` builds its own sidecar payload for the sandbox and uses the **same** pins and floor: `cargo zigbuild` with the target resolved by `check-reticulum-sidecar-glibc.mjs --zig-target`, then asserts the staged ELF. The Flatpak runtime (`org.freedesktop.Platform` 26.08) ships **glibc 2.44**, so a plain `cargo build` on floating `ubuntu-latest` regresses the bundle with the exact `GLIBC_2.43` loader abort. The in-sandbox smoke also executes the sidecar (`--help`), because `test -x` cannot detect a dynamic-linker failure.
- Shared constant: `MAX_SIDECAR_GLIBC = '2.35'` in `scripts/check-reticulum-sidecar-glibc.mjs` (also `linuxZigbuildTarget()`). Fail-closed step asserts the staged ELF; HTTP smoke still runs on the (newer) runner glibc — that is fine.
- Do **not** “fix” a floor failure by removing zigbuild or raising the max without an intentional support-policy change.

**Bump the floor later:** change `MAX_SIDECAR_GLIBC`, the zigbuild suffix (automatic via `linuxZigbuildTarget`), packaging/docs copy, and re-verify AppImage hosts you still support.

User-facing self-check: [troubleshooting-reticulum.md](troubleshooting-reticulum.md) (Linux AppImage / `ldd` / `objdump -T`).

### Build channel stamp (test vs release)

**Build Binaries** (`build.yaml`), **Release** (`release.yaml`), and **Build Flatpak** (`flatpak.yaml`) run `scripts/ci-write-build-info-env.mjs` before packaging. That writes a JSON `MESH_CLIENT_BUILD_INFO` blob into `$GITHUB_ENV`, which `scripts/esbuild-main-build.mjs` embeds via esbuild `--define` into the main process. Flatpak also writes `flatpak/ci-build-info.json` (gitignored) so the sandbox `pnpm run build` sees the same env.

| Channel   | Workflow                                                | Support-bundle `manifest.json`                            |
| --------- | ------------------------------------------------------- | --------------------------------------------------------- |
| `test`    | Build Binaries (no release); Build Flatpak (no release) | `buildChannel: "test"` + `buildInfo.runUrl` (Actions run) |
| `release` | Build/Release Electron App; Build Flatpak (tag)         | `buildChannel: "release"` + `tag` + `buildInfo.runUrl`    |
| `local`   | unmarked `pnpm run dist` / dev / local Flatpak          | `buildChannel: "local"` only                              |

`appVersion` remains `package.json` semver (unchanged). Use `buildChannel` + `buildInfo.runUrl` when triaging Export for GitHub / Developer zips so a test binary is not mistaken for an official release. Startup logs include a compact fragment (`buildChannel=… run=… runId=… sha=…`).

**Which binary am I running?** If a tester says they downloaded Actions run N but the app reports a different run, open **Export for GitHub** → `manifest.json` → `buildInfo.runUrl` (authoritative), or the `[Startup] runtime … run=…` line in the app log. Same-semver test installers used to share identical filenames across runs; test builds now stamp `-run{N}` into downloadable basenames (see below).

### Test-build installer filenames (`-run{N}`)

**Test / one-off only** — never official GitHub Release assets:

| Workflow       | When                       | Filename stamp                                                                                                                                                                                                                                                                                                                |
| -------------- | -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `build.yaml`   | Always (dispatch-only)     | After `dist:*`, `scripts/rename-test-build-artifacts.mjs` renames AppImage/deb/rpm/DMG/ZIP/Setup under `release/` to include `-run{GITHUB_RUN_NUMBER}` (e.g. `Mesh-client-5.26.0-run214.AppImage`, `Mesh-client-Setup-5.26.0-run214.exe`, `Mesh-client-5.26.0-win-x64-run214.zip`, `Mesh-client-5.26.0-win-run214-arm64.zip`) |
| `flatpak.yaml` | `workflow_dispatch` only   | After in-job smoke + arch suffix: `org.coloradomesh.MeshClient.flatpak-{arch}-run{N}.flatpak` (`archive: false` artifact name = basename)                                                                                                                                                                                     |
| `flatpak.yaml` | tag `v*` (release publish) | Clean `org.coloradomesh.MeshClient.flatpak-{arch}.flatpak` (no `-run{N}`; same basename as the Actions artifact / release asset)                                                                                                                                                                                              |
| `release.yaml` | tag publish                | Clean electron-builder names (no rename step)                                                                                                                                                                                                                                                                                 |

`packaging-smoke` on Build Binaries downloads **stamped** names (Windows Setup matcher accepts default or `-run{N}`). Flatpak smoke always uses the unstamped local path **before** rename. Manual Flatpak runs use Actions run title **`Build Flatpak (no release)`**; tag runs use **`Build Flatpak`**.

### Schema compare vs last official release

**Build Binaries**, **Build Flatpak**, and **Release** start with a **`schema-release-compare`** job (`scripts/ci-schema-release-compare.mjs`) that:

1. Labels **Build Binaries** / **Build Flatpak (no release)** runs as a **test build** (not an official release) in `$GITHUB_STEP_SUMMARY`
2. Compares this tree’s `CURRENT_SCHEMA_VERSION` to the last published (non-draft) GitHub Release tag
3. Uploads `READ-ME-FIRST-test-build.md` (build) / `READ-ME-FIRST-flatpak.md` (flatpak) / `READ-ME-FIRST-schema.md` (release). **Build Binaries** stages the note into `release/` before platform uploads so `upload-artifact`’s least-common-ancestor stays under `release/` (mixing `release-warnings/` nests installers as `release/release/*.exe` and breaks `packaging-smoke`). Flatpak keeps a separate per-arch `flatpak-schema-warning-*` artifact beside the bundle
4. Exposes `schema_bumped` / `curr_schema` / `prev_schema` / `prev_tag` for packaging

Packaging always runs `scripts/write-schema-upgrade-notice.mjs`. On a schema bump it writes the Windows NSIS MessageBox include and `SCHEMA-UPGRADE.txt` for macOS/Linux/Flatpak (`electron-builder-before-pack.mjs` / Flatpak `resources/` copy). With no bump it still writes a no-op `resources/schema-upgrade-notice.nsh` stub — NSIS `!include` of a missing file is warning 7000, and electron-builder treats warnings as errors.

On first launch after a schema bump against an existing database, the app shows a blocking **Quit / Upgrade** dialog before mutating SQLite (see [Release Process — Database schema upgrades](release-process.md#database-schema-upgrades)).

Linux arm64 cross-builds on Ubuntu 24.04 runners use `scripts/ci-setup-linux-arm64-apt.sh` before `dpkg --add-architecture arm64`. The script pins `Architectures: amd64` only on deb822 stanzas in `ubuntu.sources` that lack an `Architectures` field, writes arm64 ports mirrors as deb822 `arm64.sources` (not legacy `.list`), enables scoped `APT::Get::Allow-Downgrades` when runner amd64 packages outpace `ports.ubuntu.com` arm64 builds (multiarch cross-deps otherwise abort apt), and is idempotent across workflow re-runs.

Reticulum sidecar staging before `electron-builder`:

- `scripts/build-reticulum-sidecar-release.mjs` — compile/copy sidecar per target OS/arch
- `scripts/verify-reticulum-sidecar-staged.mjs` — size/assert checks
- `scripts/electron-builder-before-pack.mjs` — copy into `resources/reticulum-sidecar/`

Post-build smoke tests:

### macOS packaging verify (`verify-mac-packaging.mjs`)

- **`scripts/verify-mac-packaging.mjs`** — macOS packaging guard (runs after `dist:mac` / `dist:mac:publish` and in `packaging-smoke` on tag releases). Validates:
  - **Both x64 and arm64** `.dmg` / `.zip` artifacts under `release/` (path or file-name markers), each above minimum size
  - Bundle layout via **direct `.app`** (every complete on-disk bundle), **`ditto -xk` ZIP extract for every ZIP**, and **`hdiutil attach` for every DMG** (not only the largest archive)
  - DMG mount root includes an **`Applications` → `/Applications` symlink** and **`IMPORTANT-Read-Me.txt`** (7-Zip / bad ZIP extract warning; prefer DMG or [Keka](https://www.keka.io/en/)) — drag-to-install layout from `electron-builder.yml` `dmg.contents`
  - **Electron Framework symlinks** (`Versions/Current`, root `Electron Framework`) remain symlinks — `upload-artifact` dereferences them and breaks the bundle (~3× framework bloat)
  - **Squirrel / Mantle / ReactiveObjC** framework symlinks and binaries (7-Zip flattening breaks Squirrel at launch)
  - Staged **`00-READ-ME-BEFORE-EXTRACTING-macOS-ZIP.txt`** uploaded beside macOS ZIP/DMG on GitHub Releases
  - Thin **MacOS launcher** + full **Electron Framework** binary sizes; bundled **Reticulum sidecar** present with **CPU arch** asserted via `scripts/binary-arch.mjs` (`lipo` / PE / ELF) against the archive’s labeled arch (launcher + Electron Framework lipo checks remain separate)
  - **Developer ID–signed builds:** `codesign --verify --deep --strict` on the finished `.app` (DMG mount / ZIP extract / on-disk), `xcrun stapler validate` (stapled notarization ticket), and Developer ID plus `codesign --verify --strict` checks on the bundled Reticulum sidecar. Unsigned or ad-hoc local `dist:mac` builds use optional mode; release workflow jobs and `dist:mac:publish` require the exact `APPLE_TEAM_ID` for both binaries before any upload.
  - CI uploads **DMG/ZIP only** — never raw `Mesh-client.app` (see comment in `release.yaml` **Upload macOS Artifact**)
  - Official tag releases receive signing values only from the protected `release` environment on `macos-latest`; manual `build.yaml` packaging is always unsigned (`CSC_IDENTITY_AUTO_DISCOVERY=false`). Layout checks do not require credentials, but signed release builds must pass the codesign/stapler gate above
  - In-app update integrity is separately enforced by the signed `update-manifest.json` verified before download and before `quitAndInstall`; it covers unsigned Windows/Linux artifacts too and does not replace Authenticode or Apple code signing. See [Signed update manifests](release-process.md#signed-update-manifests)
- `scripts/test-linux-appimage-reticulum-sidecar.mjs` — x64 uses `--appimage-extract`; arm64 on x64 runners uses `unsquashfs` for cross-arch extract; also asserts each AppImage’s embedded `app.asar` version and `X-AppImage-Version` match `package.json`, and that the **bundled sidecar** ELF arch matches the image (AppImage runtime ELF host-matching is separate from sidecar arch)
- **`scripts/test-linux-appimage-launch.mjs`** — headless launch smoke that proves the packaged Linux AppImage actually **boots and loads the renderer**, not just that its files are well-formed or that the main process wrote a log line. Shared wait/assert logic lives in **`scripts/packaged-launch-smoke.mjs`** (`launchAndAssert`); this script remains the Linux caller (sandbox flags + `MESH_CLIENT_DISABLE_GPU`). Runs under `xvfb-run` in the `packaging-smoke` Linux leg (`build.yaml` / `release.yaml`), with a 5-minute step timeout. Extracts the AppImage (the file listing is kept out of the CI log unless extraction fails), launches its `AppRun` with `MESH_CLIENT_DISABLE_GPU=1`, `--no-sandbox --disable-setuid-sandbox`, and a throwaway `--user-data-dir`, then asserts the process stays alive past a startup threshold with no crash exit, that `mesh-client.log` contains a renderer-loaded signal (`[Startup] renderer loaded:` after the final `loadURL` resolves; URL-intent and early renderer console lines do not count), and that the log and captured stderr have no renderer-gone, failed-load, or child-process-gone lines (those paths block on an error dialog, so the process can stay alive). Only the **native-arch** AppImage is launched (a cross-arch runtime cannot execute on the runner; that image is still covered by the sidecar extract smoke above). If no AppImage matches the host architecture, the smoke exits non-zero. The step **gates** `build.yaml` and `release.yaml`. Requires `xvfb` + Electron runtime libs (`libnss3`, `libgtk-3-0t64`, `libgbm1`, `libasound2t64`, …), installed by `scripts/ci-install-linux-appimage-smoke-deps.sh` from the Linux smoke step in both workflows.
- **`scripts/test-mac-app-launch.mjs`** — launch smoke for the packaged macOS `.app` from the **host-arch ZIP** only (release/`packaging-smoke` on `release.yaml`; not `build.yaml`, whose mac artifacts are unsigned). Spawns `Contents/MacOS/Mesh-client` directly (not `open -n`) via `packaged-launch-smoke.mjs`. On failure, writes diagnostics to fixed `$RUNNER_TEMP/mesh-client-mac-launch-diagnostics/` (CI) or a unique mkdtemp under `os.tmpdir()` locally. Optional local keep: `MESH_CLIENT_KEEP_TEMP=1`.
- **`scripts/test-win-nsis-install.mjs`** — silent NSIS install + size/sidecar asserts; WoA adds `--probe-7z`. Both `build.yaml` and `release.yaml` packaging-smoke Windows legs pass **`--launch`** so the installed `Mesh-client.exe` must boot and load the renderer. Install/launch diagnostics use fixed names under `$RUNNER_TEMP` in CI (`mesh-client-install-${arch}.log`, `mesh-client-win-${arch}-launch-diagnostics/**`); locally a single mkdtemp root hosts the same relative layout. Sidecar CPU arch is asserted via `binary-arch.mjs` (PE). The install must also leave `Uninstall Mesh-client.exe` beside the app, because the updater relies on it to keep auto-update on.
- **`scripts/test-win-zip-launch.mjs`** — runs after the NSIS smoke test on both Windows legs. Extracts the no-install zip with the Windows system `tar.exe`, checks `Mesh-client.exe`, the sidecar arch, and the absence of an NSIS uninstaller (`win-zip-payload.mjs`, shared with `verify-win-packaging.mjs`), then launches the app. Launch diagnostics go to the same `mesh-client-win-${arch}-launch-diagnostics/` directory.

Local packaging parity: see [development-environment.md](development-environment.md#reticulum-sidecar-optional).
