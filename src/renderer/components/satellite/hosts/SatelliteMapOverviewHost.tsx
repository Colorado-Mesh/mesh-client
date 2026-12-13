import { useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import type { LocationFilter } from '@/renderer/App';
import { OverviewMapPanel } from '@/renderer/components/MapPanel';
import { readMapSnapshot, satelliteNodesToMap } from '@/renderer/lib/satellite/satelliteSnapshots';

import type { SatelliteHostProps } from '../SatellitePanelWindow';

const DEFAULT_LOCATION_FILTER: LocationFilter = {
  enabled: false,
  maxDistance: 500,
  unit: 'km',
  hideMqttOnly: false,
};

/** Full overview map (basemap, locate, filters, markers) plus keep-on-top / return. */
export function SatelliteMapOverviewHost({ snapshot, command, windowActions }: SatelliteHostProps) {
  const { t } = useTranslation();
  const data = readMapSnapshot(snapshot, 'mapOverview');
  const nodes = useMemo(() => (data ? satelliteNodesToMap(data.nodes) : new Map()), [data]);
  const locateMe = useCallback(async () => {
    const result = await window.electronAPI.getGpsFix();
    if ('status' in result && result.status === 'error') return null;
    if (!('lat' in result) || !('lon' in result)) return null;
    return { lat: result.lat, lon: result.lon };
  }, []);

  if (!data) {
    return <p className="text-muted p-4 text-sm">{t('satellitePanel.waiting')}</p>;
  }

  return (
    <div className="h-full min-h-0">
      <OverviewMapPanel
        nodes={nodes}
        myNodeNum={data.myNodeNum}
        locationFilter={DEFAULT_LOCATION_FILTER}
        ourPosition={data.ourPosition}
        protocol={data.protocol}
        active
        showMapsDocs
        windowActions={windowActions}
        onLocateMe={locateMe}
        onNodeClick={(nodeId) => {
          command('selectNode', { nodeId });
        }}
      />
    </div>
  );
}
