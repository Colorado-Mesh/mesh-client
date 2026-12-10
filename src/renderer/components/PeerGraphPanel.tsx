import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  buildMeshPeerTopologyGraph,
  type MeshPeerTopologyGraph,
  type MeshPeerTopologyGraphNode,
} from '@/renderer/lib/buildMeshPeerTopologyGraph';
import {
  FORCE_GRAPH_DEFAULTS,
  type ForceEdge,
  type SimNodeState,
  startForceSimulationLoop,
} from '@/renderer/lib/forceDirectedGraphLayout';
import { nodeDisplayName } from '@/renderer/lib/nodeLongNameOrHex';
import {
  TOPOLOGY_GRAPH_DISTANT_NODE_CAP,
  topologyGraphVisibleNodeCap,
  topologyHopFilterOptions,
} from '@/renderer/lib/topologyGraphLimits';
import {
  clampTopologyMaxHops,
  readTopologyMaxHops,
  writeTopologyMaxHops,
} from '@/renderer/lib/topologyMaxHopsStorage';
import type { MeshNode, MeshProtocol } from '@/renderer/lib/types';
import { useSvgPanZoom } from '@/renderer/lib/useSvgPanZoom';
import { DIAGNOSTICS_GRAPH_DOCS_URL } from '@/shared/docsSite';

import { TopologyHopFilterControls } from './TopologyHopFilterControls';
import { TopologyVisibleLimitNote } from './TopologyVisibleLimitNote';
import { DocsSiteLink } from './ui/DocsSiteLink';

export interface PeerGraphPanelProps {
  nodes: Map<number, MeshNode>;
  myNodeId: number;
  /** Protocol hop-limit max (Meshtastic 7, MeshCore 64). Drives Max hops presets. */
  hopLimitMax?: number;
  /** When `meshcom`, graph labels prefer full callsign over 4-char short. */
  protocol?: MeshProtocol;
  onNodeClick?: (nodeId: number) => void;
}

interface RenderNode extends MeshPeerTopologyGraphNode {
  x: number;
  y: number;
}

interface RenderSnapshot {
  nodes: RenderNode[];
  edges: ForceEdge[];
  hiddenCount: number;
  totalNodeCount: number;
  relayCount: number;
  demotedDirectCount: number;
}

const TIER_FILL: Record<RenderNode['tier'], string> = {
  good: '#22c55e',
  warn: '#eab308',
  poor: '#ef4444',
};

function relaySpokeColor(online: boolean): string {
  return online ? '#22c55e' : '#ef4444';
}

function graphSizes(nodeCount: number): {
  centerR: number;
  relayR: number;
  peerR: number;
  nodePadding: number;
} {
  if (nodeCount > 36) {
    return { centerR: 18, relayR: 12, peerR: 7, nodePadding: 12 };
  }
  if (nodeCount > 20) {
    return { centerR: 20, relayR: 14, peerR: 9, nodePadding: 14 };
  }
  return { centerR: 22, relayR: 18, peerR: 12, nodePadding: FORCE_GRAPH_DEFAULTS.nodePadding };
}

function stopPanZoomPointer(e: React.PointerEvent): void {
  e.stopPropagation();
}

export default function PeerGraphPanel({
  nodes,
  myNodeId,
  hopLimitMax = 7,
  protocol,
  onNodeClick,
}: PeerGraphPanelProps) {
  const { t } = useTranslation();
  const svgRef = useRef<SVGSVGElement>(null);
  const simRef = useRef<SimNodeState[]>([]);
  const metaRef = useRef<Map<string, MeshPeerTopologyGraphNode>>(new Map());
  const edgesRef = useRef<ForceEdge[]>([]);
  const statsRef = useRef({
    hiddenCount: 0,
    totalNodeCount: 0,
    relayCount: 0,
    demotedDirectCount: 0,
  });
  const [snapshot, setSnapshot] = useState<RenderSnapshot>({
    nodes: [],
    edges: [],
    hiddenCount: 0,
    totalNodeCount: 0,
    relayCount: 0,
    demotedDirectCount: 0,
  });
  const storageProtocol: MeshProtocol = protocol ?? 'meshtastic';
  const hopOptions = useMemo(() => topologyHopFilterOptions(hopLimitMax), [hopLimitMax]);
  const [prevStorageProtocol, setPrevStorageProtocol] = useState<MeshProtocol>(storageProtocol);
  const [maxHops, setMaxHops] = useState<number | null>(() =>
    clampTopologyMaxHops(
      readTopologyMaxHops(storageProtocol),
      topologyHopFilterOptions(hopLimitMax),
    ),
  );
  // Restore each protocol's saved hop preference when switching protocols, and clamp if
  // hopLimitMax shrinks (e.g. MeshCore 64 → Meshtastic 7) so <select> never mismatches the filter.
  if (prevStorageProtocol !== storageProtocol) {
    setPrevStorageProtocol(storageProtocol);
    setMaxHops(clampTopologyMaxHops(readTopologyMaxHops(storageProtocol), hopOptions));
  } else if (maxHops != null && !hopOptions.includes(maxHops)) {
    setMaxHops(clampTopologyMaxHops(maxHops, hopOptions));
  }
  const handleMaxHopsChange = useCallback(
    (next: number | null) => {
      setMaxHops(next);
      writeTopologyMaxHops(storageProtocol, next);
    },
    [storageProtocol],
  );
  const { transform, resetView, bindSvgRef, onPointerDown, onPointerMove, onPointerUp } =
    useSvgPanZoom();

  const setSvgRef = useCallback(
    (el: SVGSVGElement | null) => {
      svgRef.current = el;
      bindSvgRef(el);
    },
    [bindSvgRef],
  );

  const publishSnapshotFromSim = useCallback(() => {
    const renderNodes = simRef.current
      .map((sn) => {
        const meta = metaRef.current.get(sn.id);
        if (!meta) return null;
        return { ...meta, x: sn.x, y: sn.y };
      })
      .filter((n): n is RenderNode => n != null);
    setSnapshot({
      nodes: renderNodes,
      edges: [...edgesRef.current],
      hiddenCount: statsRef.current.hiddenCount,
      totalNodeCount: statsRef.current.totalNodeCount,
      relayCount: statsRef.current.relayCount,
      demotedDirectCount: statsRef.current.demotedDirectCount,
    });
  }, []);

  const applyGraph = useCallback(
    (graph: MeshPeerTopologyGraph) => {
      const width = svgRef.current?.clientWidth ?? 800;
      const height = svgRef.current?.clientHeight ?? 600;
      const cx = width / 2;
      const cy = height / 2;

      const existingById = new Map(simRef.current.map((n) => [n.id, n]));
      const meta = new Map<string, MeshPeerTopologyGraphNode>();

      simRef.current = graph.nodes.map((node) => {
        meta.set(node.id, node);
        const existing = existingById.get(node.id);
        const seedX = node.kind === 'self' ? cx : node.seedX * (width / 800);
        const seedY = node.kind === 'self' ? cy : node.seedY * (height / 600);
        return {
          id: node.id,
          x: existing?.x ?? seedX,
          y: existing?.y ?? seedY,
          vx: 0,
          vy: 0,
        };
      });

      metaRef.current = meta;
      edgesRef.current = graph.edges;
      statsRef.current = {
        hiddenCount: graph.hiddenCount,
        totalNodeCount: graph.totalNodeCount,
        relayCount: graph.relayCount,
        demotedDirectCount: graph.demotedDirectCount,
      };
      publishSnapshotFromSim();
    },
    [publishSnapshotFromSim],
  );

  const rebuildGraph = useCallback(() => {
    const selfNode = nodes.get(myNodeId);
    const selfLabel =
      protocol === 'meshcom'
        ? nodeDisplayName(selfNode, 'meshcom') || t('peerGraph.meShort')
        : selfNode?.short_name?.trim() || selfNode?.long_name?.trim() || t('peerGraph.meShort');
    const width = svgRef.current?.clientWidth ?? 800;
    const height = svgRef.current?.clientHeight ?? 600;
    const graph = buildMeshPeerTopologyGraph(nodes, {
      myNodeId,
      selfLabel,
      cx: width / 2,
      cy: height / 2,
      filter: { maxHops },
      protocol,
    });
    applyGraph(graph);
  }, [applyGraph, maxHops, myNodeId, nodes, protocol, t]);

  useEffect(() => {
    rebuildGraph();
  }, [rebuildGraph]);

  useEffect(() => {
    resetView();
  }, [maxHops, resetView]);

  const sizes = useMemo(() => graphSizes(snapshot.nodes.length), [snapshot.nodes.length]);

  useEffect(() => {
    return startForceSimulationLoop({
      getSimNodes: () => simRef.current,
      getEdges: () => edgesRef.current,
      getDimensions: () => ({
        width: svgRef.current?.clientWidth ?? 800,
        height: svgRef.current?.clientHeight ?? 600,
      }),
      onFrame: () => {
        publishSnapshotFromSim();
      },
      nodePadding: sizes.nodePadding,
    });
  }, [publishSnapshotFromSim, sizes.nodePadding]);

  const totalNodes = nodes.size;

  if (totalNodes === 0) {
    return (
      <div
        data-panel-anchor="Graph"
        className="text-ink-400 flex h-full flex-col items-center justify-center gap-2"
      >
        <span>{t('peerGraph.noNodes')}</span>
        <DocsSiteLink href={DIAGNOSTICS_GRAPH_DOCS_URL} aria-label={t('peerGraph.docsAria')} />
      </div>
    );
  }

  const {
    nodes: renderNodes,
    edges: renderEdges,
    hiddenCount,
    totalNodeCount,
    relayCount,
    demotedDirectCount,
  } = snapshot;
  const nodeById = new Map(renderNodes.map((n) => [n.id, n]));
  const hasGraph = renderNodes.length > 0;

  return (
    <div data-panel-anchor="Graph" className="flex h-full flex-col">
      <div className="text-ink-400 flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2 text-xs">
        <span className="text-ink-300 font-medium">{t('peerGraph.title')}</span>
        <DocsSiteLink href={DIAGNOSTICS_GRAPH_DOCS_URL} aria-label={t('peerGraph.docsAria')} />
        <TopologyHopFilterControls
          maxHops={maxHops}
          onMaxHopsChange={handleMaxHopsChange}
          maxHopsFilterLabel={t('peerGraph.maxHopsFilter')}
          maxHopsAllLabel={t('peerGraph.maxHopsAll')}
          maxHopsOptionLabel={(hops) => t('peerGraph.maxHopsOption', { count: hops })}
          hopOptions={hopOptions}
        />
        <TopologyVisibleLimitNote
          label={t('peerGraph.visibleNodeLimitNote', {
            distantLimit: TOPOLOGY_GRAPH_DISTANT_NODE_CAP,
          })}
        />
        <button
          type="button"
          className="text-ink-400 hover:text-ink-200"
          onClick={resetView}
          aria-label={t('peerGraph.resetView')}
        >
          {t('peerGraph.resetView')}
        </button>
        {hasGraph && relayCount > 0 ? (
          <span className="text-muted">{t('peerGraph.relayCount', { count: relayCount })}</span>
        ) : null}
        {hasGraph && demotedDirectCount > 0 ? (
          <span className="text-muted">
            {t('peerGraph.compactLeafCount', { count: demotedDirectCount })}
          </span>
        ) : null}
        <span className="ml-auto flex items-center gap-2">
          {hiddenCount > 0 && (
            <span className="text-muted">
              {t('peerGraph.hiddenCountLimit', {
                shown: renderNodes.length,
                total: totalNodeCount,
                limit: topologyGraphVisibleNodeCap(),
              })}
            </span>
          )}
          {hasGraph && (
            <>
              {t('peerGraph.nodeCount', { count: renderNodes.length })}
              {' · '}
              {t('peerGraph.edgeCount', { count: renderEdges.length })}
            </>
          )}
        </span>
      </div>
      {!hasGraph ? (
        <div className="text-muted flex flex-1 items-center justify-center text-xs">
          {t('peerGraph.noConnectedNodes')}
        </div>
      ) : (
        <div className="relative min-h-0 flex-1 overflow-hidden">
          <svg
            ref={setSvgRef}
            className="h-full w-full cursor-grab active:cursor-grabbing"
            aria-label={t('peerGraph.ariaLabel')}
            role="group"
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerLeave={onPointerUp}
            style={{ touchAction: 'none' }}
          >
            <defs>
              <pattern id="peer-graph-bg" width="40" height="40" patternUnits="userSpaceOnUse">
                <circle cx="20" cy="20" r="0.5" fill="#364156" />
              </pattern>
            </defs>
            <rect width="100%" height="100%" fill="url(#peer-graph-bg)" />

            <g transform={transform}>
              {renderEdges.map((edge, i) => {
                const a = nodeById.get(edge.source);
                const b = nodeById.get(edge.target);
                if (!a || !b) return null;
                const isDirectSpoke = a.kind === 'self' && b.kind === 'relay';
                const stroke = isDirectSpoke ? relaySpokeColor(b.online) : '#93a0b7';
                const strokeWidth = isDirectSpoke ? 3 : 1;
                return (
                  <line
                    key={`${edge.source}-${edge.target}-${i}`}
                    x1={a.x}
                    y1={a.y}
                    x2={b.x}
                    y2={b.y}
                    stroke={stroke}
                    strokeWidth={strokeWidth}
                    strokeDasharray={edge.kind === 'relay' && !isDirectSpoke ? '4 4' : undefined}
                    strokeOpacity={isDirectSpoke ? 0.9 : 0.55}
                  />
                );
              })}

              {renderNodes.map((node) => {
                if (node.kind === 'self') {
                  const fill = TIER_FILL[node.tier];
                  return (
                    <g
                      key={node.id}
                      transform={`translate(${node.x},${node.y})`}
                      onPointerDown={stopPanZoomPointer}
                      onClick={() => onNodeClick?.(node.nodeId)}
                      onKeyDown={(e) => {
                        if (onNodeClick && (e.key === 'Enter' || e.key === ' ')) {
                          e.preventDefault();
                          onNodeClick(node.nodeId);
                        }
                      }}
                      style={{ cursor: onNodeClick ? 'pointer' : undefined }}
                      role={onNodeClick ? 'button' : undefined}
                      tabIndex={onNodeClick ? 0 : undefined}
                      aria-label={node.label}
                    >
                      <circle
                        r={sizes.centerR + 6}
                        fill="none"
                        stroke="#c4b5fd"
                        strokeWidth={1}
                        strokeOpacity={0.4}
                      />
                      <circle
                        r={sizes.centerR}
                        fill={fill}
                        fillOpacity={0.9}
                        stroke="#c4b5fd"
                        strokeWidth={2}
                      />
                      <text
                        y={4}
                        textAnchor="middle"
                        fill="#f9fafc"
                        fontSize={11}
                        fontWeight={600}
                        style={{ pointerEvents: 'none', userSelect: 'none' }}
                      >
                        {t('peerGraph.meShort')}
                      </text>
                      <text
                        y={sizes.centerR + 14}
                        textAnchor="middle"
                        fill="#e3e8f0"
                        fontSize={10}
                        style={{ pointerEvents: 'none', userSelect: 'none' }}
                      >
                        {node.label}
                      </text>
                    </g>
                  );
                }

                if (node.kind === 'relay') {
                  const r = sizes.relayR;
                  const fill = TIER_FILL[node.tier];
                  return (
                    <g
                      key={node.id}
                      transform={`translate(${node.x},${node.y})`}
                      onPointerDown={stopPanZoomPointer}
                      onClick={() => onNodeClick?.(node.nodeId)}
                      onKeyDown={(e) => {
                        if (onNodeClick && (e.key === 'Enter' || e.key === ' ')) {
                          e.preventDefault();
                          onNodeClick(node.nodeId);
                        }
                      }}
                      style={{ cursor: onNodeClick ? 'pointer' : undefined }}
                      role={onNodeClick ? 'button' : undefined}
                      tabIndex={onNodeClick ? 0 : undefined}
                      aria-label={node.label}
                    >
                      <rect
                        x={-r}
                        y={-r}
                        width={r * 2}
                        height={r * 2}
                        rx={4}
                        fill={fill}
                        fillOpacity={node.online ? 0.85 : 0.55}
                        stroke={relaySpokeColor(node.online)}
                        strokeWidth={1.5}
                      />
                      <text
                        y={r + 12}
                        textAnchor="middle"
                        fill="#cdd4e2"
                        fontSize={10}
                        style={{ pointerEvents: 'none', userSelect: 'none' }}
                      >
                        {node.label}
                      </text>
                    </g>
                  );
                }

                const r = sizes.peerR;
                const fill = node.online ? TIER_FILL[node.tier] : '#48556a';
                return (
                  <g
                    key={node.id}
                    transform={`translate(${node.x},${node.y})`}
                    onPointerDown={stopPanZoomPointer}
                    onClick={() => onNodeClick?.(node.nodeId)}
                    onKeyDown={(e) => {
                      if (onNodeClick && (e.key === 'Enter' || e.key === ' ')) {
                        e.preventDefault();
                        onNodeClick(node.nodeId);
                      }
                    }}
                    style={{ cursor: onNodeClick ? 'pointer' : undefined }}
                    role={onNodeClick ? 'button' : undefined}
                    tabIndex={onNodeClick ? 0 : undefined}
                    aria-label={node.label}
                  >
                    <circle
                      r={r + 2}
                      fill="none"
                      stroke={relaySpokeColor(node.online)}
                      strokeWidth={1.5}
                      strokeOpacity={node.online ? 0.9 : 0.5}
                    />
                    <circle r={r} fill={fill} fillOpacity={0.92} stroke="#212d40" strokeWidth={1} />
                    <text
                      y={r + 12}
                      textAnchor="middle"
                      fill="#cdd4e2"
                      fontSize={10}
                      style={{ pointerEvents: 'none', userSelect: 'none' }}
                    >
                      {node.label}
                    </text>
                    {node.hops != null && node.hops > 1 ? (
                      <text
                        y={4}
                        textAnchor="middle"
                        fill="#fbbf24"
                        fontSize={8}
                        style={{ pointerEvents: 'none', userSelect: 'none' }}
                      >
                        {t('peerGraph.hopBadge', { count: node.hops })}
                      </text>
                    ) : null}
                  </g>
                );
              })}
            </g>
          </svg>
        </div>
      )}
      <div className="text-muted flex flex-wrap gap-x-4 gap-y-1 px-4 py-2 text-xs">
        <span className="flex items-center gap-1">
          <span className="inline-block h-2 w-2 rounded-full bg-violet-500" />
          {t('peerGraph.me')}
        </span>
        <span className="flex items-center gap-1">
          <span className="inline-block h-2 w-2 rounded-sm bg-green-500" />
          {t('peerGraph.relayHub')}
        </span>
        <span className="flex items-center gap-1">
          <span className="inline-block h-2 w-2 rounded-full bg-green-500" />
          {t('peerGraph.good')}
        </span>
        <span className="flex items-center gap-1">
          <span className="inline-block h-2 w-2 rounded-full bg-yellow-400" />
          {t('peerGraph.warn')}
        </span>
        <span className="flex items-center gap-1">
          <span className="inline-block h-2 w-2 rounded-full bg-red-500" />
          {t('peerGraph.poor')}
        </span>
        <span className="flex items-center gap-1.5">
          <svg width="24" height="8" aria-hidden>
            <line x1="0" y1="4" x2="24" y2="4" stroke="#22c55e" strokeWidth="3" />
          </svg>
          {t('peerGraph.directLink')}
        </span>
        <span className="flex items-center gap-1.5">
          <svg width="24" height="8" aria-hidden>
            <line
              x1="0"
              y1="4"
              x2="24"
              y2="4"
              stroke="#93a0b7"
              strokeWidth="1"
              strokeDasharray="4 4"
            />
          </svg>
          {t('peerGraph.relayLink')}
        </span>
      </div>
    </div>
  );
}
