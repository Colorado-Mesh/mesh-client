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
