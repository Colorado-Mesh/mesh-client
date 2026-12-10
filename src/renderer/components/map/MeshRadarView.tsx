import type { PointerEvent as ReactPointerEvent } from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { OurPosition } from '@/renderer/lib/gpsSource';
import {
  autoRangeKm,
  buildRadarNodes,
  RADAR_RANGES_KM,
  type RadarNode,
  radarPoint,
} from '@/renderer/lib/meshRadar/geometry';
import { readReduceMotion } from '@/renderer/lib/reduceMotionPreference';
import type { MeshNode } from '@/renderer/lib/types';

const NODE_COLOR: Record<RadarNode['kind'], string> = {
  companion: '#38bdf8',
  repeater: '#a78bfa',
  room: '#fbbf24',
  sensor: '#34d399',
};
const MAX_NODES = 200;

type RangeMode = 'auto' | (typeof RADAR_RANGES_KM)[number];

export interface MeshRadarViewProps {
  nodes: ReadonlyMap<number, MeshNode>;
  myNodeNum: number;
  ourPosition: OurPosition | null;
  packets?: readonly { ts: number; fromNodeId?: number | null }[];
  onNodeClick?: (nodeId: number) => void;
}

/** Polar "who is around me" view: own position at the centre, heard nodes by bearing/distance. */
export function MeshRadarView({
  nodes,
  myNodeNum,
  ourPosition,
  packets,
  onNodeClick,
}: MeshRadarViewProps) {
  const { t } = useTranslation();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const [rangeMode, setRangeMode] = useState<RangeMode>('auto');
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [hovered, setHovered] = useState<RadarNode | null>(null);
  const [pulse, setPulse] = useState<{ id: number; startedAt: number } | null>(null);
  const reduceMotion = useMemo(() => readReduceMotion(), []);
  const lastPacketTs = useRef(0);

  const allNodes = useMemo(
    () =>
      buildRadarNodes(nodes.values(), ourPosition ?? { lat: 0, lon: 0 }, {
        rangeKm: 500,
        maxNodes: MAX_NODES,
      }),
    [nodes, ourPosition],
  );

  const rangeKm = rangeMode === 'auto' ? autoRangeKm(allNodes, 20) : Math.max(0.1, rangeMode);

  const plotted = useMemo(
    () =>
      ourPosition
        ? buildRadarNodes(nodes.values(), ourPosition, {
            rangeKm,
            maxNodes: MAX_NODES,
          })
        : [],
    [nodes, ourPosition, rangeKm],
  );

  const selfNode = nodes.get(myNodeNum);

  useEffect(() => {
    const target = wrapRef.current;
    if (!target) return;
    const update = () => {
      setSize({ width: target.clientWidth, height: target.clientHeight });
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(target);
    return () => {
      observer.disconnect();
    };
  }, []);

  useEffect(() => {
    if (!packets || packets.length === 0 || reduceMotion) return;
    let newest: { ts: number; fromNodeId?: number | null } | null = null;
    for (const packet of packets) {
      if (packet.ts > lastPacketTs.current && (!newest || packet.ts > newest.ts)) {
        newest = packet;
      }
    }
    if (!newest) return;
    lastPacketTs.current = newest.ts;
    if (typeof newest.fromNodeId === 'number') {
      // fallow-ignore-next-line added-suppression -- external packet stream drives the pulse
      // eslint-disable-next-line react-hooks/set-state-in-effect -- external packet stream drives the pulse
      setPulse({ id: newest.fromNodeId, startedAt: performance.now() });
    }
  }, [packets, reduceMotion]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || size.width === 0 || size.height === 0) return;
    const context = canvas.getContext('2d');
    if (!context) return;
    const dpr = Math.min(1.5, window.devicePixelRatio || 1);
    canvas.width = Math.floor(size.width * dpr);
    canvas.height = Math.floor(size.height * dpr);
    context.setTransform(dpr, 0, 0, dpr, 0, 0);

    let animation = 0;
    const draw = (now: number) => {
      const width = size.width;
      const height = size.height;
      const cx = width / 2;
      const cy = height / 2;
      const radius = Math.max(10, Math.min(width, height) / 2 - 24);
      context.clearRect(0, 0, width, height);
      context.fillStyle = '#0b0f14';
      context.fillRect(0, 0, width, height);

      context.strokeStyle = 'rgba(148, 163, 184, 0.22)';
      context.lineWidth = 1;
      for (let ring = 1; ring <= 4; ring += 1) {
        context.beginPath();
        context.arc(cx, cy, (radius * ring) / 4, 0, Math.PI * 2);
        context.stroke();
        context.fillStyle = 'rgba(148, 163, 184, 0.65)';
        context.font = '10px sans-serif';
        context.fillText(
          `${Math.round((rangeKm * ring) / 4)} km`,
          cx + 4,
          cy - (radius * ring) / 4 + 12,
        );
      }
      context.strokeStyle = 'rgba(148, 163, 184, 0.35)';
      context.beginPath();
      context.moveTo(cx, cy - radius);
      context.lineTo(cx, cy + radius);
      context.moveTo(cx - radius, cy);
      context.lineTo(cx + radius, cy);
      context.stroke();
      context.fillStyle = 'rgba(226, 232, 240, 0.8)';
      context.font = '11px sans-serif';
      context.fillText('N', cx, cy - radius - 6);

      if (pulse && !reduceMotion) {
        const progress = Math.min(1, (now - pulse.startedAt) / 900);
        const target = plotted.find((node) => node.id === pulse.id);
        if (target && progress < 1) {
          const point = radarPoint(target, cx, cy, radius);
          context.strokeStyle = `rgba(56, 189, 248, ${1 - progress})`;
          context.beginPath();
          context.arc(point.x, point.y, 4 + progress * 14, 0, Math.PI * 2);
          context.stroke();
          animation = requestAnimationFrame(draw);
        } else {
          animation = 0;
        }
      } else {
        animation = 0;
      }

      for (const node of plotted) {
        const point = radarPoint(node, cx, cy, radius);
        context.globalAlpha = node.level === 0 ? 0.35 : node.level === 1 ? 0.55 : 1;
        context.fillStyle = NODE_COLOR[node.kind];
        context.beginPath();
        context.arc(point.x, point.y, node.clamped ? 2.5 : 3.5, 0, Math.PI * 2);
        context.fill();
        if (node.hops != null && node.hops > 1) {
          context.strokeStyle = NODE_COLOR[node.kind];
          context.beginPath();
          context.arc(point.x, point.y, 5.5, 0, Math.PI * 2);
          context.stroke();
        }
      }
      context.globalAlpha = 1;
      context.fillStyle = '#e2e8f0';
      context.beginPath();
      context.arc(cx, cy, 4, 0, Math.PI * 2);
      context.fill();
    };

    draw(performance.now());
    return () => {
      if (animation) cancelAnimationFrame(animation);
    };
  }, [size, plotted, rangeKm, pulse, reduceMotion]);

  const handlePointer = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    const cx = size.width / 2;
    const cy = size.height / 2;
    const radius = Math.max(10, Math.min(size.width, size.height) / 2 - 24);
    let best: RadarNode | null = null;
    let bestDistance = 10;
    for (const node of plotted) {
      const point = radarPoint(node, cx, cy, radius);
      const distance = Math.hypot(point.x - x, point.y - y);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = node;
      }
    }
    setHovered(best);
    if (event.type === 'click' && best && onNodeClick) onNodeClick(best.id);
  };

  if (!ourPosition) {
    return (
      <div className="text-ink-400 flex h-full min-h-0 flex-col items-center justify-center gap-2 p-4 text-center text-xs">
        <p>{t('meshRadar.noPosition')}</p>
      </div>
    );
  }

  return (
    <div ref={wrapRef} className="relative h-full min-h-0 w-full">
      <div className="absolute top-2 left-2 z-10 flex items-center gap-1">
        <label className="text-ink-300 text-2xs flex items-center gap-1" htmlFor="meshRadarRange">
          {t('meshRadar.range')}
          <select
            id="meshRadarRange"
            className="border-ink-600 bg-deep-black text-ink-200 rounded border px-1 py-0.5"
            value={String(rangeMode)}
            onChange={(event) => {
              const value = event.target.value;
              setRangeMode(value === 'auto' ? 'auto' : (Number(value) as RangeMode));
            }}
          >
            <option value="auto">{t('meshRadar.auto')}</option>
            {RADAR_RANGES_KM.map((value) => (
              <option key={value} value={value}>
                {t('meshRadar.km', { count: value })}
              </option>
            ))}
          </select>
        </label>
      </div>
      <canvas
        ref={canvasRef}
        role="img"
        aria-label={t('meshRadar.aria')}
        className="h-full w-full cursor-crosshair"
        onPointerMove={handlePointer}
        onClick={handlePointer}
      />
      {hovered ? (
        <div className="bg-deep-black/90 text-ink-100 border-ink-700 text-2xs pointer-events-none absolute right-2 bottom-2 rounded border px-2 py-1">
          <div className="font-semibold">{hovered.name}</div>
          <div className="text-ink-300">
            {hovered.distanceKm.toFixed(1)} km · {Math.round(hovered.bearing)}°
            {hovered.hops != null ? ` · ${t('meshRadar.hops', { count: hovered.hops })}` : ''}
          </div>
        </div>
      ) : null}
      <ul className="sr-only">
        {plotted.map((node) => (
          <li key={node.id}>
            {node.name}:{' '}
            {t('meshRadar.listItem', {
              distance: node.distanceKm.toFixed(1),
              bearing: Math.round(node.bearing),
              kind: node.kind,
            })}
          </li>
        ))}
      </ul>
      {selfNode ? null : <span className="sr-only">{t('meshRadar.selfUnknown')}</span>}
    </div>
  );
}
