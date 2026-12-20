/**
 * After Serial/BLE connect, read current node settings into the handle accumulator
 * and return a Radio-ready snapshot (MeshCore companion settings pattern for MeshCom).
 */

import { redactMeshcomSecretsInText } from '@/shared/meshcomCommandSecrets';

import { attachTypedPacketListener } from '../drivers/attachTypedPacketListener';
import type { MeshComDeviceHandle } from '../protocols/MeshComProtocol';
import {
  MESHCOM_BLE_SETTINGS_WAIT_MS,
  MESHCOM_SERIAL_INFO_BUDGET_MS,
  MESHCOM_SERIAL_INFO_COLLECT_MS,
  MESHCOM_SERIAL_POST_OPEN_SETTLE_MS,
  MESHCOM_SERIAL_WX_COLLECT_MS,
} from '../timeConstants';
import type { IdentityId } from '../types';
import { encodeMeshcomBleTimestamp, MESHCOM_BLE_HELLO } from './meshcomBleFrame';
import { collectMeshcomMheardStations } from './meshcomCollectMheardStations';
import {
  emptyMeshcomDeviceSettingsAccum,
  mergeMeshcomSerialInfoText,
  mergeMeshcomSerialWxText,
  type MeshcomDeviceSettingsSnapshot,
  snapshotMeshcomDeviceSettings,
} from './meshcomDeviceSettings';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function loadSendMeshcomDeviceCommand() {
  const { sendMeshcomDeviceCommand } = await import('./meshcomDeviceCommands');
  return sendMeshcomDeviceCommand;
}

function waitForBleConffin(handle: MeshComDeviceHandle, timeoutMs: number): Promise<void> {
  if (handle.deviceSettings.complete) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      const idx = handle.deviceSettingsWaiters.indexOf(onDone);
      if (idx >= 0) handle.deviceSettingsWaiters.splice(idx, 1);
      resolve();
    }, timeoutMs);
    const onDone = (): void => {
      clearTimeout(timer);
      resolve();
    };
    handle.deviceSettingsWaiters.push(onDone);
  });
}

const MESHCOM_SERIAL_INFO_LOG_SAMPLE_LINES = 8;
const MESHCOM_SERIAL_INFO_LOG_SAMPLE_CHARS = 120;

/** First lines of an unparsed `--info` burst, redacted and single-line, for support bundles. */
function meshcomSerialInfoLogSample(lines: string[]): string {
  if (lines.length === 0) return '';
  const sample = lines.slice(0, MESHCOM_SERIAL_INFO_LOG_SAMPLE_LINES).map((line) => {
    const redacted = redactMeshcomSecretsInText(line).replace(/\r\n|\r|\n/g, '\\n');
    return redacted.length > MESHCOM_SERIAL_INFO_LOG_SAMPLE_CHARS
      ? `${redacted.slice(0, MESHCOM_SERIAL_INFO_LOG_SAMPLE_CHARS)}…`
      : redacted;
  });
  return ` sample=${sample.join(' | ')}`;
}

function hasMeshcomSerialCallsign(handle: MeshComDeviceHandle): boolean {
  return Boolean(handle.deviceSettings.call?.trim());
}

/**
 * Send `--info` and wait one collect window, then merge all accumulated console lines.
 * Does not clear `lines` so a late reply from a prior attempt can still be merged.
 */
async function collectAndMergeSerialInfo(
  handle: MeshComDeviceHandle,
  lines: string[],
  sendMeshcomDeviceCommand: Awaited<ReturnType<typeof loadSendMeshcomDeviceCommand>>,
): Promise<void> {
  await sendMeshcomDeviceCommand(handle, '--info');
  await sleep(MESHCOM_SERIAL_INFO_COLLECT_MS);
  mergeMeshcomSerialInfoText(handle.deviceSettings, lines.join('\n'));
}

async function refreshViaSerialInfo(
  handle: MeshComDeviceHandle,
  identityId: IdentityId,
): Promise<MeshcomDeviceSettingsSnapshot> {
  handle.deviceSettings = emptyMeshcomDeviceSettingsAccum();
  const lines: string[] = [];
  const detach = attachTypedPacketListener(identityId, 'device_log', (payload) => {
    if (payload.source === 'meshcom-console' && typeof payload.message === 'string') {
      lines.push(payload.message);
    }
  });
  let mheard: MeshcomDeviceSettingsSnapshot['mheard'];
  try {
    const sendMeshcomDeviceCommand = await loadSendMeshcomDeviceCommand();
    // USB open often resets ESP32 via CP210x DTR; wait before the first `--info`.
    if (handle.transport === 'serial') {
      await sleep(MESHCOM_SERIAL_POST_OPEN_SETTLE_MS);
    }
    const deadline = Date.now() + MESHCOM_SERIAL_INFO_BUDGET_MS;
    let warnedEmpty = false;
    // A collect always sleeps the full window. Starting one the remaining
    // budget cannot cover overshoots the probe and looks like link death.
    while (
      !hasMeshcomSerialCallsign(handle) &&
      deadline - Date.now() >= MESHCOM_SERIAL_INFO_COLLECT_MS
    ) {
      await collectAndMergeSerialInfo(handle, lines, sendMeshcomDeviceCommand);
      if (hasMeshcomSerialCallsign(handle)) break;
      if (!warnedEmpty) {
        warnedEmpty = true;
        console.warn(
          `mcL1545 [refreshMeshcomDeviceSettings] serial --info empty (lines=${lines.length})${meshcomSerialInfoLogSample(lines)} — retrying until budget`,
        );
      }
    }
    if (!hasMeshcomSerialCallsign(handle)) {
      console.warn(
        `mcL1546 [refreshMeshcomDeviceSettings] serial --info still empty after budget (lines=${lines.length})${meshcomSerialInfoLogSample(lines)}`,
      );
    }
    lines.length = 0;
    // Serial HELLO-equivalent does not dump weather; pull `--wx` for Telemetry.
    await sendMeshcomDeviceCommand(handle, '--wx');
    await sleep(MESHCOM_SERIAL_WX_COLLECT_MS);
    mergeMeshcomSerialWxText(handle.deviceSettings, lines.join('\n'));
    lines.length = 0;
    const stations = await collectMeshcomMheardStations(handle, identityId);
    if (stations.length > 0) mheard = stations;
  } finally {
    detach();
  }
  // Do not mark complete without a callsign — Radio must not look "done" on boot noise only.
  handle.deviceSettings.complete = hasMeshcomSerialCallsign(handle);
  return snapshotMeshcomDeviceSettings(handle.deviceSettings, Date.now(), { mheard });
}

async function refreshViaBle(handle: MeshComDeviceHandle): Promise<MeshcomDeviceSettingsSnapshot> {
  // HELLO during connectGatt may have already filled settings; otherwise re-request.
  if (!handle.deviceSettings.complete && !handle.deviceSettings.call) {
    handle.deviceSettings = emptyMeshcomDeviceSettingsAccum();
    await handle.connection.write(MESHCOM_BLE_HELLO);
  }
  await waitForBleConffin(handle, MESHCOM_BLE_SETTINGS_WAIT_MS);
  const sendMeshcomDeviceCommand = await loadSendMeshcomDeviceCommand();
  if (!handle.deviceSettings.call) {
    // Fallback: `--info` returns TYP I over BLE even when HELLO burst was missed.
    // Clear the stale CONFFIN flag so the wait blocks for this response's CONFFIN.
    handle.deviceSettings.complete = false;
    await sendMeshcomDeviceCommand(handle, '--info');
    await waitForBleConffin(handle, MESHCOM_BLE_SETTINGS_WAIT_MS);
  }
  // Firmware expects a UTC timestamp packet after CONFFIN (phone_commands 0x20).
  try {
    const unixSecs = Math.floor(Date.now() / 1000);
    await handle.connection.write(encodeMeshcomBleTimestamp(unixSecs));
  } catch (e) {
    console.debug(
      '[refreshMeshcomDeviceSettings] BLE timestamp ' +
        (e instanceof Error ? e.message : String(e)),
    );
  }
  // Fresh weather (HELLO may omit W; Telemetry refresh always re-pulls via TYP W).
  await sendMeshcomDeviceCommand(handle, '--wx');
  await sleep(MESHCOM_SERIAL_WX_COLLECT_MS);
  handle.deviceSettings.complete = Boolean(handle.deviceSettings.call?.trim());
  return snapshotMeshcomDeviceSettings(handle.deviceSettings);
}

/** Coalesce concurrent refreshes per handle so a second click cannot wipe the accumulator. */
const refreshInFlightByHandle = new WeakMap<
  MeshComDeviceHandle,
  Promise<MeshcomDeviceSettingsSnapshot>
>();

/** Read node settings over Serial/NET Console (`--info` + `--wx` + `--mheard`) or BLE (`{HELLO}` / `--info` + timestamp + `--wx`). */
export function refreshMeshcomDeviceSettings(
  handle: MeshComDeviceHandle,
  identityId: IdentityId,
): Promise<MeshcomDeviceSettingsSnapshot> {
  const existing = refreshInFlightByHandle.get(handle);
  if (existing) return existing;

  // Register before any await so a second caller joins this promise (not a competing refresh).
  const holder: { promise?: Promise<MeshcomDeviceSettingsSnapshot> } = {};
  holder.promise = (async (): Promise<MeshcomDeviceSettingsSnapshot> => {
    try {
      if (handle.transport === 'serial' || handle.transport === 'netconsole') {
        return await refreshViaSerialInfo(handle, identityId);
      }
      if (handle.transport === 'ble') {
        return await refreshViaBle(handle);
      }
      throw new Error('MeshCom device settings require Serial, BLE, or NET Console');
    } finally {
      if (refreshInFlightByHandle.get(handle) === holder.promise) {
        refreshInFlightByHandle.delete(handle);
      }
    }
  })();
  refreshInFlightByHandle.set(handle, holder.promise);
  return holder.promise;
}
