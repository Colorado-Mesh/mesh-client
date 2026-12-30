# Renderer performance

Incoming chat traffic can re-render the App shell and parked panels. Use this recipe when measuring or validating `perf:` work (reply-preview index, chat pipeline extraction, NodeList DM-peer IPC, panel memoization).

## React DevTools Profiler

1. Open the app with React DevTools → **Profiler**.
2. Start recording, then trigger a ~50-message burst (busy MQTT channel or a test inject).
3. Stop and inspect commits for `AppContent`, `MapPanel`, `NodeListPanel`, and `ChatPanel`.
4. Use “Why did this render?” on each. After the pipeline is owned by chat surfaces (not App), message inserts should **not** commit `AppContent` / parked maps / nodes.

### Parked panels (manual)

1. Two protocols: chat on A, switch to B, traffic on A — parked `ChatPanel` for A should not commit.
2. Map on A, switch away, node churn on A — parked map should skip marker prep until return.
3. Below 768px (`shellCompact`) with `memoryProfile === 'constrained'`: visited Map/Games may **unmount** when parked; Chat and Peers keep-alive stay mounted.

## Opt-in span tracing

```js
localStorage.setItem('mesh-client:perf', '1');
location.reload();
```

After a burst, in the renderer DevTools console:

```js
__meshPerf();
```

Spans of interest:

- `store->chat:meshtastic` / `store->chat:meshcore` / `store->chat:reticulum` — store→`ChatMessage[]` pipeline (repair + remap where applicable)
- `repairMeshtasticReplyPreviews` — Meshtastic reply-parent repair only
- `protocol-switch` — opt-in span around the protocol transition commit body

Disable with `localStorage.removeItem('mesh-client:perf')` and reload.

## Always-on Support timings (`rendererTimings`)

`startLongTaskProbe()` runs from `main.tsx` (no perf flag). Samples export in Support / debug snapshots as `rendererTimings`:

| Name                                                                                | Meaning                                                         |
| ----------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| `longTask`                                                                          | Browser Long Task ≥ 200 ms                                      |
| `protocolSwitch:urgent`                                                             | Click → sync rail / handler return                              |
| `protocolSwitch:commit`                                                             | Click → transition body ran                                     |
| `protocolSwitch:paint`                                                              | Click → double-rAF after paint                                  |
| `hydrate:*`                                                                         | Per-protocol SQLite → store hydrate                             |
| `reticulumRefresh:peers`                                                            | Full peer/contact sidecar refresh                               |
| `reticulumApplyContacts`                                                            | Contact/history → node-store merge                              |
| `reticulumPoll:interfaces`                                                          | Local interface health poll tick                                |
| `reticulumRefresh:diagnostics`                                                      | Diagnostics sync from sidecar                                   |
| `hydrate:meshtastic` / `hydrate:meshcore` / `hydrate:reticulum` / `hydrate:meshcom` | SQLite → identity-scoped stores (`hydrateIdentityStoresFromDb`) |

Export-time **`scaleSummary`** (Support / developer bundles only): `nodesInMemory`, `peersInMemory`, `messagesInMemory`, `mapMarkersRendered` (`0` when unknown), `memoryProfile`, optional `virtualizingNodeList` when the Nodes tab is active.

Long tasks over 1 s also emit a rate-limited `console.debug` so they appear in normal logs.

## Vitest micro-benchmarks (not CI)

Opt-in only (`MESH_PERF=1`). Never required for PR merge or pre-commit.

```bash
# Reply-preview repair curve (1k–10k synthetic rows)
MESH_PERF=1 pnpm exec vitest run --project renderer-logic \
  src/renderer/lib/replyPreview.bench.test.ts --coverage.enabled=false

# Node-list prepare/sort curve (1k–100k) + reply-preview
pnpm run bench:scale
```

Live in-memory chat is hard-capped at `MAX_IN_MEMORY_CHAT_MESSAGES` (2000); larger reply-preview sizes are for scaling curves only. Entity benches may go to `MAX_MESH_ENTITY_CAP` (100k).

Optional SQLite seed helper for local hydrate experiments: `node scripts/perf/seed-scale-fixture.mjs` (writes under a `mkdtemp` dir; not committed).

## Baselines (2026-05-05, local Phase 0)

| Signal                  | Value                                                                                                  |
| ----------------------- | ------------------------------------------------------------------------------------------------------ |
| Main `index.js`         | 815752 bytes (796.6 KiB); under 819 KiB budget (`check:main-bundle` green)                             |
| `replyPreview.bench`    | n=1000 avgMs≈0.16; n=2000≈0.19; n=5000≈0.71; n=10000≈0.69                                              |
| Support                 | Reuse existing `rendererTimings` / `rendererMemory` / durable samples on export (no plan-only metrics) |
| Profiler / `__meshPerf` | Record manually after a parked-chat burst when validating `perf:` PRs                                  |

## Support scale triage

Debug snapshots may include export-time `scaleSummary` (in-memory/DB counts, memory profile) and named `rendererTimings` such as `hydrate:*` / `maintenance:run` / `nodeList:prepare` — counts and durations only, no message bodies. Prefer these over opt-in `__meshPerf` dumps when filing Support bundles.

`scaleSummary` fields (export-time): `nodesInMemory`, optional `nodesInDb` (cheap `db:countNodes`), `peersInMemory`, `messagesInMemory`, `mapMarkersRendered`, `memoryProfile`, optional `virtualizingNodeList`.

### Manual checklist after scale PRs

- Opt-in perf burst (`mesh-client:perf=1`) on parked chat + busy MQTT/node hears.
- Support → export / Copy Debug Snapshot: confirm `scaleSummary` + `rendererTimings` names.
- Flatpak software-GPU scroll smoke if NodeList/Map virtualization or density caps changed.
- Never raise `MAIN_BUNDLE_SIZE_BUDGET_BYTES` without an explicit ask.

### Memory profile (mobile prep)

`resolveMemoryProfile()` (`src/renderer/lib/memoryProfile.ts`) uses working-set / COI samples plus an optional Support override (`memoryProfileOverride`). Soft `memoryRelief()` clears Nomad/weather **caches only** — never SQLite/WAL; App calls it on transition to `constrained`.

**Window width:** Electron `minWidth: 900` (`src/main/index.ts`). Renderer `shellCompact` is `max-width: 767px` (`SHELL_COMPACT_QUERY`). Future mobile may be narrower than 900px; compact + constrained release of Map/Games keep-alive are the narrow-host mitigations until dedicated mobile chrome exists.

**Thread caps when constrained:** `bundledWllamaThreadCount()` → 1; Bergamot offline translate passes `memoryConstrained` (worker `cpu-threads: 1`).

Map density: `MAP_NODE_MARKER_DENSITY_CAP` (2500) keeps self + favorites; UI shows “shown of total” when capped. Local curve: `pnpm run bench:scale` (`mapNodeMarkerDensityCap.bench.test.ts`).

### Staged node hydrate (large meshes)

Cold identity hydrate loads the newest `IDENTITY_HYDRATION_INITIAL_NODE_LIMIT` (2000) nodes by `last_heard`, always merging favourited + MeshCore-sourced rows. Opening node detail for a miss calls `ensureNodeRecordFromDb`. The Nodes list search/filters only see the in-memory working set; when SQLite has more **listable** rows than that set (`db:countNodeListRows` — Meshtastic excludes MeshCore contact-type `hw_model` labels; MeshCore counts `meshcore_contacts`), NodeList shows a banner with **Load older** (`nodeHydrationLimit` up to `IDENTITY_HYDRATION_NODE_LIMIT_MAX`).

### Source contract tests

- `App.chat-pipeline.contract.test.ts` — ChatSurface freeze; App `useProtocolChatMessages` + `useMessageCount`
- `ChatPanel.reticulum-store-gate.contract.test.ts` — parked / non-Reticulum Chat does not subscribe to Reticulum announce stores
- `App.memory-profile.contract.test.ts` — constrained compact release vs chat/peers keep-alive
- `App.peers-keepalive.test.ts` — Reticulum peers / map visit flags

## Related code

- `src/renderer/lib/perfTrace.ts` — opt-in spans
- `src/renderer/lib/rendererTimings.ts` — Support timing ring
- `src/renderer/lib/longTaskProbe.ts` — always-on Long Task → `rendererTimings`
- `src/renderer/lib/protocolSwitchTiming.ts` — protocol-switch urgent/commit/paint breadcrumbs
- `src/renderer/lib/mainThreadLagProbe.ts` — opt-in 100 ms event-loop lag probe
- `src/renderer/lib/replyPreview.ts` — Meshtastic reply parent index / repair
- `src/renderer/hooks/useProtocolChatMessages.ts` — per-protocol store→UI pipeline
- `src/renderer/components/ChatSurface.tsx` — freezes `messages` while parked so memo can skip ChatPanel
- `src/renderer/components/ChatPanel.tsx` — Reticulum `byDestination` / `peersRevision` / appearance subscriptions run only while Reticulum Chat is active
- `src/renderer/lib/reticulum/remapPersistedReticulumDmMutes.ts` — telephony DM mutes fold onto the canonical LXMF key on announce even while Reticulum Chat is parked
- `src/renderer/components/MapPanel.tsx` — freezes node/marker prep while `active` is false
- `src/renderer/hooks/useHasSendingMessage.ts` / `useMessageCount.ts` — scalar store selectors
- `src/renderer/lib/dbHydrationRevision.ts` — NodeList DM-peer IPC refresh token
- `src/renderer/lib/chatInMemoryBuffer.ts` — in-memory cap (2000)
- `src/renderer/stores/messageStore.ts` — `orderedMessageIds` avoids sort-on-every-read
- `src/renderer/lib/nodeRetentionPolicy.ts` — protected / recent / evictable working-set trim
- `src/renderer/lib/memoryProfile.ts` — constrained profile + cache-only relief
- `src/main/dbMaintenance.ts` — idle `db:runMaintenance`
- `src/main/mqttBrokerRawInterest.ts` / `mqttNodeUpdateCoalesce.ts` — brokerRaw gate + last_heard coalesce
