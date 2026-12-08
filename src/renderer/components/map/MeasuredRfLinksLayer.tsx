import { useMemo } from 'react';
import { Circle, Polyline, Tooltip } from 'react-leaflet';

import { nodeHasDisplayablePosition } from '@/renderer/lib/coordUtils';
import {
  buildHearabilityCircles,
  type HearabilityObservation,
} from '@/renderer/lib/map/buildHearabilityCircles';
import { buildHotCorridorEdgeCounts } from '@/renderer/lib/map/buildHotCorridorEdges';
import {
  buildMeasuredRfLinkEdges,
  type MeshCoreNeighborResultLike,
} from '@/renderer/lib/map/buildMeasuredRfLinkEdges';
import { buildWhoCanHearMeEdges } from '@/renderer/lib/map/buildWhoCanHearMeEdges';
import { measuredRfLinkPathOptions } from '@/renderer/lib/map/measuredRfLinkStyle';
import type { MeshNode, NeighborInfoRecord } from '@/renderer/lib/types';
import { useMapLayerStore } from '@/renderer/stores/mapLayerStore';

/** Distinct from measured RF SNR palette — indigo dashed edges toward self. */
const WHO_CAN_HEAR_PATH = {
  color: 'rgb(99,102,241)',
  weight: 2.5,
  opacity: 0.75,
  dashArray: '4, 8',
} as const;

export function MeasuredRfLinksLayer({
  nodes,
  neighborInfo,
  meshcoreNeighbors,
  selfNodeId,
  hotSegments,
  hearabilityObservations,
  onNodeClick,
}: {
  /** Nodes with map-resolved lat/lon (same coords as markers). */
  nodes: ReadonlyMap<number, MeshNode>;
  neighborInfo?: ReadonlyMap<number, NeighborInfoRecord>;
  meshcoreNeighbors?: ReadonlyMap<number, MeshCoreNeighborResultLike>;
  selfNodeId?: number | null;
  hotSegments?: readonly { key: string; observedAt: number }[];
  hearabilityObservations?: readonly HearabilityObservation[];
  onNodeClick?: (nodeId: number) => void;
}): React.JSX.Element | null {
  const showMeasuredRfLinks = useMapLayerStore((s) => s.showMeasuredRfLinks);
  const showBusyPaths = useMapLayerStore((s) => s.showBusyPaths);
  const showHearability = useMapLayerStore((s) => s.showHearability);
  const showWhoCanHearMe = useMapLayerStore((s) => s.showWhoCanHearMe);
  const crisisMode = useMapLayerStore((s) => s.crisisMode);
  const maxAgeHours = useMapLayerStore((s) => s.measuredRfMaxAgeHours);

  const busyCounts = useMemo(() => {
    if (!showBusyPaths || !hotSegments?.length) return new Map<string, number>();
    return buildHotCorridorEdgeCounts(hotSegments);
  }, [showBusyPaths, hotSegments]);

  const edges = useMemo(() => {
    if ((!showMeasuredRfLinks && !showBusyPaths) || crisisMode) return [];
    return buildMeasuredRfLinkEdges({
      nodes,
      neighborInfo,
      meshcoreNeighbors,
      selfNodeId,
      maxAgeHours,
    });
  }, [
    showMeasuredRfLinks,
    showBusyPaths,
    crisisMode,
    nodes,
    neighborInfo,
    meshcoreNeighbors,
    selfNodeId,
    maxAgeHours,
  ]);

  const circles = useMemo(() => {
    if (!showHearability || crisisMode || !hearabilityObservations?.length) return [];
    return buildHearabilityCircles({ observations: hearabilityObservations, nodes });
  }, [showHearability, crisisMode, hearabilityObservations, nodes]);

  const whoCanHearEdges = useMemo(() => {
    if (!showWhoCanHearMe || crisisMode) return [];
    return buildWhoCanHearMeEdges({
      nodes,
      neighborInfo,
      meshcoreNeighbors,
      selfNodeId,
      maxAgeHours,
    });
  }, [
    showWhoCanHearMe,
    crisisMode,
    nodes,
    neighborInfo,
    meshcoreNeighbors,
    selfNodeId,
    maxAgeHours,
  ]);

  if (crisisMode) return null;

  return (
    <>
      {(showMeasuredRfLinks || showBusyPaths) &&
        edges.map((edge) => {
          const from = nodes.get(edge.fromId);
          const to = nodes.get(edge.toId);
          if (
            !from ||
            !to ||
            !nodeHasDisplayablePosition(from) ||
            !nodeHasDisplayablePosition(to)
          ) {
            return null;
          }
          const busy = showBusyPaths && (busyCounts.get(edge.pairKey) ?? 0) > 0;
          if (showBusyPaths && !showMeasuredRfLinks && !busy) return null;
          const opts = measuredRfLinkPathOptions({
            snr: edge.snr,
            rssi: edge.rssi,
            busy,
          });
          return (
            <Polyline
              key={`rf-${edge.pairKey}-${edge.fromId}-${edge.toId}`}
              positions={[
                [from.latitude!, from.longitude!],
                [to.latitude!, to.longitude!],
              ]}
              pathOptions={opts}
            >
              <Tooltip sticky>
                {`${edge.fromId} ${edge.directed ? '→' : '↔'} ${edge.toId} · SNR ${edge.snr.toFixed(1)} dB`}
              </Tooltip>
            </Polyline>
          );
        })}
      {showHearability
        ? circles.map((c) => (
            <Circle
              key={`hear-${c.nodeId}`}
              center={[c.lat, c.lon]}
              radius={c.radiusM}
              pathOptions={{
                color: c.color,
                fillColor: c.color,
                fillOpacity: 0.12,
                weight: 1,
                opacity: 0.55,
              }}
              eventHandlers={{
                click: () => {
                  onNodeClick?.(c.nodeId);
                },
              }}
            >
              <Tooltip>
                {`#${c.nodeId} · ${c.packetCount} pkts · RSSI ${c.avgRssi?.toFixed(0) ?? '—'} · SNR ${c.avgSnr?.toFixed(1) ?? '—'}`}
              </Tooltip>
            </Circle>
          ))
        : null}
      {showWhoCanHearMe
        ? whoCanHearEdges.map((edge) => {
            const from = nodes.get(edge.fromId);
            const to = nodes.get(edge.toId);
            if (
              !from ||
              !to ||
              !nodeHasDisplayablePosition(from) ||
              !nodeHasDisplayablePosition(to)
            ) {
              return null;
            }
            return (
              <Polyline
                key={`who-${edge.pairKey}-${edge.fromId}-${edge.toId}`}
                positions={[
                  [from.latitude!, from.longitude!],
                  [to.latitude!, to.longitude!],
                ]}
                pathOptions={WHO_CAN_HEAR_PATH}
              >
                <Tooltip sticky>
                  {`${edge.fromId} → ${edge.toId} · SNR ${edge.snr.toFixed(1)} dB`}
                </Tooltip>
              </Polyline>
            );
          })
        : null}
    </>
  );
}
