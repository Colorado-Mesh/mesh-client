import { rfMaxReconnectAttemptsForTransport } from './rfReconnectShared';

export interface ReconnectProgressInput {
  /** Radio link is up (no reconnect progress to show). */
  connected: boolean;
  /** `DeviceState.status` for the protocol. */
  status: string;
  /** Attempt number published by the shared RF reconnect runner (1-based). */
  reconnectAttempt?: number;
  /** Transport the reconnect is running over (`ble`, `serial`, `tcp`, …). */
  transport: string | null | undefined;
}

export interface ReconnectProgress {
  attempt: number;
  max: number;
}

/**
 * Attempt X of N for the Connection tile while a LoRa / RF reconnect is retrying.
 * Protocol-neutral: every RF protocol publishes `reconnecting` + `reconnectAttempt` through the
 * shared runner, so the same rule applies to each registered protocol.
 */
export function reconnectProgressForTile(input: ReconnectProgressInput): ReconnectProgress | null {
  if (input.connected) return null;
  if (input.status !== 'reconnecting') return null;
  const attempt = input.reconnectAttempt ?? 0;
  if (!Number.isFinite(attempt) || attempt < 1) return null;
  return {
    attempt,
    max: rfMaxReconnectAttemptsForTransport(input.transport),
  };
}
