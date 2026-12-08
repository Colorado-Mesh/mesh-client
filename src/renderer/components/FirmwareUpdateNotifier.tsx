import { useEffect, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';

import { protocolRecord, selectByProtocol } from '@/renderer/lib/appProtocolSelect';
import {
  fetchLatestMeshComRelease,
  fetchLatestMeshCoreRelease,
  fetchLatestMeshtasticRelease,
  type FirmwareCheckResult,
  isFirmwareCheckTimeoutError,
  meshComFirmwareUpdateAvailable,
  meshCoreFirmwareUpdateAvailable,
  semverGt,
} from '@/renderer/lib/firmwareCheck';
import {
  dismissFirmwareVersion,
  readDismissedFirmwareVersion,
} from '@/renderer/lib/firmwareUpdateDismiss';
import type { ProtocolCapabilities } from '@/renderer/lib/radio/BaseRadioProvider';
import type { DeviceState, MeshProtocol } from '@/renderer/lib/types';
import { REGISTERED_MESH_PROTOCOLS } from '@/renderer/lib/types';

import { useToast } from './Toast';

const fetchLatestReleaseByProtocol = protocolRecord(
  fetchLatestMeshtasticRelease,
  fetchLatestMeshCoreRelease,
  fetchLatestMeshCoreRelease,
  fetchLatestMeshComRelease,
);

function isUpdateAvailable(
  capabilities: ProtocolCapabilities,
  firmwareVersion: string,
  release: { version: string; publishedAt?: Date },
): boolean {
  // MeshCom also sets prefersDeviceOwnerLongNameInHeader — check before MeshCore.
  if (capabilities.hasMeshcomDeviceCommands) {
    return meshComFirmwareUpdateAvailable(firmwareVersion, release.version, release.publishedAt);
  }
  if (capabilities.prefersDeviceOwnerLongNameInHeader) {
    return meshCoreFirmwareUpdateAvailable(firmwareVersion, {
      version: release.version,
      publishedAt: release.publishedAt ?? new Date(0),
    });
  }
  return semverGt(release.version, firmwareVersion);
}

/** Only the fields that decide whether a check should run — not transient battery/etc. */
function firmwareCheckIdentityKey(
  deviceStateByProtocol: Record<MeshProtocol, DeviceState>,
  capabilitiesByProtocol: Record<MeshProtocol, ProtocolCapabilities>,
): string {
  return REGISTERED_MESH_PROTOCOLS.map((proto) => {
    const state = deviceStateByProtocol[proto];
    const capabilities = capabilitiesByProtocol[proto];
    return [
      proto,
      state.status,
      state.firmwareVersion ?? '',
      capabilities.hasFirmwareUpdateCheck ? '1' : '0',
    ].join(':');
  }).join('|');
}

function firmwareStatusKey(deviceStateByProtocol: Record<MeshProtocol, DeviceState>): string {
  return REGISTERED_MESH_PROTOCOLS.map(
    (proto) => `${proto}:${deviceStateByProtocol[proto].status}`,
  ).join('|');
}

export interface FirmwareUpdateNotifierProps {
  deviceStateByProtocol: Record<MeshProtocol, DeviceState>;
  capabilitiesByProtocol: Record<MeshProtocol, ProtocolCapabilities>;
  activeProtocol: MeshProtocol;
  /** Results are keyed by protocol so Connection never shows a stale cross-protocol check. */
  onResult: (protocol: MeshProtocol, r: FirmwareCheckResult) => void;
}

/** Check upstream firmware for every configured radio; toast only for the active protocol. */
export function FirmwareUpdateNotifier({
  deviceStateByProtocol,
  capabilitiesByProtocol,
  activeProtocol,
  onResult,
}: FirmwareUpdateNotifierProps) {
  const { t } = useTranslation();
  const { addToast } = useToast();
  // One latch per protocol. A shared boolean let MeshCore's toast suppress Meshtastic's.
  const toastShownRef = useRef<Partial<Record<MeshProtocol, boolean>>>({});
  const lastResultRef = useRef<Partial<Record<MeshProtocol, FirmwareCheckResult>>>({});

  const checkKey = useMemo(
    () => firmwareCheckIdentityKey(deviceStateByProtocol, capabilitiesByProtocol),
    [deviceStateByProtocol, capabilitiesByProtocol],
  );
  const statusKey = useMemo(
    () => firmwareStatusKey(deviceStateByProtocol),
    [deviceStateByProtocol],
  );

  useEffect(() => {
    let cancelled = false;
    // Closure matches this checkKey render — do not depend on the full DeviceState object.
    const states = deviceStateByProtocol;
    const caps = capabilitiesByProtocol;

    const report = (proto: MeshProtocol, result: FirmwareCheckResult) => {
      lastResultRef.current[proto] = result;
      onResult(proto, result);
    };

    const maybeToast = (proto: MeshProtocol, result: FirmwareCheckResult) => {
      const latestVersion = result.latestVersion;
      if (
        proto !== activeProtocol ||
        result.phase !== 'update-available' ||
        !latestVersion ||
        toastShownRef.current[proto] ||
        readDismissedFirmwareVersion(proto) === latestVersion
      ) {
        return;
      }
      toastShownRef.current[proto] = true;
      addToast(t('toasts.firmwareAvailable', { version: latestVersion }), 'warning', 8000, {
        action: {
          label: t('toasts.firmwareDismiss'),
          onClick: () => {
            dismissFirmwareVersion(proto, latestVersion);
          },
        },
      });
    };

    const checkProtocol = async (proto: MeshProtocol) => {
      const state = states[proto];
      const capabilities = caps[proto];
      const { status, firmwareVersion } = state;
      if (status !== 'configured' || !firmwareVersion || !capabilities.hasFirmwareUpdateCheck) {
        return;
      }

      // Keep an existing update-available badge while a re-check is in flight.
      if (lastResultRef.current[proto]?.phase !== 'update-available') {
        report(proto, { phase: 'checking' });
      }
      try {
        const release = await selectByProtocol(fetchLatestReleaseByProtocol, proto)();
        if (cancelled) return;
        const updateAvailable = isUpdateAvailable(capabilities, firmwareVersion, release);
        const result: FirmwareCheckResult = updateAvailable
          ? {
              phase: 'update-available',
              latestVersion: release.version,
              releaseUrl: release.releaseUrl,
            }
          : {
              phase: 'up-to-date',
              latestVersion: release.version,
              releaseUrl: release.releaseUrl,
            };
        report(proto, result);
        maybeToast(proto, result);
      } catch (err: unknown) {
        if (cancelled) {
          // catch-no-log-ok unmounted before fetch settled
          return;
        }
        const log = isFirmwareCheckTimeoutError(err) ? console.debug : console.warn;
        log(
          '[FirmwareUpdateNotifier] check failed:',
          err instanceof Error ? err.message : String(err),
        );
        // Preserve a known update while offline / transient fetch failures.
        if (lastResultRef.current[proto]?.phase !== 'update-available') {
          report(proto, { phase: 'error' });
        }
      }
    };

    for (const proto of REGISTERED_MESH_PROTOCOLS) {
      void checkProtocol(proto);
    }

    return () => {
      cancelled = true;
    };
    // Switching radios toasts from lastResultRef below — do not re-fetch on activeProtocol alone.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- checkKey is the stable identity
  }, [checkKey, onResult, addToast, t]);

  // When the user switches radios, toast for the newly active protocol if we already know an update.
  useEffect(() => {
    const result = lastResultRef.current[activeProtocol];
    const latestVersion = result?.latestVersion;
    if (
      result?.phase !== 'update-available' ||
      !latestVersion ||
      toastShownRef.current[activeProtocol] ||
      readDismissedFirmwareVersion(activeProtocol) === latestVersion
    ) {
      return;
    }
    toastShownRef.current[activeProtocol] = true;
    addToast(t('toasts.firmwareAvailable', { version: latestVersion }), 'warning', 8000, {
      action: {
        label: t('toasts.firmwareDismiss'),
        onClick: () => {
          dismissFirmwareVersion(activeProtocol, latestVersion);
        },
      },
    });
  }, [activeProtocol, addToast, t]);

  useEffect(() => {
    for (const proto of REGISTERED_MESH_PROTOCOLS) {
      if (deviceStateByProtocol[proto].status !== 'disconnected') continue;
      if (lastResultRef.current[proto]?.phase === 'idle') continue;
      const idle = { phase: 'idle' as const };
      lastResultRef.current[proto] = idle;
      onResult(proto, idle);
      toastShownRef.current[proto] = false;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- statusKey tracks disconnect transitions
  }, [statusKey, onResult]);

  return null;
}
