import { MS_PER_SECOND } from '../shared/timeConstants';
import type { ReticulumSidecarAutoBeaconTracker } from './reticulumSidecarAutoBeaconTracker';
import { sanitizeLogMessage } from './sanitize-log-message';

// eslint-disable-next-line no-control-regex
const ANSI_CSI_SEQUENCE = /\u001b\[[0-9;?]*[A-Za-z]/g;

/**
 * Strip ANSI color codes before sanitizing: sanitize turns ESC into a space, leaving
 * `[32m` fragments that hide the tracing level/target from the forward filter.
 */
export function normalizeReticulumSidecarOutputLine(raw: string): string {
  return sanitizeLogMessage(raw.replace(ANSI_CSI_SEQUENCE, ''));
}

/** Sidecar stderr lines matching Reticulum AutoInterface beacon TX failures. */
const AUTO_BEACON_TX_FAILED_MARKER = 'auto: beacon TX failed';

export function isReticulumSidecarAutoBeaconTxFailure(text: string): boolean {
  return text.includes(AUTO_BEACON_TX_FAILED_MARKER);
}

/** Sidecar stderr lines matching AutoInterface multicast echo timeouts. */
const AUTO_MULTICAST_ECHO_MISSING_MARKER = 'No multicast echoes received on ';
const AUTO_MULTICAST_ECHO_MISSING_SUFFIX =
  '. The networking hardware or a firewall may be blocking multicast traffic.';

export function isReticulumSidecarAutoMulticastEchoMissing(text: string): boolean {
  return text.includes(AUTO_MULTICAST_ECHO_MISSING_MARKER);
}

function parseAutoMulticastEchoMissingIface(text: string): string | null {
  const markerIdx = text.indexOf(AUTO_MULTICAST_ECHO_MISSING_MARKER);
  if (markerIdx < 0) return null;
  const rest = text.slice(markerIdx + AUTO_MULTICAST_ECHO_MISSING_MARKER.length);
  const suffixIdx = rest.indexOf(AUTO_MULTICAST_ECHO_MISSING_SUFFIX);
  let iface: string;
  if (suffixIdx >= 0) {
    iface = rest.slice(0, suffixIdx).trim();
  } else {
    let end = 0;
    while (end < rest.length && !/\s/.test(rest[end] ?? '')) end += 1;
    iface = rest.slice(0, end);
    if (iface.endsWith('.')) iface = iface.slice(0, -1);
  }
  return iface.length > 0 ? iface : null;
}

const BEACON_FAIL_WARN_INTERVAL_MS = 60 * MS_PER_SECOND;
const ECHO_MISSING_WARN_INTERVAL_MS = 60 * MS_PER_SECOND;
const MAX_ECHO_MISSING_WINDOWS = 64;

/** Default tracing filter for sidecar child processes (overridable via env). */
// PN connect triage: keep global warn; surface sync/deposit/outbound INFO. Keep
// propagation-retrieve at info for pn_hash / establish / failover lines; per-message
// inbound delivery records stay debug-only with redacted from_prefix in live.rs.
// `gatt` INFO carries LoRa BLE connect stage timings (which step hung on Windows).
// `rns_interface::tcp` INFO (`reconnecting in … name=`) is not forwarded to the app log;
// the interface issue tracker needs it to map `interface_id` to a hub name.
export const SIDECAR_DEFAULT_RUST_LOG =
  'warn,propagation-sync=info,propagation-retrieve=info,propagation-deposit=info,lxmf-outbound=info,rrc=info,gatt=info,rns_interface::tcp=info';

/**
 * Whether a normalized sidecar tracing line should be written to the app log.
 * Tracing INFO/DEBUG packet routing floods the rotating log; keep WARN/ERROR, plus
 * PN triage targets that RUST_LOG elevates to INFO (`propagation-sync`, etc.).
 * Callers strip CSI first via `normalizeReticulumSidecarOutputLine`.
 */
const SIDECAR_STDOUT_INFO_FORWARD_MARKERS = [
  'propagation-sync',
  'propagation-retrieve',
  'propagation-deposit',
  'lxmf-outbound',
  'rrc',
  'gatt',
] as const;

function splitSidecarTracingFields(text: string): { fields: string[]; index: number } {
  const fields = text.trimStart().split(/\s+/);
  const index = fields[0] && Number.isFinite(Date.parse(fields[0])) ? 1 : 0;
  return { fields, index };
}

/** Known tracing-subscriber severity tokens (case-sensitive, as emitted with NO_COLOR=1). */
const TRACING_SEVERITIES = new Set(['TRACE', 'DEBUG', 'INFO', 'WARN', 'ERROR']);

/** Tracing severity token (`INFO`, `WARN`, …) after the optional timestamp, or `''`. */
export function reticulumSidecarLineSeverity(text: string): string {
  const { fields, index } = splitSidecarTracingFields(text);
  return fields[index] ?? '';
}

/**
 * True for dynamic-linker / panic / other non-tracing lines that explain an instant exit
 * (e.g. `GLIBC_2.39 not found`, `error while loading shared libraries`).
 */
export function isReticulumSidecarRawFatalOutput(text: string): boolean {
  const lower = text.toLowerCase();
  return (
    lower.includes('shared libraries') ||
    lower.includes('glibc_') ||
    lower.includes('not found') ||
    lower.includes('panic') ||
    lower.includes('fatal') ||
    lower.includes('abort') ||
    lower.includes('segmentation fault') ||
    lower.includes('cannot open shared object')
  );
}

export function shouldForwardReticulumSidecarStdout(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  const { fields, index } = splitSidecarTracingFields(text);
  const severity = fields[index] ?? '';
  if (severity === 'WARN' || severity === 'ERROR') {
    return true;
  }
  // Dynamic linker / panic / other non-tracing stderr — never drop these from mesh-client.log.
  if (!TRACING_SEVERITIES.has(severity)) {
    return true;
  }
  // INFO for PN / RRC / GATT triage only (matches SIDECAR_DEFAULT_RUST_LOG targets).
  if (severity !== 'INFO') return false;
  // Match markers against the tracing target token only — not message text / other fields.
  let target = (fields[index + 1] ?? '').replace(/:$/, '').toLowerCase();
  if (target.startsWith('target=')) {
    target = target.slice('target='.length);
  }
  if (!target) return false;
  return SIDECAR_STDOUT_INFO_FORWARD_MARKERS.some((marker) => target.includes(marker));
}

/**
 * Resolve RUST_LOG for sidecar spawn. Honors MESH_CLIENT_RUST_LOG, then RUST_LOG,
 * else defaults to warn so INFO packet spam does not fill mesh-client.log.
 */
export function resolveSidecarRustLog(env: NodeJS.ProcessEnv = process.env): string {
  const fromMesh = env.MESH_CLIENT_RUST_LOG?.trim();
  if (fromMesh) return fromMesh;
  const fromRust = env.RUST_LOG?.trim();
  if (fromRust) return fromRust;
  return SIDECAR_DEFAULT_RUST_LOG;
}

export type ReticulumSidecarStderrSink = (message: string) => void;

export interface ReticulumSidecarStderrLogDecision {
  level: 'warn' | 'debug';
  message: string;
}

/** Rate-limits repetitive AutoInterface beacon TX and multicast echo stderr from the sidecar. */
export class ReticulumSidecarStderrDedupe {
  private lastBeaconFailWarnAt: number | null = null;
  private beaconFailSuppressed = 0;
  private echoMissingWindows = new Map<string, { lastWarnAt: number; suppressed: number }>();

  decide(text: string, nowMs = Date.now()): ReticulumSidecarStderrLogDecision {
    if (isReticulumSidecarAutoMulticastEchoMissing(text)) {
      return this.decideEchoMissing(text, nowMs);
    }
    if (!isReticulumSidecarAutoBeaconTxFailure(text)) {
      return { level: 'warn', message: text };
    }
    if (
      this.lastBeaconFailWarnAt == null ||
      nowMs - this.lastBeaconFailWarnAt >= BEACON_FAIL_WARN_INTERVAL_MS
    ) {
      const message =
        this.beaconFailSuppressed > 0
          ? `${text} (suppressed ${this.beaconFailSuppressed} similar AutoInterface beacon TX failure lines)`
          : text;
      this.lastBeaconFailWarnAt = nowMs;
      this.beaconFailSuppressed = 0;
      return { level: 'warn', message };
    }
    this.beaconFailSuppressed += 1;
    return { level: 'debug', message: text };
  }

  private decideEchoMissing(text: string, nowMs: number): ReticulumSidecarStderrLogDecision {
    const iface = parseAutoMulticastEchoMissingIface(text);
    if (!iface) {
      return { level: 'warn', message: text };
    }
    const window = this.echoMissingWindows.get(iface);
    if (window && nowMs - window.lastWarnAt < ECHO_MISSING_WARN_INTERVAL_MS) {
      window.suppressed += 1;
      return { level: 'debug', message: text };
    }
    const message =
      window && window.suppressed > 0
        ? `${text} (suppressed ${window.suppressed} similar AutoInterface multicast echo timeout lines for iface=${iface})`
        : text;
    if (window) {
      this.echoMissingWindows.delete(iface);
    } else if (this.echoMissingWindows.size >= MAX_ECHO_MISSING_WINDOWS) {
      for (const [existingIface, existingWindow] of this.echoMissingWindows) {
        if (nowMs - existingWindow.lastWarnAt >= ECHO_MISSING_WARN_INTERVAL_MS) {
          this.echoMissingWindows.delete(existingIface);
        }
      }
      while (this.echoMissingWindows.size >= MAX_ECHO_MISSING_WINDOWS) {
        const oldestIface = this.echoMissingWindows.keys().next().value;
        if (oldestIface === undefined) break;
        this.echoMissingWindows.delete(oldestIface);
      }
    }
    this.echoMissingWindows.set(iface, { lastWarnAt: nowMs, suppressed: 0 });
    return { level: 'warn', message };
  }

  /** Window state is per sidecar child process; call on each spawn. */
  reset(): void {
    this.lastBeaconFailWarnAt = null;
    this.beaconFailSuppressed = 0;
    this.echoMissingWindows.clear();
  }

  /** Test-only reset. */
  resetForTests(): void {
    this.reset();
  }
}

const TCP_READ_ERROR_MARKER = 'TCP read error';
const TCP_CONNECT_FAILED_MARKER = 'TCP connect failed';
const TCP_FAILURE_WARN_INTERVAL_MS = 60 * MS_PER_SECOND;
const MAX_CONNECT_FAILURE_WINDOWS = 128;
const INTERFACE_ID_RE = /interface_id\s*=\s*(\d+)/i;

function findKeywordEquals(
  lower: string,
  keyword: string,
  start: number,
): { keyStart: number; valueStart: number } | null {
  let pos = start;
  while (pos < lower.length) {
    const idx = lower.indexOf(keyword, pos);
    if (idx < 0) return null;
    if (idx > start && /\s/.test(lower[idx - 1] ?? '')) {
      let cursor = idx + keyword.length;
      while (cursor < lower.length && /\s/.test(lower[cursor] ?? '')) cursor += 1;
      if (lower[cursor] === '=') {
        return { keyStart: idx, valueStart: cursor + 1 };
      }
    }
    pos = idx + 1;
  }
  return null;
}

function parseTcpConnectFailedFields(text: string): { name: string; error: string } | null {
  const lower = text.toLowerCase();
  const marker = 'tcp connect failed';
  const markerIdx = lower.indexOf(marker);
  if (markerIdx < 0) return null;
  const nameField = findKeywordEquals(lower, 'name', markerIdx + marker.length);
  if (!nameField) return null;
  const errorField = findKeywordEquals(lower, 'error', nameField.valueStart);
  if (!errorField) return null;
  const name = text.slice(nameField.valueStart, errorField.keyStart).trim();
  if (!name) return null;
  const error = text.slice(errorField.valueStart).trim();
  return { name, error };
}

interface TcpFailureWindow {
  lastWarnAt: number;
  suppressed: number;
}

/**
 * Rate-limits repetitive `TCP read error` and `TCP connect failed` lines from rsReticulum.
 * A hub that resets connections or refuses connects makes the stack retry every ~5s without
 * backing off, which would otherwise flood mesh-client.log with one warning per retry.
 */
export class ReticulumSidecarTcpReadErrorDedupe {
  private windows = new Map<number, TcpFailureWindow>();
  private connectWindows = new Map<string, TcpFailureWindow>();

  constructor(private readonly resolveName?: (interfaceId: number) => string | undefined) {}

  decide(text: string, nowMs = Date.now()): ReticulumSidecarStderrLogDecision {
    if (text.includes(TCP_CONNECT_FAILED_MARKER)) {
      return this.decideConnectFailure(text, nowMs);
    }
    if (!text.includes(TCP_READ_ERROR_MARKER)) {
      return { level: 'warn', message: text };
    }
    const idMatch = INTERFACE_ID_RE.exec(text);
    const interfaceId = idMatch?.[1] ? Number.parseInt(idMatch[1], 10) : null;
    if (interfaceId == null || !Number.isFinite(interfaceId)) {
      return { level: 'warn', message: text };
    }
    const window = this.windows.get(interfaceId);
    if (window && nowMs - window.lastWarnAt < TCP_FAILURE_WARN_INTERVAL_MS) {
      window.suppressed += 1;
      return { level: 'debug', message: text };
    }
    const name = this.resolveName?.(interfaceId);
    let message = name ? `${text} name=${name}` : text;
    if (window && window.suppressed > 0) {
      message += ` (suppressed ${window.suppressed} similar TCP read errors for interface_id=${interfaceId})`;
    }
    this.windows.set(interfaceId, { lastWarnAt: nowMs, suppressed: 0 });
    return { level: 'warn', message };
  }

  private decideConnectFailure(text: string, nowMs: number): ReticulumSidecarStderrLogDecision {
    const parsed = parseTcpConnectFailedFields(text);
    if (!parsed) {
      return { level: 'warn', message: text };
    }
    const { name, error } = parsed;
    const key = `${name}\0${error}`;
    const window = this.connectWindows.get(key);
    if (window && nowMs - window.lastWarnAt < TCP_FAILURE_WARN_INTERVAL_MS) {
      window.suppressed += 1;
      return { level: 'debug', message: text };
    }
    let message = text;
    if (window && window.suppressed > 0) {
      message += ` (suppressed ${window.suppressed} similar TCP connect failures for name=${name})`;
    }
    if (this.connectWindows.has(key)) {
      this.connectWindows.delete(key);
    } else if (this.connectWindows.size >= MAX_CONNECT_FAILURE_WINDOWS) {
      for (const [existingKey, existingWindow] of this.connectWindows) {
        if (nowMs - existingWindow.lastWarnAt >= TCP_FAILURE_WARN_INTERVAL_MS) {
          this.connectWindows.delete(existingKey);
        }
      }
      while (this.connectWindows.size >= MAX_CONNECT_FAILURE_WINDOWS) {
        const oldestKey = this.connectWindows.keys().next().value;
        if (oldestKey === undefined) break;
        this.connectWindows.delete(oldestKey);
      }
    }
    this.connectWindows.set(key, { lastWarnAt: nowMs, suppressed: 0 });
    return { level: 'warn', message };
  }

  /** Sidecar `interface_id`s are per process; call on each spawn. */
  reset(): void {
    this.windows.clear();
    this.connectWindows.clear();
  }
}

export function logReticulumSidecarStderrLine(
  text: string,
  dedupe: ReticulumSidecarStderrDedupe,
  sinks: { warn: ReticulumSidecarStderrSink; debug: ReticulumSidecarStderrSink },
  tracker?: ReticulumSidecarAutoBeaconTracker,
  nowMs?: number,
): void {
  const at = nowMs ?? Date.now();
  const decision = dedupe.decide(text, at);
  const isBeacon = isReticulumSidecarAutoBeaconTxFailure(text);
  if (isBeacon) {
    const suppressed = decision.level === 'debug';
    tracker?.recordFailure(text, suppressed, at);
  }
  if (decision.level === 'warn') {
    sinks.warn(decision.message);
  } else {
    sinks.debug(decision.message);
  }
}
