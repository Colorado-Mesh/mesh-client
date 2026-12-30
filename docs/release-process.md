# Release Process

This document describes how maintainers create releases for Mesh-Client.

---

## Overview

Cut releases from **Actions → Cut release** ([`cut-release.yaml`](../.github/workflows/cut-release.yaml)), which bumps/tags `main`. Pushing an annotated version tag (`v*`) then triggers:

| Workflow                                            | Purpose                                                                                              |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| [`release.yaml`](../.github/workflows/release.yaml) | Build macOS/Linux/Windows via `electron-builder` (`--publish never`) and attach to the prepare draft |
| [`flatpak.yaml`](../.github/workflows/flatpak.yaml) | Build Reticulum sidecar + Flatpak bundles (x86_64 and aarch64) and attach them to the same draft     |

Both workflows upload to a **draft** GitHub Release. A maintainer reviews artifacts and publishes manually when ready.

`prepare-github-release` is the **only** job that creates the draft (`MESH_CLIENT_ALLOW_DRAFT_CREATE=1`). Matrix builds and Flatpak attach with `ci-upload-release-assets.mjs` by `release_id` so parallel jobs cannot fork duplicate drafts. `electron-builder.yml` still sets `releaseType: draft` for local `dist:*:publish` use.

Documentation deploys separately: [`docs.yml`](../.github/workflows/docs.yml) runs on every push to `main` (including the version-bump commit from `pnpm run release`).

### Database schema upgrades

`CURRENT_SCHEMA_VERSION` in [`src/main/db-schema-sync.ts`](../src/main/db-schema-sync.ts) is the on-disk SQLite `user_version` this build supports. Schema upgrades are **one-way**:

- **CI:** `schema-release-compare` (Build Binaries, Build Flatpak, and Release) warns when this build’s schema is newer than the last published release. Test builds also upload a `READ-ME-FIRST-*.md` artifact with the download set. Draft GitHub releases get a one-line schema note in the **Downloads** guide at the top.
- **Installers:** when bumped, Windows NSIS shows an advisory MessageBox; macOS/Linux/Flatpak packages may include `SCHEMA-UPGRADE.txt` in app resources.
- **App launch:** if an existing database’s `user_version` is behind this build, Mesh-Client shows a blocking **Quit / Upgrade** dialog **before** running `runSchemaUpgrade`. Quit leaves the database unchanged. Set `MESH_CLIENT_ACCEPT_SCHEMA_UPGRADE=1` to auto-accept (E2E / automation only).
- **Too new:** opening a database upgraded by a newer app with an older build still fails with the existing schema-too-new fatal dialog.

---

## Prerequisites

- Maintainer access to the repository
- On branch **`main`**, up to date with `origin/main`
- Clean working directory (no uncommitted changes)
- For `pnpm run release` pre-flight: **actionlint** and **yamllint** installed (actionlint comes from `pnpm install` via `github-actionlint`; install yamllint via pip/brew — see [Development Guide](development-environment.md#8-helper-scripts-auto-install-where-possible))
- For `pnpm run release` pre-flight: **flatpak-node-generator** on `PATH` (same pin as Flatpak CI — see [Building a Flatpak](development-environment.md#building-a-flatpak-linux) / `pnpm run check:flatpak-offline-pnpm` install hint)

---

## Recommended: Cut release from GitHub Actions

**Preferred path:** Actions → **Cut release** ([`cut-release.yaml`](../.github/workflows/cut-release.yaml)).

1. Confirm the latest **Release preflight** job in the daily **E2E** run ([`e2e.yaml`](../.github/workflows/e2e.yaml)) on `main` is green, or dispatch E2E. The job runs the full `release.sh` pre-flight (`--preflight-only`) on a fresh runner using the same composites as Cut release (`setup-node-pnpm`, `setup-release-toolchain`), so release-only breakage surfaces without burning a cut. It is not a PR gate, so check it after merging release-plumbing changes. Locally: `pnpm run release --preflight-only` (any branch; no pull, dep update, bump, tag, or push).
2. (Optional) Run once with **dry_run** checked to confirm the computed version in the job summary (`feat(scope):` → minor, etc.). Dry run only previews the version; it does not run pre-flight.
3. Re-run with dry_run unchecked. Default bump is **auto**; override with `patch` / `minor` / `major` / exact `X.Y.Z` when needed.
4. **skip_dep_update** defaults to **true** — bump dependencies in a normal PR via `pnpm run update` before cutting.
5. The workflow sets `MESH_CLIENT_RELEASE_YES=1` (non-interactive). It validates, bumps, commits, and tags with `--prepare-only` while no push credential is present, then exposes the admin token only to a final `--push-only` step. Checkout never persists credentials.
6. Wait for `release.yaml` + `flatpak.yaml` to attach draft artifacts, then **Publish** on GitHub.

**Protected boundary:** `cut-release.yaml` runs only from `main` in the `release-cut` environment and uses its `RELEASE_CUT_TOKEN`. Use a fine-grained PAT (or GitHub App installation token) owned by a repo **admin**, with **contents: write** and **workflows: write**. Plain `GITHUB_TOKEN` cannot trigger the tag workflows or push past the merge-queue ruleset. A required environment reviewer must approve the real cut; dry runs do not receive the admin token.

Version detection lives in [`scripts/detectReleaseBump.mjs`](../scripts/detectReleaseBump.mjs) (handles scoped Conventional Commits such as `feat(rrc): …`). Do not set `MESH_CLIENT_RELEASE_PARSE_ONLY` in Actions (test-only hook; Cut release clears it).

---

## Local fallback: `pnpm run release`

Local `scripts/release.sh` remains for emergencies when Actions is unavailable. It:

1. Verifies you are on `main` and pulls latest
2. Runs **`pnpm update`** and **`pnpm dedupe`** (updates lockfile before the bump)
3. Syncs **`org.coloradomesh.MeshClient.yml`** Electron vendored archives to match `package.json` (`node scripts/sync-flatpak-electron.mjs`)
4. Auto-detects **patch / minor / major** via [`detectReleaseBump.mjs`](../scripts/detectReleaseBump.mjs) (scoped Conventional Commits such as `feat(rrc):` count as **minor**) since the last tag (or accept an explicit bump — see below)
5. Runs **pre-flight validation** (`check:environment`, release CLI health, format, lint via `pnpm run lint --concurrency 2 --config eslint.ci.config.mjs` (same as `ci.yaml`; Prettier already covered by `format:check`), typecheck, **all** `check:*` scanners including path-gated pre-commit ones, **`check:flatpak`**, **`check:flatpak-offline-pnpm`**, **`check:i18n`**, lockfile re-dedupe stability (not `pnpm dedupe --check` — that breaks hoisted `node_modules/.bin`), audit, **required** actionlint (`pnpm exec github-actionlint`) + yamllint, **full** Vitest via `pnpm run test:run`, Reticulum sidecar `cargo test`)
6. Prints **copy-paste release notes** grouped by feat/fix/other/breaking
7. Bumps `package.json` via `pnpm version`
8. Prepends a `<release>` entry to `flatpak/org.coloradomesh.MeshClient.metainfo.xml`
9. Commits, creates an annotated tag, and pushes **commit + tag** to `origin`

```bash
git checkout main
git pull origin main
pnpm run release                               # auto-detect bump from commits since last tag
pnpm run release minor                         # force minor
pnpm run release 5.21.0                        # force exact version
pnpm run release --auto                        # explicit auto-detect
pnpm run release --finish                      # complete a mid-release after package.json was already bumped
pnpm run release --yes                         # non-interactive (skip both confirmation prompts)
pnpm run release --yes --skip-dep-update patch # CI-style: no pnpm update
pnpm run release patch --prepare-only          # validate, commit, and tag without pushing
pnpm run release --push-only                   # push that clean prepared release
MESH_CLIENT_RELEASE_YES=1 pnpm run release     # same as --yes (avoids pnpm's own -y)
# Invalid: --auto cannot be combined with patch|minor|major|x.x.x
# Note: `pnpm run release -- minor` is fine — pnpm 11 forwards bare `--`; release.sh ignores it.
```

The script prompts twice by default (start pre-flight, then confirm after checks pass). Pass **`--yes`** after `pnpm run release` (or set `MESH_CLIENT_RELEASE_YES=1`) to skip those prompts — useful for automation. **`--auto` plus an explicit bump is rejected.** `--push-only` fails closed unless the checkout is clean and the annotated package-version tag points at an exact `chore: release vX.Y.Z` HEAD. **Expect several minutes** for the full validation chain.

**Full suite only:** Release must never use `test:staged`, `test:changed`, or `vitest related`. Pre-commit and pull-request CI may run affected subsets for speed; release matches protected merge-queue CI by running the unrestricted `pnpm run test:run` (`vitest run`) and does not soft-skip actionlint/yamllint when those tools are missing.

If pre-flight fails, fix the issue on `main` and cut again — do not tag manually until checks pass.

### Mid-release MetaInfo failure

If `package.json` was already bumped but the Flatpak MetaInfo `<release>` entry is wrong/corrupt (or the release commit was blocked by `check:flatpak`):

1. **Do not** re-run `pnpm run release` — that would bump again.
2. Fix the top `<release version="…">` in `flatpak/org.coloradomesh.MeshClient.metainfo.xml` to match `package.json`’s `version`.
3. Complete with `pnpm run release --finish` (commit + tag + push; no version bump, no full preflight replay).

The version written into MetaInfo always comes from `package.json` after `pnpm version` (never from `pnpm version` stdout).

---

## macOS code signing and notarization

Official macOS release artifacts require **Developer ID signing** and **notarization**. [`electron-builder.yml`](../electron-builder.yml) sets `hardenedRuntime: true` and `notarize: true`; unsigned local/fork builds remain available.

### Required GitHub Actions secrets

Configure secrets under the named **Settings → Environments** boundary, not at repository scope:

| Environment              | Secret(s)                                                                                  | Allowed ref / approval                                                                                           |
| ------------------------ | ------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| **`release`**            | `CSC_LINK`, `CSC_KEY_PASSWORD`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID` | Protected `v*` tag; no reviewer (the approved cut is the gate)                                                   |
| **`release-cut`**        | `RELEASE_CUT_TOKEN`                                                                        | `main`; required maintainer approval for release cuts                                                            |
| **`release-manifest`**   | `UPDATE_MANIFEST_SIGNING_KEY` (Ed25519 PKCS8 DER, base64)                                  | Protected `v*` tag; required reviewer; only the post-smoke manifest-signing job uses it                          |
| **`license-automation`** | Required `LICENSE_PR_TOKEN` (repo-admin PAT; Contents + PRs write; unattended admin-merge) | `main`; license-document maintenance only, with no release authority                                             |
| **`release-repair`**     | No custom secret; the workflow uses its job-scoped `GITHUB_TOKEN`                          | Manual `workflow_dispatch` on `main` only (approval); auto-repair on `release: published` skips this environment |

`release.yaml` alone receives the Apple/CSC credentials, and only its **`macos-latest`** matrix leg uses them. `build.yaml` never receives signing secrets and explicitly disables certificate discovery, so arbitrary-ref manual packages remain unsigned. A one-time migration moved these credentials into the protected environments and deleted the legacy repository-wide secrets. No release credential should remain repository-scoped.

### Partial-secret validation

Before every official Electron macOS release build, [`release.yaml`](../.github/workflows/release.yaml) runs **Validate macOS signing secrets**. If any of `CSC_LINK`, `CSC_KEY_PASSWORD`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, or `APPLE_TEAM_ID` is missing, the job **fails early** with a clear list.

Fork workflows and local `pnpm run dist:mac` without these env vars produce **unsigned** `.dmg` / `.zip` bundles (still validated by `verify-mac-packaging.mjs`). See [CI/CD — macOS packaging verify](ci-cd.md#macos-packaging-verify-verify-mac-packagingmjs).

---

## Signed update manifests

In-app updates verify a signed `update-manifest.json` **before** downloading and again against the downloaded file before `quitAndInstall`. The manifest lists the final Electron installer names, sizes, and SHA-256 digests; it is signed with Ed25519 and uploaded beside its detached `update-manifest.json.sig` on every release. The client also rejects expired manifests and rows whose revision went backwards, and it persists the highest accepted revision in `app_settings`.

The `sign-update-manifest` job in [`release.yaml`](../.github/workflows/release.yaml) runs **after** the matrix builds and `packaging-smoke` succeed. Each smoke job uploads a digest of the installer bytes it tested; the signing job downloads those digest artifacts, downloads the draft artifacts itself, hashes their final bytes, rejects any mismatch, then signs, uploads, and re-downloads the manifest and signature to verify exact draft coverage and asset digests. It uses the dedicated **`release-manifest`** environment (required reviewer; protected `v*` tags only). `build.yaml`, pull-request runs, and the other release jobs must never receive `UPDATE_MANIFEST_SIGNING_KEY`.

Before the first signed-manifest release:

1. In **Settings → Environments**, configure **`release-manifest`** with required reviewers and deployment restricted to protected `v*` tags.
2. Store a base64-encoded PKCS8 DER Ed25519 private key as the environment secret **`UPDATE_MANIFEST_SIGNING_KEY`**. Do not add it as a repository secret.
3. Commit the matching public key entry in [`src/main/update-signing-keys.json`](../src/main/update-signing-keys.json); key IDs are the full SHA-256 hex of the SPKI DER bytes. The checked-in key fails closed if its ID does not match.

The manifest is valid for **180 days** by default; set the optional repository variable **`UPDATE_MANIFEST_VALID_DAYS`** (1–365) when a slower release cadence needs a longer window. After expiry, the client blocks automatic installation until a newer signed manifest is published. Revisions are ordered by release version first (`major`/`minor`/`patch` up to 999) and then by workflow run attempt, so a workflow for an older tag that started earlier cannot outrank a newer official release.

The `sign-update-manifest` job only signs draft installer bytes whose SHA-256 and size match the digest artifacts uploaded by the passing `packaging-smoke` jobs in the same workflow run. If a draft asset changes after smoke tests, signing fails closed instead of vouching for untested bytes.

To rotate signing keys, the documented sequence applies only to clients that installed a release containing the new public key:

1. Ship an app release that adds the new public key to `src/main/update-signing-keys.json` while leaving the old key trusted.
2. Only after that release is published and users have had a reasonable upgrade window, switch the environment secret to the new private key. Manifest-aware clients that installed the transition release trust both keys; clients still on an older release that only trusts the old key will reject the first new-key-signed manifest **before** checking for an offer.
3. Keep the old public key trusted until you are ready to stop updating K1-only clients, then remove it in a later app release. Never reuse an old key ID.

For clients still trusting only the old key when the signing secret switches, require a manual browser download of the transition release (the K1-trusting build that already bundles K2), or keep the secret on K1 until that upgrade window has passed. Those older clients cannot discover or install the transition release through the manifest-aware updater after the secret switch. This workflow signs with the single configured `UPDATE_MANIFEST_SIGNING_KEY`; a compatible dual/transition signing path would need separate implementation and review before switching keys ahead of fleet uptake. Plan that out-of-band recovery before changing the secret rather than assuming the bridge release travels through in-app updates.

Generate a fresh Ed25519 keypair locally with the same encoding (keep the printed private-key base64 line off shared logs):

```bash
node --input-type=module -e "import { createEd25519SigningKey } from './scripts/lib/update-manifest.mjs'; const k = createEd25519SigningKey(); console.error('private-key-base64:', k.privateKeyPkcs8Base64); console.error('public-key-entry:', JSON.stringify(k.publicKeyEntry));"
```

If the signing job fails, do not publish the draft. The draft release check must confirm both **`update-manifest.json`** and **`update-manifest.json.sig`** are attached and that the signing job's re-download verification was green. A dirty draft can be re-run through the protected job; the upload replaces only the two manifest assets.

---

## Windows signing readiness

Windows NSIS installers are currently **unsigned**. The Windows release job does not pass
signing credentials, and `electron-builder.yml` has no Windows signing provider configured.
Microsoft account approval is a prerequisite for the intended signing service; it does not
configure this repository or prove an installer is signed.

Windows signing is an owner-managed follow-up and **does not block the next release**, per the
maintainer's release decision. Existing unsigned Windows packaging and installation checks remain
the release behavior while Microsoft/provider setup is pending.

When the owner enables Windows signing, use this checklist to verify that work:

- [ ] Confirm the approved Microsoft signing service, account, certificate/profile, and expected
      publisher identity. Record its required configuration without guessing service-specific values.
- [ ] Configure that provider in the protected **`release`** environment and the Windows-only
      official release job. Keep arbitrary-ref `build.yaml`, pull requests, and local unsigned
      builds free of release credentials.
- [ ] Once signing is enabled for official Windows releases, fail that job early when its required
      signing configuration is missing so a provider failure cannot silently ship unsigned files.
- [ ] Sign the application, bundled executable components (including the Reticulum sidecar), and
      both x64 and arm64 NSIS installers. Check the final packaged payload, not just an intermediate
      build directory.
- [ ] Before upload, verify Authenticode signatures, expected publisher, and timestamp on both
      installers and their installed executable payloads. Run the existing x64 and arm64 NSIS
      installation smoke tests against those same artifacts.
- [ ] Validate an update from the currently published unsigned release to the signed build, then
      an update between signed builds. Preserve the exact installer names and `latest.yml` hashes;
      do not sign or otherwise modify an installer after updater metadata is generated.

The current `verify-win-packaging.mjs` checks executable presence/size, bundled sidecar presence,
per-architecture installers and zips, and updater metadata. `test-win-nsis-install.mjs` checks
installed payloads on x64 and arm64, and `test-win-zip-launch.mjs` checks the extracted zips.
None of these currently verifies Authenticode signatures, publisher identity,
or trusted timestamps. A green packaging job therefore proves packaging readiness only; it does
not establish that Windows artifacts are signed. The signing follow-up remains separate from
approval of the next unsigned Windows release.

---

## Manual verification (optional)

If you need to run checks outside `release.sh`:

```bash
pnpm run format:check
pnpm run lint:md
pnpm run lint --concurrency 2 --config eslint.ci.config.mjs
pnpm run typecheck
pnpm run check:i18n
pnpm run test:run
pnpm run build
```

For parity with CI packaging smoke tests after a local dist build, see [CI/CD — Release workflow](ci-cd.md#release-releaseyaml).

---

## Manual version bump (fallback)

Only if `pnpm run release` cannot be used:

Manual packaging/upload procedures deliver installers for direct browser download, but they do **not** create the protected `update-manifest.json`/`.sig` pair. Once such a release becomes GitHub's latest release, manifest-aware clients reject the missing or unsigned manifest and cannot update through the in-app updater; they need a manual installer. To restore in-app delivery, run the protected `sign-update-manifest` workflow path (or cut a normal protected tag release) so a signed manifest pair matching the smoke-tested final artifacts is attached before publishing.

```bash
# Edit package.json version, then:
git add package.json pnpm-lock.yaml org.coloradomesh.MeshClient.yml
# If electron changed: node scripts/sync-flatpak-electron.mjs
# If the electron/pnpm/Node.js major changed: bump electron_N / pnpm_N / nodejs_N in flake.nix
# Add a <release version="…" date="YYYY-MM-DD"/> entry to flatpak/org.coloradomesh.MeshClient.metainfo.xml
git add flatpak/org.coloradomesh.MeshClient.metainfo.xml
git commit -m "chore: release vX.Y.Z"
git tag -a vX.Y.Z -m "Release X.Y.Z"
git push origin main
git push origin vX.Y.Z
```

---

## Monitor workflows

### `release.yaml` (Build/Release Electron App)

Matrix build jobs:

- **`macos-latest`** → `pnpm run dist:mac` then `ci-upload-release-assets.mjs`
- **`ubuntu-latest`** → `pnpm run dist:linux` (x64 + arm64 `.zip`, AppImage, `.deb`, `.rpm`) then upload
- **`windows-latest`** → `pnpm run dist:win` (x64 + arm64 NSIS installers and no-install `.zip` archives) then upload

**`sign-update-manifest`** then runs in the protected **`release-manifest`** environment after packaging smoke tests pass. It hashes the final draft artifacts, signs `update-manifest.json`, uploads `update-manifest.json` + `update-manifest.json.sig`, and re-downloads them to verify coverage. In-app updates trust this signature rather than GitHub-hosted `latest*.yml` hashes. Its required environment secret is **`UPDATE_MANIFEST_SIGNING_KEY`**; see [Signed update manifests](release-process.md#signed-update-manifests). The workflow fails closed when the key is missing or does not match a committed public key.

Each job runs `pnpm install --frozen-lockfile`, `pnpm run rebuild`, builds with `--publish never`, then attaches artifacts to the prepare draft with **`GITHUB_TOKEN`** as `GH_TOKEN`.

After builds finish, **`packaging-smoke`** runs on:

- macOS — `verify-mac-packaging.mjs` (includes bundled Reticulum sidecar in `.app`)
- Linux — `verify-linux-packaging.mjs` plus `test-linux-appimage-reticulum-sidecar.mjs` (extracts x64/arm64 AppImages and asserts the Reticulum sidecar **and** that each AppImage’s embedded `app.asar` / `X-AppImage-Version` match `package.json`, so a mislabeled About version cannot ship). **`verify-linux-packaging.mjs`** also asserts each `.deb` **Description** field is ASCII-only (no mojibake `??`) via `dpkg-deb -f` — non-ASCII control metadata breaks some package managers and mirrors.
- Windows x64 — NSIS install smoke test (`test-win-nsis-install.mjs`, asserts sidecar and uninstaller after install), then zip launch smoke test (`test-win-zip-launch.mjs`)
- **`windows-11-vs2026-arm`** — arm64 NSIS install smoke test with 7z probe (asserts sidecar inside installer payload and after install), then zip launch smoke test (`test-win-zip-launch.mjs`). Uses GitHub's advance-testing WoA runner ahead of the Sept 2026 VS 2026 rollout on `windows-11-arm`.

Build jobs also run `verify-reticulum-sidecar-staged.mjs` after staging sidecars and before `electron-builder`.

### `flatpak.yaml` (Build Flatpak)

1. **`schema-release-compare`** — compares this SHA’s schema to the last published release; uploads `READ-ME-FIRST-flatpak.md` (included again beside Flatpak Actions artifacts)
2. **`reticulum-sidecar`** — builds `mesh-client-reticulum` per arch (x86_64 on `ubuntu-latest`, aarch64 on `ubuntu-24.04-arm`) with full RNS stack features
3. **`flatpak`** — stamps CI build info, writes schema upgrade notice when bumped, generates offline pnpm sources, builds `org.coloradomesh.MeshClient.flatpak` per arch inside the digest-pinned Flathub freedesktop 26.08 multi-architecture container, smoke-installs the unstamped bundle (manual **Build Flatpak (no release)** dispatch uploads test artifacts as `org.coloradomesh.MeshClient.flatpak-{arch}-run{N}.flatpak`; tag runs keep clean `…-{arch}.flatpak` names)
4. **`publish`** (tag only) — on a bare GitHub runner, signs and verifies source/builder/bundle-digest provenance, waits for the Electron prepare draft (`ci-wait-github-draft-release.mjs`), then attaches both clean-named `.flatpak` files and their Sigstore attestation with `ci-upload-release-assets.mjs` using the shared `release_id` (never creates or publishes a release)

Both tag-triggered workflows must complete before the release is fully populated. Flatpak bundles often arrive a few minutes after the Electron artifacts.

### Reticulum sidecar in installers

- **Flatpak:** sidecar is built in CI and embedded under `resources/reticulum-sidecar/` before `flatpak-builder` runs.
- **macOS / Linux / Windows (Electron):** `release.yaml` / `build.yaml` run `scripts/build-reticulum-sidecar-release.mjs` per platform before `dist:*`, staging per-arch binaries under `resources/reticulum-sidecar/staged/`. The `beforePack` hook in [`electron-builder.yml`](../electron-builder.yml) copies the correct `mesh-client-reticulum` binary into each installer (Windows x64 + arm64, Linux x64 + arm64, macOS x64 + arm64). Packaging verify scripts assert the sidecar is present in unpacked bundles.
- **Releases before this pipeline shipped** may show “Reticulum sidecar not built” in packaged installs — upgrade to a release that includes the sidecar or use Flatpak on Linux.
- **Dev builds** use `reticulum-sidecar/target/debug/` instead — see [Reticulum sidecar (optional)](development-environment.md#reticulum-sidecar-optional).

---

## Verify the draft release

1. Go to GitHub → **Releases**
2. Open the new **draft** for the version tag
3. Confirm the release **tag** is `vX.Y.Z` (not `untagged-*` — a wrong tag breaks the in-app updater footer and AUR/`mesh-client-bin` download URLs). Finalize CI fails if any matching release is still `untagged-*`. **Publish can still rebind `tag_name` to `untagged-*`** even after a green draft verify — the **Repair published release tag** workflow auto-runs on `release: published` (no approval) and reattaches `vX.Y.Z`. If that job fails or was skipped, dispatch the same workflow manually from `main` (requires `release-repair` environment approval).
4. Confirm **`update-manifest.json`** and **`update-manifest.json.sig`** are present on the draft and the **Sign release update manifest** job is green before clicking Publish. Without both, the app will refuse to auto-install this release. Also confirm the **Attest release installers** job is green and **`mesh-client-electron-attestation.sigstore.json`** is attached; users can verify downloads as described in [Verify a release](verifying-releases.md). Provenance and the update manifest bind the exact installer bytes verified by those jobs, and a draft is not locked against authorized writers: do not replace or re-upload an installer after attestation. If an installer is replaced, restore the verified bytes or regenerate and verify provenance against the replacement before publishing.
5. Confirm artifacts — runner, architecture, and cross-build detail is in [CI/CD — Build targets](ci-cd.md#build-targets):

| Platform        | Artifacts                                                                                                                                        |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| macOS           | `.dmg` and `.zip` (x64 and arm64)                                                                                                                |
| Linux           | portable `.zip`, `.AppImage`, `.deb`, `.rpm` (x64 and arm64)                                                                                     |
| Linux Flatpak   | `org.coloradomesh.MeshClient-x86_64.flatpak`, `org.coloradomesh.MeshClient-aarch64.flatpak`, and `mesh-client-flatpak-attestation.sigstore.json` |
| Electron builds | `mesh-client-electron-attestation.sigstore.json` covering the smoke-tested macOS, Linux, and Windows installers and zips                         |
| Windows x64     | `Mesh-client-Setup-{version}.exe` and `Mesh-client-{version}-win-x64.zip`                                                                        |
| Windows arm64   | `Mesh-client-Setup-{version}-arm64.exe` and `Mesh-client-{version}-win-arm64.zip` (Windows 11 on ARM — not the x64 installer)                    |

1. Paste or edit release notes **below** the generated **Downloads** guide (use the block printed by `pnpm run release`, or GitHub’s generated notes). Keep the guide and its hidden `<!-- mesh-client-release-guide -->` markers; rerunning the prepare job replaces only that block. Keep them human-readable, call out upgrade/known-issue details, and explicitly list any fixed security vulnerabilities and credited reporters (unless a reporter asked not to be named).
2. Optionally smoke-test downloads on one platform per family

Until you click **Publish release**, the tag exists but the release stays hidden from the public Releases page.

`finalize-github-release` runs `scripts/assert-github-release-update-yml.mjs` so every `latest.yml` / `latest-mac.yml` / `latest-linux.yml` / `latest-linux-arm64.yml` `url` is an exact GitHub asset name. Windows Setup names must be hyphenated (`Mesh-client-Setup-{version}.exe`). Spaced names become dotted on upload and the in-app updater 404s.

### Repair Windows updater assets on an already-published release

If `latest.yml` lists hyphenated Setup names but the release only has dotted GitHub names (`Mesh-client.Setup.{version}.exe`):

1. Download the existing x64 and arm64 NSIS binaries from the release (dotted names).
2. Re-upload the **same files** as extra assets named `Mesh-client-Setup-{version}.exe` and `Mesh-client-Setup-{version}-arm64.exe`. Keep the dotted files.
3. Confirm `https://github.com/Colorado-Mesh/mesh-client/releases/download/v{version}/Mesh-client-Setup-{version}.exe` returns 302, not 404.

Example for v5.36.0 (run from a temp dir after `gh auth login`):

```bash
gh release download v5.36.0 --pattern 'Mesh-client.Setup.5.36.0.exe' --pattern 'Mesh-client.Setup.5.36.0-arm64.exe'
mv Mesh-client.Setup.5.36.0.exe Mesh-client-Setup-5.36.0.exe
mv Mesh-client.Setup.5.36.0-arm64.exe Mesh-client-Setup-5.36.0-arm64.exe
gh release upload v5.36.0 Mesh-client-Setup-5.36.0.exe Mesh-client-Setup-5.36.0-arm64.exe
```

v5.36.0 already has both dotted and hyphenated Setup assets (repaired 2026-09-13). Repeat only for an older tag that still 404s. The next tag still needs hyphenated names from CI (`normalize-win-setup-artifact-names.mjs`).

---

## Publish the release

When artifacts and notes look correct:

1. Edit the draft if needed (summary, breaking changes, contributors)
2. Click **Publish release**

---

## Version naming

Follow [Semantic Versioning](https://semver.org/). Auto-detect is implemented in [`scripts/detectReleaseBump.mjs`](../scripts/detectReleaseBump.mjs) (called from `release.sh` / Cut release):

- **Major (X.0.0):** `type!:` / `type(scope)!:`, or a line-anchored `BREAKING CHANGE:` / `BREAKING-CHANGE:` footer in a commit body
- **Minor (0.X.0):** New features (`feat:` or `feat(scope):`), backward compatible
- **Patch (0.0.X):** Fixes and other conventional commits without `feat:`

Release notes “Breaking Changes” use the same subject bang + footer rules (not subject-only).

---

## Post-release checklist

- [ ] Draft release shows all platform artifacts (including both Flatpak arches)
- [ ] Packaging-smoke jobs green in Actions
- [ ] Test download and install on at least one platform
- [ ] **Publish** the draft on GitHub
- [ ] Confirm docs site updated after the version commit landed on `main` ([docs workflow](ci-cd.md#docs-docsyml))
- [ ] Announce (Discord `#mesh-client-help`, etc.)
- [ ] Close milestone if used

---

## Troubleshooting

### Release workflow fails on one platform

- Inspect the failed job log in Actions
- Platform failures are often native-module or packaging related
- Fix on `main`, then cut a new patch release (`pnpm run release patch`)

### Upload to draft release fails

- Confirm the workflow job has `contents: write` and `RELEASE_ID` is set from `prepare-github-release`
- Uploads use `GITHUB_TOKEN` as `GH_TOKEN` via `ci-upload-release-assets.mjs`; forked or restricted workflows may lack upload permission
- Tag CI builds with `dist:*` (`--publish never`) and attaches by id — do **not** reintroduce `dist:*:publish` in `release.yaml` (electron-builder `POST /releases` forks drafts)

### Duplicate draft releases for one tag

- Historically caused when parallel `dist:*:publish` / softprops jobs each `POST`ed a draft after a List Releases miss. Current CI: only `prepare-github-release` may create (`MESH_CLIENT_ALLOW_DRAFT_CREATE=1`); builds/Flatpak upload by id; Flatpak waits with `ci-wait-github-draft-release.mjs`.
- **Draft tag detach (`untagged-*`):** GitHub can leave a draft on `untagged-<hex>` while the annotated `vX.Y.Z` tag still exists (common during the upload window). Prepare asserts/repairs `tag_name` with the release job's scoped `GITHUB_TOKEN`, finalize consolidates again, and both paths **delete orphan `refs/tags/untagged-*`** after a successful repair so Publish cannot rebind to a leftover placeholder. Refs that are still a live release’s `tag_name` (e.g. historical 5.27.0) are never deleted.
- **`finalize-github-release`** runs consolidation then **`ci-verify-github-draft-release.mjs`**, which **fails the workflow** if the draft `tag_name` is still `untagged-*` **or** any matching release for that version is still on an untagged placeholder. Do not publish until that job is green and the draft tag shows `vX.Y.Z`.
- **Publish-time detach:** clicking **Publish release** can rebind a green draft from `vX.Y.Z` to `untagged-*` (observed on v6.9.0 and v6.10.0 after finalize verify passed). `.github/workflows/repair-published-release-tag.yaml` listens for `release: types: [published]` and auto-runs `scripts/repair-published-release-tag.mjs --from-event` with `GITHUB_TOKEN` only (no environment approval). Adding repair to every OS release matrix job does **not** fix this — those jobs finish before Publish.
- **Manual publish repair:** if auto-repair fails or a historical release is still wrong, dispatch the same workflow from `main` with the release tag/name. That path uses the `release-repair` environment (maintainer approval) then reattaches `vX.Y.Z`.
- **Finalize PATCH 403 (`Resource not accessible by integration`):** the release job's scoped `GITHUB_TOKEN` must repair the protected release tag; tag repair must succeed or the verify step fails. Do not restore a repository-wide credential fallback.
- **Assets still split (external fork):** `finalize-github-release` merges via `ci-ensure-github-draft-release.mjs`; outside CI run `node scripts/consolidate-github-release-duplicates.mjs --tag vX.Y.Z` (requires `GH_TOKEN`).
- **Do not force-move the `v*` tag while a release workflow is in progress.** Retagging starts another run and (with workflow concurrency) cancels the in-flight build; smoke jobs also assume a stable workflow `github.sha`.
- **Smoke tests fail with “ref does not point to the expected commit”:** the tag was moved after the workflow started. Re-run failed jobs only after the tag matches the run’s `headSha`, or merge the checkout `ref: ${{ github.sha }}` fix and trigger a fresh tag run.

### Tag already exists

To re-cut the same version (only before wide distribution):

```bash
git tag -d vX.Y.Z
git push origin :refs/tags/vX.Y.Z
# Delete the GitHub release if created
# Fix issue, then pnpm run release again or re-tag manually
```

### Build fails due to native modules

```bash
pnpm run rebuild
pnpm run build
```

Release jobs run `pnpm run rebuild` automatically before `dist:*`.

### Flatpak publish did not attach bundles

- Confirm `flatpak.yaml` **`publish`** job ran on the tag (not only manual `workflow_dispatch`)
- Publish waits for the prepare draft, then uploads with `ci-upload-release-assets.mjs` + `RELEASE_ID` (it does not create or publish a release)

---

## Rollback

If a published release has critical issues:

1. Do not delete the release (users may already have downloads)
2. Ship a patch release with the fix
3. Document the known issue in release notes
4. Yank only if caught immediately and distribution was minimal

---

## Manual release (emergency)

If automation fails and you must upload artifacts by hand:

```bash
pnpm run build
pnpm run dist:mac # or dist:linux / dist:win on the target OS
# Optional: node scripts/verify-*-packaging.mjs after dist
```

Upload outputs from `release/` to a manually created GitHub Release. This bypasses CI smoke tests — use only as a last resort.

---

## Related docs

- [CI/CD Workflows](ci-cd.md)
- [Development Guide — packaging scripts](development-environment.md#package-distributables)
- [Flatpak local build](development-environment.md#building-a-flatpak-linux)
