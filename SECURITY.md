# Security Policy

We take the security of our project seriously and appreciate your efforts to help us keep it safe.

## Reporting a Vulnerability

If you believe you have found a security vulnerability, please **do not report it via a public GitHub issue**. Instead, please

- use GitHub's [private vulnerability reporting](https://github.com/Colorado-Mesh/mesh-client/security/advisories/new) for this repository, or
- send an email to: **nv0n@coloradomesh.org**, or
- DM nv0n on our Discord

To help us investigate and triage the issue as quickly as possible, please include:

- **Type of issue** (e.g., buffer overflow, SQL injection, cross-site scripting).
- **Full paths of source files** related to the manifestation of the issue.
- **Step-by-step instructions** to reproduce the vulnerability.
- **Proof-of-concept or exploit code** (if possible).
- **Impact of the issue**, including how an attacker might exploit it.

## Response Timeline

We strive to respond to all reports within **48 hours**. Once we confirm a vulnerability, we will work to address it and keep you updated on the expected timeline for a patch. We aim to fix publicly known vulnerabilities within **60 days** of public disclosure, and faster for critical issues that affect users actively.

We will credit reporters in release notes or acknowledgements unless you ask us not to.

## Security Model and Expectations

Mesh-Client is a local desktop application with no hosted account service. The full threat model, trust boundaries, applied controls, and accepted exceptions are in the [Security assurance case](docs/security-assurance.md). Its security expectations follow from where data and credentials live:

- **Local data:** history and settings are stored locally in SQLite; the database is intentionally not encrypted at rest in order to support diagnostics and recovery. See [Database encryption decision](docs/database-encryption-decision.md).
- **Credentials and keys:** many credentials are stored through OS-provided secret storage where supported, and key-backup flows are documented in [Key backup and crypto](docs/key-backup-and-crypto.md). However, Meshtastic remote-admin keys are stored directly in SQLite (`meshtasticRemoteAdminKey:<nodeNum>` app settings) even when OS secret storage is available, and when confidential storage is unavailable some other credentials may retain plaintext compatibility copies in browser storage until secure storage succeeds. See [Database encryption decision](docs/database-encryption-decision.md).
- **Network communication:** the app connects only to endpoints and transports the user configures or enables (serial/BLE radios, TCP/HTTP/MQTT servers, and Reticulum interfaces) plus GitHub for update checks. The updater automatically contacts GitHub every four hours while online to check for updates, even when automatic downloads are disabled. HTTPS/MQTT TLS connections rely on the operating system trust store by default, with these exceptions: TAK HTTPS enrollment may trust an imported CA certificate; TAK remote connections may trust an imported CA and can disable server certificate verification through the verify-server setting passed to `rejectUnauthorized`; and MQTT users can disable certificate verification via the `tlsInsecure` setting. The local sidecar boundary is documented in [Reticulum sidecar IPC](docs/reticulum-sidecar-ipc.md).
- **Updates and releases:** in-app updates trust the signed update manifest rather than unsigned release metadata. Official release installers also carry GitHub build provenance once Electron attestations are published (starting with the first release built after the `attest-release-assets` workflow landed, which is after `v6.18.0`), macOS artifacts are Developer ID signed and notarized, and Flatpak bundles carry Sigstore provenance. See [Signed update manifests](docs/release-process.md#signed-update-manifests) and [Verify a release](docs/verifying-releases.md).
- **What we cannot guarantee:** Mesh-Client is volunteer-maintained software with no warranty; users are responsible for securing their devices, OS accounts, local backups, and any third-party MQTT/radio services they configure.

## Supported Versions

We currently provide security updates only for the code in `main` and the latest release. See the [release process](docs/release-process.md) for update and release details.

## Disclosure Policy

We encourage responsible disclosure. Please do not make any security vulnerability public until we have had sufficient time to evaluate, patch, and deploy a fix.
