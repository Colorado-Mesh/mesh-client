import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useMeshcoreProfileScan } from '@/renderer/hooks/useMeshcoreProfileScan';
import type { MeshCoreSelfInfo } from '@/renderer/lib/meshcore/meshcoreHookTypes';
import type { MeshtasticLoraSnapshot } from '@/renderer/lib/meshtastic/meshBeaconJoin';
import type { HeardMeshBeacon } from '@/renderer/lib/meshtastic/meshtasticModuleEvents';
import type { ProtocolCapabilities } from '@/renderer/lib/radio/BaseRadioProvider';
import { formatScanProfileSummary } from '@/renderer/lib/radioProfileScan/format';
import type { MeshcoreRadioParams } from '@/renderer/lib/radioProfileScan/meshcoreScan';
import type { MeshNode } from '@/renderer/lib/types';
import { regionalScanProfilesForProtocol } from '@/shared/regionalProfiles/catalog';
import { meshcomCountryRadioProfiles } from '@/shared/regionalProfiles/meshcom';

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
  onApplyMeshcoreRadioParams?: (params: MeshcoreRadioParams) => Promise<void>;
  getMeshcoreNodes?: () => ReadonlyMap<number, MeshNode>;
  /** Meshtastic MeshBeacon discovery. */
  meshtasticBeacon?: MeshtasticBeaconDiscoveryProps;
  /** MeshCom current country code for the catalog note. */
  meshcomCountryCode?: string;
}

function DiscoveryCard({ children, testId }: { children: React.ReactNode; testId?: string }) {
  return (
    <section
      data-testid={testId}
      className="border-ink-700 bg-ink-900/40 rounded-card space-y-3 border p-4"
    >
      {children}
    </section>
  );
}

function MeshcoreProfileScanPanel({
  isConnected,
  selfInfo,
  applyRadioParams,
  getNodes,
}: {
  isConnected: boolean;
  selfInfo: Pick<
    MeshCoreSelfInfo,
    'radioFreq' | 'radioBw' | 'radioSf' | 'radioCr' | 'txPower'
  > | null;
  applyRadioParams?: (params: MeshcoreRadioParams) => Promise<void>;
  getNodes?: () => ReadonlyMap<number, MeshNode>;
}) {
  const { t } = useTranslation();
  const profiles = useMemo(() => regionalScanProfilesForProtocol('meshcore'), []);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(
    () => new Set(profiles.map((profile) => profile.id)),
  );
  const [dwellSecs, setDwellSecs] = useState<number>(DEFAULT_SCAN_DWELL_SECS);
  const canUseRadio = isConnected && applyRadioParams != null && getNodes != null;
  const paramsReady =
    selfInfo != null &&
    Number.isFinite(selfInfo.radioFreq) &&
    Number.isFinite(selfInfo.radioBw) &&
    Number.isFinite(selfInfo.radioSf) &&
    Number.isFinite(selfInfo.radioCr);
  const scan = useMeshcoreProfileScan({
    selfInfo,
    applyRadioParams: applyRadioParams ?? (() => Promise.resolve()),
    getNodes: getNodes ?? (() => new Map()),
  });
  const selectedProfiles = profiles.filter((profile) => selectedIds.has(profile.id));
  const notReadyMessages: string[] = [];
  if (!isConnected) notReadyMessages.push(t('radioPanel.localDiscovery.notConnected'));
  else if (canUseRadio && !paramsReady) {
    notReadyMessages.push(t('radioPanel.localDiscovery.paramsPending'));
  }

  return (
    <SteppedProfileScanPanel
      testId="local-mesh-discovery-meshcore"
      resultsTestId="local-mesh-discovery-results"
      title={t('radioPanel.localDiscovery.title')}
      description={t('radioPanel.localDiscovery.descriptionMeshCore')}
      profiles={profiles}
      selectedIds={selectedIds}
      onToggle={(id) => {
        setSelectedIds((prev) => {
          const next = new Set(prev);
          if (next.has(id)) next.delete(id);
          else next.add(id);
          return next;
        });
      }}
      onSelectAll={() => {
        setSelectedIds(new Set(profiles.map((profile) => profile.id)));
      }}
      onClear={() => {
        setSelectedIds(new Set());
      }}
      dwellSecs={dwellSecs}
      onDwellChange={setDwellSecs}
      notReadyMessages={notReadyMessages}
      startDisabled={!canUseRadio || !paramsReady || selectedProfiles.length === 0 || scan.running}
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
    <DiscoveryCard testId="local-mesh-discovery-meshtastic">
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
    </DiscoveryCard>
  );
}

function MeshcomRegionalCatalogPanel({ currentCode }: { currentCode?: string }) {
  const { t } = useTranslation();
  const profiles = useMemo(() => meshcomCountryRadioProfiles(), []);
  return (
    <DiscoveryCard testId="local-mesh-discovery-meshcom">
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
    </DiscoveryCard>
  );
}

export function LocalMeshDiscoverySection({
  capabilities,
  isConnected,
  meshcoreSelfInfo,
  onApplyMeshcoreRadioParams,
  getMeshcoreNodes,
  meshtasticBeacon,
  meshcomCountryCode,
}: LocalMeshDiscoverySectionProps) {
  if (capabilities?.hasCompanionContactManagementConfig) {
    return (
      <MeshcoreProfileScanPanel
        isConnected={isConnected}
        selfInfo={meshcoreSelfInfo ?? null}
        applyRadioParams={onApplyMeshcoreRadioParams}
        getNodes={getMeshcoreNodes}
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
