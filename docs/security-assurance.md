# Security assurance case

This page is the project's security requirements and assurance case for Mesh-Client. It
summarizes the assets we protect, the boundaries we trust, the design and implementation
controls we rely on, and the risks we accept. Operational reporting steps and response targets
live in [SECURITY.md](../SECURITY.md); this page explains why we consider those expectations
reasonable and where the evidence lives.

**Scope:** the desktop application (Electron main, preload, renderer), the bundled Reticulum
sidecar, local storage, configured network transports, and the release pipeline. It does not
claim to secure the user's operating system, third-party MQTT/radio services, or the firmware
running on a radio.

**Last reviewed:** 2026-12-27.

## Security requirements and guarantees

Mesh-Client is a local-first desktop application with no hosted account service.

- **Local data stays local unless the user configures a transport or export.** Chat history,
  node data, settings, and logs live in the user profile. Network connections go only to
  endpoints the user configures or enables, plus GitHub for update checks and public data the
  user requests (maps, weather, reach checks, and similar features).
- **Peer-controlled content is untrusted.** RF packets, MQTT messages, Reticulum sidecar
  payloads, imported files, link previews, and remote Micron/Nomad pages are treated as
  untrusted input.
- **Credentials should use OS-backed secret storage when available.** We document the
  exceptions instead of implying that the SQLite database or browser storage is encrypted. See
  [Database encryption decision](database-encryption-decision.md) and
  [Key backup and crypto](key-backup-and-crypto.md).
- **Updates must not install unverified bytes.** In-app updates verify the signed update
  manifest and the downloaded artifact's exact size and SHA-256 before install. See
  [Signed update manifests](release-process.md#signed-update-manifests).
- **We cannot guarantee physical security, OS compromise, or third-party services.** The
  database is intentionally not encrypted at rest; OS disk encryption and a screen lock are
  required to protect a stolen device. See [SECURITY.md](../SECURITY.md) for the user-facing
  statement.

## Assets, actors, and trust boundaries

| Asset                                             | Why it matters                                                       | Primary controls                                                                                                     |
| ------------------------------------------------- | -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Chat history, node data, incidents, logs, exports | Local private data and operational context                           | OS account and disk boundaries; file modes; explicit export allowlists; log redaction                                |
| Credentials and private keys                      | Broker, repeater, room, Meshtastic, and Reticulum identity material  | Electron `safeStorage`/OS keychain where available; dedicated secret store; documented compatibility exceptions      |
| Reticulum identity, attachments, sidecar state    | Identity and private messages; potentially hostile filenames/content | Sidecar-owned state; attachment quarantine and jails; picker-allowlisted paths; sidecar IPC validation               |
| Release signing and update keys                   | Control over what users install                                      | Protected GitHub environments and tags; signing keys never exposed to ordinary builds or PRs; signed update manifest |
| User's radio and mesh network                     | Radio commands and messages can affect real devices                  | Explicit user actions; confirmation gates; bounded parsers; firmware/command allowlists                              |

Trust boundaries:

1. **Renderer ↔ preload ↔ main.** The renderer can display peer-controlled content, so it is
   treated as less trusted than the main process. The preload exposes only a namespaced
   `contextBridge` API; the renderer never receives `ipcRenderer`.
2. **Main ↔ Reticulum sidecar.** The sidecar is a local process reached over loopback HTTP/WS
   through main. IPC handlers validate the sender, apply rate limits, and gate local paths
   through picker allowlists. Details: [Reticulum sidecar IPC](reticulum-sidecar-ipc.md).
3. **Application ↔ external inputs.** Serial/BLE devices, TCP/UDP/HTTP/MQTT endpoints, imported
   files/archives, update metadata, link previews, and remote Nomad/Micron content cross into
   the app as untrusted data.
4. **Repository ↔ release pipeline.** Pull requests and untrusted refs do not receive release
   signing secrets. Release jobs run only from protected version tags and protected
   environments; build-only workflows and fork PRs remain unsigned.
5. **Release pipeline ↔ user download.** GitHub release assets are delivered over HTTPS, with
   macOS Developer ID signing/notarization, Flatpak Sigstore provenance, a signed update
   manifest, and documented verification steps.

## Secure design principles applied

- **Least privilege at process boundaries.** The renderer runs with `contextIsolation: true`,
  `nodeIntegration: false`, `sandbox: true`, and `webviewTag: false`. Navigation and new-window
  requests are denied or routed to the system browser. The preload exposes a narrow, namespaced
  API rather than raw Electron primitives. See `src/main/index.ts` and
  [SECURITY.md](../SECURITY.md).
- **Defense in depth against hostile content.** A restrictive renderer Content Security Policy
  limits scripts, frames, objects, base URLs, and form posts. Main-process IPC handlers validate
  callers and inputs; many handlers enforce size, rate, or path allowlists. See
  `src/renderer/index.html`, `src/main/validate-ipc-sender.ts`, and `src/main/ipc/`.
- **Allowlists over blocklists for local paths and hosts.** Local file operations are tied to
  native picker allowlists or bounded job directories rather than accepting arbitrary renderer
  paths. Remote hosts are resolved in main from allowlisted or user-confirmed sources. See
  [Reticulum sidecar IPC](reticulum-sidecar-ipc.md),
  [Offline maps](development/offline-maps.md), and [Local API](development/local-api.md).
- **Fail closed where integrity matters.** Update manifests are rejected on bad signature,
  expiry, rollback, version mismatch, or size/hash mismatch. Release signing fails when required
  protected secrets are absent. Unsigned local/fork builds remain explicitly unsigned. See
  [Update manifests and updater](development/updater.md) and
  [Release process](release-process.md).
- **Bounded processing.** Untrusted inputs are handled with explicit bounds, byte/collection
  caps, timeouts, and quarantine where practical. Examples include the local HTTP API body and
  stream caps, offline map cache limits, parser tests, and attachment quarantining.
- **Keep secrets out of logs and CI output.** Main-process log calls sanitize user-controlled
  strings; logs and support-export allowlists avoid dumping secrets; release secrets live in
  protected GitHub environments. See `scripts/check-log-injection.mjs`,
  `scripts/check-silent-catches.mjs`, and [SECURITY.md](../SECURITY.md).
- **Secure defaults, explicit opt-outs.** TLS verification uses the OS trust store by default.
  Insecure or custom-trust modes are explicit user choices and are documented as exceptions in
  [SECURITY.md](../SECURITY.md).

## Common implementation weaknesses and countermeasures

| Weakness class                                        | Where it could appear                                           | Countermeasures and evidence                                                                                                                                                                                                             |
| ----------------------------------------------------- | --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Untrusted binary/protocol parsing                     | RF packets, MQTT payloads, BLE/serial frames, sidecar payloads  | Typed parsers with bounds and validation; unit and contract tests; property-based fuzzing for MeshCore RF parsing (`src/shared/meshcoreRfPacketParse.fuzz.test.ts`); Rust sidecar tests and Clippy                                       |
| Cross-site scripting and markup injection             | Chat text, link previews, remote Micron/Nomad pages             | React escaping; no raw HTML rendering for untrusted content; CSP that denies objects, base tags, and form posts; main-process URL validation; XSS/source policy checks                                                                   |
| Path traversal and unsafe archive/attachment handling | Imports, firmware images, attachments, RNCP paths, map packages | Picker allowlists, path jail checks, bounded readers, quarantine, temp directories created with `mkdtemp`, and CodeQL/path checks                                                                                                        |
| Log injection and sensitive logging                   | User-controlled names/messages, errors, diagnostic exports      | `sanitizeLogMessage`, catch helpers, debug/warn/error conventions, log injection and silent-catch scanners, allowlisted support exports                                                                                                  |
| SQL injection                                         | Local SQLite queries and migrations                             | Parameterized statements and centralized database helpers; migration and contract tests                                                                                                                                                  |
| Electron renderer compromise → host access            | Renderer displaying peer content                                | Sandbox, context isolation, no node integration, narrow preload, sender validation, external navigation restrictions                                                                                                                     |
| Credential disclosure at rest or in logs              | Saved MQTT/room/repeater credentials and keys                   | OS-backed `safeStorage` where available; dedicated `SecureSecretStore`; documented compatibility copies and plaintext exceptions; redaction in logs/exports                                                                              |
| TLS man-in-the-middle                                 | MQTT, TAK, HTTP, updater, local API                             | OS trust store by default; certificate verification not disabled silently; documented explicit opt-outs; signed update manifest and OS code signing                                                                                      |
| Update/install tampering                              | In-app update download and install                              | Ed25519-signed manifest, pinned public keys, expiry/revision/monotonic checks, exact byte size and SHA-256 verification, smoke-digest binding, protected signing environment                                                             |
| CI/CD supply-chain compromise                         | Workflows, actions, dependencies, release artifacts             | Top-level read-only/empty token permissions with job-scoped writes; SHA-pinned actions; dependency lockfiles and update tooling; CodeQL, Semgrep, ESLint, Clippy; protected environments/tags; OSSF Scorecard; signed release provenance |
| Resource exhaustion / DoS                             | Local API, packet floods, caches, logs, attachments             | Rate limits, bounded queues/caches, body and frame caps, timeouts, log rotation, size limits on persisted data                                                                                                                           |
| Account/credential guessing                           | Local HTTP API Basic auth                                       | Off-by-default auth; rate-limited auth failures and overall requests; loopback-oriented design; see [Local API](development/local-api.md)                                                                                                |

## Release and supply-chain security

- **Source control:** changes land through pull requests against `main`; required status checks
  run on PRs, merge queue, and `main`. Branch/tag rules are defined in
  `.github/rulesets/`.
- **Static and dynamic analysis:** ESLint, strict TypeScript, CodeQL, Semgrep (local
  pre-commit/release), ast-grep, Clippy, dependency/license audits, Vitest coverage gates,
  Electron E2E, Buttonmash UI chaos runs, and property-based fuzzing.
- **Workflow boundaries:** only protected release workflows receive release signing secrets;
  ordinary build workflows and PR jobs do not. Workflows use minimal token permissions and
  pinned actions. Release assets are built with `--publish never` and attached to a reviewed
  draft.
- **Signed releases:** macOS artifacts are signed/notarized; Flatpak bundles carry Sigstore
  provenance; update manifests are Ed25519-signed and bound to smoke-tested installer digests.
  Windows Authenticode signing remains a documented follow-up; see
  [Release process](release-process.md#windows-signing-readiness).
- **Dependency hygiene:** `pnpm-lock.yaml` and Cargo lockfiles pin resolved dependencies;
  Dependabot/dependency-graph submission and `pnpm audit` track advisories. Compatibility
  patches are documented under `patches/` and `reticulum-sidecar/patches/`.

## Accepted risks and exceptions

These are deliberate, documented trade-offs rather than unexamined gaps:

- **SQLite is not encrypted at rest.** The threat model and rejected approaches are documented
  in [Database encryption decision](database-encryption-decision.md).
- **Some compatibility copies or legacy inline credentials may exist.** They are documented in
  [SECURITY.md](../SECURITY.md) and [Database encryption decision](database-encryption-decision.md);
  new secrets should use OS-backed storage where supported.
- **Users can explicitly disable TLS verification or trust imported CAs for some transports.**
  These are opt-in settings; defaults verify certificates. See [SECURITY.md](../SECURITY.md).
- **Windows release binaries are not Authenticode-signed yet.** Packaging is tested, but SmartScreen
  publisher identity is not established by those tests. See
  [Windows signing readiness](release-process.md#windows-signing-readiness).
- **The local HTTP API can be enabled without authentication by the user.** It binds to
  loopback, applies Origin/`Sec-Fetch-Site` checks and rate limits, and is documented in
  [Local API](development/local-api.md).
- **Volunteer support is best-effort.** The project aims to meet the response and remediation
  targets in [SECURITY.md](../SECURITY.md), but cannot guarantee a fix within a set time.
- **No external third-party security certification is claimed.** The assurance case describes the
  project's own controls, tests, audits, and known limitations.

## Review, testing, and evidence

The project's security posture is maintained continuously rather than as a one-time audit:

- **Recent internal review activity (December 2026):** maintainer-run code audits and
  remediation covered protocol runtimes, IPC/security boundaries, locale/docs, updater/release,
  and dependency advisories. Representative PRs: #1799 (OSSF Scorecard, fuzzing, documentation),
  #1800 (dependency advisories and CodeQL fixes), #1801 and #1803 (verified audit findings).
  These were internal maintainer/agent-assisted reviews, not a third-party penetration test.
- **Automated evidence:** CI workflows under `.github/workflows/` run on PRs, merge queue, and
  `main`; CodeQL and Scorecard run on schedules; policy scanners run in pre-commit and release
  preflight. The source policy and contract tests live under `src/architecture/`, `src/main/`,
  and `scripts/`.
- **Manual verification:** release verification steps and signing-key locations are documented
  in the release and verification docs, including `docs/release-process.md` and
  `docs/verifying-releases.md`.
- **Review cadence:** revisit this page when trust boundaries, signing, transport security, or
  credential handling change, and at least annually for the security review record.

## Reporting and updating this page

Report suspected vulnerabilities privately as described in [SECURITY.md](../SECURITY.md), never
in a public issue. When a security-relevant architecture or control changes, update this page
and the linked subsystem docs in the same change.
