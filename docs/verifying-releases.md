# Verify a release

Official builds are published on [GitHub Releases](https://github.com/Colorado-Mesh/mesh-client/releases).
Published releases are immutable: assets and tags cannot be replaced or moved after publication.
This page explains what each verification layer proves and how to check it before installing.

The examples use release `v6.18.0` for signatures that release already published; substitute the
version you downloaded. Electron installer attestations (`mesh-client-electron-attestation.sigstore.json`)
start with the first release built after the `attest-release-assets` workflow landed, which is after
`v6.18.0`. Use a placeholder tag such as `vX.Y.Z` for those Electron attestation commands.
Verification requires the [GitHub CLI](https://cli.github.com/) (`gh`) for build provenance. It does
not require Node.js or the project source unless you want to verify the signed update manifest manually.

## What is signed

| Platform / artifact                          | Signature or provenance                             | What it proves                                                                                                                                                                             |
| -------------------------------------------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| macOS `.dmg` / `.zip`                        | Apple Developer ID signing and notarization         | The app and bundled sidecar were signed by the project's Apple Developer identity and accepted by Apple's notarization service                                                             |
| Windows `.exe` / `.zip`                      | GitHub build provenance                             | The installer or archive was produced by this repository's protected release workflow from the tagged source; **Windows Authenticode signing is not yet enabled**                          |
| Linux `.zip` / `.AppImage` / `.deb` / `.rpm` | GitHub build provenance                             | The package was produced by this repository's protected release workflow from the tagged source                                                                                            |
| Linux Flatpak                                | Sigstore provenance with a custom builder predicate | The bundle was built by this repository's release workflow with the reviewed Flathub builder image                                                                                         |
| `update-manifest.json` + `.sig`              | Ed25519 signature                                   | The in-app updater trusts this manifest; the app checks it automatically before downloading and installing. It also lists portable Linux/Windows zip digests for in-app verified downloads |

**Provenance is not the same as OS code signing.** GitHub build provenance proves which workflow
and commit produced a file. macOS additionally has Apple code signing and notarization. Windows
SmartScreen publisher reputation still requires Authenticode signing, which is tracked in
[Release process — Windows signing readiness](release-process.md#windows-signing-readiness).

## macOS

After downloading and opening the `.dmg` (or extracting the ZIP with `ditto -xk`), install
**Mesh-client.app** in Applications, then check the installed app:

```bash
codesign --verify --deep --strict --verbose=2 /Applications/Mesh-client.app
spctl --assess --type execute --verbose=4 /Applications/Mesh-client.app
xcrun stapler validate /Applications/Mesh-client.app
```

To inspect the signing identity, run:

```bash
codesign -dv --verbose=4 /Applications/Mesh-client.app 2>&1 | grep -E 'Authority=|TeamIdentifier='
```

Expected project identity at the time of writing:

- **Authority:** `Developer ID Application: JOSEPH JAMES JOHN STANFORD (N7FFKR7563)`
- **TeamIdentifier:** `N7FFKR7563`

A different Team ID means the app was not signed by the project's developer identity; do not run
it. macOS trusted timestamp/notarization details may differ by release, but the Team ID must match.

## Windows and Linux Electron packages

Electron build provenance starts with the first release built after the `attest-release-assets`
workflow landed (post-`v6.18.0`). `v6.18.0` does not publish
`mesh-client-electron-attestation.sigstore.json`. For a release that includes that bundle, the
workflow attests the exact smoke-tested installers. Resolve the source commit for the tag at
verification time and pass it as `--source-digest`; this rejects evidence from an earlier build if
the same version tag was recut:

```bash
TAG=vX.Y.Z
REPO=Colorado-Mesh/mesh-client
SOURCE_DIGEST=$(gh api "repos/$REPO/commits/$TAG" --jq .sha)

gh attestation verify Mesh-client-Setup-X.Y.Z.exe \
  --repo "$REPO" \
  --signer-workflow Colorado-Mesh/mesh-client/.github/workflows/release.yaml \
  --source-ref "refs/tags/$TAG" \
  --source-digest "$SOURCE_DIGEST" \
  --deny-self-hosted-runners
```

Use the same command for `Mesh-client-Setup-X.Y.Z-arm64.exe`, the Windows no-install
`Mesh-client-X.Y.Z-win-x64.zip` / `-win-arm64.zip`, the macOS `.dmg` / `-mac.zip`, or
the Linux portable `.zip`, `.AppImage`, `.deb`, and `.rpm` packages. To verify against the attached bundle file
instead of fetching it from GitHub:

```bash
gh attestation verify Mesh-client-X.Y.Z.AppImage \
  --repo "$REPO" \
  --bundle mesh-client-electron-attestation.sigstore.json \
  --signer-workflow Colorado-Mesh/mesh-client/.github/workflows/release.yaml \
  --source-ref "refs/tags/$TAG" \
  --source-digest "$SOURCE_DIGEST" \
  --deny-self-hosted-runners
```

`--signer-workflow`, `--source-ref`, and `--source-digest` are important: they bind the
attestation to this repository's release workflow at the exact commit you resolved for the tag,
rather than accepting provenance from another build or repository.

Linux Electron packages are not separately GPG-signed. AppImage, deb, and rpm integrity for
normal use comes from the HTTPS download, the provenance attestation, and the signed update
manifest. Linux and Windows portable ZIPs are listed in the signed update manifest with their
size and SHA-256. On Windows zip copies, the in-app manual update path downloads and verifies the
matching portable ZIP before showing it to the user; Linux manual updates open the release page
without downloading or verifying the ZIP. Manual browser downloads are protected by immutable
release assets and the provenance attestation.

## Flatpak

Download the Flatpak bundle and `mesh-client-flatpak-attestation.sigstore.json` from the same
release, then verify:

```bash
TAG=v6.18.0
REPO=Colorado-Mesh/mesh-client
SOURCE_DIGEST=$(gh api "repos/$REPO/commits/$TAG" --jq .sha)

gh attestation verify org.coloradomesh.MeshClient.flatpak-x86_64.flatpak \
  --repo "$REPO" \
  --bundle mesh-client-flatpak-attestation.sigstore.json \
  --predicate-type https://github.com/Colorado-Mesh/mesh-client/attestations/flatpak-builder/v1 \
  --signer-workflow Colorado-Mesh/mesh-client/.github/workflows/flatpak.yaml \
  --source-ref "refs/tags/$TAG" \
  --source-digest "$SOURCE_DIGEST" \
  --deny-self-hosted-runners
```

Use the matching `-aarch64.flatpak` file when verifying the arm64 bundle. The attestation covers
both architectures and is produced by the protected Flatpak publish job in
[`flatpak.yaml`](../.github/workflows/flatpak.yaml).

## Signed update manifest

The app verifies `update-manifest.json` with the public key in
[`src/main/update-signing-keys.json`](../src/main/update-signing-keys.json) before using the
manifest; you do not need to do this manually for normal updates. The public key and key ID are
not secret:

- Key file: [`src/main/update-signing-keys.json`](../src/main/update-signing-keys.json)
- Current key ID: `d42301912094ae35630144a610e85625d6b4f7ffac6f7a8187949d2fbf6f2c6d`

For a manual check, download `update-manifest.json`, `update-manifest.json.sig`, and the key file
into one directory, then verify the raw manifest bytes with Node.js (built-in crypto only):

```bash
node --input-type=module << 'EOF'
import { createPublicKey, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';

const manifest = readFileSync('update-manifest.json');
const signature = JSON.parse(readFileSync('update-manifest.json.sig', 'utf8'));
const keys = JSON.parse(readFileSync('update-signing-keys.json', 'utf8'));
const entry = keys.keys.find((key) => key.keyId === signature.keyId);
if (!entry) throw new Error(`Untrusted signing key ID: ${signature.keyId}`);
const publicKey = createPublicKey({
  key: Buffer.from(entry.publicKeySpki, 'base64'),
  format: 'der',
  type: 'spki',
});
const valid = verify(null, manifest, publicKey, Buffer.from(signature.signature, 'base64'));
if (!valid) throw new Error('update-manifest.json signature does not match');
console.log(`update-manifest.json signature OK (${signature.keyId})`);
EOF
```

This checks the signature over the raw manifest bytes; it does not replace the app's expiry,
rollback, version, and downloaded-file digest checks. The manifest format and rotation process
are documented in [Update manifests and updater](development/updater.md).

## Reporting a problem

If a signature or provenance check fails for a file downloaded from the official GitHub release,
do not install it. Report it privately as described in [SECURITY.md](../SECURITY.md), including
the release tag, asset filename, and the exact verification output.
