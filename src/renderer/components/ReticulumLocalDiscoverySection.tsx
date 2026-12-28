import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useProfileScanOwnershipVersion } from '@/renderer/hooks/useProfileScanOwnershipVersion';
import { useRegionalProfileSelection } from '@/renderer/hooks/useRegionalProfileSelection';
import { useReticulumProfileScan } from '@/renderer/hooks/useReticulumProfileScan';
import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';
import {
  fetchReticulumScanInterfaces,
  recoverPendingReticulumScans,
  type ReticulumRnodeScanInterface,
  reticulumScanSnapshotFromInterface,
} from '@/renderer/lib/radioProfileScan/reticulumScan';
import { hasActiveProfileScan } from '@/renderer/lib/radioProfileScan/scanOwnership';
import { restartReticulumStack } from '@/renderer/lib/reticulum/restartReticulumStack';
import { invalidateReticulumInterfacesCache } from '@/renderer/lib/reticulum/reticulumSidecarReads';
import { regionalScanProfilesForProtocol } from '@/shared/regionalProfiles/catalog';

import { DEFAULT_SCAN_DWELL_SECS, SteppedProfileScanPanel } from './SteppedProfileScanPanel';
import { SELECT_BOX_SM_CLASS } from './ui/formClasses';

const proxyGet = (apiPath: string) => window.electronAPI.reticulum.proxyGet(apiPath);
const proxyPut = (apiPath: string, body: unknown) =>
  window.electronAPI.reticulum.proxyPut(apiPath, body);

export function ReticulumLocalDiscoverySection({
  sidecarApiReady,
  sidecarRunning,
}: {
  sidecarApiReady: boolean;
  sidecarRunning: boolean;
}) {
  const { t } = useTranslation();
  const ownershipVersion = useProfileScanOwnershipVersion();
  const profiles = useMemo(() => regionalScanProfilesForProtocol('reticulum'), []);
  const selection = useRegionalProfileSelection(profiles);
  const [interfaces, setInterfaces] = useState<ReticulumRnodeScanInterface[] | null>(null);
  const [interfacesError, setInterfacesError] = useState<string | null>(null);
  const [recoveryError, setRecoveryError] = useState<string | null>(null);
  const [recoverySkipped, setRecoverySkipped] = useState<string[]>([]);
  const [selectedInterfaceId, setSelectedInterfaceId] = useState('');
  const [dwellSecs, setDwellSecs] = useState<number>(DEFAULT_SCAN_DWELL_SECS);
  const activate = useCallback(async (opts?: { suppressAnnounces?: boolean }) => {
    const result = await restartReticulumStack({
      onRefresh: () => {
        invalidateReticulumInterfacesCache();
        return Promise.resolve();
      },
      logTag: 'ReticulumProfileScan',
      suppressAnnounces: opts?.suppressAnnounces,
    });
    if (!result.ok) throw new Error(result.message);
    if (!result.restarted) throw new Error('Reticulum stack is not running');
  }, []);
  const scan = useReticulumProfileScan({
    proxyGet,
    proxyPut,
    activate,
    resetKey: selectedInterfaceId,
    scanActive: sidecarRunning && sidecarApiReady,
  });

  useEffect(() => {
    if (!sidecarRunning || !sidecarApiReady) return;
    if (hasActiveProfileScan('reticulum:')) return;
    let cancelled = false;
    void (async () => {
      let recoveryErrors: string[];
      let skipped: string[] = [];
      try {
        const recovery = await recoverPendingReticulumScans({ proxyGet, proxyPut, activate });
        recoveryErrors = recovery.errors;
        skipped = recovery.skipped;
      } catch (error) {
        // catch-no-log-ok recovery errors are shown in the panel
        recoveryErrors = [errLikeToLogString(error)];
      }
      if (cancelled) return;
      try {
        const rows = await fetchReticulumScanInterfaces(proxyGet);
        if (cancelled) return;
        setInterfaces(rows);
        setRecoverySkipped(skipped);
        setRecoveryError(recoveryErrors.length > 0 ? recoveryErrors.join(' ') : null);
        setInterfacesError(null);
      } catch (error) {
        // catch-no-log-ok interface list error is shown in the panel
        if (cancelled) return;
        setRecoveryError(recoveryErrors.length > 0 ? recoveryErrors.join(' ') : null);
        setInterfacesError(errLikeToLogString(error));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [sidecarRunning, sidecarApiReady, activate, ownershipVersion]);

  const rows = interfaces ?? [];
  const activeInterfaceId =
    selectedInterfaceId && rows.some((row) => row.id === selectedInterfaceId)
      ? selectedInterfaceId
      : (rows.find((row) => reticulumScanSnapshotFromInterface(row) != null)?.id ??
        rows[0]?.id ??
        '');
  const selectedInterface = rows.find((iface) => iface.id === activeInterfaceId) ?? null;
  const snapshot = reticulumScanSnapshotFromInterface(selectedInterface);
  const selectedProfiles = selection.selectedProfiles;
  const canStart =
    sidecarApiReady &&
    !interfacesError &&
    !recoveryError &&
    snapshot != null &&
    selectedProfiles.length > 0 &&
    !scan.running;

  const notReadyMessages: string[] = [];
  if (!sidecarRunning || !sidecarApiReady) {
    notReadyMessages.push(t('radioPanel.localDiscovery.reticulumStackStopped'));
  } else if (interfaces !== null && rows.length === 0 && !interfacesError) {
    notReadyMessages.push(t('radioPanel.localDiscovery.reticulumNoInterface'));
  }
  if (selectedInterface && !snapshot) {
    notReadyMessages.push(t('radioPanel.localDiscovery.reticulumInterfaceIncomplete'));
  }
  if (recoverySkipped.length > 0) {
    notReadyMessages.push(
      t('radioPanel.localDiscovery.recoverySkippedNamed', { name: recoverySkipped.join(', ') }),
    );
  }

  const extraHeader = (
    <>
      {recoveryError && (
        <p role="alert" className="text-xs text-red-400">
          {t('radioPanel.localDiscovery.recoveryFailed', { message: recoveryError })}
        </p>
      )}
      {interfacesError && (
        <p role="alert" className="text-xs text-red-400">
          {t('radioPanel.localDiscovery.scanFailed', { message: interfacesError })}
        </p>
      )}
      {rows.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor="reticulum-discovery-interface" className="text-muted text-xs">
            {t('radioPanel.localDiscovery.reticulumInterfaceLabel')}
          </label>
          <select
            id="reticulum-discovery-interface"
            className={SELECT_BOX_SM_CLASS}
            value={activeInterfaceId}
            disabled={scan.running}
            onChange={(event) => {
              setSelectedInterfaceId(event.target.value);
            }}
          >
            {rows.map((iface) => (
              <option key={iface.id} value={iface.id}>
                {iface.name}
              </option>
            ))}
          </select>
        </div>
      )}
    </>
  );

  return (
    <SteppedProfileScanPanel
      testId="local-mesh-discovery-reticulum"
      resultsTestId="reticulum-local-discovery-results"
      title={t('radioPanel.localDiscovery.title')}
      description={t('radioPanel.localDiscovery.descriptionReticulum')}
      profiles={profiles}
      selectedIds={selection.selectedIds}
      onToggle={selection.toggle}
      onSelectAll={selection.selectAll}
      onClear={selection.clear}
      dwellSecs={dwellSecs}
      onDwellChange={setDwellSecs}
      extraHeader={extraHeader}
      notReadyMessages={notReadyMessages}
      startDisabled={!canStart}
      onStart={() => {
        void scan.start(activeInterfaceId, selectedProfiles, dwellSecs * 1000);
      }}
      showTier
      scan={scan}
    />
  );
}
