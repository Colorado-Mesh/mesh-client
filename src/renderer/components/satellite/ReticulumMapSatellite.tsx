import { useMemo } from 'react';

import ReticulumMapPanel, {
  type ReticulumMapPanelProps,
} from '@/renderer/components/ReticulumMapPanel';
import { joinRmapDiscoveryWithPeers } from '@/renderer/lib/reticulum/reticulumDiscoveryMapLayout';
import { buildReticulumMapSnapshot } from '@/renderer/lib/satellite/satelliteSnapshots';
import { useReticulumDiscoveryMapStore } from '@/renderer/stores/reticulumDiscoveryMapStore';
import { useReticulumPeerStore } from '@/renderer/stores/reticulumPeerStore';

import { SatellitePanelSlot } from './SatellitePanelSlot';

/** Publishes discovered peers while the Reticulum map is open in another window. */
export default function ReticulumMapSatellite(props: ReticulumMapPanelProps) {
  const discovered = useReticulumDiscoveryMapStore((s) => s.discovered);
  const peers = useReticulumPeerStore((s) => s.peers);
  const snapshot = useMemo(() => {
    const layout = joinRmapDiscoveryWithPeers(discovered, [...peers.values()]);
    return buildReticulumMapSnapshot({
      stackConfigured: props.stackConfigured,
      markers: layout.markers.map((row) => ({
        discoveryHash: row.discovery_hash,
        name: row.discovery_name,
        interfaceType: row.interface_type,
        latitude: row.latitude,
        longitude: row.longitude,
        reachable: row.reachable,
        peerHash: row.peerDetailHash,
      })),
    });
  }, [discovered, peers, props.stackConfigured]);
  return (
    <SatellitePanelSlot slot="reticulumMap" snapshot={snapshot} active={props.isActive !== false}>
      {(windowActions) => <ReticulumMapPanel {...props} windowActions={windowActions} />}
    </SatellitePanelSlot>
  );
}
