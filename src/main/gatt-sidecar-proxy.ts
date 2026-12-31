/**
 * Main-process proxy: Electron IPC ↔ reticulum-sidecar GATT HTTP/WS.
 * Replaces NobleBleManager as the LoRa BLE transport owner.
 */

import { EventEmitter } from 'events';
import WebSocket from 'ws';

import {
  sanitizeForConsoleEcho,
  sanitizeForLogSink,
  sanitizeLogMessage,
} from './sanitize-log-message';

/** Electron-side GATT session slot (MeshCom is distinct from MeshCore for coexistence). */
export type GattSessionProfile = 'meshtastic' | 'meshcore' | 'meshcom';

/** Sidecar BLE wire profile — MeshCom uses the same NUS pipe as MeshCore. */
export type GattWireProfile = 'meshtastic' | 'meshcore';

export function isGattSessionProfile(value: unknown): value is GattSessionProfile {
  return value === 'meshtastic' || value === 'meshcore' || value === 'meshcom';
}

/** Map a session slot to the sidecar scan/connect profile. */
export function gattWireProfileFromSession(sessionId: GattSessionProfile): GattWireProfile {
  return sessionId === 'meshtastic' ? 'meshtastic' : 'meshcore';
}

export interface GattDiscoveredDevice {
  deviceId: string;
  deviceName: string;
  rssi?: number | null;
  address?: string | null;
}

export type GattConnectResult = { ok: true } | { ok: false; error: string; code?: string };

export type GattPairStateResult =
  { ok: true; paired: boolean } | { ok: false; code: string; error: string };

export type GattPairResult = { ok: true } | { ok: false; code: string; error: string };

export type GattStartScanResult =
  | { ok: true }
  | { ok: false; code: 'scan_busy'; owner: string }
  | { ok: false; code: string; error: string };

interface LiveSession {
  port: number;
  authToken: string;
  reservationId: symbol;
  sidecarSessionId: string;
  profile: GattSessionProfile;
  address: string;
  /** Scan-time RSSI captured at connect — CoreBluetooth often has no live GATT RSSI. */
  seedRssi: number | null;
  ws: WebSocket | null;
  rssiPoll: ReturnType<typeof setInterval> | null;
}

interface ConnectionReservation {
  profile: GattSessionProfile;
  address: string;
  port: number;
  authToken: string | null;
  sidecarSessionId: string | null;
  cleaningUp: boolean;
  cleanupAttempts: number;
  cleanupTimer: ReturnType<typeof setTimeout> | null;
}

/** Match Connection panel host-link meter poll cadence. */
const GATT_RSSI_POLL_MS = 4_000;
/** Default HTTP budget — disconnect/quit must not hang behind a long connect/scan. */
const GATT_HTTP_TIMEOUT_MS = 3_000;
/** Connect / scan may include an unfiltered discovery sleep (~8s) plus GATT open. */
const GATT_HTTP_LONG_TIMEOUT_MS = 45_000;
/** Sidecar bounds the whole pair flow at 60s (Windows WinRT and Linux BlueZ). Keep headroom
 *  above that so the sidecar answers (e.g. `connect_timeout`) before the proxy aborts. */
const GATT_HTTP_PAIR_TIMEOUT_MS = 70_000;
/** Linux interactive pairing includes PIN typing; sidecar bounds that flow at 120s. */
const GATT_HTTP_INTERACTIVE_PAIR_TIMEOUT_MS = 130_000;
/** Sidecar bounds WinRT pair-state / unpair at 10s. */
const GATT_HTTP_PAIR_STATE_TIMEOUT_MS = 12_000;
/** Hard ceiling for quit-time disconnectAll. */
const GATT_DISCONNECT_ALL_BUDGET_MS = 2_000;
/**
 * Cap remote DELETE/probe retries when the peripheral is gone (power loss).
 * Without a bound, MAC stays reserved forever and reconnect hits mac_conflict.
 */
const GATT_CLEANUP_MAX_ATTEMPTS = 8;

/**
 * Code for a thrown GATT connect failure. `RETICULUM_*` errors come from sidecar resolve/build
 * (missing binary, cargo, patch overlays) — retrying BLE or power-cycling cannot fix those.
 */
export function gattConnectFailureCode(error: string): string {
  return /\bRETICULUM_[A-Z_]+/.test(error) ? 'sidecar_down' : 'connect_timeout';
}

/** `AbortSignal.timeout` rejects with `TimeoutError` ("aborted due to timeout"). */
function isHttpTimeoutError(err: unknown): boolean {
  return (
    err instanceof Error &&
    (err.name === 'TimeoutError' || /aborted due to timeout/i.test(err.message))
  );
}

/**
 * undici reports every network failure as `TypeError: fetch failed`; the actionable code
 * (ECONNREFUSED, UND_ERR_SOCKET, …) only lives on `err.cause`.
 */
export function fetchErrorDetail(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  const cause = err instanceof Error ? err.cause : undefined;
  if (!cause || typeof cause !== 'object') return message;
  const code = (cause as { code?: unknown }).code;
  const causeMessage = cause instanceof Error ? cause.message : '';
  const parts = [message];
  if (typeof code === 'string' && code) parts.push(`code=${code}`);
  if (causeMessage && causeMessage !== message) parts.push(`cause=${causeMessage}`);
  return parts.join(' ');
}

function unknownMessage(value: unknown, fallback: string): string {
  if (typeof value === 'string' && value) return value;
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return String(value);
  }
  if (value instanceof Error && value.message) return value.message;
  return fallback;
}

export function isPeripheralNotFoundMessage(message: string): boolean {
  return /\bperipheral\b.*\bnot found\b|\bscan first\b/i.test(message);
}

function wsDataToUtf8(data: WebSocket.RawData | string): string {
  if (typeof data === 'string') return data;
  if (Buffer.isBuffer(data)) return data.toString('utf8');
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  return Buffer.from(data).toString('utf8');
}

export class GattSidecarProxy extends EventEmitter {
  private port = 0;
  private authToken: string | null = null;
  private sidecarGeneration = 0;
  private readonly sessions = new Map<GattSessionProfile, LiveSession>();
  private readonly connectAttempts = new Map<GattSessionProfile, symbol>();
  private readonly reservations = new Map<symbol, ConnectionReservation>();
  /** Scan-time RSSI by deviceId/address — CoreBluetooth often has no live RSSI after GATT open. */
  private readonly lastScanRssiById = new Map<string, number>();
  /** AbortControllers for in-flight `startScan` HTTP so Cancel does not wait out the long timeout. */
  private readonly scanAbortBySession = new Map<GattSessionProfile, AbortController>();
  private ensureFn: (() => Promise<number>) | null = null;
  private connectionGuard: ((sessionId: GattSessionProfile, address: string) => void) | null = null;
  /** While true, LoRa GATT scan/connect are blocked so RNode owns CoreBluetooth alone. */
  private rnodeBondRecoveryExclusive = false;
  private rnodeBondRecoveryExclusiveTimer: ReturnType<typeof setTimeout> | null = null;
  /** App quit latch: remote cleanup failures release locally instead of probing/retrying. */
  private quitting = false;

  private rememberScanRssi(
    deviceId: string,
    address: string | null | undefined,
    rssi: number,
  ): void {
    if (!Number.isFinite(rssi)) return;
    for (const id of [deviceId, address]) {
      if (typeof id !== 'string' || !id.trim()) continue;
      const key = id.trim().toLowerCase();
      this.lastScanRssiById.set(key, rssi);
      const compact = key.replace(/[^0-9a-f]/g, '');
      if (compact.length >= 12 && compact !== key) this.lastScanRssiById.set(compact, rssi);
    }
  }

  private scanRssiFor(address: string): number | null {
    const key = address.trim().toLowerCase();
    if (!key) return null;
    return (
      this.lastScanRssiById.get(key) ??
      this.lastScanRssiById.get(key.replace(/[^0-9a-f]/g, '')) ??
      null
    );
  }

  setQuitting(): void {
    this.quitting = true;
  }

  /** Wire ensure callback (starts sidecar for BLE-light, returns HTTP port). */
  setEnsureSidecar(fn: () => Promise<number>): void {
    this.ensureFn = fn;
  }

  setConnectionGuard(guard: (sessionId: GattSessionProfile, address: string) => void): void {
    this.connectionGuard = guard;
  }

  /**
   * Block LoRa GATT scan/connect while RNode recovers from CoreBluetooth Peer-removed /
   * LTK desync (exclusive dual-central pause). Healthy online RNode must NOT hold this —
   * MeshCore/Meshtastic BLE coexist on different MACs in the same sidecar.
   * Auto-clears after 10 minutes so a stuck latch cannot brick MeshCore/Meshtastic forever.
   */
  setRnodeBondRecoveryExclusive(active: boolean): void {
    if (this.rnodeBondRecoveryExclusiveTimer) {
      clearTimeout(this.rnodeBondRecoveryExclusiveTimer);
      this.rnodeBondRecoveryExclusiveTimer = null;
    }
    const wasExclusive = this.rnodeBondRecoveryExclusive;
    this.rnodeBondRecoveryExclusive = active;
    if (active) {
      this.rnodeBondRecoveryExclusiveTimer = setTimeout(() => {
        this.rnodeBondRecoveryExclusiveTimer = null;
        this.rnodeBondRecoveryExclusive = false;
        void this.clearSidecarBondRecoveryHold();
        console.debug('[GATT] rnodeBondRecoveryExclusive auto-cleared after 10m');
        this.emit('rnodeBondRecoveryCleared');
      }, 10 * 60_000);
    } else {
      void this.clearSidecarBondRecoveryHold();
      if (wasExclusive) this.emit('rnodeBondRecoveryCleared');
    }
  }

  /**
   * Best-effort clear of the sidecar bond-recovery hold.
   * Never starts the sidecar — during quit `port` is already 0 and ensurePort would
   * respawn reticulum mid-exit (Disconnect & Quit appears to hang).
   */
  private async clearSidecarBondRecoveryHold(): Promise<void> {
    if (this.port <= 0 || this.quitting) {
      return;
    }
    try {
      await this.jsonFetch(
        '/api/v1/gatt/clear-bond-recovery',
        { method: 'POST', body: '{}' },
        { timeoutMs: GATT_HTTP_TIMEOUT_MS, port: this.port },
      );
    } catch (err) {
      console.debug(
        '[GATT] clearSidecarBondRecoveryHold failed:',
        sanitizeLogMessage(fetchErrorDetail(err)),
      );
    }
  }

  isRnodeBondRecoveryExclusive(): boolean {
    return this.rnodeBondRecoveryExclusive;
  }

  getConnections(): { mac: string; owner: `gatt:${GattSessionProfile}` }[] {
    return [...this.reservations.values()].map(({ profile, address }) => ({
      mac: address,
      owner: `gatt:${profile}`,
    }));
  }

  private async ensurePort(): Promise<number> {
    if (this.port > 0) return this.port;
    if (!this.ensureFn) {
      throw new Error('gatt sidecar ensure not configured');
    }
    const generation = this.sidecarGeneration;
    const port = await this.ensureFn();
    if (generation !== this.sidecarGeneration) {
      if (this.port === port) this.port = 0;
      throw new Error('gatt sidecar exited during startup');
    }
    this.port = port;
    return port;
  }

  /** Called when sidecar reports a new authenticated localhost endpoint after restart. */
  setPort(port: number, authToken: string): void {
    if (port > 0 && !authToken) {
      throw new Error('gatt sidecar authentication token is required');
    }
    this.port = port;
    this.authToken = port > 0 ? authToken : null;
  }

  /**
   * Sidecar process died — drop cached port and local sessions so the next GATT
   * op re-runs ensureForBle() instead of fetch-failing against a dead port.
   */
  invalidateAfterSidecarExit(): void {
    this.port = 0;
    this.authToken = null;
    this.sidecarGeneration += 1;
    this.connectAttempts.clear();
    for (const id of this.reservations.keys()) this.releaseReservation(id);
    const ids = [...this.sessions.keys()];
    for (const sessionId of ids) {
      this.clearLocalSession(sessionId);
      this.emit('disconnected', { sessionId });
    }
  }

  private baseUrl(port: number): string {
    return `http://127.0.0.1:${port}`;
  }

  private authorizationHeader(authToken = this.authToken): string {
    if (!authToken) {
      throw new Error('gatt sidecar authentication is unavailable');
    }
    return `Bearer ${authToken}`;
  }

  private async jsonFetch(
    path: string,
    init?: RequestInit,
    opts?: { timeoutMs?: number; port?: number; authToken?: string; signal?: AbortSignal },
  ): Promise<{ status: number; body: Record<string, unknown> }> {
    const port = opts?.port ?? (await this.ensurePort());
    const headers = new Headers(init?.headers);
    headers.set('content-type', 'application/json');
    headers.set('authorization', this.authorizationHeader(opts?.authToken));
    const timeoutMs = opts?.timeoutMs ?? GATT_HTTP_TIMEOUT_MS;
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const signal =
      opts?.signal != null ? AbortSignal.any([timeoutSignal, opts.signal]) : timeoutSignal;
    const res = await fetch(`${this.baseUrl(port)}${path}`, {
      ...init,
      headers,
      signal,
    });
    let body: Record<string, unknown> = {};
    try {
      const parsed: unknown = await res.json();
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        body = parsed as Record<string, unknown>;
      }
    } catch (e: unknown) {
      console.debug(
        '[main/gatt-sidecar-proxy] catch:',
        sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
      );
    }
    return { status: res.status, body };
  }

  private emitIssue(code: string, message: string, sessionId?: GattSessionProfile): void {
    // Sidecar WS/HTTP `code`/`message` are untrusted; use CodeQL-recognized barriers.
    const safeCode = sanitizeForLogSink(code);
    const safeMessage = sanitizeForLogSink(message);
    // Peripheral not advertising (radio off / out of range) is expected; keep error for real faults.
    const log = isPeripheralNotFoundMessage(safeMessage) ? console.warn : console.error;
    log(sanitizeForConsoleEcho(`[GATT:${sessionId ?? 'all'}] ${safeCode}: ${safeMessage}`)); // log-filter-ok session-scoped: LogPanel matches [GATT:meshtastic]/[GATT:all]/[GATT:meshcore]/[GATT:meshcom] explicitly
    this.emit('issue', { sessionId, code: safeCode, message: safeMessage });
  }

  async startScan(
    sessionId: GattSessionProfile,
    opts?: { timeoutSecs?: number },
  ): Promise<GattStartScanResult> {
    if (this.rnodeBondRecoveryExclusive) {
      return { ok: false, code: 'scan_busy', owner: 'rnode_bond_recovery' };
    }
    // A rejected or overlapping same-session scan must not replace the controller
    // that stopScan uses to abort the fetch still in flight.
    if (this.scanAbortBySession.has(sessionId)) {
      return { ok: false, code: 'scan_busy', owner: sessionId };
    }
    const mode = gattWireProfileFromSession(sessionId);
    const timeoutSecs = Math.max(1, Math.min(30, Math.round(opts?.timeoutSecs ?? 8)));
    const abort = new AbortController();
    this.scanAbortBySession.set(sessionId, abort);
    try {
      const { status, body } = await this.jsonFetch(
        `/api/v1/gatt/scan?mode=${mode}&timeout_secs=${timeoutSecs}`,
        undefined,
        { timeoutMs: GATT_HTTP_LONG_TIMEOUT_MS, signal: abort.signal },
      );
      // Cancel may land after the HTTP body arrives but before we emit devices — treat as abort.
      if (abort.signal.aborted) {
        console.debug('[main/gatt-sidecar-proxy] startScan aborted after fetch');
        return { ok: true };
      }
      if (status < 200 || status >= 300 || body.ok !== true) {
        const code = typeof body.code === 'string' ? body.code : 'internal';
        if (code === 'scan_busy') {
          return {
            ok: false,
            code: 'scan_busy',
            owner: typeof body.owner === 'string' ? body.owner : 'unknown',
          };
        }
        const error = unknownMessage(body.error, 'scan failed');
        this.emitIssue(code, error, sessionId);
        return { ok: false, code, error };
      }
      const devices = Array.isArray(body.devices) ? body.devices : [];
      for (const raw of devices) {
        if (!raw || typeof raw !== 'object') continue;
        const d = raw as Record<string, unknown>;
        const address = typeof d.address === 'string' ? d.address : '';
        if (!address) continue;
        const rssi = typeof d.rssi === 'number' ? d.rssi : null;
        const device: GattDiscoveredDevice = {
          deviceId: address,
          deviceName: typeof d.name === 'string' && d.name ? d.name : address,
          rssi,
          address,
        };
        if (rssi != null) this.rememberScanRssi(address, address, rssi);
        this.emit('deviceDiscovered', device);
      }
      // Do not synthesize adapterState here — every reconnect scan was resetting MeshCore's
      // BLE reconnect budget (poweredOn → handleConnectionLost) into an infinite retry loop.
      return { ok: true };
    } catch (e: unknown) {
      // Cancel aborted the fetch — treat as a clean empty success (UI already cleared).
      if (abort.signal.aborted) {
        console.debug(
          '[main/gatt-sidecar-proxy] startScan aborted ' +
            sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
        );
        return { ok: true };
      }
      const error = unknownMessage(e instanceof Error ? e.message : e, 'scan failed');
      this.emitIssue('internal', error, sessionId);
      return { ok: false, code: 'internal', error };
    } finally {
      if (this.scanAbortBySession.get(sessionId) === abort) {
        this.scanAbortBySession.delete(sessionId);
      }
    }
  }

  async stopScan(sessionId: GattSessionProfile): Promise<void> {
    if (!isGattSessionProfile(sessionId)) {
      throw new Error(`gatt stopScan: invalid session ${String(sessionId)}`);
    }
    const abort = this.scanAbortBySession.get(sessionId);
    // /scan/stop is process-global. Post it only when this session actually
    // aborted an in-flight scan; otherwise it wakes another owner's scan.
    if (!abort) return;
    abort.abort();
    try {
      await this.jsonFetch('/api/v1/gatt/scan/stop', { method: 'POST' }, { timeoutMs: 3_000 });
    } catch (e: unknown) {
      console.debug(
        '[main/gatt-sidecar-proxy] stopScan ' +
          sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
      );
    }
  }

  async connect(sessionId: GattSessionProfile, peripheralId: string): Promise<GattConnectResult> {
    if (this.rnodeBondRecoveryExclusive) {
      return {
        ok: false,
        error: 'RNode bond recovery holds the Bluetooth adapter',
        code: 'rnode_bond_recovery',
      };
    }
    this.connectionGuard?.(sessionId, peripheralId);
    void this.disconnect(sessionId);
    const attempt = Symbol();
    this.connectAttempts.set(sessionId, attempt);
    const reservation: ConnectionReservation = {
      profile: sessionId,
      address: peripheralId,
      port: 0,
      authToken: null,
      sidecarSessionId: null,
      cleaningUp: false,
      cleanupAttempts: 0,
      cleanupTimer: null,
    };
    this.reservations.set(attempt, reservation);
    const isCurrent = () => this.connectAttempts.get(sessionId) === attempt;
    const cancelled: GattConnectResult = {
      ok: false,
      error: 'BLE connect cancelled',
      code: 'connect_aborted',
    };
    const wireProfile = gattWireProfileFromSession(sessionId);
    try {
      const port = await this.ensurePort();
      if (!isCurrent()) return cancelled;
      reservation.port = port;
      reservation.authToken = this.authToken;
      const { status, body } = await this.jsonFetch(
        '/api/v1/gatt/sessions',
        {
          method: 'POST',
          body: JSON.stringify({ profile: wireProfile, address: peripheralId }),
        },
        { timeoutMs: GATT_HTTP_LONG_TIMEOUT_MS, port },
      );
      if (typeof body.sessionId === 'string') reservation.sidecarSessionId = body.sessionId;
      if (!isCurrent()) {
        this.beginRemoteCleanup(attempt);
        return cancelled;
      }
      if (status < 200 || status >= 300 || body.ok !== true || typeof body.sessionId !== 'string') {
        this.beginRemoteCleanup(attempt);
        const code = typeof body.code === 'string' ? body.code : 'connect_timeout';
        const error = unknownMessage(body.error, 'connect failed');
        this.emitIssue(code, error, sessionId);
        this.emit('connect-aborted', { sessionId, message: error });
        return { ok: false, error, code };
      }
      const sidecarSessionId = body.sessionId;
      const authToken = reservation.authToken;
      if (!authToken) throw new Error('gatt sidecar authentication is unavailable');
      const { ws, ready } = this.openSessionWs(port, authToken, sidecarSessionId, sessionId);
      const seedRssi = this.scanRssiFor(peripheralId);
      this.sessions.set(sessionId, {
        port,
        authToken,
        reservationId: attempt,
        sidecarSessionId,
        profile: sessionId,
        address: peripheralId,
        seedRssi,
        ws,
        rssiPoll: null,
      });
      await ready;
      if (!isCurrent() || this.sessions.get(sessionId)?.ws !== ws) return cancelled;
      if (seedRssi != null) {
        this.emit('linkRssi', { sessionId, rssi: seedRssi });
      }
      this.startRssiPoll(sessionId);
      this.emit('connected', { sessionId });
      return { ok: true };
    } catch (e) {
      console.debug(
        '[main/gatt-sidecar-proxy] catch:',
        sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
      );

      // A cancelled attempt must not send errors into its replacement's reconnect loop.
      if (!isCurrent()) return cancelled;
      this.clearLocalSession(sessionId);
      this.beginRemoteCleanup(attempt);
      const error = unknownMessage(e, 'connect failed');
      this.emit('connect-aborted', { sessionId, message: error });
      return { ok: false, error, code: gattConnectFailureCode(error) };
    } finally {
      if (isCurrent()) {
        this.connectAttempts.delete(sessionId);
      }
      if (!reservation.sidecarSessionId) this.releaseReservation(attempt);
    }
  }

  private pairFailure(
    body: Record<string, unknown>,
    fallback: string,
  ): { ok: false; code: string; error: string } {
    return {
      ok: false,
      code: typeof body.code === 'string' ? sanitizeForLogSink(body.code) : 'internal',
      error: sanitizeForLogSink(unknownMessage(body.error, fallback)),
    };
  }

  /**
   * Read-only BLE adapter probe for the connection troubleshooter. Never starts the sidecar:
   * when none is running it reports `sidecar_not_running` instead of spawning one.
   */
  async adapterAvailability(): Promise<{ ok: boolean; code: string }> {
    if (this.port <= 0) return { ok: false, code: 'sidecar_not_running' };
    try {
      const { status, body } = await this.jsonFetch('/api/v1/gatt/availability', undefined, {
        timeoutMs: GATT_HTTP_PAIR_STATE_TIMEOUT_MS,
      });
      if (status >= 200 && status < 300 && body.available === true) {
        return { ok: true, code: 'ble_adapter_ready' };
      }
      return {
        ok: false,
        code: typeof body.code === 'string' ? body.code : 'ble_adapter_unavailable',
      };
    } catch (err) {
      console.debug(
        '[main/gatt-sidecar-proxy] adapter availability failed: %s',
        sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
      );
      return { ok: false, code: 'sidecar_unavailable' };
    }
  }

  /** Windows in-app pairing: does the OS hold a bond for this radio? */
  async pairState(address: string): Promise<GattPairStateResult> {
    try {
      const { status, body } = await this.jsonFetch(
        `/api/v1/gatt/pair-state?address=${encodeURIComponent(address)}`,
        undefined,
        { timeoutMs: GATT_HTTP_PAIR_STATE_TIMEOUT_MS },
      );
      if (status >= 200 && status < 300 && body.ok === true && typeof body.paired === 'boolean') {
        return { ok: true, paired: body.paired };
      }
      return this.pairFailure(body, 'pair state failed');
    } catch (err) {
      // A hung pair-state call is the same wedge as a hung connect. Surface it as
      // connect_timeout so the panel can stop instead of calling connect.
      if (isHttpTimeoutError(err)) {
        console.warn('mcL0029 [GATT] pair-state timed out');
        return { ok: false, code: 'connect_timeout', error: 'pair state timed out' };
      }
      throw err;
    }
  }

  /** Windows in-app pairing with a user-entered PIN. The PIN is never logged. */
  async pair(address: string, pin: string, attempt?: string): Promise<GattPairResult> {
    try {
      const interactive = pin === '' && typeof attempt === 'string' && attempt.length > 0;
      const { status, body } = await this.jsonFetch(
        '/api/v1/gatt/pair',
        { method: 'POST', body: JSON.stringify({ address, pin, attempt }) },
        {
          timeoutMs: interactive
            ? GATT_HTTP_INTERACTIVE_PAIR_TIMEOUT_MS
            : GATT_HTTP_PAIR_TIMEOUT_MS,
        },
      );
      if (status >= 200 && status < 300 && body.ok === true) return { ok: true };
      return this.pairFailure(body, 'pairing failed');
    } catch (err) {
      // The sidecar bounds the whole pair flow below this HTTP budget; a timeout here means the
      // sidecar is wedged, which is a reachability failure, not a rejected PIN.
      if (isHttpTimeoutError(err)) {
        console.warn('mcL1600 [GATT] pairing timed out');
        return { ok: false, code: 'connect_timeout', error: 'pairing timed out' };
      }
      throw err;
    }
  }

  /** Linux: answer a pairing that is waiting for its PIN. An empty PIN cancels it. */
  async submitPairPin(address: string, pin: string, attempt: string): Promise<GattPairResult> {
    const { status, body } = await this.jsonFetch(
      '/api/v1/gatt/pair/pin',
      { method: 'POST', body: JSON.stringify({ address, pin, attempt }) },
      { timeoutMs: GATT_HTTP_PAIR_STATE_TIMEOUT_MS },
    );
    if (status >= 200 && status < 300 && body.ok === true) return { ok: true };
    return this.pairFailure(body, 'PIN submit failed');
  }

  async unpair(address: string): Promise<GattPairResult> {
    const { status, body } = await this.jsonFetch(
      '/api/v1/gatt/unpair',
      { method: 'POST', body: JSON.stringify({ address }) },
      { timeoutMs: GATT_HTTP_PAIR_STATE_TIMEOUT_MS },
    );
    if (status >= 200 && status < 300 && body.ok === true) return { ok: true };
    return this.pairFailure(body, 'unpair failed');
  }

  private startRssiPoll(sessionId: GattSessionProfile): void {
    const live = this.sessions.get(sessionId);
    if (!live || live.rssiPoll) return;
    const tick = () => {
      void this.getRssi(sessionId).then((rssi) => {
        if (rssi == null || this.sessions.get(sessionId) !== live) return;
        this.emit('linkRssi', { sessionId, rssi });
      });
    };
    tick();
    live.rssiPoll = setInterval(tick, GATT_RSSI_POLL_MS);
  }

  private stopRssiPoll(sessionId: GattSessionProfile): void {
    const live = this.sessions.get(sessionId);
    if (!live?.rssiPoll) return;
    clearInterval(live.rssiPoll);
    live.rssiPoll = null;
  }

  private openSessionWs(
    port: number,
    authToken: string,
    sidecarSessionId: string,
    sessionId: GattSessionProfile,
  ): { ws: WebSocket; ready: Promise<void> } {
    const ws = new WebSocket(
      `ws://127.0.0.1:${port}/api/v1/gatt/sessions/${sidecarSessionId}/events`,
      {
        handshakeTimeout: GATT_HTTP_TIMEOUT_MS,
        headers: { Authorization: this.authorizationHeader(authToken) },
      },
    );
    const isCurrent = () => this.sessions.get(sessionId)?.ws === ws;
    const disconnected = () => {
      if (!isCurrent()) return;
      const reservationId = this.sessions.get(sessionId)!.reservationId;
      this.clearLocalSession(sessionId);
      this.beginRemoteCleanup(reservationId);
      this.emit('disconnected', { sessionId });
    };
    // Keep an error listener after the handshake: an unhandled ws error reaches
    // Electron's app-wide crash handler, including close() while still connecting.
    ws.on('error', (error) => {
      if (!isCurrent()) return;
      this.emitIssue('internal', error.message, sessionId);
      disconnected();
    });
    const ready = new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        ws.off('open', opened);
        ws.off('error', failed);
        ws.off('close', closed);
      };
      const opened = () => {
        cleanup();
        resolve();
      };
      const failed = (error: Error) => {
        cleanup();
        reject(error);
      };
      const closed = () => {
        failed(new Error('GATT event socket closed before opening'));
      };
      ws.once('open', opened);
      ws.once('error', failed);
      ws.once('close', closed);
    });
    ws.on('message', (data) => {
      if (!isCurrent()) return;
      try {
        const text = wsDataToUtf8(data);
        const ev = JSON.parse(text) as {
          type?: string;
          payload?: Record<string, unknown>;
          data_b64?: string;
          reason?: string;
          code?: string;
          message?: string;
          rssi?: number;
          mtu?: number;
        };
        // Events may be tagged { type, payload } or flat GattSessionEvent serde.
        const type = ev.type;
        const payload = (ev.payload ?? ev) as Record<string, unknown>;
        if (type === 'bytes' || payload.data_b64) {
          const b64 = unknownMessage(payload.data_b64, '');
          const bytes = Uint8Array.from(Buffer.from(b64, 'base64'));
          this.emit('fromRadio', { sessionId, bytes });
        } else if (type === 'disconnected') {
          disconnected();
        } else if (type === 'rssi' && typeof payload.rssi === 'number') {
          this.emit('linkRssi', { sessionId, rssi: payload.rssi });
        } else if (type === 'error') {
          const code = unknownMessage(payload.code, 'internal');
          const message = unknownMessage(payload.message, 'gatt error');
          this.emitIssue(code, message, sessionId);
        }
      } catch (e) {
        console.warn(
          'mcL0030 [GATT] ws parse failed:',
          sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
        );
      }
    });
    ws.on('close', disconnected);
    return { ws, ready };
  }

  private clearLocalSession(sessionId: GattSessionProfile): void {
    this.stopRssiPoll(sessionId);
    const live = this.sessions.get(sessionId);
    if (!live) return;
    this.sessions.delete(sessionId);
    try {
      if (live.ws?.readyState === WebSocket.CONNECTING) live.ws.terminate();
      else live.ws?.close();
    } catch (e: unknown) {
      console.debug(
        '[main/gatt-sidecar-proxy] catch:',
        sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
      );
    }
  }

  disconnect(sessionId: GattSessionProfile): Promise<void> {
    this.connectAttempts.delete(sessionId);
    const live = this.sessions.get(sessionId);
    if (!live) return Promise.resolve();
    // Drop local session first so UI Disconnect / quit are not blocked on sidecar BLE teardown.
    this.clearLocalSession(sessionId);
    this.emit('disconnected', { sessionId });
    this.beginRemoteCleanup(live.reservationId);
    return Promise.resolve();
  }

  private releaseReservation(id: symbol): void {
    const reservation = this.reservations.get(id);
    if (reservation?.cleanupTimer) clearTimeout(reservation.cleanupTimer);
    this.reservations.delete(id);
  }

  private beginRemoteCleanup(id: symbol): void {
    const reservation = this.reservations.get(id);
    if (!reservation?.sidecarSessionId || reservation.cleaningUp) return;
    reservation.cleaningUp = true;
    void this.reconcileRemoteSession(id);
  }

  private async reconcileRemoteSession(id: symbol): Promise<void> {
    const reservation = this.reservations.get(id);
    if (!reservation?.sidecarSessionId) return;
    reservation.cleanupAttempts += 1;
    const { port, authToken, sidecarSessionId } = reservation;
    if (!authToken) {
      this.releaseReservation(id);
      return;
    }
    // Pin teardown to the process that created the session; cleanup must not start
    // a new sidecar or send an old session id to a replacement process.
    try {
      const { status, body } = await this.jsonFetch(
        `/api/v1/gatt/sessions/${sidecarSessionId}`,
        { method: 'DELETE' },
        { timeoutMs: GATT_HTTP_TIMEOUT_MS, port, authToken },
      );
      if (
        (status >= 200 && status < 300 && body.ok === true) ||
        body.code === 'session_not_found'
      ) {
        this.releaseReservation(id);
        return;
      }
    } catch (e) {
      if (this.quitting) {
        // Sidecar is going down with the app; probing/retrying only adds quit-time noise and
        // the OS releases the BLE link when the sidecar process exits.
        console.debug(
          '[GATT] disconnect request failed during quit — releasing locally:',
          sanitizeLogMessage(fetchErrorDetail(e)),
        );
        this.releaseReservation(id);
        return;
      }
      console.debug('[GATT] disconnect request failed:', sanitizeLogMessage(fetchErrorDetail(e)));
    }
    if (!this.reservations.has(id)) return;
    try {
      const { body } = await this.jsonFetch(
        `/api/v1/gatt/sessions/${sidecarSessionId}/connected`,
        undefined,
        { timeoutMs: GATT_HTTP_TIMEOUT_MS, port, authToken },
      );
      if (body.connected === false) {
        this.releaseReservation(id);
        return;
      }
    } catch (e) {
      console.debug('[GATT] disconnect probe failed:', sanitizeLogMessage(fetchErrorDetail(e)));
    }
    if (!this.reservations.has(id)) return;
    // Dead peripheral (power loss): DELETE/probe can hang. Cap retries so the
    // main-process MAC reservation is released. Sidecar same-profile reclaim on
    // the next connect clears any orphaned session that survived failed DELETEs.
    if (reservation.cleanupAttempts >= GATT_CLEANUP_MAX_ATTEMPTS) {
      console.warn(
        'mcL0031 [GATT] abandoning remote cleanup after',
        reservation.cleanupAttempts,
        'attempts:',
        sanitizeLogMessage(`${reservation.profile} ${reservation.address}`),
      );
      this.releaseReservation(id);
      return;
    }
    // Keep the MAC reserved until teardown is confirmed; another protocol must
    // not claim a peripheral whose OS connection is still being released.
    reservation.cleanupTimer = setTimeout(() => {
      reservation.cleanupTimer = null;
      void this.reconcileRemoteSession(id);
    }, GATT_RSSI_POLL_MS);
    reservation.cleanupTimer.unref();
  }

  async isConnected(sessionId: GattSessionProfile): Promise<boolean> {
    const live = this.sessions.get(sessionId);
    if (!live) return false;
    try {
      const { body } = await this.jsonFetch(
        `/api/v1/gatt/sessions/${live.sidecarSessionId}/connected`,
        undefined,
        { timeoutMs: GATT_HTTP_TIMEOUT_MS, port: live.port, authToken: live.authToken },
      );
      return this.sessions.get(sessionId) === live && body.connected === true;
    } catch (e: unknown) {
      console.debug(
        '[main/gatt-sidecar-proxy] catch:',
        sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
      );

      return false;
    }
  }

  async toRadio(sessionId: GattSessionProfile, bytes: Uint8Array): Promise<void> {
    const live = this.sessions.get(sessionId);
    if (!live) {
      throw new Error(`gatt session ${sessionId} not connected`);
    }
    const data_b64 = Buffer.from(bytes).toString('base64');
    const { status, body } = await this.jsonFetch(
      `/api/v1/gatt/sessions/${live.sidecarSessionId}/write`,
      {
        method: 'POST',
        body: JSON.stringify({ data_b64 }),
      },
      { timeoutMs: GATT_HTTP_TIMEOUT_MS, port: live.port, authToken: live.authToken },
    );
    if (status < 200 || status >= 300 || body.ok !== true) {
      const code = typeof body.code === 'string' ? body.code : 'write_failed';
      const error = unknownMessage(body.error, 'write failed');
      this.emitIssue(code, error, sessionId);
      throw new Error(error);
    }
  }

  async getRssi(sessionId: GattSessionProfile): Promise<number | null> {
    const live = this.sessions.get(sessionId);
    if (!live) return null;
    try {
      const { body } = await this.jsonFetch(
        `/api/v1/gatt/sessions/${live.sidecarSessionId}/rssi`,
        undefined,
        { timeoutMs: GATT_HTTP_TIMEOUT_MS, port: live.port, authToken: live.authToken },
      );
      if (typeof body.rssi === 'number') {
        live.seedRssi = body.rssi;
        return body.rssi;
      }
    } catch (e: unknown) {
      console.debug(
        '[main/gatt-sidecar-proxy] catch:',
        sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
      );
    }
    // CoreBluetooth often omits live RSSI on a connected peripheral — use last scan sample.
    return this.scanRssiFor(live.address) ?? live.seedRssi;
  }

  /** Disconnect all LoRa GATT sessions (app quit). */
  async disconnectAll(): Promise<void> {
    const ids = [...new Set([...this.connectAttempts.keys(), ...this.sessions.keys()])];
    if (ids.length === 0) return;
    await Promise.race([
      Promise.allSettled(ids.map((id) => this.disconnect(id))),
      new Promise<void>((resolve) => {
        setTimeout(resolve, GATT_DISCONNECT_ALL_BUDGET_MS);
      }),
    ]);
    // Ensure polls/WS are gone even if DELETE timed out in the race.
    for (const id of ids) {
      if (this.sessions.has(id)) {
        this.clearLocalSession(id);
        this.emit('disconnected', { sessionId: id });
      }
    }
  }

  /**
   * Drop LoRa sessions and the sidecar btleplug CBCentralManager so RNode bond
   * recovery is the only CoreBluetooth central in-process.
   */
  async releaseBleCentral(): Promise<void> {
    const alreadyExclusive = this.rnodeBondRecoveryExclusive;
    this.setRnodeBondRecoveryExclusive(true);
    // Refreshing the exclusive timer while already holding must not thrash disconnectAll.
    if (alreadyExclusive) {
      return;
    }
    await this.disconnectAll();
    // Do not ensurePort() — during quit the sidecar is already stopped (port=0) and
    // starting it again blocks Disconnect & Quit.
    if (this.port <= 0) {
      return;
    }
    try {
      await this.jsonFetch(
        '/api/v1/gatt/release-central',
        { method: 'POST', body: '{}' },
        { timeoutMs: GATT_HTTP_LONG_TIMEOUT_MS, port: this.port },
      );
    } catch (err) {
      console.debug('[GATT] releaseBleCentral failed:', sanitizeLogMessage(fetchErrorDetail(err)));
    }
  }
}

export const gattSidecarProxy = new GattSidecarProxy();
