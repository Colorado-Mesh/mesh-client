import { isMeshProtocol, type MeshProtocol } from './meshProtocol';

/**
 * Minimal log line shape for channel/message heuristics.
 * Kept separate from the tag registry so the main process can stamp ownership
 * without pulling `LOG_TAG_SCOPE` into the measured `index.js` budget.
 */
export interface LogLineLike {
  source: string;
  message: string;
  /** Explicit value already stamped by the emitter/main boundary. */
  protocol?: MeshProtocol;
}

const CONNECTION_STACK_RE = /\[Connection\].*\bstack=(meshtastic|meshcore|meshcom|reticulum)\b/i;
const IPC_CHANNEL_RE = /\[IPC\]\s+(meshtastic|meshcore|meshcom|reticulum)(?::|\b)/i;
const GATT_SESSION_RE = /\[GATT:(meshtastic|meshcore|meshcom|reticulum|all)\]/i;
const BLE_SESSION_RE = /\[BLE:(meshtastic|meshcore|meshcom|reticulum)\]/i;
const IPC_SIDECAR_RE = /\[IpcSidecarGattConnection:(meshtastic|meshcore|meshcom|reticulum)\]/i;
const MAIN_GATT_SESSION_RE =
  /\[main\]\s+gatt:.*\bsession=(meshtastic|meshcore|meshcom|reticulum)\b/i;
/**
 * IPC invoke / channel tokens embedded in renderer errors, e.g.
 * `Error invoking remote method 'meshcore:tcp-connect'`. Prefer these over Vite
 * chunk filenames in `source` — shared chunks can be named for one protocol while
 * executing another (see `connection-runtime` / historical `meshcom-runtime`).
 */
const IPC_INVOKE_CHANNEL_RE = /\b(meshtastic|meshcore|meshcom|reticulum):[a-z][a-z0-9_-]*\b/i;
/** Only attribute RF auto-connect *failures*; skipped/coexistence lines stay shared. */
const RF_AUTO_CONNECT_RE =
  /^\[useProtocolRfAutoConnect\]\s+(meshtastic|meshcore|meshcom|reticulum)\b(?=.*\b(?:timed out|failed|error)\b)/i;
/**
 * Leading warn/error log ID (`mcL0762 `). RF auto-connect failures carry one, so it is
 * removed before the anchored match above. Local copy: `logMessageIds.ts` is too large
 * for the main bundle budget this module is kept out of.
 */
const LEADING_LOG_ID_RE = /^mcL\d{4,} +/;
/** Explicit `protocol=<name>` token written into log text by an emitter. */
const PROTOCOL_TAG_RE = /\bprotocol=(meshtastic|meshcore|meshcom|reticulum)\b/i;
export const LOG_SOURCE_PROTOCOL_RE =
  /(^|[/:.-])(meshtastic|meshcore|meshcom|reticulum)([/:.-]|$)/i;

function parseProtocolToken(raw: string): MeshProtocol | undefined {
  const lower = raw.toLowerCase();
  return isMeshProtocol(lower) ? lower : undefined;
}

/**
 * Resolve ownership from explicit stamps and encoded channel/session tokens only.
 * Does not consult the tag registry (renderer/analyzer use {@link resolveLogProtocol}).
 */
export function resolveLogProtocolFromChannel(line: LogLineLike): MeshProtocol | undefined {
  if (line.protocol && isMeshProtocol(line.protocol)) {
    return line.protocol;
  }

  const { message, source } = line;

  const protocolTag = PROTOCOL_TAG_RE.exec(message);
  if (protocolTag?.[1]) {
    const p = parseProtocolToken(protocolTag[1]);
    if (p) return p;
  }

  const connection = CONNECTION_STACK_RE.exec(message);
  if (connection?.[1]) {
    const p = parseProtocolToken(connection[1]);
    if (p) return p;
  }

  const ipc = IPC_CHANNEL_RE.exec(message);
  if (ipc?.[1]) {
    const p = parseProtocolToken(ipc[1]);
    if (p) return p;
  }

  const gatt = GATT_SESSION_RE.exec(message);
  if (gatt?.[1] && gatt[1].toLowerCase() !== 'all') {
    const p = parseProtocolToken(gatt[1]);
    if (p) return p;
  }

  const ble = BLE_SESSION_RE.exec(message);
  if (ble?.[1]) {
    const p = parseProtocolToken(ble[1]);
    if (p) return p;
  }

  const sidecar = IPC_SIDECAR_RE.exec(message);
  if (sidecar?.[1]) {
    const p = parseProtocolToken(sidecar[1]);
    if (p) return p;
  }

  const mainGatt = MAIN_GATT_SESSION_RE.exec(message);
  if (mainGatt?.[1]) {
    const p = parseProtocolToken(mainGatt[1]);
    if (p) return p;
  }

  const rfAuto = RF_AUTO_CONNECT_RE.exec(message.trimStart().replace(LEADING_LOG_ID_RE, ''));
  if (rfAuto?.[1]) {
    const p = parseProtocolToken(rfAuto[1]);
    if (p) return p;
  }

  const invoke = IPC_INVOKE_CHANNEL_RE.exec(message);
  if (invoke?.[1]) {
    const p = parseProtocolToken(invoke[1]);
    if (p) return p;
  }

  if (source === 'sdk') {
    return 'meshtastic';
  }

  const sourceMatch = LOG_SOURCE_PROTOCOL_RE.exec(source);
  if (sourceMatch?.[2]) {
    const p = parseProtocolToken(sourceMatch[2]);
    if (p) return p;
  }

  return undefined;
}
