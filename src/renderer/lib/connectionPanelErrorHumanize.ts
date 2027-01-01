import type { Translate } from '@/renderer/lib/translateTypes';
import {
  isMdnsConnectHost,
  parseConnectHostPort,
  stripConnectHostBrackets,
} from '@/shared/connectHost';
import type { BlePeripheralOwner } from '@/shared/electron-api.types';

import {
  extractGattBleErrorCode,
  gattBleErrorI18nKey,
  isMeshcoreSetupAbortError,
  isReticulumSidecarResolveErrorMessage,
} from './bleConnectErrors';
import { isDeviceChooserCancel } from './deviceChooserCancel';
import { asAppTranslationKey } from './i18nKeys';
import { isMeshcoreI18nKey } from './meshcore/meshcoreMessageI18n';
import {
  bleOwnerI18nKey,
  isBlePeripheralConflictErrorMessage,
  isBleScanBusyErrorMessage,
} from './reticulum/reticulumBleAdapterLease';
import type { MeshProtocol } from './types';

export function hostFromAddressInput(address: string): string {
  const raw = address.trim();
  if (!raw) return '';
  try {
    return stripConnectHostBrackets(
      new URL(raw.includes('://') ? raw : `http://${raw}`).hostname,
    ).toLowerCase();
  } catch (e: unknown) {
    console.debug('[renderer/lib/connectionPanelErrorHumanize] catch:', e);

    return stripConnectHostBrackets(parseConnectHostPort(raw, 80).host).toLowerCase();
  }
}

/** True only for *.local / meshtastic.local — not private IPs (do not use isLocalConnectHost; #610). */
export function isMeshtasticLocalAddress(address: string): boolean {
  return isMdnsConnectHost(hostFromAddressInput(address));
}

type RuntimePlatform = 'linux' | 'darwin' | 'win32' | 'unknown';

function runtimePlatform(): RuntimePlatform {
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Runtime guard protects external or callback-mutated state.
  if (typeof window !== 'undefined' && window.electronAPI.getPlatform) {
    const platform = window.electronAPI.getPlatform();
    if (platform === 'linux' || platform === 'darwin' || platform === 'win32') {
      return platform;
    }
    return 'unknown';
  }
  const ua = navigator.userAgent.toLowerCase();
  if (ua.includes('windows')) return 'win32';
  if (ua.includes('linux')) return 'linux';
  if (ua.includes('mac')) return 'darwin';
  return 'unknown';
}

export interface HumanizeSerialErrorOptions {
  /**
   * Other Mesh Client LoRa protocols that still report `isSerialConnected` for this
   * port (or any serial hold when the port is unknown). Prefer over "other app" copy.
   */
  inAppHolders?: readonly MeshProtocol[];
  /** The protocol of the connect that failed. */
  protocol?: MeshProtocol;
}

/** Localized “X still has a USB serial connection…” for connect errors and Connecting banners. */
export function inAppSerialHoldHint(holders: readonly MeshProtocol[], t: Translate): string {
  const names = holders
    .map((p) => t(`connectionPanel.bleOwner.${p}`))
    .filter((name) => typeof name === 'string' && name.length > 0);
  const protocols = names.length > 0 ? names.join(', ') : holders.join(', ');
  return t('connectionPanel.humanize.serial.inAppHoldHint', { protocols });
}

export function humanizeSerialError(
  err: unknown,
  t: Translate,
  options?: HumanizeSerialErrorOptions,
): string {
  if (isDeviceChooserCancel(err)) return '';
  const msg = err instanceof Error ? err.message : String(err);
  if (msg === 'meshcore.errors.serialNoAnswer' && options?.protocol !== 'meshtastic') {
    // MeshCore-specific: companion firmware ships as separate Bluetooth and USB builds.
    return t('connectionPanel.humanize.prefixedHint', {
      message: t(msg),
      hint: t('connectionPanel.humanize.serial.meshcoreUsbFirmwareHint'),
    });
  }
  if (isMeshcoreI18nKey(msg)) return t(asAppTranslationKey(msg));
  const platform = runtimePlatform();
  const inAppHolders = options?.inAppHolders ?? [];
  if (/access denied|permission|not allowed/i.test(msg)) {
    const hint =
      platform === 'win32'
        ? t('connectionPanel.humanize.serial.accessDeniedWindowsHint')
        : platform === 'linux'
          ? t('connectionPanel.humanize.serial.accessDeniedLinuxHint')
          : t('connectionPanel.humanize.serial.disconnectedHint');
    return t('connectionPanel.humanize.prefixedHint', { message: msg, hint });
  }
  // Chromium often reports EACCES/EBUSY as this generic string (no "access denied").
  if (/failed to open serial port/i.test(msg)) {
    if (inAppHolders.length > 0) {
      return t('connectionPanel.humanize.prefixedHint', {
        message: msg,
        hint: inAppSerialHoldHint(inAppHolders, t),
      });
    }
    const hint =
      platform === 'linux'
        ? t('connectionPanel.humanize.serial.openFailedLinuxHint')
        : platform === 'win32'
          ? t('connectionPanel.humanize.serial.openFailedWindowsHint')
          : t('connectionPanel.humanize.serial.openFailedGenericHint');
    return t('connectionPanel.humanize.prefixedHint', { message: msg, hint });
  }
  if (/multiple matching serial devices/i.test(msg)) {
    return t('connectionPanel.humanize.prefixedHint', {
      message: msg,
      hint: t('connectionPanel.humanize.serial.ambiguousMatchHint'),
    });
  }
  if (
    /no matching previously used serial|no previously granted serial|no port|not found|disconnected|device not found/i.test(
      msg,
    )
  ) {
    const hint = /no matching previously used serial|no previously granted serial/i.test(msg)
      ? t('connectionPanel.humanize.serial.noMatchHint')
      : t('connectionPanel.humanize.serial.disconnectedHint');
    return t('connectionPanel.humanize.prefixedHint', {
      message: msg,
      hint,
    });
  }
  if (/timed out/i.test(msg)) {
    return t('connectionPanel.humanize.prefixedHint', {
      message: msg,
      hint: t('connectionPanel.humanize.serial.timeoutHint'),
    });
  }
  if (/already open|locked stream|cannot cancel a locked/i.test(msg)) {
    if (inAppHolders.length > 0) {
      return t('connectionPanel.humanize.prefixedHint', {
        message: msg,
        hint: inAppSerialHoldHint(inAppHolders, t),
      });
    }
    return t('connectionPanel.humanize.prefixedHint', {
      message: msg,
      hint: t('connectionPanel.humanize.serial.portStillOpenHint'),
    });
  }
  return msg;
}

export function humanizeHttpError(address: string, err: unknown, t: Translate): string {
  // Same contract as humanizeBleError: intentional MeshCore setup supersede/cancel is not a
  // user-facing HTTP/TCP failure — do not attach Bonjour/LAN network hints.
  if (isMeshcoreSetupAbortError(err)) {
    return '';
  }
  const msg = err instanceof Error ? err.message : String(err);
  if (isMeshcoreI18nKey(msg)) return t(asAppTranslationKey(msg));
  // Bonjour / "try the IP" copy only for real mDNS hosts. Do not switch to isLocalConnectHost —
  // #610 did and showed meshtastic.local Bonjour advice for MeshCore TCP private IPs.
  const isMdns = isMeshtasticLocalAddress(address);
  const platform = runtimePlatform();
  const isWindows = platform === 'win32';
  if (/timed out|timeout|aborted/i.test(msg)) {
    const hint = isMdns
      ? isWindows
        ? t('connectionPanel.humanize.http.timeoutMdnsWindows')
        : t('connectionPanel.humanize.http.timeoutMdnsNonWindows')
      : t('connectionPanel.humanize.http.timeoutGeneric');
    return t('connectionPanel.humanize.prefixedHint', { message: msg, hint });
  }
  if (/401|403|unauthorized/i.test(msg)) {
    return t('connectionPanel.humanize.prefixedHint', {
      message: msg,
      hint: t('connectionPanel.humanize.http.unauthorizedHint'),
    });
  }
  if (/econnrefused|connection refused|failed to fetch|network/i.test(msg)) {
    return t('connectionPanel.humanize.prefixedHint', {
      message: msg,
      hint: t('connectionPanel.humanize.http.econnrefusedHint'),
    });
  }
  if (isMdns) {
    const suffix = isWindows
      ? t('connectionPanel.humanize.http.suffixMdnsWindows')
      : t('connectionPanel.humanize.http.suffixMdnsNonWindows');
    return t('connectionPanel.humanize.prefixedHint', { message: msg, hint: suffix });
  }
  return msg;
}

export function humanizeBleError(err: unknown, t: Translate): string {
  if (isMeshcoreSetupAbortError(err)) {
    return '';
  }
  const msg =
    err instanceof Error
      ? err.message
      : typeof err === 'string'
        ? err
        : (() => {
            try {
              return JSON.stringify(err);
            } catch (e: unknown) {
              console.debug('[renderer/lib/connectionPanelErrorHumanize] catch:', e);

              return String(err);
            }
          })();
  if (isMeshcoreI18nKey(msg)) {
    return t(asAppTranslationKey(msg));
  }
  const platform = runtimePlatform();
  const isWindows = platform === 'win32';
  // Sidecar latches scan/connect as refused (often tagged adapter_missing) while a wedged OS
  // Bluetooth call is outstanding; the adapter exists, so the generic code copy would mislead.
  if (/Bluetooth stack unresponsive/i.test(msg)) {
    return isWindows
      ? t('connectionPanel.humanize.ble.stackUnresponsiveWindowsRePair')
      : t('connectionPanel.humanize.ble.stackUnresponsiveGeneric');
  }
  // Main/proxy/renderer all refuse LoRa GATT while a Reticulum RNode heals a bad bond; the
  // block lasts until the RNode is fixed, so tell the user what to fix instead of "retry".
  if (/RNode bond recovery/i.test(msg)) {
    return t('connectionPanel.humanize.ble.rnodeBondRecoveryHold');
  }
  if (isReticulumSidecarResolveErrorMessage(msg)) {
    return humanizeReticulumSidecarError(msg, t);
  }
  const gattCode = extractGattBleErrorCode(err) ?? extractGattBleErrorCode(msg);
  if (gattCode) {
    const key = gattBleErrorI18nKey(gattCode);
    if (key) return t(key);
  }
  const isLinux = platform === 'linux';
  const isDarwin = platform === 'darwin';
  if (isBleScanBusyErrorMessage(msg)) {
    return t('connectionPanel.errors.ble.scan_busy');
  }
  if (isBlePeripheralConflictErrorMessage(msg)) {
    const ownerMatch = /already in use by (\S+)/i.exec(msg);
    const rawOwner = ownerMatch?.[1] ?? '';
    const ownerKey = rawOwner ? bleOwnerI18nKey(rawOwner as BlePeripheralOwner) : null;
    const ownerLabel = ownerKey ? t(asAppTranslationKey(ownerKey)) : t('common.unknown');
    return t('connectionPanel.humanize.ble.sameDeviceConflict', { owner: ownerLabel });
  }
  if (msg.includes('Bluetooth adapter not found') || msg.includes('adapter is not available')) {
    const hint = isWindows
      ? t('connectionPanel.humanize.ble.adapterWindowsHint')
      : t('connectionPanel.humanize.ble.adapterGenericHint');
    return t('connectionPanel.humanize.prefixedHint', { message: msg, hint });
  }
  if (/bluetoothctl not found|BlueZ D-Bus unavailable/i.test(msg)) {
    return t('connectionPanel.humanize.prefixedHint', {
      message: msg,
      hint: t('connectionPanel.humanize.ble.bluetoothctlMissingHint'),
    });
  }
  if (msg.includes('SecurityError') || msg.includes('not allowed to access')) {
    return t('connectionPanel.humanize.prefixedHint', {
      message: msg,
      hint: t('connectionPanel.humanize.ble.securityPermissionHint'),
    });
  }
  if (msg.includes('GATT Server is disconnected')) {
    return t('connectionPanel.humanize.prefixedHint', {
      message: msg,
      hint: t('connectionPanel.humanize.ble.gattDisconnectedHint'),
    });
  }
  if (msg.includes('GATT Error: Not supported')) {
    let enhanced = `${msg} ${t('connectionPanel.humanize.ble.gattNotSupportedBase')}`;
    if (isLinux) {
      enhanced += t('connectionPanel.humanize.ble.gattNotSupportedLinuxPin');
    }
    return enhanced;
  }
  if (err instanceof DOMException) {
    if (err.name === 'SecurityError') {
      let enhanced = t('connectionPanel.humanize.ble.authFailedBase', { message: err.message });
      if (isLinux) {
        enhanced += t('connectionPanel.humanize.ble.authFailedLinuxPin');
      }
      return enhanced;
    }
    if (err.name === 'NetworkError') {
      let enhanced = t('connectionPanel.humanize.ble.networkFailedBase', { message: err.message });
      if (isLinux) {
        enhanced += t('connectionPanel.humanize.ble.networkFailedLinuxHint');
      } else {
        enhanced += t('connectionPanel.humanize.ble.networkFailedNonLinuxHint');
      }
      return enhanced;
    }
  }
  if (msg.includes('Connection Error: Connection attempt failed')) {
    let enhanced = `${msg} ${t('connectionPanel.humanize.ble.connectionAttemptFailedBase')}`;
    if (isLinux) {
      enhanced += t('connectionPanel.humanize.ble.connectionAttemptFailedLinuxHint');
    }
    return enhanced;
  }
  if (/Bluetooth connected but MeshCore protocol handshake did not complete/i.test(msg)) {
    let enhanced = `${msg} ${t('connectionPanel.humanize.ble.meshcoreHandshakeHint')}`;
    if (isWindows) {
      enhanced += t('connectionPanel.humanize.ble.meshcoreHandshakeWindowsExtra');
    }
    return enhanced;
  }
  if (/Bluetooth connection timed out while opening MeshCore over Noble IPC/i.test(msg)) {
    let enhanced = `${msg} ${t('connectionPanel.humanize.ble.meshcoreHandshakeHint')}`;
    if (isWindows) {
      enhanced += t('connectionPanel.humanize.ble.meshcoreHandshakeWindowsExtra');
    }
    return enhanced;
  }
  if (/already in progress/i.test(msg)) {
    return t('connectionPanel.humanize.prefixedHint', {
      message: msg,
      hint: t('connectionPanel.humanize.ble.dualProtocolContentionHint'),
    });
  }
  if (
    isDarwin &&
    (/BLE connectAsync timed out/i.test(msg) ||
      /BLE peripheral not found/i.test(msg) ||
      /unknown peripheral/i.test(msg))
  ) {
    return t('connectionPanel.humanize.prefixedHint', {
      message: msg,
      hint: t('connectionPanel.humanize.ble.macWakeRecoveryHint'),
    });
  }
  return msg;
}

export function humanizeReticulumSidecarError(err: unknown, t: Translate): string {
  const msg = err instanceof Error ? err.message : String(err);
  if (msg.includes('RETICULUM_CARGO_MISSING') || /cargo.*not found/i.test(msg)) {
    return t('connectionPanel.reticulumSidecarCargoMissing');
  }
  if (
    msg.includes('RETICULUM_RNS_PATCH_MISSING') ||
    msg.includes('RETICULUM_RNS_PATCH_APPLY_FAILED')
  ) {
    return t('connectionPanel.reticulumSidecarPatchMissing');
  }
  if (msg.includes('RETICULUM_SIDECAR_BUNDLED_MISSING')) {
    return t('connectionPanel.reticulumSidecarBundledMissing');
  }
  if (
    msg.includes('RETICULUM_SIDECAR') ||
    msg.includes('sidecar binary not found') ||
    msg.includes('RETICULUM_CARGO_BUILD_FAILED')
  ) {
    if (msg.includes('RETICULUM_CARGO_BUILD_FAILED')) {
      return t('connectionPanel.reticulumSidecarStartFailed', { message: msg });
    }
    return t('connectionPanel.reticulumSidecarMissing');
  }
  return t('connectionPanel.reticulumSidecarStartFailed', { message: msg });
}
