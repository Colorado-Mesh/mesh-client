/**
 * Time-boxed debug capture for connection problems. Debug/info lines are written to the log file
 * only for connection-related sources and only while a window is open. Nothing is turned on for
 * everyone: the window closes by itself and `verboseLogging` is not changed.
 */

export const CONNECTION_DEBUG_CAPTURE_DEFAULT_MS = 10 * 60_000;
export const CONNECTION_DEBUG_CAPTURE_MAX_MS = 60 * 60_000;
export const CONNECTION_DEBUG_CAPTURE_MIN_MS = 60_000;

/** Returns the window length in ms, or null when the request is not a finite number. */
export function clampConnectionDebugCaptureMs(value: unknown): number | null {
  if (value === undefined) return CONNECTION_DEBUG_CAPTURE_DEFAULT_MS;
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.min(
    CONNECTION_DEBUG_CAPTURE_MAX_MS,
    Math.max(CONNECTION_DEBUG_CAPTURE_MIN_MS, Math.round(value)),
  );
}

/** Status returned over IPC; `untilMs` / `startedAtMs` are null before a window was opened. */
export interface ConnectionDebugCaptureStatus {
  active: boolean;
  startedAtMs: number | null;
  untilMs: number | null;
  /** Debug/info lines persisted by the current or most recent window. */
  linesCaptured: number;
}

export function isConnectionDebugCaptureActive(untilMs: number, nowMs: number): boolean {
  return untilMs > nowMs;
}

/**
 * Source/message filter for connection-related log lines. Keeps the capture small: only the
 * radio, transport, reconnect, and bridge subsystems that the connection troubleshooter covers.
 */
const CONNECTION_SOURCE_RE =
  /connect|reconnect|gatt|\bble\b|serial|tcp|udp|mqtt|sidecar|coexist|rfreconnect|usb|bond|pair/i;

export function isConnectionLogLine(source: string, message: string): boolean {
  return CONNECTION_SOURCE_RE.test(source) || CONNECTION_SOURCE_RE.test(message.slice(0, 120));
}
