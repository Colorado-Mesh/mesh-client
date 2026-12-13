import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';

import ReticulumMapPanel from '@/renderer/components/ReticulumMapPanel';
import { readReticulumMapSnapshot } from '@/renderer/lib/satellite/satelliteSnapshots';
import { useReticulumDiscoveryMapStore } from '@/renderer/stores/reticulumDiscoveryMapStore';
import type { ReticulumRmapDiscoveredWireRow } from '@/shared/reticulum-types';

import type { SatelliteHostProps } from '../SatellitePanelWindow';

/**
 * Full Reticulum discovery map. Snapshot markers hydrate the discovery store so the panel's
 * own controls work; refresh/select still command the main window.
 */
export function SatelliteReticulumMapHost({
  snapshot,
  command,
  windowActions,
}: SatelliteHostProps) {
  const { t } = useTranslation();
  const data = readReticulumMapSnapshot(snapshot);
  const setDiscovered = useReticulumDiscoveryMapStore((s) => s.setDiscovered);

  useEffect(() => {
    if (!data) return;
    const rows: ReticulumRmapDiscoveredWireRow[] = data.markers.map((marker) => ({
      discovery_hash: marker.discoveryHash,
      transport_id: marker.peerHash ?? marker.discoveryHash,
      discovery_name: marker.name,
      interface_type: marker.interfaceType,
      latitude: marker.latitude,
      longitude: marker.longitude,
      height: 0,
      transport_enabled: false,
      hops: 0,
      stamp_value: 0,
      discovered: Date.now(),
      last_heard: Date.now(),
      heard_count: 1,
      status: marker.reachable ? 'ok' : 'unknown',
      has_coordinates: true,
      reachable: marker.reachable,
    }));
    setDiscovered(rows);
  }, [data, setDiscovered]);

  if (!data) {
    return <p className="text-muted p-4 text-sm">{t('satellitePanel.waiting')}</p>;
  }

  return (
    <div className="h-full min-h-0">
      <ReticulumMapPanel
        stackConfigured={data.stackConfigured}
        isActive
        windowActions={windowActions}
        onPeerClick={(peerHash) => {
          command('selectPeer', { peerHash });
        }}
        onOpenRmapSettings={() => {
          command('openRmapSettings');
        }}
      />
    </div>
  );
}
