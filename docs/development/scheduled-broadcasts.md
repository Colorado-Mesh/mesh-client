# Scheduled Broadcasts

Recurring one-packet mesh broadcasts (channels, MeshCore rooms, RRC rooms, MeshCom GRC groups)
driven by a renderer-mounted scheduler. The app must be running with the target radio connected.

## Product rules

- **Skip-missed:** occurrences that elapsed while closed/asleep are recorded as `missed`, not sent late.
- **At-most-once:** SQLite `claimDue` advances `next_due_at` before transmit. A save during an
  in-flight send keeps that occurrence's text and targets; completion records the attempt but does
  not replace the newer save's `nextDueAt`.
- **Room poster:** a MeshCore room target is not claimed until App has registered `sendRoomPost`,
  so startup cannot mark that occurrence failed while the adapter is still missing.
- **No chunking:** save and send reject text that exceeds any enabled target’s single-packet limit.
- **No DMs.** Device factory reset does not wipe rows; App → Danger Zone → Clear All Local Data does
  (and turns the master switch off).
- **Import merge** does not copy `scheduled_broadcasts` (allow-list is only `nodes`/`messages`).
  Export snapshots include the table.

## Code map

| Area            | Path                                                                                    |
| --------------- | --------------------------------------------------------------------------------------- |
| Schema          | `src/main/db-schema-sync.ts` (`scheduled_broadcasts`; no `CURRENT_SCHEMA_VERSION` bump) |
| IPC             | `src/main/ipc/scheduled-broadcast-handlers.ts`                                          |
| Types           | `src/shared/scheduledBroadcastTypes.ts`                                                 |
| Store + hydrate | `src/renderer/stores/scheduledBroadcastsStore.ts` (awaited from `main.tsx`)             |
| Recurrence      | `src/renderer/lib/scheduledBroadcasts/recurrence.ts`                                    |
| Scheduler       | `src/renderer/lib/scheduledBroadcasts/scheduler.ts` + `useScheduledBroadcastScheduler`  |
| Deliver         | `src/renderer/lib/scheduledBroadcasts/deliver.ts` + `resolveChannelTarget.ts`           |
| Boot            | `src/renderer/lib/scheduledBroadcasts/bootScheduler.ts` (from `main.tsx`, not App)      |
| UI              | `src/renderer/components/scheduledBroadcasts/`                                          |
| Tab             | `ScheduledBroadcasts` last under Chat section                                           |

Channel targets store `channelKey` (identity digest) plus a cached `channelIndex`. Deliver
resolves the live slot via `liveChannelKeyStore`; missing keys after a radio remap yield
`channel-missing` for that target only.

MeshCore room targets in the picker are limited to rooms that can post (logged in) or have a
saved guest password — including intentional blank guest (`isScheduledBroadcastMeshcoreRoomEligible`).
Admin-only credentials are not listed. Deliver uses `meshcoreRoomTryEnsureCanPost` (session guest
login, then saved guest credential; skips a same-password credential retry after explicit auth
rejection) before `sendRoomPost`. The open picker re-filters when session or credential storage
changes (including Forget).

## Protocol parity

The picker lists every protocol that has targets and shows a persisted protocol filter
(`All / Meshtastic / MeshCore / Reticulum / MeshCom`) once more than one is present; saved/orphan
targets stay visible regardless of the filter.

Reticulum has no LXMF “channel”; RRC rooms are the broadcast surface. MeshCom has no BBS rooms:
`meshcom-channel` targets are the ALL group (`grcId: 0` → `*`) and GRC group ids (1–99999), listed
from `useMeshcomBroadcastChannels` (device listen filter published by App into
`meshcomListenGroups.ts` + local/hidden history, same source as the Chat pill strip). GRC ids are
wire-stable, so no channel-key remap. MeshCom text is validated against the **EXTUDP 150-byte
`msg` cap** so a saved slot fits whichever transport later delivers it. Gate pickers with
`ProtocolCapabilities` / identity `protocol.type`, never `protocol === 'meshcore'`.

## Timer accuracy

Chromium may throttle background timers. The scheduler uses a 60 s safety interval and re-arms on
power resume / settings / slot edits. Sub-minute accuracy is not guaranteed.
