import { useEffect, useRef } from 'react';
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

  useEffect(() => {
    let cancelled = false;

    const checkProtocol = async (proto: MeshProtocol) => {
      const state = deviceStateByProtocol[proto];
      const capabilities = capabilitiesByProtocol[proto];
      const { status, firmwareVersion } = state;
      if (status !== 'configured' || !firmwareVersion || !capabilities.hasFirmwareUpdateCheck) {
        return;
      }

      onResult(proto, { phase: 'checking' });
      try {
        const release = await selectByProtocol(fetchLatestReleaseByProtocol, proto)();
        if (cancelled) return;
        const updateAvailable = isUpdateAvailable(capabilities, firmwareVersion, release);
        onResult(
          proto,
          updateAvailable
            ? {
                phase: 'update-available',
                latestVersion: release.version,
                releaseUrl: release.releaseUrl,
              }
            : {
                phase: 'up-to-date',
                latestVersion: release.version,
                releaseUrl: release.releaseUrl,
              },
        );
        // Toast only for the active protocol so switching radios still notifies without stacking
        // toasts for every configured radio at once.
        if (
          proto === activeProtocol &&
          updateAvailable &&
          !toastShownRef.current[proto] &&
          readDismissedFirmwareVersion(proto) !== release.version
        ) {
          toastShownRef.current[proto] = true;
          addToast(t('toasts.firmwareAvailable', { version: release.version }), 'warning', 8000, {
            action: {
              label: t('toasts.firmwareDismiss'),
              onClick: () => {
                dismissFirmwareVersion(proto, release.version);
              },
            },
          });
        }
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
        onResult(proto, { phase: 'error' });
      }
    };

    for (const proto of REGISTERED_MESH_PROTOCOLS) {
      void checkProtocol(proto);
    }

    return () => {
      cancelled = true;
    };
  }, [deviceStateByProtocol, capabilitiesByProtocol, activeProtocol, onResult, addToast, t]);

  useEffect(() => {
    for (const proto of REGISTERED_MESH_PROTOCOLS) {
      if (deviceStateByProtocol[proto].status === 'disconnected') {
        onResult(proto, { phase: 'idle' });
        toastShownRef.current[proto] = false;
      }
    }
  }, [deviceStateByProtocol, onResult]);

  return null;
}
