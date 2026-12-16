import { create } from 'zustand';

import {
  isMeshProtocol,
  type MeshProtocol,
  REGISTERED_MESH_PROTOCOLS,
} from '@/shared/meshProtocol';

/**
 * Structured, memory-only connection trace per protocol. Independent of `verboseLogging`:
 * nothing here is written to disk, so it adds no log volume. Export of the trace into the
 * support zip is a separate step (see the issue-capture workstream).
 */

/** Max trace events kept per protocol (oldest dropped first). */
export const CONNECTION_TRACE_MAX_EVENTS = 200;
/** Max characters kept from any sidecar or runtime message. */
export const CONNECTION_TRACE_MESSAGE_MAX_CHARS = 300;

export type ConnectionTraceKind =
  | 'gatt_issue'
  | 'failure'
  | 'stage'
  | 'reconnect_attempt'
  | 'reconnect_exhausted'
  | 'reconnect_cleared'
  | 'mqtt_error';

export interface ConnectionTraceEvent {
  /** Epoch milliseconds. */
  at: number;
  kind: ConnectionTraceKind;
  /** Stable code: sidecar GATT snake_case code, or a stage/reason id. */
  code?: string;
  message?: string;
  stage?: string;
  attempt?: number;
  maxAttempts?: number;
}

export interface ConnectionFailureSummary {
  code: string;
  message: string;
  at: number;
  /** Saved-device identity key the attempt was aimed at when this failure was recorded. */
  targetKey?: string | null;
}

export interface MqttErrorSummary {
  message: string;
  at: number;
}

export interface ReconnectProgress {
  attempt: number;
  maxAttempts: number;
  /** Epoch ms of the next scheduled attempt, or null while an attempt is in flight. */
  nextRetryAtMs: number | null;
  /** Set when the attempt budget is exhausted; the owner stops retrying until user action. */
  exhaustedReason: string | null;
}

export interface ProtocolConnectionDiagnostics {
  trace: ConnectionTraceEvent[];
  lastFailure: ConnectionFailureSummary | null;
  /** Current connect stage id (for example `scanning`, `discovering_services`). */
  stage: string | null;
  reconnect: ReconnectProgress | null;
  /**
   * Saved-device identity key (`connectionHistoryIdentityKey`) of the current or most recent
   * connect/reconnect attempt. Kept after the attempt ends so a late failure is still attributed.
   */
  attemptTargetKey?: string | null;
  /** Most recent MQTT broker error for this protocol; cleared when MQTT connects again. */
  lastMqttError?: MqttErrorSummary | null;
}

export interface ConnectionDiagnosticsState {
  byProtocol: Record<MeshProtocol, ProtocolConnectionDiagnostics>;
}

export function createEmptyProtocolDiagnostics(): ProtocolConnectionDiagnostics {
  return { trace: [], lastFailure: null, stage: null, reconnect: null };
}

function createEmptyByProtocol(): Record<MeshProtocol, ProtocolConnectionDiagnostics> {
  const out = {} as Record<MeshProtocol, ProtocolConnectionDiagnostics>;
  for (const protocol of REGISTERED_MESH_PROTOCOLS) {
    out[protocol] = createEmptyProtocolDiagnostics();
  }
  return out;
}

/** Trim control characters and cap length so trace text stays small and single-line. */
export function truncateTraceMessage(message: string): string {
  const oneLine = message.replace(/[\r\n\t]+/g, ' ').trim();
  if (oneLine.length <= CONNECTION_TRACE_MESSAGE_MAX_CHARS) return oneLine;
  return `${oneLine.slice(0, CONNECTION_TRACE_MESSAGE_MAX_CHARS - 1)}…`;
}

/** Append one event and drop the oldest entries beyond `max`. Pure; returns a new array. */
export function appendTraceEvent(
  trace: readonly ConnectionTraceEvent[],
  event: ConnectionTraceEvent,
  max: number = CONNECTION_TRACE_MAX_EVENTS,
): ConnectionTraceEvent[] {
  const next = [...trace, event];
  return next.length > max ? next.slice(next.length - max) : next;
}

export const useConnectionDiagnosticsStore = create<ConnectionDiagnosticsState>()(() => ({
  byProtocol: createEmptyByProtocol(),
}));

function patchProtocol(
  protocol: MeshProtocol,
  patch: (current: ProtocolConnectionDiagnostics) => ProtocolConnectionDiagnostics,
): void {
  useConnectionDiagnosticsStore.setState((s) => ({
    byProtocol: { ...s.byProtocol, [protocol]: patch(s.byProtocol[protocol]) },
  }));
}

function recordFailureEvent(
  protocol: MeshProtocol,
  kind: 'gatt_issue' | 'failure',
  code: string,
  message: string,
  at: number,
): void {
  const safeCode = truncateTraceMessage(code).slice(0, 64);
  const safeMessage = truncateTraceMessage(message);
  patchProtocol(protocol, (current) => ({
    ...current,
    trace: appendTraceEvent(current.trace, { at, kind, code: safeCode, message: safeMessage }),
    lastFailure: {
      code: safeCode,
      message: safeMessage,
      at,
      targetKey: current.attemptTargetKey ?? null,
    },
  }));
}

/** Record a sidecar GATT issue for one protocol session and remember it as the last failure. */
export function recordGattIssue(
  protocol: MeshProtocol,
  code: string,
  message: string,
  at: number = Date.now(),
): void {
  recordFailureEvent(protocol, 'gatt_issue', code, message, at);
}

/**
 * Record a non-GATT connection failure (for example a Reticulum sidecar error or hung-sidecar
 * detection) and remember it as the last failure. Same truncation as {@link recordGattIssue}.
 */
export function recordConnectionFailure(
  protocol: MeshProtocol,
  code: string,
  message: string,
  at: number = Date.now(),
): void {
  recordFailureEvent(protocol, 'failure', code, message, at);
}

/**
 * Append one bounded trace event without changing the current stage, last failure, or reconnect
 * summary. For lifecycle/startup breadcrumbs that are not failures.
 */
export function recordConnectionTraceEvent(
  protocol: MeshProtocol,
  event: Omit<ConnectionTraceEvent, 'at'> & { at?: number },
): void {
  const { at = Date.now(), ...fields } = event;
  const safeEvent: ConnectionTraceEvent = {
    at,
    kind: fields.kind,
    ...(fields.code ? { code: truncateTraceMessage(fields.code).slice(0, 64) } : {}),
    ...(fields.message ? { message: truncateTraceMessage(fields.message) } : {}),
    ...(fields.stage ? { stage: fields.stage.slice(0, 64) } : {}),
    ...(fields.attempt !== undefined ? { attempt: fields.attempt } : {}),
    ...(fields.maxAttempts !== undefined ? { maxAttempts: fields.maxAttempts } : {}),
  };
  patchProtocol(protocol, (current) => ({
    ...current,
    trace: appendTraceEvent(current.trace, safeEvent),
  }));
}

/** Set (or clear with null) the current connect stage for a protocol. */
export function setConnectStage(
  protocol: MeshProtocol,
  stage: string | null,
  at: number = Date.now(),
): void {
  patchProtocol(protocol, (current) => ({
    ...current,
    stage,
    trace:
      stage == null
        ? current.trace
        : appendTraceEvent(current.trace, { at, kind: 'stage', stage: stage.slice(0, 64) }),
  }));
}

/** Update the reconnect progress shown beside connection items. Pass null when the cycle ends. */
export function setReconnectProgress(
  protocol: MeshProtocol,
  progress: ReconnectProgress | null,
  at: number = Date.now(),
): void {
  if (
    progress == null &&
    useConnectionDiagnosticsStore.getState().byProtocol[protocol].reconnect == null
  ) {
    return;
  }
  patchProtocol(protocol, (current) => {
    let kind: ConnectionTraceKind | null = null;
    if (progress?.exhaustedReason) kind = 'reconnect_exhausted';
    else if (progress) kind = 'reconnect_attempt';
    else if (current.reconnect) kind = 'reconnect_cleared';
    const trace =
      kind == null
        ? current.trace
        : appendTraceEvent(current.trace, {
            at,
            kind,
            attempt: progress?.attempt,
            maxAttempts: progress?.maxAttempts,
            message: progress?.exhaustedReason
              ? truncateTraceMessage(progress.exhaustedReason)
              : undefined,
          });
    return { ...current, reconnect: progress, trace };
  });
}

/** Remember which saved endpoint the current connect/reconnect attempt targets (null = unknown). */
export function setConnectionAttemptTarget(protocol: MeshProtocol, key: string | null): void {
  if (
    (useConnectionDiagnosticsStore.getState().byProtocol[protocol].attemptTargetKey ?? null) === key
  ) {
    return;
  }
  patchProtocol(protocol, (current) => ({ ...current, attemptTargetKey: key }));
}

/** Record an MQTT broker error for a protocol (trace + last MQTT error). */
export function recordMqttError(
  protocol: MeshProtocol,
  message: string,
  at: number = Date.now(),
): void {
  const safeMessage = truncateTraceMessage(message);
  patchProtocol(protocol, (current) => ({
    ...current,
    trace: appendTraceEvent(current.trace, { at, kind: 'mqtt_error', message: safeMessage }),
    lastMqttError: { message: safeMessage, at },
  }));
}

/** Forget the last MQTT error once the broker connection is healthy again. */
export function clearMqttError(protocol: MeshProtocol): void {
  if (useConnectionDiagnosticsStore.getState().byProtocol[protocol].lastMqttError == null) return;
  patchProtocol(protocol, (current) => ({ ...current, lastMqttError: null }));
}

/** Clear one protocol's trace and summaries (for example after a user Connect). */
export function resetProtocolConnectionDiagnostics(protocol: MeshProtocol): void {
  patchProtocol(protocol, () => createEmptyProtocolDiagnostics());
}

export function selectProtocolConnectionDiagnostics(
  s: ConnectionDiagnosticsState,
  protocol: MeshProtocol,
): ProtocolConnectionDiagnostics {
  return s.byProtocol[protocol];
}

/** Narrow an untrusted sidecar session id to a registered protocol, or null. */
export function protocolForGattSession(sessionId: string | undefined): MeshProtocol | null {
  if (sessionId == null || !isMeshProtocol(sessionId)) return null;
  return sessionId;
}
