# pnpm patchedDependencies

Local overlays applied via `pnpm-workspace.yaml` → `patchedDependencies`. When bumping a patched package version, regenerate the patch hash under `patches/` and keep `WATCH_ENTRIES` in `scripts/update.sh` in sync.

| Patch | Upstream | Upstream PR / status |
| ----- | -------- | -------------------- |
| `@liamcottle__meshcore.js@1.15.1.patch` | [meshcore-dev/meshcore.js](https://github.com/meshcore-dev/meshcore.js) | Open: [#30](https://github.com/meshcore-dev/meshcore.js/pull/30), [#31](https://github.com/meshcore-dev/meshcore.js/pull/31), [#33](https://github.com/meshcore-dev/meshcore.js/pull/33); [#29](https://github.com/meshcore-dev/meshcore.js/pull/29) closed (unnecessary); [#32](https://github.com/meshcore-dev/meshcore.js/pull/32) closed (not carried — firmware does not push LoginFail). Rebased onto `1.15.1` (upstream ControlData `0x8E`, Cayenne LPP analog/frequency, repeater stats extras). |
| `@jsr__meshtastic__core@2.6.6.patch` | [meshtastic/web](https://github.com/meshtastic/web) (`packages/sdk`) | [#1312](https://github.com/meshtastic/web/pull/1312) |
| `@jsr__meshtastic__transport-web-serial@0.2.5.patch` | [meshtastic/web](https://github.com/meshtastic/web) (`packages/transport-web-serial`) | Fixed on upstream `main` (per-instance `toDeviceStream` + abort); keep patch until npm/`@jsr` package bump includes it |
| `usb@2.18.0.patch` | [node-usb/node-usb](https://github.com/node-usb/node-usb) | [#964](https://github.com/node-usb/node-usb/pull/964) |
| `readable-stream@4.7.0.patch` | [nodejs/readable-stream](https://github.com/nodejs/readable-stream) | **Intentionally local** — upstream uses `require('process/')` for browser bundlers; Electron/Node needs bare `process` |
| `debug@4.4.3.patch` | [debug-js/debug](https://github.com/debug-js/debug) | **Intentionally local** — inlines `ms`/`humanize` so the esbuild main-process bundle does not fail resolving the `ms` dependency |
| `motion-dom@15.1.0.patch` | [motiondivision/motion](https://github.com/motiondivision/motion) | Local fix — prevents `MotionNode`/`VisualElement`/`MotionValue` from retaining unmounted nodes and closures in rAF-only queues while `requestAnimationFrame` is paused (minimized/occluded/screen-locked Electron windows); rebased onto `15.1.0` (upstream added `isSilent` guard only to the value branch) |

## @liamcottle/meshcore.js@1.15.1

Protocol / companion-radio fixes. Upstreamed as focused PRs (npm package name remains `@liamcottle/meshcore.js`; repo lives under `meshcore-dev`). Rebased from the prior `1.15.0` patch onto `1.15.1` (keeps local CONTACT_DELETED / CONTACTS_FULL / DeviceInfo / TraceData / LoginSuccess / `setPathHashMode` / `readString` NUL handling; uses upstream ControlData handler instead of silently dropping `0x8E`).

| PR | Change | Status |
| -- | ------ | ------ |
| [#29](https://github.com/meshcore-dev/meshcore.js/pull/29) | Empty login password → zero-byte payload (read-only ACL) | **Closed unnecessary** — stock `writeString("")` already emits 0 bytes; hunk removed from this patch. Room/repeater login uses in-app `buildSendLoginFrame`. |
| [#30](https://github.com/meshcore-dev/meshcore.js/pull/30) | TraceData SNR count from `path_sz` flags | Open — still in this patch |
| [#31](https://github.com/meshcore-dev/meshcore.js/pull/31) | DeviceInfo v3+ fields + `setPathHashMode` (cmd 61) | Open — still in this patch |
| [#32](https://github.com/meshcore-dev/meshcore.js/pull/32) | `LoginFail` (0x86) push handler | **Closed** — not carried; stock room/repeater firmware does not reply on bad credentials (client timeout). Hunk removed from this patch. |
| [#33](https://github.com/meshcore-dev/meshcore.js/pull/33) | `readString` stops at embedded NUL | Open — still in this patch |

**Kept local-only (not upstreamed):** silence companion push codes `25` / `0x8E` (CONTROL_DATA), emit `0x8F` (CONTACT_DELETED) and `0x90` (CONTACTS_FULL) for mesh-client capacity/sync, downgrade unhandled-frame `console.log` → `console.debug`, extended `LoginSuccess` parsing (`serverTimestamp` / `permissions` / `firmwareVerLevel`), and SignedPlain (`txtType` 2) contact messages keeping the 4-byte author key prefix as one char per byte (only the body is UTF-8 decoded), so room post authors with key bytes `0x80` and up or `0x00` are not lost.

### Sunset

When [#30](https://github.com/meshcore-dev/meshcore.js/pull/30), [#31](https://github.com/meshcore-dev/meshcore.js/pull/31), and [#33](https://github.com/meshcore-dev/meshcore.js/pull/33) merge and a release newer than `1.15.1` includes them, drop the corresponding hunks (or the whole patch if only local-only hunks remain), bump the dependency, and remove this entry from `WATCH_ENTRIES` if no patch remains. Do not re-add the #29 empty-password or #32 LoginFail hunks.

## @jsr/meshtastic__core@2.6.6

Abort `fromDevice.pipeTo(decodePacket)` on disconnect so serial/BLE ports are not left locked (“port is already open” on reconnect). Also marks `Queue.push()` promises observed at creation and captures `queue.wait(id)` before awaiting `processQueue()` in `MeshDevice.sendRaw()`, so a 60 s ACK timeout / write-error rejection while a write is stalled cannot surface as an unhandled rejection (or degrade to “Packet does not exist”).

`Queue.clear()` rejects the sends that still wait, with the same routing error `TIMEOUT` as the 60 s timeout. Stock code empties the queue and leaves their promises pending, so a message that was queued or not yet acknowledged when the link closed stayed on “sending”. `processQueue()` does not write a send that was rejected while it waited for its turn. Every caller of `sendPacket()` must therefore expect a rejection at a disconnect; the XModem answer in `decodePacket`, which nobody awaits, ignores it.

| Field | Value |
| ----- | ----- |
| **Upstream PR** | https://github.com/meshtastic/web/pull/1312 (ported to `MeshClient` in the monorepo; JSR `@meshtastic/core` 2.6.6 still ships legacy `MeshDevice`) |
| **Queue guard, rejecting `clear()`** | Local-only — not upstreamed (JSR `2.6.6` is latest; revisit when a release carries all of these fixes) |

### Sunset

When a published `@meshtastic/core` / `@jsr/meshtastic__core` release includes equivalent inbound-pipe abort on disconnect, the queue rejection guard, and a `Queue.clear()` that rejects what waits, remove the patch and bump the dependency.

## @jsr/meshtastic__transport-web-serial@0.2.5

Per-instance `toDeviceStream` (instead of shared `Utils.toDeviceStream`) and swallow pipe errors on disconnect so Web Serial reconnects cleanly.

| Field | Value |
| ----- | ----- |
| **Upstream status** | Already fixed on [meshtastic/web](https://github.com/meshtastic/web) `main` (`packages/transport-web-serial`); not yet in the pinned `@jsr` `0.2.5` package |

### Sunset

When the published `@jsr/meshtastic__transport-web-serial` (or successor package) includes per-instance framing + abort teardown, remove the patch and bump the dependency.

## usb@2.18.0

Bump native build flags from C++14 / `c++1y` to C++17 (`cflags_cc`, macOS `OTHER_CFLAGS`, Windows `/std:c++17`) for current Clang/MSVC/Electron toolchains.

| Field | Value |
| ----- | ----- |
| **Upstream PR** | https://github.com/node-usb/node-usb/pull/964 |

### Sunset

When the PR merges and a release (or a version bump past `2.18.0` that includes C++17 flags) ships, remove the patch and bump `usb`.

## readable-stream@4.7.0

Replace `require('process/')` with `require('process')` in stream internals.

**Intentionally local.** Upstream deliberately uses the `process/` package path for browser bundler compatibility; changing that would break browser consumers. mesh-client needs the Node built-in under Electron packaging (see also `docs/troubleshooting.md` Linux asar notes).

### Sunset

Only if packaging/bundling no longer requires the bare `process` require, or upstream offers a Node-first build entry that avoids `process/`.

## debug@4.4.3

Inline a minimal `ms`/`humanize` implementation instead of `require('ms')`.

**Intentionally local.** The esbuild main-process bundle (`scripts/esbuild-main-build.mjs`) can fail to resolve the transitive `ms` package; inlining avoids that without changing upstream’s dependency graph for all consumers.

### Sunset

Only if the bundler resolves `ms` reliably without the inline, or upstream ships a build that does not require a separate `ms` package at runtime.

## motion-dom@15.1.0

Prevents unbounded memory retention when `requestAnimationFrame` is paused (e.g. Windows/macOS Electron windows hidden to tray, minimized, occluded, or screen-locked):

1. `MotionNode.set` (`else if (render)` branch) now respects `this.isSilent` so silent initial bindings during `VisualElement.render()` do not push nodes onto the module-level `batches` rAF queue. Upstream `15.1.0` added this guard to the value branch but not this branch.
2. `MotionNode.cancelFlush()` removes an unmounting node from `this.batch.nodes`, cancels the frame when empty, and clears `this.pending` closures (called from `VisualElement.unmount()`), and `MotionNode.flush()` / `unbind()` clear executed/removed closure slots.
3. `MotionValue.stopIfUnobserved()` returns early when `!this.animation`, reuses a single bound callback instead of allocating a fresh closure per unmount, and cancels it in `stop()`.

### Sunset

When upstream `motion-dom` fixes silent-bind scheduling, removes unmounted nodes from `batches` on `VisualElement.unmount()`, and avoids scheduling rAF closures in `MotionValue.stopIfUnobserved()` when no animation is active, remove this patch and bump `motion`.
