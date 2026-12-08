/** Per-session MQTT activity counters shown on the Connection panel (display + diagnostics only). */
export interface MqttLinkStatsSnapshot {
  /** Inbound PUBLISH packets this session (every topic, before app-level filtering). */
  rxPublishes: number;
  /** Outbound PUBLISH packets this session. */
  txPublishes: number;
  lastRxAt: number | null;
  lastTxAt: number | null;
  /** Wall time of the latest CONNACK; null while not connected. */
  connectedAt: number | null;
  /** Whether the session negotiated TLS (mqtts / wss). */
  tls: boolean;
}

/** Sum publish counters across every MQTT session for one protocol (rate chart). */
export function aggregateMqttLinkStats(
  snapshots: readonly (MqttLinkStatsSnapshot | null | undefined)[],
): MqttLinkStatsSnapshot | null {
  let any = false;
  let rxPublishes = 0;
  let txPublishes = 0;
  let lastRxAt: number | null = null;
  let lastTxAt: number | null = null;
  let connectedAt: number | null = null;
  let tls = false;
  for (const snap of snapshots) {
    if (!snap) continue;
    any = true;
    rxPublishes += snap.rxPublishes;
    txPublishes += snap.txPublishes;
    if (snap.lastRxAt != null && (lastRxAt == null || snap.lastRxAt > lastRxAt)) {
      lastRxAt = snap.lastRxAt;
    }
    if (snap.lastTxAt != null && (lastTxAt == null || snap.lastTxAt > lastTxAt)) {
      lastTxAt = snap.lastTxAt;
    }
    if (snap.connectedAt != null && (connectedAt == null || snap.connectedAt < connectedAt)) {
      connectedAt = snap.connectedAt;
    }
    if (snap.tls) tls = true;
  }
  if (!any) return null;
  return { rxPublishes, txPublishes, lastRxAt, lastTxAt, connectedAt, tls };
}
