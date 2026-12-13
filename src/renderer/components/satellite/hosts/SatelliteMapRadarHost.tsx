import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { MeshRadarView } from '@/renderer/components/map/MeshRadarView';
import { DocsSiteLink } from '@/renderer/components/ui/DocsSiteLink';
import { readMapSnapshot, satelliteNodesToMap } from '@/renderer/lib/satellite/satelliteSnapshots';
import type { MeshNode } from '@/renderer/lib/types';
import { MAPS_DOCS_URL } from '@/shared/docsSite';

import type { SatelliteHostProps } from '../SatellitePanelWindow';

/** Mesh Radar with its zoom/basemap controls, plus keep-on-top / return in the chrome. */
export function SatelliteMapRadarHost({ snapshot, command, windowActions }: SatelliteHostProps) {
  const { t } = useTranslation();
  const data = readMapSnapshot(snapshot, 'mapRadar');
  const nodes = useMemo(
    () => (data ? satelliteNodesToMap(data.nodes) : new Map<number, MeshNode>()),
    [data],
  );
  if (!data) {
    return <p className="text-muted p-4 text-sm">{t('satellitePanel.waiting')}</p>;
  }
  return (
    <div className="flex h-full min-h-0 flex-col gap-2">
      <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 px-2 pt-2">
        {windowActions}
        <DocsSiteLink href={MAPS_DOCS_URL} />
      </div>
      <div className="min-h-0 flex-1">
        <MeshRadarView
          nodes={nodes}
          myNodeNum={data.myNodeNum}
          ourPosition={data.ourPosition}
          packets={data.packets}
          onNodeClick={(nodeId) => {
            command('selectNode', { nodeId });
          }}
        />
      </div>
    </div>
  );
}
