# mesh-client quantlinks sidecar

The sidecar connects mesh-client to a [quantlinks](https://github.com/quantlinks/quantlinks) node.
It holds the application key, the device key that decrypts personal files, and the
owner-signed grant. Keys and grants stay in this process and its user-only state directory.

## Build

Rust 1.100 or newer is required.

```sh
node scripts/quantlinks-sidecar.mjs build
node scripts/quantlinks-sidecar.mjs test
```

`scripts/quantlinks-sidecar.mjs` fetches one pinned quantlinks commit into `.quantlinks/`,
because the access crates are not on crates.io yet and Cargo cannot fetch git dependencies
from a SHA-256 repository. To work against your own checkout, link it to `.quantlinks` and
set `MESH_CLIENT_QUANTLINKS_LOCAL=1`. CI and release builds refuse that override.

Development builds of mesh-client find `quantlinks-sidecar/target/{debug,release}/`, or the
binary named by `MESH_CLIENT_QUANTLINKS_SIDECAR`. Packaged builds accept only
`quantlinks-sidecar/mesh-client-quantlinks` inside their resources. CI builds and tests the
sidecar, and release packages bundle it as a separate process. The sidecar and the quantlinks
crates it links are licensed under AGPL-3.0-only. The Electron app stays GPL-3.0-or-later.

## Protocol

Electron main starts `mesh-client-quantlinks --state-dir <userData>/quantlinks` and exchanges
one JSON object per line, up to 1 MiB per request.

```text
{"id": 1, "method": "status", "params": {}}
{"id": 1, "ok": true, "result": {...}}
{"id": 2, "ok": false, "code": "revoked", "error": "..."}
{"event": "transfer", "data": {...}}
```

Status and transfer controls answer at once. Control and media commands each have their own
queue, so playback continues while another command waits. Electron main supplies every file
path; the renderer only names the action. Shapes are in `src/shared/quantlinks-types.ts`.

- Session: `status`, `connect`
- Pairing: `preset`, `pairLocal`, `pairRemote`, `pairPoll`, `pairCancel`, `requestPreset`,
  `adoptGrant`
- Node: `listResources`, `applyChange`, `operations`, `cancelOperation`, `endpoints`,
  `probePath`
- Identity: `enrollRequest`, `enrollCheck`, `enrollImport`, `forgetIdentity`, `resolve`
- Files: `listObjects`, `inspect`, `send`, `download`, `delivery`, `transfers`,
  `pauseTransfer`, `resumeTransfer`, `discardTransfer`
- Media: `mediaOpen`, `mediaRead`, `mediaClose`

Events are `transfer` and `revoked`.

Presets (`observe`, `receive`, `messaging`, `manage`) expand to the `CAP:KIND[:RESOURCE]`
rules that `quantlinks-access approve --grant` accepts. The node's owner approves them there
or in the quantlinks desktop app. See "Connect third-party applications" in the quantlinks
operator guide.

Interrupted transfers resume from verified data. Personal objects are decrypted on this
device. Once the sidecar learns that its grant was revoked, it refuses access, including
after a restart.

## Acceptance test

`e2e/quantlinks-acceptance.spec.ts` drives two real `netd` processes and mesh-client. It is
skipped unless `QUANTLINKS_BIN` names a directory with `netd` and `quantlinks-access`.

```sh
pnpm run build
QUANTLINKS_BIN=/path/to/quantlinks/bin pnpm run test:e2e e2e/quantlinks-acceptance.spec.ts
```

Set `MESH_PACKAGED_EXECUTABLE` to test a packaged app. `QUANTLINKS_ACCEPTANCE=released`
requires both a packaged app and binaries from outside a Cargo `target` directory.
