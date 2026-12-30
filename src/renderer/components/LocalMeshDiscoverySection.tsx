import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useMeshcoreProfileScan } from '@/renderer/hooks/useMeshcoreProfileScan';
import { useProfileScanOwnershipVersion } from '@/renderer/hooks/useProfileScanOwnershipVersion';
import { useRegionalProfileSelection } from '@/renderer/hooks/useRegionalProfileSelection';
import type {
  MeshcoreScanRadioBridge,
  MeshCoreSelfInfo,
} from '@/renderer/lib/meshcore/meshcoreHookTypes';
import type { MeshtasticLoraSnapshot } from '@/renderer/lib/meshtastic/meshBeaconJoin';
import type { HeardMeshBeacon } from '@/renderer/lib/meshtastic/meshtasticModuleEvents';
import type { ProtocolCapabilities } from '@/renderer/lib/radio/BaseRadioProvider';
import { formatScanProfileSummary } from '@/renderer/lib/radioProfileScan/format';
import {
  type MeshcoreRadioParams,
  meshcoreScanRecoveryKey,
  recoverPendingMeshcoreScan,
} from '@/renderer/lib/radioProfileScan/meshcoreScan';
import {
  isProfileScanOwned,
  isRadioWriteExclusive,
} from '@/renderer/lib/radioProfileScan/scanOwnership';
import type { MeshNode } from '@/renderer/lib/types';
import { regionalScanProfilesForProtocol } from '@/shared/regionalProfiles/catalog';
import { meshcomCountryRadioProfiles } from '@/shared/regionalProfiles/meshcom';

import { LocalDiscoveryCard } from './LocalDiscoveryCard';
import { MeshBeaconHeardList } from './MeshBeaconHeardList';
import type { MeshBeaconChannelConfig } from './MeshBeaconModuleSection';
import { DEFAULT_SCAN_DWELL_SECS, SteppedProfileScanPanel } from './SteppedProfileScanPanel';

export interface MeshtasticBeaconDiscoveryProps {
  beacons: ReadonlyMap<number, HeardMeshBeacon>;
  getNodeName: (nodeNum: number) => string;
  channelConfigs: readonly MeshBeaconChannelConfig[];
  loraConfig: MeshtasticLoraSnapshot | null;
  canJoin: boolean;
  onJoinChannel: (slot: number, offer: { name: string; psk: Uint8Array }) => Promise<void>;
  onApplyLora: (overrides: Record<string, unknown>) => Promise<void>;
}

export interface LocalMeshDiscoverySectionProps {
  capabilities?: ProtocolCapabilities;
  isConnected: boolean;
  /** MeshCore stepped profile scan inputs. */
  meshcoreSelfInfo?: Pick<
    MeshCoreSelfInfo,
    'radioFreq' | 'radioBw' | 'radioSf' | 'radioCr' | 'txPower'
  > | null;
  identityId?: string | null;
  onApplyMeshcoreRadioParams?: (params: MeshcoreRadioParams) => Promise<void>;
  getMeshcoreNodes?: () => ReadonlyMap<number, MeshNode>;
  meshcoreScanRadio?: MeshcoreScanRadioBridge;
  /** Meshtastic MeshBeacon discovery. */
  meshtasticBeacon?: MeshtasticBeaconDiscoveryProps;
  /** MeshCom current country code for the catalog note. */
  meshcomCountryCode?: string;
}

function MeshcoreProfileScanPanel({
  isConnected,
  selfInfo,
  applyRadioParams,
  getNodes,
  identityId,
  scanRadio,
}: {
  isConnected: boolean;
  selfInfo: Pick<
    MeshCoreSelfInfo,
    'radioFreq' | 'radioBw' | 'radioSf' | 'radioCr' | 'txPower'
  > | null;
  applyRadioParams?: (params: MeshcoreRadioParams) => Promise<void>;
  getNodes?: () => ReadonlyMap<number, MeshNode>;
  identityId?: string | null;
  scanRadio?: MeshcoreScanRadioBridge;
}) {
  const { t } = useTranslation();
  const profiles = useMemo(() => regionalScanProfilesForProtocol('meshcore'), []);
  const selection = useRegionalProfileSelection(profiles);
  const [dwellSecs, setDwellSecs] = useState<number>(DEFAULT_SCAN_DWELL_SECS);
  const canUseRadio = isConnected && applyRadioParams != null && getNodes != null;
  const paramsReady =
    selfInfo != null &&
    Number.isFinite(selfInfo.radioFreq) &&
    Number.isFinite(selfInfo.radioBw) &&
    Number.isFinite(selfInfo.radioSf) &&
    Number.isFinite(selfInfo.radioCr);
  const scanKey = meshcoreScanRecoveryKey(identityId);
  const ownershipVersion = useProfileScanOwnershipVersion();
  const scanRadioRef = useRef(scanRadio);
  useEffect(() => {
    scanRadioRef.current = scanRadio;
  }, [scanRadio]);
  const [recoveryReady, setRecoveryReady] = useState(false);
  const [recoveryError, setRecoveryError] = useState<string | null>(null);
  const [recoverySkipped, setRecoverySkipped] = useState(false);
  const recoveryGate = `${scanKey}:${String(isConnected)}:${String(paramsReady)}`;
  const [recoveryGateSeen, setRecoveryGateSeen] = useState(recoveryGate);
  if (recoveryGate !== recoveryGateSeen) {
    setRecoveryGateSeen(recoveryGate);
    setRecoveryReady(false);
    setRecoveryError(null);
    setRecoverySkipped(false);
  }
  const fallbackApply = useCallback(
    (params: MeshcoreRadioParams) =>
      applyRadioParams ? applyRadioParams(params) : Promise.resolve(),
    [applyRadioParams],
  );
  const scan = useMeshcoreProfileScan({
    selfInfo,
    applyRadioParams: fallbackApply,
    getNodes: getNodes ?? (() => new Map()),
    ownerKey: scanKey,
    recoveryKey: scanKey,
    captureWriteToken: scanRadio?.captureWriteToken,
    isWriteTokenCurrent: scanRadio?.isWriteTokenCurrent,
    applyRadioParamsWithToken: scanRadio?.applyRadioParamsWithToken,
    getCurrentRadioParams: scanRadio?.getCurrentRadioParams,
    scanActive: isConnected,
  });
  useEffect(() => {
    if (!isConnected || !paramsReady) return;
    if (isProfileScanOwned(scanKey) || isRadioWriteExclusive('meshcore:')) return;
    let cancelled = false;
    const bridge = scanRadioRef.current;
    void (async () => {
      const result = await recoverPendingMeshcoreScan({
        key: scanKey,
        getCurrentRadioParams: () => bridge?.getCurrentRadioParams() ?? null,
        applyRadioParams: fallbackApply,
        captureWriteToken: bridge?.captureWriteToken,
        isWriteTokenCurrent: bridge?.isWriteTokenCurrent,
        applyRadioParamsWithToken: bridge?.applyRadioParamsWithToken,
      });
      if (cancelled) return;
      setRecoveryError(result.errors.length > 0 ? result.errors.join(' ') : null);
      setRecoverySkipped(result.skipped);
      setRecoveryReady(true);
    })();
    return () => {
      cancelled = true;
    };
  }, [fallbackApply, isConnected, paramsReady, scanKey, ownershipVersion]);
  const selectedProfiles = selection.selectedProfiles;
  const notReadyMessages: string[] = [];
  if (!isConnected) notReadyMessages.push(t('radioPanel.localDiscovery.notConnected'));
  else if (canUseRadio && !paramsReady) {
    notReadyMessages.push(t('radioPanel.localDiscovery.paramsPending'));
  }
  if (recoveryError) {
    notReadyMessages.push(
      t('radioPanel.localDiscovery.recoveryFailed', { message: recoveryError }),
    );
  } else if (recoverySkipped) {
    notReadyMessages.push(t('radioPanel.localDiscovery.recoverySkipped'));
  }

  return (
    <SteppedProfileScanPanel
      testId="local-mesh-discovery-meshcore"
      resultsTestId="local-mesh-discovery-results"
      title={t('radioPanel.localDiscovery.title')}
      description={t('radioPanel.localDiscovery.descriptionMeshCore')}
      profiles={profiles}
      selectedIds={selection.selectedIds}
      onToggle={selection.toggle}
      onSelectAll={selection.selectAll}
      onClear={selection.clear}
      dwellSecs={dwellSecs}
      onDwellChange={setDwellSecs}
      notReadyMessages={notReadyMessages}
      startDisabled={
        !canUseRadio ||
        !paramsReady ||
        !recoveryReady ||
        recoveryError != null ||
        selectedProfiles.length === 0 ||
        scan.running
      }
      onStart={() => {
        void scan.start(selectedProfiles, dwellSecs * 1000);
      }}
      scan={scan}
    />
  );
}

function MeshtasticBeaconDiscoveryPanel({ beacon }: { beacon: MeshtasticBeaconDiscoveryProps }) {
  const { t } = useTranslation();
  return (
    <LocalDiscoveryCard testId="local-mesh-discovery-meshtastic">
      <div className="space-y-1">
        <h3 className="text-ink-100 text-sm font-semibold">
          {t('radioPanel.localDiscovery.title')}
        </h3>
        <p className="text-muted text-xs">{t('radioPanel.localDiscovery.descriptionMeshtastic')}</p>
      </div>
      <MeshBeaconHeardList
        beacons={beacon.beacons}
        getNodeName={beacon.getNodeName}
        channelConfigs={beacon.channelConfigs}
        loraConfig={beacon.loraConfig}
        disabled={!beacon.canJoin}
        canJoin={beacon.canJoin}
        onJoinChannel={beacon.onJoinChannel}
        onApplyLora={beacon.onApplyLora}
      />
    </LocalDiscoveryCard>
  );
}

function MeshcomRegionalCatalogPanel({ currentCode }: { currentCode?: string }) {
  const { t } = useTranslation();
  const profiles = useMemo(() => meshcomCountryRadioProfiles(), []);
  return (
    <LocalDiscoveryCard testId="local-mesh-discovery-meshcom">
      <div className="space-y-1">
        <h3 className="text-ink-100 text-sm font-semibold">
          {t('radioPanel.localDiscovery.title')}
        </h3>
        <p className="text-muted text-xs">{t('radioPanel.localDiscovery.descriptionMeshCom')}</p>
        {currentCode && (
          <p className="text-muted text-xs">
            {t('radioPanel.localDiscovery.meshcomCurrent', { code: currentCode })}
          </p>
        )}
      </div>
      <ul className="space-y-1">
        {profiles.map((profile) => (
          <li
            key={profile.id}
            className="bg-ink-800/50 flex flex-wrap items-baseline justify-between gap-2 rounded px-2 py-1.5 text-xs"
          >
            <span className="text-ink-200 font-medium">{profile.label}</span>
            <span className="text-muted">{formatScanProfileSummary(profile)}</span>
          </li>
        ))}
      </ul>
    </LocalDiscoveryCard>
  );
}

export function LocalMeshDiscoverySection({
  capabilities,
  isConnected,
  meshcoreSelfInfo,
  onApplyMeshcoreRadioParams,
  getMeshcoreNodes,
  identityId,
  meshcoreScanRadio,
  meshtasticBeacon,
  meshcomCountryCode,
}: LocalMeshDiscoverySectionProps) {
  if (capabilities?.hasCompanionContactManagementConfig) {
    return (
      <MeshcoreProfileScanPanel
        key={identityId ?? 'local'}
        isConnected={isConnected}
        selfInfo={meshcoreSelfInfo ?? null}
        applyRadioParams={onApplyMeshcoreRadioParams}
        getNodes={getMeshcoreNodes}
        identityId={identityId}
        scanRadio={meshcoreScanRadio}
      />
    );
  }
  if (capabilities?.hasChannelConfig && meshtasticBeacon) {
    return <MeshtasticBeaconDiscoveryPanel beacon={meshtasticBeacon} />;
  }
  if (capabilities?.hasMeshcomDeviceCommands) {
    return <MeshcomRegionalCatalogPanel currentCode={meshcomCountryCode} />;
  }
  return null;
}
