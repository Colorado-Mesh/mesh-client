/** Tracks TCP connect failures and TX queue drops parsed from sidecar stdout/stderr. */

import type { ReticulumInterfaceIssueAlert } from '../shared/reticulum-types';
import { RETICULUM_INTERFACE_ISSUE_ALERT_STALE_MS } from '../shared/reticulum-types';
import { MS_PER_SECOND } from '../shared/timeConstants';

const TCP_CONNECT_FAILED_MARKER = 'TCP connect failed';
const TCP_READ_EOF_MARKER = 'TCP read: EOF';
const TCP_READ_ERROR_MARKER = 'TCP read error';
const TCP_RECONNECTING_MARKER = 'reconnecting in';
const TX_QUEUE_DROP_MARKER = 'PACKET DROPPED: interface TX channel full';
const LINK_DELIVERY_TIMEOUT_MARKER = 'link delivery timed out';
const LXMF_PATH_REQUEST_SATURATED_MARKER = 'failed to queue path request for LXMF delivery';
const SLOW_TRANSPORT_QUERY_MARKER = 'transport query slow or failed';
const BLE_BOND_REMOVED_MARKER = 'Peer removed pairing information';
/** rsReticulum bond-desync overlay: Peer removed pairing (tracing::warn; reconnect keeps retrying). */
const BLE_BOND_REMOVED_STOP_MARKER = 'BLE RNode bond removed';
const BLE_PAIRING_TIMED_OUT_MARKER = 'BLE pairing timed out';
const BLE_PAIRING_IN_PROGRESS_MARKER = 'BLE pairing in progress';

const TCP_CONNECT_IFACE_RE = /TCP connect failed.*?name\s*=\s*(.+?)(?:\s+error\s*=|$)/;
const TX_DROP_IFACE_RE =
  /PACKET DROPPED: interface TX channel full.*?interface_name\s*=\s*(.+?)(?:\s+queue|$)/;
const TX_DROP_COUNT_RE = /tx_drops\s*=\s*(\d+)/;
const LINK_TIMEOUT_DEST_RE =
  /link delivery timed out.*?dest\s*=\s*([0-9a-fA-F]{32}|[0-9a-fA-F]{16})/;
const SLOW_TRANSPORT_QUERY_RE = /transport query slow or failed.*?query\s*=\s*(\S+)/;
const BLE_RNODE_CONNECT_FAILED_PREFIX = 'BLE RNode connect failed';

/**
 * Max gap between EOF/RST and `reconnecting in` to latch the interface name. The sidecar waits
 * its fixed 5 s RECONNECT_WAIT before logging the reconnect line.
 */
const TCP_DISCONNECT_NAME_ASSOCIATE_MS = 6 * MS_PER_SECOND;

interface PendingTcpDisconnect {
  kind: 'eof' | 'reset';
  atMs: number;
}

function parseSidecarInterfaceId(plain: string): number | null {
  const match = /interface_id\s*=\s*(\d+)/i.exec(plain);
  if (!match?.[1]) return null;
  const parsed = Number.parseInt(match[1], 10);
  return Number.isFinite(parsed) ? parsed : null;
}

function stripAnsi(text: string): string {
  return text.replace(/\x1b\[[0-9;]*m/g, '').replace(/\[[0-9;]*m/g, ''); // eslint-disable-line no-control-regex
}

function normalizeSidecarLogLine(text: string): string {
  return stripAnsi(text).replace(/\s+/g, ' ').trim();
}

/**
 * Deterministic `name=` parse — avoids super-linear regex backtracking on long sidecar lines.
 * When `requirePrefix` is set, only search after that substring (case-insensitive).
 */
function parseSidecarIfaceNameField(plain: string, requirePrefix?: string): string | null {
  let searchIn = plain;
  if (requirePrefix) {
    const failedIdx = plain.toLowerCase().indexOf(requirePrefix.toLowerCase());
    if (failedIdx < 0) return null;
    searchIn = plain.slice(failedIdx + requirePrefix.length);
  }
  const nameKey = /\bname[ \t]{0,16}=[ \t]{0,16}/i.exec(searchIn);
  if (nameKey?.index == null) return null;
  const rest = searchIn.slice(nameKey.index + nameKey[0].length);
  const errorMatch = /[ \t]+error[ \t]{0,16}=/i.exec(rest);
  const name = (errorMatch?.index != null ? rest.slice(0, errorMatch.index) : rest).trim();
  return name.length > 0 ? name : null;
}

/** Deterministic parse — avoids super-linear regex backtracking on long sidecar lines. */
function parseBleRNodeConnectFailedIfaceName(plain: string): string | null {
  return parseSidecarIfaceNameField(plain, BLE_RNODE_CONNECT_FAILED_PREFIX);
}

function parseSidecarNameField(plain: string): string | null {
  return parseSidecarIfaceNameField(plain);
}

function parseTcpConnectFailedIface(line: string): string | null {
  const match = TCP_CONNECT_IFACE_RE.exec(normalizeSidecarLogLine(line));
  return match?.[1]?.trim() ?? null;
}

function parseTxDropIface(line: string): string | null {
  const match = TX_DROP_IFACE_RE.exec(normalizeSidecarLogLine(line));
  return match?.[1]?.trim() ?? null;
}

function parseTxDropCount(line: string): number | null {
  const match = TX_DROP_COUNT_RE.exec(normalizeSidecarLogLine(line));
  if (!match?.[1]) return null;
  const n = Number.parseInt(match[1], 10);
  return Number.isFinite(n) ? n : null;
}

function parseLinkDeliveryTimeoutDest(line: string): string | null {
  const match = LINK_TIMEOUT_DEST_RE.exec(normalizeSidecarLogLine(line));
  const raw = match?.[1]?.trim().toLowerCase();
  if (!raw) return null;
  if (raw.length === 32) return raw;
  if (raw.length === 16) return raw;
  return null;
}

function parseSlowTransportQuery(line: string): string | null {
  const match = SLOW_TRANSPORT_QUERY_RE.exec(normalizeSidecarLogLine(line));
  return match?.[1]?.trim() ?? null;
}

function parseBleBondRemovedIface(line: string): string | null {
  const plain = normalizeSidecarLogLine(line);
  // Legacy connect-failed line: "BLE RNode connect failed name=… error=… Peer removed pairing information"
  if (plain.includes(BLE_BOND_REMOVED_MARKER)) {
    const fromConnectFailed = parseBleRNodeConnectFailedIfaceName(plain);
    if (fromConnectFailed) return fromConnectFailed;
  }
  // Overlay path: "BLE RNode bond removed — … name=… error=…"
  // (reconnect keeps retrying; message no longer says "stopping").
  if (plain.includes(BLE_BOND_REMOVED_STOP_MARKER)) {
    return parseSidecarIfaceNameField(plain);
  }
  return null;
}

function parseBlePairingTimedOutIface(line: string): string | null {
  const plain = normalizeSidecarLogLine(line);
  if (!plain.includes(BLE_PAIRING_TIMED_OUT_MARKER)) {
    return null;
  }
  return parseBleRNodeConnectFailedIfaceName(plain);
}

function parseBlePairingInterruptedIface(line: string): string | null {
  const plain = normalizeSidecarLogLine(line);
  if (!plain.includes(BLE_PAIRING_IN_PROGRESS_MARKER)) {
    return null;
  }
  return parseBleRNodeConnectFailedIfaceName(plain);
}

function pruneStaleMap<T>(map: Map<string, T>, nowMs: number, getAtMs: (value: T) => number): void {
  for (const [key, value] of map) {
    if (nowMs - getAtMs(value) > RETICULUM_INTERFACE_ISSUE_ALERT_STALE_MS) {
      map.delete(key);
    }
  }
}

function retainMapKeys<T>(map: Map<string, T>, enabledNames: ReadonlySet<string>): void {
  for (const name of [...map.keys()]) {
    if (!enabledNames.has(name)) {
      map.delete(name);
    }
  }
}

interface CountedAt {
  count: number;
  atMs: number;
}

export class ReticulumSidecarInterfaceIssueTracker {
  /** interface name → last-seen ms */
  private tcpConnectFailed = new Map<string, number>();
  /** interface name → drop count + last-seen ms */
  private txQueueDrops = new Map<string, CountedAt>();
  /** destination hash → count + last-seen ms */
  private linkDeliveryTimeouts = new Map<string, CountedAt>();
  /** BLE RNode display name → last-seen ms (stale OS bond / peer removed pairing). */
  private bleBondRemoved = new Map<string, number>();
  /** BLE RNode display name → last-seen ms (OS passkey / TX-read timed out). */
  private blePairingTimedOut = new Map<string, number>();
  private blePairingInterrupted = new Map<string, number>();
  /** Hub RST after connect — interface name → last-seen ms. */
  private tcpResetByPeer = new Map<string, number>();
  /** INFO EOF — interface name → last-seen ms. */
  private tcpReadEof = new Map<string, number>();
  /** EOF/RST lines keyed by sidecar interface_id until a reconnect names them. */
  private pendingTcpDisconnects = new Map<number, PendingTcpDisconnect>();
  private interfaceIdToName = new Map<number, string>();
  private transportSaturatedCount = 0;
  private transportSaturatedAtMs: number | null = null;
  private slowTransportQueryCount = 0;
  private slowTransportQueryAtMs: number | null = null;
  private suppressedCount = 0;
  /**
   * Last synced enabled interface names. When set, TCP/TX latches for names
   * outside the set are ignored (sticky across config-apply lag after disable).
   * Null until the first {@link retainInterfaces} call.
   */
  private enabledInterfaceScope: ReadonlySet<string> | null = null;

  private allowsInterface(name: string): boolean {
    return this.enabledInterfaceScope == null || this.enabledInterfaceScope.has(name);
  }

  private latchNamedTcpDisconnect(name: string, kind: 'eof' | 'reset', nowMs: number): void {
    if (!this.allowsInterface(name)) return;
    if (kind === 'reset') {
      this.tcpResetByPeer.set(name, nowMs);
    } else {
      this.tcpReadEof.set(name, nowMs);
    }
  }

  private prunePendingDisconnects(nowMs: number): void {
    for (const [interfaceId, pending] of this.pendingTcpDisconnects) {
      if (nowMs - pending.atMs > TCP_DISCONNECT_NAME_ASSOCIATE_MS) {
        this.pendingTcpDisconnects.delete(interfaceId);
      }
    }
  }

  /** Latch a named disconnect, or keep it pending until the reconnect line names its interface. */
  private latchTcpDisconnectLine(kind: 'eof' | 'reset', plain: string, nowMs: number): void {
    const interfaceId = parseSidecarInterfaceId(plain);
    const name = parseSidecarNameField(plain);
    if (name) {
      if (interfaceId != null) this.interfaceIdToName.set(interfaceId, name);
      this.latchNamedTcpDisconnect(name, kind, nowMs);
      return;
    }
    this.latchPendingDisconnect(kind, interfaceId, nowMs);
  }

  private latchPendingDisconnect(
    kind: 'eof' | 'reset',
    interfaceId: number | null,
    nowMs: number,
  ): void {
    if (interfaceId == null) {
      return;
    }
    const knownName = this.interfaceIdToName.get(interfaceId);
    if (knownName) {
      this.latchNamedTcpDisconnect(knownName, kind, nowMs);
      this.pendingTcpDisconnects.delete(interfaceId);
      return;
    }
    this.pendingTcpDisconnects.set(interfaceId, { kind, atMs: nowMs });
  }

  private attachReconnectName(name: string, interfaceId: number | null, nowMs: number): void {
    this.prunePendingDisconnects(nowMs);
    if (interfaceId != null) {
      this.interfaceIdToName.set(interfaceId, name);
      const pending = this.pendingTcpDisconnects.get(interfaceId);
      if (pending) {
        this.latchNamedTcpDisconnect(name, pending.kind, nowMs);
        this.pendingTcpDisconnects.delete(interfaceId);
      }
      return;
    }
    if (this.pendingTcpDisconnects.size !== 1) {
      return;
    }
    const only = this.pendingTcpDisconnects.entries().next();
    if (only.done) {
      return;
    }
    const [onlyId, pending] = only.value;
    this.interfaceIdToName.set(onlyId, name);
    this.latchNamedTcpDisconnect(name, pending.kind, nowMs);
    this.pendingTcpDisconnects.delete(onlyId);
  }

  recordLine(line: string, nowMs = Date.now()): void {
    const plain = normalizeSidecarLogLine(line);
    if (plain.includes(TCP_CONNECT_FAILED_MARKER)) {
      const iface = parseTcpConnectFailedIface(line);
      if (iface && this.allowsInterface(iface)) {
        this.tcpConnectFailed.set(iface, nowMs);
      }
      return;
    }
    if (plain.includes(TCP_READ_EOF_MARKER)) {
      this.latchTcpDisconnectLine('eof', plain, nowMs);
      return;
    }
    if (plain.includes(TCP_READ_ERROR_MARKER)) {
      if (plain.includes('Connection reset by peer')) {
        this.latchTcpDisconnectLine('reset', plain, nowMs);
      }
      return;
    }
    if (plain.includes(TCP_RECONNECTING_MARKER)) {
      const name = parseSidecarNameField(plain);
      if (name) {
        this.attachReconnectName(name, parseSidecarInterfaceId(plain), nowMs);
      }
      return;
    }
    if (plain.includes(TX_QUEUE_DROP_MARKER)) {
      const iface = parseTxDropIface(line);
      if (iface && this.allowsInterface(iface)) {
        const drops = parseTxDropCount(line);
        this.txQueueDrops.set(iface, {
          count: drops ?? this.txQueueDrops.get(iface)?.count ?? 0,
          atMs: nowMs,
        });
      }
      return;
    }
    if (plain.includes(LINK_DELIVERY_TIMEOUT_MARKER)) {
      const dest = parseLinkDeliveryTimeoutDest(line);
      if (dest) {
        const prev = this.linkDeliveryTimeouts.get(dest);
        this.linkDeliveryTimeouts.set(dest, {
          count: (prev?.count ?? 0) + 1,
          atMs: nowMs,
        });
      }
      return;
    }
    if (plain.includes(LXMF_PATH_REQUEST_SATURATED_MARKER)) {
      this.transportSaturatedCount += 1;
      this.transportSaturatedAtMs = nowMs;
      return;
    }
    if (plain.includes(SLOW_TRANSPORT_QUERY_MARKER) && parseSlowTransportQuery(line)) {
      this.slowTransportQueryCount += 1;
      this.slowTransportQueryAtMs = nowMs;
      return;
    }
    const bleBondIface = parseBleBondRemovedIface(line);
    if (bleBondIface && this.allowsInterface(bleBondIface)) {
      this.bleBondRemoved.set(bleBondIface, nowMs);
      return;
    }
    const blePairingTimedOutIface = parseBlePairingTimedOutIface(line);
    if (blePairingTimedOutIface && this.allowsInterface(blePairingTimedOutIface)) {
      this.blePairingTimedOut.set(blePairingTimedOutIface, nowMs);
      // Timeout supersedes a prior PIN-dialog disconnect for this interface.
      this.blePairingInterrupted.delete(blePairingTimedOutIface);
    }
    const blePairingInterruptedIface = parseBlePairingInterruptedIface(line);
    if (blePairingInterruptedIface && this.allowsInterface(blePairingInterruptedIface)) {
      this.blePairingInterrupted.set(blePairingInterruptedIface, nowMs);
    }
  }

  /** Interface name latched from a `reconnecting in … name=` line for this sidecar `interface_id`. */
  interfaceNameForId(interfaceId: number): string | undefined {
    return this.interfaceIdToName.get(interfaceId);
  }

  /** Rate-limit repetitive TCP connect lines logged at debug level. */
  recordSuppressedLine(count = 1): void {
    this.suppressedCount += count;
  }

  /**
   * Drop TCP/TX and BLE latch issues for interfaces that are disabled or removed,
   * and remember the enabled set so later log lines cannot re-latch those names
   * (tcpConnectFailed, txQueueDrops, bleBondRemoved, blePairingTimedOut).
   * Stack-wide transport counters are left alone.
   */
  retainInterfaces(enabledNames: ReadonlySet<string>): void {
    this.enabledInterfaceScope = new Set(enabledNames);
    retainMapKeys(this.tcpConnectFailed, enabledNames);
    retainMapKeys(this.txQueueDrops, enabledNames);
    retainMapKeys(this.bleBondRemoved, enabledNames);
    retainMapKeys(this.blePairingTimedOut, enabledNames);
    retainMapKeys(this.blePairingInterrupted, enabledNames);
    retainMapKeys(this.tcpResetByPeer, enabledNames);
    retainMapKeys(this.tcpReadEof, enabledNames);
  }

  /**
   * Clear BLE bond-desync / pairing-timeout latches and TCP connect/RST/EOF latches after a
   * successful reconnect (interface reported online). TX drop counts are historical and stay.
   */
  clearInterfaceIssuesForOnlineInterfaces(onlineNames: ReadonlySet<string>): void {
    if (onlineNames.size === 0) return;
    for (const name of [...this.bleBondRemoved.keys()]) {
      if (onlineNames.has(name)) this.bleBondRemoved.delete(name);
    }
    for (const name of [...this.blePairingTimedOut.keys()]) {
      if (onlineNames.has(name)) this.blePairingTimedOut.delete(name);
    }
    for (const name of [...this.blePairingInterrupted.keys()]) {
      if (onlineNames.has(name)) this.blePairingInterrupted.delete(name);
    }
    for (const name of [...this.tcpConnectFailed.keys()]) {
      if (onlineNames.has(name)) this.tcpConnectFailed.delete(name);
    }
    for (const name of [...this.tcpResetByPeer.keys()]) {
      if (onlineNames.has(name)) this.tcpResetByPeer.delete(name);
    }
    for (const name of [...this.tcpReadEof.keys()]) {
      if (onlineNames.has(name)) this.tcpReadEof.delete(name);
    }
  }

  clear(): void {
    this.tcpConnectFailed.clear();
    this.txQueueDrops.clear();
    this.linkDeliveryTimeouts.clear();
    this.bleBondRemoved.clear();
    this.blePairingTimedOut.clear();
    this.blePairingInterrupted.clear();
    this.tcpResetByPeer.clear();
    this.tcpReadEof.clear();
    this.pendingTcpDisconnects.clear();
    this.interfaceIdToName.clear();
    this.transportSaturatedCount = 0;
    this.transportSaturatedAtMs = null;
    this.slowTransportQueryCount = 0;
    this.slowTransportQueryAtMs = null;
    this.suppressedCount = 0;
    this.enabledInterfaceScope = null;
  }

  /** @deprecated Prefer {@link clear}; kept for existing test call sites. */
  resetForTests(): void {
    this.clear();
  }

  private pruneStale(nowMs: number): void {
    pruneStaleMap(this.tcpConnectFailed, nowMs, (atMs) => atMs);
    pruneStaleMap(this.txQueueDrops, nowMs, (entry) => entry.atMs);
    pruneStaleMap(this.linkDeliveryTimeouts, nowMs, (entry) => entry.atMs);
    // Bond-removed no longer halts sidecar reconnect permanently — use the same
    // stale window as other interface issues so recovery clears the banner.
    pruneStaleMap(this.bleBondRemoved, nowMs, (atMs) => atMs);
    pruneStaleMap(this.blePairingTimedOut, nowMs, (atMs) => atMs);
    pruneStaleMap(this.blePairingInterrupted, nowMs, (atMs) => atMs);
    pruneStaleMap(this.tcpResetByPeer, nowMs, (atMs) => atMs);
    pruneStaleMap(this.tcpReadEof, nowMs, (atMs) => atMs);

    if (
      this.transportSaturatedAtMs != null &&
      nowMs - this.transportSaturatedAtMs > RETICULUM_INTERFACE_ISSUE_ALERT_STALE_MS
    ) {
      this.transportSaturatedCount = 0;
      this.transportSaturatedAtMs = null;
    }
    if (
      this.slowTransportQueryAtMs != null &&
      nowMs - this.slowTransportQueryAtMs > RETICULUM_INTERFACE_ISSUE_ALERT_STALE_MS
    ) {
      this.slowTransportQueryCount = 0;
      this.slowTransportQueryAtMs = null;
    }
  }

  /** Build alert from current maps without pruning. */
  peekAlert(): ReticulumInterfaceIssueAlert | null {
    const timestamps: number[] = [
      ...this.tcpConnectFailed.values(),
      ...[...this.txQueueDrops.values()].map((e) => e.atMs),
      ...[...this.linkDeliveryTimeouts.values()].map((e) => e.atMs),
      ...this.bleBondRemoved.values(),
      ...this.blePairingTimedOut.values(),
      ...this.blePairingInterrupted.values(),
      ...this.tcpResetByPeer.values(),
      ...this.tcpReadEof.values(),
    ];
    if (this.transportSaturatedAtMs != null) timestamps.push(this.transportSaturatedAtMs);
    if (this.slowTransportQueryAtMs != null) timestamps.push(this.slowTransportQueryAtMs);

    const lastAtMs = timestamps.length > 0 ? Math.max(...timestamps) : null;
    if (lastAtMs == null) {
      this.suppressedCount = 0;
      return null;
    }

    const tcpConnectFailed = [...this.tcpConnectFailed.keys()].sort((a, b) => a.localeCompare(b));
    const txQueueDrops = [...this.txQueueDrops.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, entry]) => ({ name, dropCount: entry.count }));
    const linkDeliveryTimeouts = [...this.linkDeliveryTimeouts.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([destinationHash, entry]) => ({ destinationHash, count: entry.count }));
    const bleBondRemoved = [...this.bleBondRemoved.keys()].sort((a, b) => a.localeCompare(b));
    const blePairingTimedOut = [...this.blePairingTimedOut.keys()].sort((a, b) =>
      a.localeCompare(b),
    );
    const blePairingInterrupted = [...this.blePairingInterrupted.keys()].sort((a, b) =>
      a.localeCompare(b),
    );
    const tcpResetByPeer = [...this.tcpResetByPeer.keys()].sort((a, b) => a.localeCompare(b));
    const tcpReadEof = [...this.tcpReadEof.keys()].sort((a, b) => a.localeCompare(b));

    if (
      tcpConnectFailed.length === 0 &&
      txQueueDrops.length === 0 &&
      linkDeliveryTimeouts.length === 0 &&
      bleBondRemoved.length === 0 &&
      blePairingTimedOut.length === 0 &&
      blePairingInterrupted.length === 0 &&
      tcpResetByPeer.length === 0 &&
      tcpReadEof.length === 0 &&
      this.transportSaturatedCount === 0 &&
      this.slowTransportQueryCount === 0
    ) {
      this.suppressedCount = 0;
      return null;
    }

    return {
      tcpConnectFailed,
      tcpResetByPeer,
      tcpReadEof,
      txQueueDrops,
      linkDeliveryTimeouts,
      bleBondRemoved,
      blePairingTimedOut,
      blePairingInterrupted,
      transportSaturatedCount: this.transportSaturatedCount,
      slowTransportQueryCount: this.slowTransportQueryCount,
      suppressedCount: this.suppressedCount,
      lastAtMs,
    };
  }

  getAlert(nowMs = Date.now()): ReticulumInterfaceIssueAlert | null {
    this.pruneStale(nowMs);
    return this.peekAlert();
  }
}

export function parseTcpConnectFailedIfaceForTests(line: string): string | null {
  return parseTcpConnectFailedIface(line);
}

export function parseTxDropIfaceForTests(line: string): string | null {
  return parseTxDropIface(line);
}

export function parseLinkDeliveryTimeoutDestForTests(line: string): string | null {
  return parseLinkDeliveryTimeoutDest(line);
}

export function parseBleBondRemovedIfaceForTests(line: string): string | null {
  return parseBleBondRemovedIface(line);
}

export function parseBlePairingTimedOutIfaceForTests(line: string): string | null {
  return parseBlePairingTimedOutIface(line);
}

export function parseBlePairingInterruptedIfaceForTests(line: string): string | null {
  return parseBlePairingInterruptedIface(line);
}
