import {
  CHAT_COMPACT_CONTINUATION_TIME_GAP_MS,
  CHAT_RECEIPT_SEED_MAX_LEAD_MS,
  MS_PER_DAY,
  MS_PER_HOUR,
  MS_PER_MINUTE,
  MS_PER_SECOND,
  RENDERER_MEMORY_AUTO_SAMPLE_INTERVAL_MS,
  RENDERER_MEMORY_CHART_GAP_MS,
} from '../../shared/timeConstants';

export {
  CHAT_COMPACT_CONTINUATION_TIME_GAP_MS,
  CHAT_RECEIPT_SEED_MAX_LEAD_MS,
  MS_PER_DAY,
  MS_PER_HOUR,
  MS_PER_MINUTE,
  MS_PER_SECOND,
  RENDERER_MEMORY_AUTO_SAMPLE_INTERVAL_MS,
  RENDERER_MEMORY_CHART_GAP_MS,
};

/** Bounded wait for a COI analysis-worker reply before rejecting the pending request. */
export const ANALYSIS_WORKER_REQUEST_TIMEOUT_MS = 60 * MS_PER_SECOND;

/** Longer toast lifetime when an actionable Reticulum propagation setup button is attached. */
export const RETICULUM_NO_PROPAGATION_TOAST_DURATION_MS = 8 * MS_PER_SECOND;

/**
 * Debounce before auto-reading MeshCore `owner.info` when the node detail modal opens,
 * so clicking through the contact list does not burst RF CLI traffic.
 */
export const MESHCORE_OWNER_INFO_FETCH_DEBOUNCE_MS = 800;

/**
 * Wait after USB serial open before the first `--info` (ESP32 often reboots once when
 * CP210x asserts DTR on open; console is silent until boot finishes).
 */
export const MESHCOM_SERIAL_POST_OPEN_SETTLE_MS = 2500;

/** Collect Serial `--info` console lines after MeshCom connect before parsing settings. */
export const MESHCOM_SERIAL_INFO_COLLECT_MS = 2500;

/**
 * Total wall budget for serial/NET Console `--info` polls after settle (WiFi bringup can
 * keep the console busy past a single 2.5s collect — match BLE CONFFIN wait).
 */
export const MESHCOM_SERIAL_INFO_BUDGET_MS = 15 * MS_PER_SECOND;

/** Collect Serial `--wx` weather lines (and BLE TYP W settle) for Telemetry. */
export const MESHCOM_SERIAL_WX_COLLECT_MS = 1500;

/**
 * Bound for one MeshCom console command write (`--info`, `--wx`, or `--mheard`).
 * `connection.write` is not instantaneous; a write slower than this is link death.
 */
export const MESHCOM_SERIAL_COMMAND_WRITE_MS = MS_PER_SECOND;

/**
 * Post-wake serial delivery probe budget for MeshCom.
 * Exact sum of the serial refresh path: USB settle, every `--info` collect that fits in
 * {@link MESHCOM_SERIAL_INFO_BUDGET_MS} (each with one command write), then `--wx` and
 * `--mheard` (each a write plus {@link MESHCOM_SERIAL_WX_COLLECT_MS}).
 * A shorter budget marks a healthy slow board as link death while refresh is still running.
 */
export const MESHCOM_SERIAL_POST_WAKE_PROBE_TIMEOUT_MS =
  MESHCOM_SERIAL_POST_OPEN_SETTLE_MS +
  Math.floor(MESHCOM_SERIAL_INFO_BUDGET_MS / MESHCOM_SERIAL_INFO_COLLECT_MS) *
    (MESHCOM_SERIAL_INFO_COLLECT_MS + MESHCOM_SERIAL_COMMAND_WRITE_MS) +
  2 * (MESHCOM_SERIAL_WX_COLLECT_MS + MESHCOM_SERIAL_COMMAND_WRITE_MS);

/**
 * Wait for BLE companion `CONFFIN` (or fall back to `--info`) after MeshCom connect.
 * Firmware holds the config burst ~3s after `{HELLO}`, then drains TYP JSON at ~300ms
 * each (plus MH list) before `CONFFIN` — 5s was often too short.
 */
export const MESHCOM_BLE_SETTINGS_WAIT_MS = 15 * MS_PER_SECOND;

/**
 * TracePath / ping TraceData wait after SENT (radio estimate for 1–2 hops is a few seconds).
 * Kept here with the end-to-end ping cap so UI copy and settle budgets cannot drift.
 */
export const MESHCORE_TRACE_TIMEOUT_MS = 30 * MS_PER_SECOND;
/**
 * Wait past the radio's own estimate for a ping's direct try at a node the radio has no route
 * to, before the ping falls back to its planned route (same budget as a zero-hop first try).
 */
export const MESHCORE_TRACE_PING_DIRECT_FIRST_EXTRA_MS = 8 * MS_PER_SECOND;
/**
 * Outer `withTimeout` ceiling for each MeshCore Ping TRACE attempt in `traceRoute`
 * (direct-first prefix, full-key retry, or planned-route TraceData wait). Stages are not
 * combined into one wall-clock budget — each attempt arms its own wait — so a late planned
 * route is not starved by earlier direct tries. Derived as
 * `2 × direct-first extra + TraceData wait + 10s slack` for toast copy; must stay in sync with
 * {@link MESHCORE_TRACE_TIMEOUT_MS} / {@link MESHCORE_TRACE_PING_DIRECT_FIRST_EXTRA_MS}.
 * `runMeshcoreRepeaterRpcOnce` does not impose a separate deadline.
 */
export const MESHCORE_TRACE_PING_TOTAL_TIMEOUT_MS =
  2 * MESHCORE_TRACE_PING_DIRECT_FIRST_EXTRA_MS + MESHCORE_TRACE_TIMEOUT_MS + 10 * MS_PER_SECOND;
/**
 * Soft same-node ping settle before Status/Telemetry/Neighbors/CLI.
 * If the ping is still active after this budget, admin proceeds (does not throw).
 */
export const MESHCORE_REPEATER_PING_SETTLE_SOFT_MS = 10_000;
/**
 * Legacy hard ceiling for same-node ping settle (2× ping cap). Prefer
 * {@link MESHCORE_REPEATER_PING_SETTLE_SOFT_MS}; kept for UI budget copy / i18n.
 */
export const MESHCORE_REPEATER_PING_SETTLE_MAX_MS = 2 * MESHCORE_TRACE_PING_TOTAL_TIMEOUT_MS;
/** Delay after a CLI `reboot` before re-querying Status, so the repeater has finished booting. */
export const MESHCORE_REPEATER_POST_REBOOT_STATUS_DELAY_MS = 30 * MS_PER_SECOND;

/**
 * Max wait for `RESP_CODE_SENT` after `CMD_SEND_TRACE_PATH`. If the companion never acks, the
 * multiplex must reject so `runSerialized` does not stall and pending tags are cleared.
 */
export const MESHCORE_TRACE_SENT_WAIT_TIMEOUT_MS = 45_000;

/** SENT wait for Status / Telemetry / Neighbors / login / CLI (trace keeps the longer default). */
export const MESHCORE_REPEATER_ADMIN_SENT_WAIT_MS = 10_000;

/** TraceData idle wait inside admin `beforeSend` (shorter than the full ping end-to-end cap). */
export const MESHCORE_REPEATER_ADMIN_RF_IDLE_MS = 15_000;

/** Grace added to companion `estTimeout` when arming admin reply waits. */
export const MESHCORE_REPEATER_REPLY_GRACE_MS = 5_000;

/** Floor for receipt-derived admin reply waits. */
export const MESHCORE_REPEATER_REPLY_FLOOR_MS = 15_000;

/** Hard cap for receipt-derived admin reply waits (also exported as flat status/telemetry/neighbors timeout). */
export const MESHCORE_REPEATER_REPLY_CAP_MS = 60_000;

/** Per-node cooldown after a flood route escalation so spam clicks do not flood repeatedly. */
export const MESHCORE_REPEATER_ROUTE_ESCALATION_COOLDOWN_MS = 30_000;

/** Extra wait after SENT for room server login over RF (multi-hop); meshcore.js adds this to estTimeout. */
export const MESHCORE_ROOM_LOGIN_EXTRA_TIMEOUT_MS = 45_000;

/** Post-SENT wait when the room server is direct on mesh (0 hops). LAN/TCP users often hit this path. */
export const MESHCORE_ROOM_LOGIN_EXTRA_TIMEOUT_DIRECT_MS = 15_000;

/**
 * Base post-SENT extra wait before hop scaling in `computeRoomLoginExtraTimeoutMs`.
 * Matches outbound DM ACK timeout base in `useMeshcoreRuntime` (`3s base + per-hop increment`).
 */
export const MESHCORE_ROOM_LOGIN_HOP_BASE_MS = 3_000;

/** Per-hop increment for post-SENT extra wait; each relay adds airtime and queueing on the path. */
export const MESHCORE_ROOM_LOGIN_HOP_INCREMENT_MS = 2_500;

/**
 * Firmware `estTimeout` is sometimes only a few seconds; multi-hop / repeater paths often exceed
 * that before event 130. Wait at least this long before marking outbound DM as failed.
 */
export const MESHCORE_DM_ACK_TIMEOUT_MIN_MS = 45_000;

/**
 * Effective wait before an outbound MeshCore DM is marked failed.
 * Firmware `estTimeout` under-estimates multi-hop paths, so floor it at a
 * hop-scaled estimate and at {@link MESHCORE_DM_ACK_TIMEOUT_MIN_MS}.
 */
export function computeMeshcoreDmAckWaitMs(
  estTimeoutMs: number | undefined,
  hopsAway: number | null | undefined,
): number {
  const firmware =
    typeof estTimeoutMs === 'number' && Number.isFinite(estTimeoutMs) && estTimeoutMs > 0
      ? Math.trunc(estTimeoutMs)
      : 0;
  const hops =
    typeof hopsAway === 'number' && Number.isFinite(hopsAway) && hopsAway > 0
      ? Math.trunc(hopsAway)
      : 0;
  const hopScaled = MESHCORE_ROOM_LOGIN_HOP_BASE_MS + hops * MESHCORE_ROOM_LOGIN_HOP_INCREMENT_MS;
  return Math.max(firmware, hopScaled, MESHCORE_DM_ACK_TIMEOUT_MIN_MS);
}

/**
 * Minimum LoginSuccess/LoginFail wait for 1+ hop paths in `computeRoomLoginResponseWaitMs`.
 * Aligns with the RF extra-timeout floor; hop floor uses a larger per-hop increment below.
 */
export const MESHCORE_ROOM_LOGIN_RESPONSE_HOP_BASE_MS = MESHCORE_ROOM_LOGIN_EXTRA_TIMEOUT_MS;

/** Per-hop increment for LoginSuccess/LoginFail floor (response may re-traverse the mesh). */
export const MESHCORE_ROOM_LOGIN_RESPONSE_HOP_INCREMENT_MS = 20_000;

/** Max wait for `RESP_SENT` after SendLogin before rejecting (companion never acked the command). */
export const MESHCORE_ROOM_LOGIN_SENT_WAIT_MS = MESHCORE_TRACE_SENT_WAIT_TIMEOUT_MS;

/** SendLogin SENT ack wait when companion is TCP or USB serial (local link, not BLE). */
export const MESHCORE_ROOM_LOGIN_SENT_WAIT_DIRECT_MS = 15_000;

/** Companion transport for room login timeout selection. */
export type MeshcoreCompanionTransport = 'ble' | 'serial' | 'tcp';

/** Hop-scaled floor for room login response wait (matches outbound DM ACK formula in useMeshcoreRuntime). */
export function computeRoomLoginExtraTimeoutMs(hopsAway?: number | null): number {
  if (hopsAway == null || !Number.isFinite(hopsAway)) {
    return MESHCORE_ROOM_LOGIN_EXTRA_TIMEOUT_MS;
  }
  const hops = Math.trunc(hopsAway);
  if (hops <= 0) {
    return MESHCORE_ROOM_LOGIN_EXTRA_TIMEOUT_DIRECT_MS;
  }
  const hopScaled = MESHCORE_ROOM_LOGIN_HOP_BASE_MS + hops * MESHCORE_ROOM_LOGIN_HOP_INCREMENT_MS;
  return Math.max(MESHCORE_ROOM_LOGIN_EXTRA_TIMEOUT_MS, hopScaled);
}

/** Hard cap for multi-hop room login response wait. Without this, the hop floor in
 * `computeRoomLoginResponseWaitMs` grows unbounded and can exceed 6 minutes. */
export const MESHCORE_ROOM_LOGIN_RESPONSE_WAIT_CAP_MS = 90_000;

/**
 * Total wait for LoginSuccess/LoginFail after SendLogin SENT.
 * Firmware `estTimeout` is often too low on multi-hop paths; apply a hop-scaled floor.
 */
export function computeRoomLoginResponseWaitMs(
  hopsAway: number | null | undefined,
  estTimeoutMs: number,
): number {
  const est = Number.isFinite(estTimeoutMs) && estTimeoutMs > 0 ? Math.trunc(estTimeoutMs) : 0;
  const extra = computeRoomLoginExtraTimeoutMs(hopsAway);
  const hops =
    hopsAway != null && Number.isFinite(hopsAway) ? Math.max(0, Math.trunc(hopsAway)) : 0;
  const hopFloor =
    hops <= 0
      ? 0
      : MESHCORE_ROOM_LOGIN_RESPONSE_HOP_BASE_MS +
        hops * MESHCORE_ROOM_LOGIN_RESPONSE_HOP_INCREMENT_MS;
  return Math.min(MESHCORE_ROOM_LOGIN_RESPONSE_WAIT_CAP_MS, Math.max(est + extra, hopFloor));
}

/** Max wall time for route resolve (flood + trace) before SendLogin. */
export const MESHCORE_ROOM_LOGIN_ROUTE_RESOLVE_MAX_MS = 90_000;

/** getContacts / setContactPath during login path sync. */
export const MESHCORE_ROOM_LOGIN_PATH_SYNC_TIMEOUT_MS = 25_000;

/**
 * 0-hop repeater admin login wait after the radio's estTimeout (no timeout retry), so an
 * unanswered login does not hold the repeater admin lane and preempt pings for minutes.
 */
export const MESHCORE_REPEATER_ZERO_HOP_LOGIN_EXTRA_TIMEOUT_MS = 30 * MS_PER_SECOND;

/** Entire loginRoom (resolve + sync + RPC) wall clock. */
export const MESHCORE_ROOM_LOGIN_TOTAL_TIMEOUT_MS = 120_000;

/** Max wait for SendLogin `RESP_SENT` before rejecting; shorter on TCP/serial companion links. */
export function computeRoomLoginSentWaitMs(
  companionTransport: MeshcoreCompanionTransport = 'ble',
): number {
  return companionTransport === 'ble'
    ? MESHCORE_ROOM_LOGIN_SENT_WAIT_MS
    : MESHCORE_ROOM_LOGIN_SENT_WAIT_DIRECT_MS;
}

/** Wall clock for room post including repeater RPC queue wait behind a stuck login. */
export function computeRoomPostTotalTimeoutMs(
  hopsAway?: number | null,
  companionTransport: MeshcoreCompanionTransport = 'ble',
): number {
  const sentWait =
    computeRoomLoginSentWaitMs(companionTransport) + computeRoomLoginExtraTimeoutMs(hopsAway);
  return sentWait + MESHCORE_ROOM_LOGIN_TOTAL_TIMEOUT_MS;
}

/** RF vs MQTT duplicate merge for channel/DM text (delayed dual ingress). */
export const MESHCORE_CROSS_TRANSPORT_DEDUP_WINDOW_MS = 5 * MS_PER_MINUTE;

/** Same broadcast channel message heard twice on RF (repeater re-hear) within this window. */
export const MESHCORE_CHANNEL_RF_DEDUP_WINDOW_MS = 5 * MS_PER_MINUTE;

/** Same DM body re-heard on RF (multi-path / repeater echo) within this window. */
export const MESHCORE_DM_RF_DEDUP_WINDOW_MS = 2 * MS_PER_MINUTE;

/**
 * Canonical Meshtastic 10-minute dedup window (cross-transport merge, MQTT-only packet TTL,
 * PacketRouter tapback optimistic match). Keep a single definition so these cannot drift.
 */
export const MESHTASTIC_DEDUP_WINDOW_MS = 10 * MS_PER_MINUTE;

/**
 * A Meshtastic node heard this recently under its old number is still live there, so a
 * second number with the same public key is a cloned key rather than a renumber.
 */
export const MESHTASTIC_RENUMBER_OLD_NODE_QUIET_MS = 5 * MS_PER_MINUTE;

/** PacketRouter tapback optimistic row match before Meshtastic RF echo re-key (temp packet_id → real id).
 * Wider than room post dedup (1 min) because client Date.now vs radio rxTime can skew several minutes. */
export const MESHTASTIC_TAPBACK_OPTIMISTIC_DEDUP_WINDOW_MS = MESHTASTIC_DEDUP_WINDOW_MS;

/** RF/MQTT packet-id dedup TTL (MQTT-only fallback map and ingest session). */
export const MESHTASTIC_PACKET_DEDUP_TTL_MS = MESHTASTIC_DEDUP_WINDOW_MS;

/** Hard cap for the MQTT-only packet dedup fallback map after TTL sweep. */
export const MESHTASTIC_PACKET_DEDUP_FALLBACK_MAX_ENTRIES = 5_000;

/** Room post dedup window: optimistic client timestamp vs firmware echo / replay overlap. */
export const MESHCORE_ROOM_POST_DEDUP_WINDOW_MS = MS_PER_MINUTE;

/**
 * Outbound tapback vs RF/MQTT echo of `@[Name] emoji`.
 * Wider than room post dedup (1 min) because client Date.now vs radio rxTime can skew several minutes.
 */
export const MESHCORE_TAPBACK_ECHO_DEDUP_WINDOW_MS = 10 * MS_PER_MINUTE;

/** Room login attempts before giving up (matches MeshMonitor loginToRoom). */
export const MESHCORE_ROOM_LOGIN_MAX_ATTEMPTS = 2;

/** Delay between failed room login attempts. */
export const MESHCORE_ROOM_LOGIN_RETRY_DELAY_MS = 2_000;

/** Coalesce connect auto-login when Room contacts appear after configure. */
export const MESHCORE_ROOM_AUTO_LOGIN_DEBOUNCE_MS = 500;

/** Background room sync scheduler tick interval. */
export const MESHCORE_ROOM_SYNC_TICK_MS = 60_000;

/** Periodic poll for local radio stats while connected (useMeshcoreRuntime). */
export const MESHCORE_STATS_POLL_MS = 30_000;

/**
 * Bound on one companion stats RPC (core / radio / packets). meshcore.js `getStats` waits for a
 * Stats frame with no deadline, so a radio that stopped answering would hang the poll forever.
 * Well under {@link MESHCORE_STATS_POLL_MS} so the next tick finds the poll released.
 */
export const MESHCORE_STATS_RPC_TIMEOUT_MS = 10 * MS_PER_SECOND;

/**
 * Configure/handshake stall: no inbound bytes for this long while `initConn` runs means the
 * link wedged (the clock restarts on every frame, so a long contacts dump keeps it alive).
 */
export const MESHCORE_CONFIGURE_STALL_MS = 60 * MS_PER_SECOND;

/** How often the configure stall watchdog and the idle-link probe sample driver activity. */
export const MESHCORE_LINK_WATCHDOG_CHECK_MS = 10 * MS_PER_SECOND;

/**
 * Give up on a message or channel change that OpenHop runs first on a reopened link, when the radio
 * never answers it. Shorter than the stall watchdog, which would drop the link without saying so.
 */
export const MESHCORE_OPENHOP_SEND_TIMEOUT_MS = 30 * MS_PER_SECOND;

/**
 * Give up on one `initConn` reply that never comes while other frames keep arriving, which the
 * stall watchdog does not see. Longer than the watchdog takes, so a link that is already silent
 * reconnects instead of finishing its setup unanswered.
 */
export const MESHCORE_SETUP_REPLY_TIMEOUT_MS =
  MESHCORE_CONFIGURE_STALL_MS + 2 * MESHCORE_LINK_WATCHDOG_CHECK_MS;

/**
 * Configured BLE/TCP link silent this long (no inbound bytes) triggers one `getSelfInfo` probe.
 * Well above {@link MESHCORE_STATS_POLL_MS}: a healthy link answers stats polls and never idles.
 */
export const MESHCORE_IDLE_LINK_PROBE_AFTER_MS = 2 * MS_PER_MINUTE;

/** Deadline for the idle-link `getSelfInfo` probe before the link is declared dead. */
export const MESHCORE_IDLE_LINK_PROBE_TIMEOUT_MS = 8 * MS_PER_SECOND;

/**
 * Remote Status refresh for MeshCore noise-floor trend while a node detail panel is open
 * and visible (not a global always-on poll).
 */
export const MESHCORE_NOISE_FLOOR_TREND_POLL_MS = 60_000;

/** Safety-net poll for queued waiting messages when event 131 may have been missed. */
export const MESHCORE_WAITING_MESSAGES_POLL_MS = 5 * MS_PER_MINUTE;
/** Chat screen-reader announcements: at most one per window; bursts collapse to a count. */
export const CHAT_SR_ANNOUNCE_WINDOW_MS = MS_PER_SECOND;
/**
 * Seed limit: a saved chat receipt or read mark at most this far ahead of the clock (inclusive)
 * resumes the receipt clock after a restart (this clock was set back since). Further ahead it is
 * treated as broken and ignored (`chatReceiveOrder.ts`). New receipts still count up from the
 * seed, so they can run a little more than this past the clock.
 */
/** Debounce repeated companion CONTACTS_FULL (0x90) alarm toasts. */
export const MESHCORE_CONTACTS_FULL_ALARM_DEBOUNCE_MS = 60 * MS_PER_SECOND;
/** When silent-bulk circuit is open, stretch scheduled drain / poll intervals by this factor. */
export const MESHCORE_WAITING_MESSAGES_CIRCUIT_OPEN_BACKOFF_FACTOR = 4;
/** Max wait for manual Chat Sync now when a MsgWaiting backlog is confirmed. */
export const MESHCORE_WAITING_MESSAGES_SYNC_TIMEOUT_MS = 60_000;
/** Fail-fast timeout for silent auto-drains (event 131, connect, poll). */
export const MESHCORE_WAITING_MESSAGES_SILENT_TIMEOUT_MS = 45 * MS_PER_SECOND;
/** Consecutive silent-bulk getWaitingMessages timeouts before skipping bulk until reconnect. */
export const MESHCORE_WAITING_MESSAGES_SILENT_BULK_TIMEOUT_TRIP = 2;
/** Shorter silent bulk timeout on USB serial, BLE, and TCP/pyMC (single companion RPC lane). */
export const MESHCORE_WAITING_MESSAGES_SERIAL_SILENT_TIMEOUT_MS = 15 * MS_PER_SECOND;
/** Per-item timeout for silent syncNextMessage incremental drain. */
export const MESHCORE_SYNC_NEXT_MESSAGE_TIMEOUT_MS = 12 * MS_PER_SECOND;
/** Cap silent incremental drains per event-131 trigger (safety valve). */
export const MESHCORE_SYNC_NEXT_MESSAGE_MAX_PER_DRAIN = 200;
/**
 * Cap silent follow-up drains chained after an in-flight 131 drain (safety valve).
 * Manual Sync now is not counted against this limit.
 */
export const MESHCORE_WAITING_MESSAGES_SILENT_FOLLOW_UP_CHAIN_MAX = 40;
/** Coalesce rapid MsgWaiting (131) pushes into one drain. */
export const MESHCORE_WAITING_MESSAGES_DRAIN_DEBOUNCE_MS = 1_500;
/** Defer auto-drain after companion TX so syncNextMessage is not issued mid-send. */
export const MESHCORE_WAITING_MESSAGES_AFTER_TX_DEFER_MS = 2 * MS_PER_SECOND;
/** Retry silent auto-drain when a ping/trace still awaits TraceData on the companion link. */
export const MESHCORE_WAITING_MESSAGES_CONGESTED_RETRY_MS = 3 * MS_PER_SECOND;
/** Yield the event loop while ingesting queued companion messages. */
export const MESHCORE_WAITING_MESSAGES_BATCH_YIELD = 25;

/** One retry delay after USB serial open failure during auto-connect (MeshCore + Meshtastic). */
export const RF_SERIAL_OPEN_RETRY_DELAY_MS = 2_000;

/** Minimum spacing between mesh TX operations used by room sync (login counts as TX). */
export const MESHCORE_ROOM_SYNC_MIN_MESH_TX_SPACING_MS = 60_000;

/** Poll while waiting for mesh TX spacing so Cancel can skip the remainder. */
export const MESHCORE_ROOM_LOGIN_QUEUE_SKIP_POLL_MS = 50;

/** Minimum auto-sync interval per room (minutes). */
export const MESHCORE_ROOM_SYNC_MIN_INTERVAL_MINUTES = 60;

/** Max wait for scheduler background route resolve (contacts only, no trace). */
export const MESHCORE_ROOM_SYNC_ROUTE_RESOLVE_FAST_MS = 15_000;

/**
 * After RF connects and becomes operational, wait this long for device GPS (advert / LPP)
 * before showing the "Set your location" strip while trust is not `trusted`.
 */
export const LOCATION_PROMPT_DEVICE_GRACE_MS = 30 * MS_PER_SECOND;

/**
 * Optional post-connect companion self telemetry (4-byte CMD_SEND_TELEMETRY_REQ).
 * Yields Cayenne LPP including GPS when the radio has a fix; must not block MsgWaiting drain.
 */
export const MESHCORE_POST_CONNECT_SELF_TELEMETRY_TIMEOUT_MS = 15 * MS_PER_SECOND;

/** Max wait for proactive MsgWaiting drain before post-connect self telemetry runs. */
export const MESHCORE_POST_CONNECT_SELF_TELEMETRY_DRAIN_WAIT_MS = 30 * MS_PER_SECOND;

/** initConn contact dump: max gap between Contact frames before one same-link getContacts retry. */
export const MESHCORE_INIT_CONTACTS_IDLE_TIMEOUT_MS = 20 * MS_PER_SECOND;

/**
 * initConn contact dump: after an idle stall, how long to wait for the stalled `getContacts()` to
 * settle before giving up on the same-link retry (a hung dump never settles on its own).
 */
export const MESHCORE_INIT_CONTACTS_STALL_GRACE_MS = 5 * MS_PER_SECOND;

/** Defer first getMetadata after configure (NodeDB flood can starve the admin packet). */
export const MESHTASTIC_GET_METADATA_AFTER_CONFIGURE_DEFER_MS = 12 * MS_PER_SECOND;

/** Delay before one retry of getMetadata after the deferred first attempt fails. */
export const MESHTASTIC_GET_METADATA_AFTER_CONFIGURE_RETRY_MS = 30 * MS_PER_SECOND;

/** BLE/serial configure stall watchdog — force disconnect if FromRadio progress stalls. */
export const MESHTASTIC_BLE_CONFIGURE_TIMEOUT_MS = 120 * MS_PER_SECOND;

/**
 * ModulePanel setModuleConfig + commitEditSettings can hang when the TCP/BLE link drops
 * mid-admin without rejecting the SDK promise — unlock Apply after this budget.
 */
export const MESHTASTIC_MODULE_APPLY_TIMEOUT_MS = 45 * MS_PER_SECOND;

/**
 * Coalesce `mqtt.updateChannelKeys` while RF channel configs stream in one-by-one.
 * Main-process topic→index is also merge-safe; this cuts IPC churn during configure.
 */
export const MESHTASTIC_MQTT_CHANNEL_KEYS_DEBOUNCE_MS = 300;

/**
 * Hard ceiling for one LoRa reconnect open+configure/attach attempt (Meshtastic + MeshCore),
 * applied to every transport. For BLE, covers createBleConnection attempts (~45–50s) +
 * configure/attach margin so deferred GATT disconnect flush always runs instead of stalling
 * retries at edge of range.
 */
export const BLE_RECONNECT_ATTEMPT_BUDGET_MS =
  60 * MS_PER_SECOND + MESHTASTIC_BLE_CONFIGURE_TIMEOUT_MS;

/**
 * Raw packet log: startup (and similar) can deliver two distinct LOG_RX frames for the same node's
 * FLOOD ADVERT within seconds; coalesce so the sniffer shows one row (newest wins).
 */
export const MESHCORE_RAW_SELF_FLOOD_ADVERT_COALESCE_MS = 8_000;

/** Delay before local SDK LoRa getConfig after configure (avoids BLE contention with remote admin). */
export const MESHTASTIC_LOCAL_LORA_CONFIG_DELAY_MS = 2_500;

/** Grace delay before transport teardown/reconnect after DeviceRestarting (Serial/BLE). */
export const MESHTASTIC_POST_REBOOT_RECONNECT_DELAY_MS = 15_000;

/** Max wait before MeshCore `getContacts` when Meshtastic Noble BLE is still configuring. */
export const MESHCORE_DUAL_NOBLE_BLE_GET_CONTACTS_DEFER_MS = 4_000;

/** After macOS/Windows wake, wait for Meshtastic Noble configure before MeshCore BLE reconnect. */
export const POWER_RESUME_MESHCORE_MESHTASTIC_SETTLE_MS = 30_000;

/** Poll interval inside `awaitDualNobleBleMeshtasticSettle`. */
export const MESHCORE_DUAL_NOBLE_BLE_POLL_MS = 200;

/** Cap meshcore.js deviceQuery during Noble IPC handshake (onConnected otherwise hangs until outer timeout). */
export const MESHCORE_BLE_DEVICE_QUERY_TIMEOUT_MS = 8_000;

/**
 * Cap the meshcore.js handshake once a TCP socket is open (it waits for the first reply without a
 * limit). Opening the socket has its own limit in main.
 */
export const MESHCORE_TCP_HANDSHAKE_TIMEOUT_MS = 12 * MS_PER_SECOND;

/** Exponential backoff cap for RF auto-reconnect (2s × 2^attempt, max this value). */
export const MESHCORE_MAX_RECONNECT_DELAY_MS = 32_000;

/** First reconnect backoff after a user-requested companion reboot (boot + BLE re-advertise). */
export const MESHCORE_PLANNED_REBOOT_RECONNECT_DELAY_MS = 8 * MS_PER_SECOND;

/** Hop-scaled timeout base for repeater status / telemetry / neighbors RPCs (USB serial queue). */
export const MESHCORE_REPEATER_RPC_TIMEOUT_BASE_MS = 30_000;

/** Per-hop increment for repeater RPC timeout. */
export const MESHCORE_REPEATER_RPC_TIMEOUT_PER_HOP_MS = 5_000;

/** Hard cap for hop-scaled repeater RPC timeout (below legacy 120s flat). */
export const MESHCORE_REPEATER_RPC_TIMEOUT_CAP_MS = 90_000;

/**
 * Timeout for serialized repeater RPCs (status, telemetry, neighbors) scaled by hop count.
 * Trace/ping keeps separate longer caps. Used as the no-`est` fallback for reply waits.
 */
export function meshcoreRepeaterRpcTimeoutMs(hopsAway?: number | null): number {
  const hops =
    hopsAway != null && Number.isFinite(hopsAway) ? Math.max(0, Math.trunc(hopsAway)) : 0;
  const scaled =
    MESHCORE_REPEATER_RPC_TIMEOUT_BASE_MS + hops * MESHCORE_REPEATER_RPC_TIMEOUT_PER_HOP_MS;
  return Math.min(MESHCORE_REPEATER_RPC_TIMEOUT_CAP_MS, scaled);
}

/**
 * Receipt-derived admin reply wait: `clamp(est + grace, floor, cap)`.
 * When `est` is missing/0, use hop-scaled {@link meshcoreRepeaterRpcTimeoutMs} then clamp to the cap.
 */
export function meshcoreRepeaterReplyWaitMs(opts: {
  estTimeoutMs?: number | null;
  hopsAway?: number | null;
}): number {
  const est =
    opts.estTimeoutMs != null && Number.isFinite(opts.estTimeoutMs) && opts.estTimeoutMs > 0
      ? Math.trunc(opts.estTimeoutMs)
      : 0;
  if (est > 0) {
    return Math.min(
      MESHCORE_REPEATER_REPLY_CAP_MS,
      Math.max(MESHCORE_REPEATER_REPLY_FLOOR_MS, est + MESHCORE_REPEATER_REPLY_GRACE_MS),
    );
  }
  const planned = meshcoreRepeaterRpcTimeoutMs(opts.hopsAway);
  return Math.min(
    MESHCORE_REPEATER_REPLY_CAP_MS,
    Math.max(MESHCORE_REPEATER_REPLY_FLOOR_MS, planned),
  );
}

/** Brief settle before one-shot Nomad page re-fetch after a transient path/link error. */
export const NOMAD_PAGE_FETCH_RETRY_SETTLE_MS = 750;

/**
 * Coalesce rapid Nomad node/page selection before starting a Link query.
 * Link queries are serialized in the sidecar; rapid clicks should only keep
 * the latest selection after this debounce.
 */
export const NOMAD_PAGE_FETCH_DEBOUNCE_MS = 300;

/**
 * Minimum gap between successive TEXT_MESSAGE_APP sends to the connected Meshtastic radio.
 * Firmware's PhoneAPI rate-limits locally-originated text packets to one per 2s
 * (`Throttle::isWithinTimespanMs(lastPortNumToRadio[TEXT_MESSAGE_APP], TWO_SECONDS_MS)` in
 * `PhoneAPI.cpp`) and rejects a closer one with `Routing_Error.RATE_LIMIT_EXCEEDED` — a
 * multi-chunk split message sent back-to-back trips this on chunk 2+. Padded above the
 * firmware's exact 2000ms boundary for serial/BLE/TCP write and timer-granularity slack.
 */
export const MESHTASTIC_TEXT_CHUNK_SEND_INTERVAL_MS = 2.5 * MS_PER_SECOND;

/**
 * Cadence below which a second MeshCore chat send (channel / DM / room) triggers a
 * non-blocking "sending too fast" advisory. MeshCore floods each message across every
 * repeater on the path, and each hop adds airtime plus random rebroadcast backoff, so a
 * message typically needs ~5s to settle across a 2-3 hop mesh. Sending again inside that
 * window risks the new packet colliding with the prior message's still-propagating flood,
 * which busy repeaters can drop (see meshcore-dev/MeshCore #2820, #1502). This is advisory
 * only — it never blocks, disables, or delays the send.
 */
export const MESHCORE_FAST_SEND_WARN_INTERVAL_MS = 5 * MS_PER_SECOND;

/**
 * Renderer safety hangup for optimistic LXST dial when WS never reaches Established.
 * Slightly above rsLXST `outgoing_call_timeout` (70s).
 */
export const RETICULUM_VOICE_OUTGOING_SAFETY_HANGUP_MS = 75 * MS_PER_SECOND;

/**
 * Bound LXMF / RRC proxy sends so a stuck sidecar IPC cannot hang Chat/RRC UI forever.
 * Stack TCP features should already be up; this is a safety net during connect races.
 */
export const RETICULUM_IPC_SEND_TIMEOUT_MS = 15 * MS_PER_SECOND;

/**
 * How long to wait for an rrcd `/who` NOTICE before telling the user the member
 * list never came back (single-packet reply, dropped when it exceeds Link MDU).
 */
export const RRC_WHO_REPLY_TIMEOUT_MS = 12 * MS_PER_SECOND;

/** BLE picker: keep live dBm, but wait this long before re-ordering by RSSI so rows do not jump. */
export const PICKER_RSSI_REORDER_DEBOUNCE_MS = MS_PER_SECOND;

/** TAK map contacts: drop contacts past their CoT stale time between main's update batches. */
export const TAK_CONTACT_LOCAL_PRUNE_MS = 30 * MS_PER_SECOND;

/**
 * Max age for a queued room-macro text apply before peek/take discard it.
 * Covers tab switch + destination composer mount; stale applies must not fire later.
 */
export const ROOM_MACRO_TEXT_APPLY_TTL_MS = 30 * MS_PER_SECOND;

/** Poll cadence for MQTT session publish counters on the Connection panel. */
export const MQTT_LINK_STATS_POLL_MS = 5 * MS_PER_SECOND;

/** Connected this long with zero inbound publishes → show the "no messages yet" hint. */
export const MQTT_LINK_STATS_ADVISORY_MS = 2 * MS_PER_MINUTE;

/** Pairing approval poll while the comparison code is shown. */
export const QUANTLINKS_PAIRING_POLL_MS = 2 * MS_PER_SECOND;

/** How often pending owner approvals are checked. */
export const QUANTLINKS_APPROVAL_POLL_MS = 10 * MS_PER_SECOND;

/** Playback position refresh in the quantlinks media preview. */
export const QUANTLINKS_POSITION_TICK_MS = 250;
