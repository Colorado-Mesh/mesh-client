# Update manifests and updater

Developer reference for the signed-manifest updater. Operational release setup, environment secrets, key rotation, and the emergency release procedure live in [Release process — Signed update manifests](../release-process.md#signed-update-manifests). Workflow ordering and CI smoke details live in [CI/CD](../ci-cd.md).

## Trust flow

Every protected release publishes `update-manifest.json` and `update-manifest.json.sig` beside the final Electron installers. The manifest is an Ed25519-signed, versioned list of installer names, byte sizes, and SHA-256 digests. The client verifies the detached signature over the exact manifest bytes before decoding or parsing JSON, then checks schema, expiry, artifact metadata, revision monotonicity, and the downloaded file digest.

The signing key is available only to the post-smoke `sign-update-manifest` job in the protected `release-manifest` environment (`UPDATE_MANIFEST_SIGNING_KEY`). Build jobs, pull requests, and `build.yaml` never receive it. The pinned public keys live in [`src/main/update-signing-keys.json`](../../src/main/update-signing-keys.json).

## File map

| Piece                              | Path                                                                                                                                                                                                                                                                                                |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Shared wire contract and errors    | [`src/shared/updateManifestProtocol.ts`](../../src/shared/updateManifestProtocol.ts)                                                                                                                                                                                                                |
| Client verifier                    | [`src/main/updateManifest.ts`](../../src/main/updateManifest.ts)                                                                                                                                                                                                                                    |
| Updater state, IPC, and scheduling | [`src/main/updater.ts`](../../src/main/updater.ts)                                                                                                                                                                                                                                                  |
| Sibling runtime loaders            | [`src/main/loadUpdateManifest.ts`](../../src/main/loadUpdateManifest.ts), [`src/main/loadUpdater.ts`](../../src/main/loadUpdater.ts)                                                                                                                                                                |
| Pinned public keys                 | [`src/main/update-signing-keys.json`](../../src/main/update-signing-keys.json)                                                                                                                                                                                                                      |
| Renderer error copy                | [`src/renderer/lib/updateErrorMessage.ts`](../../src/renderer/lib/updateErrorMessage.ts)                                                                                                                                                                                                            |
| Release signing/verification       | [`scripts/lib/update-manifest.mjs`](../../scripts/lib/update-manifest.mjs), [`scripts/publish-update-manifest.mjs`](../../scripts/publish-update-manifest.mjs)                                                                                                                                      |
| Smoke-tested digest artifacts      | [`scripts/write-smoke-artifact-digests.mjs`](../../scripts/write-smoke-artifact-digests.mjs)                                                                                                                                                                                                        |
| Release workflow                   | [`.github/workflows/release.yaml`](../../.github/workflows/release.yaml)                                                                                                                                                                                                                            |
| Sibling build entries/loaders      | [`scripts/esbuild-main-build.mjs`](../../scripts/esbuild-main-build.mjs), [`scripts/run-dev.mjs`](../../scripts/run-dev.mjs), [`scripts/wait-for-dev.mjs`](../../scripts/wait-for-dev.mjs)                                                                                                          |
| Tests                              | `src/main/updateManifest.test.ts`, `src/main/updater.contract.test.ts`, `src/main/loadUpdateManifest.contract.test.ts`, `src/main/loadUpdater.contract.test.ts`, `scripts/publish-update-manifest.test.mjs`, `scripts/write-smoke-artifact-digests.test.mjs`, `scripts/esbuild-main-build.test.mjs` |

## Manifest and signature

`update-manifest.json` (schema version `1`, product `mesh-client`) contains:

- `releaseVersion` and `releaseTag` (`vX.Y.Z`, exactly matching `package.json`)
- `manifestRevision` (positive safe integer; ordering described below)
- `issuedAt` and `expiresAt` (ISO timestamps)
- `artifacts`: non-empty, sorted by name, each with `{ name, size, sha256 }`

Selected signed-release artifacts are the final Electron installers: Windows `.exe` (x64 and arm64), macOS `.dmg` and `-mac.zip`, Linux `.AppImage`, `.deb`, and `.rpm`, plus the portable `-linux-{x64,arm64}.zip` and `-win-{x64,arm64}.zip` archives. `latest-linux.yml` stays on the AppImage and `latest.yml` stays on the NSIS installers, so electron-updater ignores the portable zips. Windows zip copies use the signed portable ZIP digests to verify the in-app download before handing over the file; Linux manual updates still open the release page without downloading or verifying the ZIP in-app. Blockmaps, `latest*.yml`, Flatpak bundles, attestation files, and draft helper files are deliberately excluded. The signer requires every supported installer type and at least one portable zip.

`update-manifest.json.sig` is a JSON envelope with `schemaVersion: 1`, `algorithm: "ed25519"`, `keyId`, and base64 `signature` over the raw manifest file bytes. `keyId` is the SHA-256 of the trusted public key's SPKI DER bytes. The client validates every configured key entry (algorithm, canonical base64, key ID match) and fails closed when no trusted key matches.

### Revision ordering and expiry

`manifestRevision` is allocated at signing as:

```text
((major * 1000 + minor) * 1000 + patch) * 1000 + workflow_run_attempt
```

Version components must be `0..999`. Ordering by release version first prevents an older-tag workflow that started earlier from outranking a newer official release.

The client persists a monotonic watermark in `app_settings` under `updateManifestState` (`revision`, `digest`, `releaseVersion`). Lower revisions or a changed manifest at the same revision are rejected with `MANIFEST_ROLLBACK`; an identical same-revision manifest is accepted without rewriting the watermark. A newer verified revision is persisted before it is used.

Expiry is checked when a manifest is verified, in download preflights, after the downloaded file is verified, and again before `quitAndInstall`. The default lifetime is **180 days**; the optional repository variable `UPDATE_MANIFEST_VALID_DAYS` accepts `1..365` for future manifests. Expired manifests fail with `MANIFEST_EXPIRED` and block automatic download/install until a newer signed manifest is published.

## Client verification and download flow

`loadVerifiedUpdateManifest` in `src/main/updateManifest.ts`:

1. Resolves the latest published release tag once from GitHub's `releases/latest` metadata; rejects drafts, prereleases, and non-`vX.Y.Z` tags.
2. Downloads `update-manifest.json` and `update-manifest.json.sig` from that **same** tag, with response byte caps and fetch timeouts.
3. Verifies the Ed25519 signature over the raw manifest bytes using the pinned keys in `update-signing-keys.json`, then decodes/parses JSON and validates schema, timestamp sanity, expiry, and artifact entries.
4. Returns the verified manifest plus key ID, signature metadata, and manifest-byte SHA-256 digest.

`updater.ts` keeps `autoDownload = false` and `autoInstallOnAppQuit = false` on `electron-updater`. During `update:check` (or periodic/manual checks) it loads and accepts the manifest, persists any advanced watermark, then runs `checkForUpdates()`. The offered version must match the manifest's `releaseVersion`; mismatches fail with `UPDATE_VERSION_MISMATCH`.

Before downloading, both automatic and manual paths call `requireManifestForDownload` to recheck that a verified manifest is fresh and matches the offered version. An active download session captures its manifest/version so later update checks cannot invalidate or replace the in-flight download ownership.

On `update-downloaded`, `verifyDownloadedUpdateForVersion` checks the downloaded filename against the signed artifact list, opens the file once, `fstat`s and reads through that descriptor, and confirms exact byte size and SHA-256. It then rechecks expiry and records a ready download with `filePath`, `version`, and `expiresAt`. `update:install` requires that ready record and rechecks expiry again before calling `quitAndInstall(false, true)`.

Failure classes use `UpdateManifestError` codes from `src/shared/updateManifestProtocol.ts`: `MANIFEST_FETCH_FAILED`, `MANIFEST_INVALID`, `MANIFEST_SIGNATURE_INVALID`, `MANIFEST_TRUST_INVALID`, `MANIFEST_EXPIRED`, `MANIFEST_ROLLBACK`, `MANIFEST_STATE_UNREADABLE`, `MANIFEST_STATE_PERSIST_FAILED`, `UPDATE_NOT_VERIFIED`, `UPDATE_VERSION_MISMATCH`, and `DOWNLOADED_FILE_UNVERIFIED`. Network-class failures emit offline status instead of an error toast. Renderer copy mapping lives in `src/renderer/lib/updateErrorMessage.ts`.

Updater log IDs:

| ID        | Source                                     | Meaning                                   |
| --------- | ------------------------------------------ | ----------------------------------------- |
| `mcL1643` | `updater.ts` manifest check failure        | Signed manifest check/verification failed |
| `mcL1644` | `updater.ts` download verification failure | Downloaded installer failed verification  |
| `mcL1645` | `updater.ts` download blocked              | Download preflight rejected the manifest  |
| `mcL1646` | `updater.ts` install blocked               | Install readiness/expiry check failed     |

These IDs are registered in `src/shared/logMessageIds.ts` and listed in [docs/log-message-codes.md](../log-message-codes.md).

### Windows zip copies

electron-updater on Windows can only run the NSIS installer, which would create a separate installed copy. `isWindowsZipCopy()` in `src/main/updater.ts` therefore treats a packaged Windows app as a zip copy when `Uninstall Mesh-client.exe` is missing beside the executable (`ENOENT`). Any other read error keeps auto-update on. Zip copies use `registerGithubReleaseApiHandlers(send, true, true)`, so they check for updates using the signed manifest and watermark, offer only the signed version, and show **Download**. `update:download` downloads the architecture-matching portable zip into a unique `mkdtemp` directory, enforces the signed manifest's size and SHA-256 while streaming, re-verifies the file at rest, and only then reveals it in the file manager (`shell.showItemInFolder`). On any failure the temp file is deleted and the existing update error path runs; the release page is never opened as a silent fallback. A missing, invalid, or expired manifest produces an update error.

An installed copy whose uninstaller was deleted also falls back to manual updates. `test-win-nsis-install.mjs` asserts the uninstaller exists after install, and `win-zip-payload.mjs` asserts zips do not contain it. Keep `WIN_NSIS_UNINSTALLER` in sync in both places.

## Release signing and smoke binding

`packaging-smoke` hashes the exact installer files it downloaded for each matrix leg with `scripts/write-smoke-artifact-digests.mjs` and uploads the digest file as a workflow artifact. After smoke succeeds, the protected `sign-update-manifest` job downloads those digest artifacts into `SMOKE_DIGESTS_DIR` and runs `scripts/publish-update-manifest.mjs`.

`publishSignedUpdateManifest`:

1. Reads the draft release and final installer assets for the release version.
2. Re-downloads and hashes the draft installers, rejecting any byte-size or SHA-256 mismatch against the smoke-tested digest artifacts.
3. Validates the signing key against `src/main/update-signing-keys.json`, allocates the revision, and builds/signs the manifest with `UPDATE_MANIFEST_VALID_DAYS` (default 180).
4. Uploads `update-manifest.json` and `update-manifest.json.sig`, then re-downloads both and verifies signature, exact draft artifact coverage, and draft asset digests before declaring success.

The signing job fails closed on missing/invalid keys, draft/smoke digest mismatches, or failed read-back verification. See [Release process](../release-process.md#signed-update-manifests) for the operator checklist and key-rotation caveats (including clients that trust only an old key).

## Bundling and wiring invariants

`updateManifest.ts` and `updater.ts` are separate esbuild entries (`dist-electron/main/update-manifest.js` and `dist-electron/main/updater.js`) so their code does not consume the measured `dist-electron/main/index.js` budget. `loadUpdateManifest.ts` and `loadUpdater.ts` load those siblings at runtime in production and use direct TypeScript imports when `process.env.VITEST` is defined for tests. `esbuild-main-build.mjs` defines `process.env.VITEST` away for production sibling builds and `run-dev.mjs` / `wait-for-dev.mjs` build and watch both siblings.

`index.ts` wires the updater runtime:

- Configures `configureUpdaterRuntime({ getDatabase, assertIpcSender })` before `initUpdater`
- Initializes updater state once from the main process; do not remount it in renderer components
- Keeps updater IPC in `src/main/updater.ts` and preload types in `src/shared/electron-api.types.ts`

Contract tests in `src/main/index.contract.test.ts`, `src/main/loadUpdateManifest.contract.test.ts`, and `src/main/loadUpdater.contract.test.ts` guard sibling entries, loader wiring, and module resolution. If you change updater/verifier build paths or shared IPC types, update the relevant contract tests and run the main bundle/IPC checks.

## Tests and local checks

Run the focused updater/manifest suite:

```bash
pnpm exec vitest run \
  src/main/updateManifest.test.ts \
  src/main/updater.contract.test.ts \
  src/main/loadUpdateManifest.contract.test.ts \
  src/main/loadUpdater.contract.test.ts \
  scripts/publish-update-manifest.test.mjs \
  scripts/write-smoke-artifact-digests.test.mjs \
  scripts/esbuild-main-build.test.mjs \
  src/renderer/lib/updateErrorMessage.test.ts
```

Useful related checks:

- `pnpm run check:main-bundle` — keeps the measured main bundle under budget when touching `src/main/` or `scripts/esbuild-main-build*`
- `pnpm run check:ipc-contract` — validates main/preload/renderer IPC contract changes
- `pnpm run check:codeql-extensions` — rejects path check-then-read/open TOCTOU patterns (including the manifest signer/smoke digests)
- `pnpm run check:changed` — pre-push formatting, typecheck, lint, and related tests

When changing the manifest schema or artifact naming, update the shared protocol, client verifier, `scripts/lib/update-manifest.mjs`, signing tests, and release docs together. Do not hand-edit `docs/log-message-codes.md`; regenerate it with `pnpm run generate:log-message-codes`.
