import { ipcMain } from 'electron';

import type { GattPairResult, GattPairStateResult, GattSidecarProxy } from '../gatt-sidecar-proxy';
import { sanitizeLogMessage } from '../sanitize-log-message';
import type { assertIpcSender as AssertIpcSender } from '../validate-ipc-sender';

const PAIRING_PIN_RE = /^\d{4,6}$/;
const MAX_PERIPHERAL_ID_LENGTH = 64;
const PAIRING_ATTEMPT_RE = /^[A-Za-z0-9-]{1,64}$/;
/** Cancels remembered for pairs still waiting on the scan lease. */
const MAX_CANCELLED_ATTEMPTS = 32;

export interface GattPairingIpcDeps {
  proxy: Pick<
    GattSidecarProxy,
    'pairState' | 'pair' | 'submitPairPin' | 'unpair' | 'isRnodeBondRecoveryExclusive'
  >;
  /** Serialize with GATT scans/connects (`bleCoexistenceCoordinator.withScan('gatt', …)`). */
  withGattScan: <T>(operation: () => Promise<T>) => Promise<T>;
  isQuitting: () => boolean;
  /** Injected: this module ships as a sibling bundle and must not carry its own copy. */
  assertIpcSender: typeof AssertIpcSender;
  platform?: () => NodeJS.Platform;
}

interface Failure {
  ok: false;
  code: string;
  error: string;
}

function failure(code: string, error: string): Failure {
  return { ok: false, code, error };
}

function validPeripheralId(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_PERIPHERAL_ID_LENGTH) {
    return false;
  }
  // Hex with optional `:` / `-` only. Reject dotted MACs (`aa.bb…`) so reservation keys match
  // the sidecar MAC parser (and the old Linux BlueZ `isMacAddress` check).
  for (const ch of value) {
    if (
      (ch >= '0' && ch <= '9') ||
      (ch >= 'a' && ch <= 'f') ||
      (ch >= 'A' && ch <= 'F') ||
      ch === ':' ||
      ch === '-'
    ) {
      continue;
    }
    return false;
  }
  return true;
}

/**
 * Register in-app BLE pairing IPC (`gatt:pair-state`, `gatt:pair`, `gatt:pair-pin`,
 * `gatt:unpair`) for Windows (WinRT) and Linux (BlueZ via the sidecar). The PIN is validated here and forwarded to the
 * sidecar; it is never logged.
 */
export function registerGattPairingIpcHandlers(deps: GattPairingIpcDeps): void {
  const platform = deps.platform ?? (() => process.platform);
  const assertIpcSender: typeof AssertIpcSender = deps.assertIpcSender;

  const precheck = (channel: string, peripheralId: unknown): Failure | null => {
    // OS-specific: macOS CoreBluetooth shows its own pairing dialog; Windows (WinRT) and Linux
    // (BlueZ agent in the sidecar) need mesh-client to drive PIN pairing.
    const current = platform();
    if (current !== 'win32' && current !== 'linux') {
      return failure('unsupported', 'in-app Bluetooth pairing is only used on Windows and Linux');
    }
    if (!validPeripheralId(peripheralId)) {
      throw new Error(`${channel}: peripheralId must be a non-empty string`);
    }
    if (deps.isQuitting()) return failure('app_quitting', 'App is quitting');
    if (deps.proxy.isRnodeBondRecoveryExclusive()) {
      return failure('rnode_bond_recovery', 'RNode bond recovery holds the Bluetooth adapter');
    }
    return null;
  };

  const cancelledAttempts = new Set<string>();
  // Scoped to the radio, so a cancel cannot stop another radio's queued pair.
  const cancelKey = (peripheralId: string, attempt: string) => `${peripheralId}\n${attempt}`;

  const validAttempt = (value: unknown): value is string =>
    typeof value === 'string' && PAIRING_ATTEMPT_RE.test(value);

  const run = async <T extends GattPairResult | GattPairStateResult>(
    channel: string,
    peripheralId: string,
    operation: () => Promise<T>,
  ): Promise<T | Failure> => {
    try {
      return await deps.withGattScan(operation);
    } catch (err) {
      const message = sanitizeLogMessage(err instanceof Error ? err.message : String(err));
      console.warn(
        `mcL0156 [main] ${channel} failed: peripheral=${sanitizeLogMessage(peripheralId)} message=${message}`,
      );
      // Matched by name: `instanceof` does not hold across separate bundles.
      const busy = err instanceof Error && err.name === 'BleScanBusyError';
      return failure(busy ? 'scan_busy' : 'internal', message);
    }
  };

  ipcMain.handle('gatt:pair-state', async (event, peripheralId: unknown) => {
    assertIpcSender(event, 'gatt:pair-state');
    const blocked = precheck('gatt:pair-state', peripheralId);
    if (blocked) return blocked;
    const id = peripheralId as string;
    return run('gatt:pair-state', id, () => deps.proxy.pairState(id));
  });

  ipcMain.handle('gatt:pair', async (event, peripheralId: unknown, ...args: unknown[]) => {
    assertIpcSender(event, 'gatt:pair');
    const blocked = precheck('gatt:pair', peripheralId);
    if (blocked) return blocked;
    const [pin, attempt] = args;
    // OS-specific: on Linux an empty PIN starts pairing and `gatt:pair-pin` supplies it once the radio shows it.
    const interactive = pin === '' && platform() === 'linux';
    if (typeof pin !== 'string' || (!interactive && !PAIRING_PIN_RE.test(pin))) {
      return failure('invalid_pin', 'pairing PIN must be 4 to 6 digits');
    }
    if (interactive && !validAttempt(attempt)) {
      return failure('invalid_attempt', 'interactive pairing needs an attempt id');
    }
    const id = peripheralId as string;
    console.debug(`[main] gatt:pair: peripheral=${sanitizeLogMessage(id)}`);
    const attemptId = interactive ? (attempt as string) : undefined;
    return run('gatt:pair', id, async () => {
      // A cancel can arrive while this pair is still queued, before the sidecar knows about it.
      if (attemptId && cancelledAttempts.delete(cancelKey(id, attemptId))) {
        return failure('connect_timeout', 'pairing was cancelled');
      }
      return deps.proxy.pair(id, pin, attemptId);
    });
  });

  // Outside `run`: the pairing being answered already holds the scan lease.
  ipcMain.handle('gatt:pair-pin', async (event, peripheralId: unknown, ...args: unknown[]) => {
    assertIpcSender(event, 'gatt:pair-pin');
    const blocked = precheck('gatt:pair-pin', peripheralId);
    if (blocked) return blocked;
    const [pin, attempt] = args;
    if (typeof pin !== 'string' || (pin !== '' && !PAIRING_PIN_RE.test(pin))) {
      return failure('invalid_pin', 'pairing PIN must be 4 to 6 digits');
    }
    if (!validAttempt(attempt)) {
      return failure('invalid_attempt', 'PIN submission needs an attempt id');
    }
    if (pin === '') {
      cancelledAttempts.add(cancelKey(peripheralId as string, attempt));
      const oldest = cancelledAttempts.values().next().value;
      if (cancelledAttempts.size > MAX_CANCELLED_ATTEMPTS && oldest !== undefined) {
        cancelledAttempts.delete(oldest);
      }
    }
    try {
      return await deps.proxy.submitPairPin(peripheralId as string, pin, attempt);
    } catch (err) {
      const message = sanitizeLogMessage(err instanceof Error ? err.message : String(err));
      console.debug(`[main] gatt:pair-pin failed: ${message}`);
      return failure('internal', message);
    }
  });

  ipcMain.handle('gatt:unpair', async (event, peripheralId: unknown) => {
    assertIpcSender(event, 'gatt:unpair');
    const blocked = precheck('gatt:unpair', peripheralId);
    if (blocked) return blocked;
    const id = peripheralId as string;
    console.debug(`[main] gatt:unpair: peripheral=${sanitizeLogMessage(id)}`);
    return run('gatt:unpair', id, () => deps.proxy.unpair(id));
  });
}
