import { Layers, Minus, Plus } from 'lucide-react-motion';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useNowMs } from '@/renderer/hooks/useNowMs';
import { formatDroneDistance } from '@/renderer/lib/droneReportParse';
import type { OurPosition } from '@/renderer/lib/gpsSource';
import { meshTilesAvailable } from '@/renderer/lib/mapBasemapUtils';
import {
  autoRangeKm,
  buildRadarNodes,
  nextRadarRange,
  RADAR_RANGE_STEPS_KM,
  radarCircleRadiusPx,
  type RadarNode,
  radarPoint,
} from '@/renderer/lib/meshRadar/geometry';
import { readReduceMotion, subscribeReduceMotion } from '@/renderer/lib/reduceMotionPreference';
import type { MeshNode } from '@/renderer/lib/types';
import { useDisplayUnitsStore } from '@/renderer/stores/displayUnitsStore';

import { IconButton } from '../ui/Button';
import { SELECT_BOX_SM_CLASS } from '../ui/formClasses';
import { MeshRadarBasemapUnderlay } from './MeshRadarBasemapUnderlay';

const NODE_COLOR: Record<RadarNode['kind'], string> = {
  companion: '#38bdf8',
  repeater: '#a78bfa',
  room: '#fbbf24',
  sensor: '#34d399',
};
const MAX_NODES = 200;

const RANGE_KEY = 'mesh-client:meshRadar:range';
const BASEMAP_UNDERLAY_KEY = 'mesh-client:meshRadar:basemapUnderlay';
/** Dark veil over the basemap so rings and nodes stay readable. */
const BASEMAP_VEIL = 'rgba(11, 15, 20, 0.55)';
const RADAR_BACKDROP = '#0b0f14';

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
  const { t, i18n } = useTranslation();
  const distanceUnit = useDisplayUnitsStore((s) => s.units.distance);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const [rangeKm, setRangeKm] = useState<number | 'auto'>(() => {
    try {
      const raw = localStorage.getItem(RANGE_KEY);
      if (raw === 'auto' || raw === null) return 'auto';
      const value = Number(raw);
      return RADAR_RANGE_STEPS_KM.includes(value as (typeof RADAR_RANGE_STEPS_KM)[number])
        ? value
        : 'auto';
    } catch (e: unknown) {
      console.debug('[MeshRadarView] range preference read failed:', e);
      return 'auto';
    }
  });
  const [basemapUnderlay, setBasemapUnderlay] = useState(() => {
    try {
      return localStorage.getItem(BASEMAP_UNDERLAY_KEY) === '1';
    } catch (e: unknown) {
      console.debug('[MeshRadarView] basemap underlay preference read failed:', e);
      return false;
    }
  });
  const tilesAvailable = meshTilesAvailable();
  const showBasemapUnderlay = basemapUnderlay && tilesAvailable;
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [hovered, setHovered] = useState<RadarNode | null>(null);
  const [pulse, setPulse] = useState<{ id: number; startedAt: number } | null>(null);
  const nowMs = useNowMs(true, 60_000);
  const nowSec = Math.floor(nowMs / 1000);
  const [reduceMotion, setReduceMotion] = useState(() => readReduceMotion());
  const lastPacketTs = useRef(0);
  const hasPosition = ourPosition != null;

  useEffect(
    () =>
      subscribeReduceMotion(() => {
        setReduceMotion(readReduceMotion());
      }),
    [],
  );

  const allNodes = useMemo(
    () =>
      buildRadarNodes(nodes.values(), ourPosition ?? { lat: 0, lon: 0 }, {
        rangeKm: 500,
        maxNodes: MAX_NODES,
        nowMs,
      }),
    [nodes, ourPosition, nowMs],
  );

  const effectiveRange = rangeKm === 'auto' ? autoRangeKm(allNodes, 20) : Math.max(0.1, rangeKm);
  const minRange = RADAR_RANGE_STEPS_KM[0] ?? 1;
  const maxRange = RADAR_RANGE_STEPS_KM[RADAR_RANGE_STEPS_KM.length - 1] ?? 500;

  const zoomBy = (direction: 1 | -1) => {
    setRangeKm(nextRadarRange(effectiveRange, direction));
  };

  useEffect(() => {
    try {
      localStorage.setItem(RANGE_KEY, String(rangeKm));
    } catch (e: unknown) {
      console.debug('[MeshRadarView] range preference write failed:', e);
    }
  }, [rangeKm]);

  useEffect(() => {
    try {
      localStorage.setItem(BASEMAP_UNDERLAY_KEY, basemapUnderlay ? '1' : '0');
    } catch (e: unknown) {
      console.debug('[MeshRadarView] basemap underlay preference write failed:', e);
    }
  }, [basemapUnderlay]);

  const plotted = useMemo(
    () =>
      ourPosition
        ? buildRadarNodes(nodes.values(), ourPosition, {
            rangeKm: effectiveRange,
            maxNodes: MAX_NODES,
            nowMs,
          })
        : [],
    [nodes, ourPosition, effectiveRange, nowMs],
  );

  const selfNode = nodes.get(myNodeNum);
  const withoutPosition = useMemo(
    () =>
      [...nodes.values()].filter(
        (node) =>
          node.node_id !== myNodeNum &&
          (node.latitude == null ||
            node.longitude == null ||
            (node.latitude === 0 && node.longitude === 0)),
      ).length,
    [nodes, myNodeNum],
  );

  const lastHeardLabel = (node: RadarNode): string => {
    if (node.lastHeard == null) return t('meshRadar.lastHeardUnknown');
    const minutes = Math.max(0, Math.round(nowSec - node.lastHeard) / 60);
    return minutes < 60
      ? t('meshRadar.lastHeardMinutes', { count: Math.max(1, Math.round(minutes)) })
      : t('meshRadar.lastHeardHours', { count: Math.round(minutes / 60) });
  };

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
  }, [hasPosition]);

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
    const targetWidth = Math.floor(size.width * dpr);
    const targetHeight = Math.floor(size.height * dpr);
    // Avoid reallocating the GPU backing store on every packet pulse when size is unchanged.
    if (canvas.width !== targetWidth || canvas.height !== targetHeight) {
      canvas.width = targetWidth;
      canvas.height = targetHeight;
    }
    context.setTransform(dpr, 0, 0, dpr, 0, 0);

    let animation = 0;
    const draw = (now: number) => {
      if (document.hidden) {
        animation = 0;
        return;
      }
      const width = size.width;
      const height = size.height;
      const cx = width / 2;
      const cy = height / 2;
      const radius = radarCircleRadiusPx(width, height);
      context.clearRect(0, 0, width, height);
      context.fillStyle = RADAR_BACKDROP;
      context.fillRect(0, 0, width, height);
      if (showBasemapUnderlay) {
        // Punch a hole so the Leaflet underlay shows through, then veil for contrast.
        context.save();
        context.globalCompositeOperation = 'destination-out';
        context.beginPath();
        context.arc(cx, cy, radius, 0, Math.PI * 2);
        context.fill();
        context.restore();
        context.fillStyle = BASEMAP_VEIL;
        context.beginPath();
        context.arc(cx, cy, radius, 0, Math.PI * 2);
        context.fill();
      }

      context.strokeStyle = 'rgba(148, 163, 184, 0.22)';
      context.lineWidth = 1;
      for (let ring = 1; ring <= 4; ring += 1) {
        context.beginPath();
        context.arc(cx, cy, (radius * ring) / 4, 0, Math.PI * 2);
        context.stroke();
        context.fillStyle = 'rgba(148, 163, 184, 0.65)';
        context.font = '10px sans-serif';
        context.fillText(
          formatDroneDistance((effectiveRange * ring) / 4, distanceUnit, i18n.language),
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
        const size = node.clamped ? 2.5 : 3.5;
        if (node.kind === 'repeater') {
          context.rect(point.x - size, point.y - size, size * 2, size * 2);
        } else if (node.kind === 'room') {
          context.moveTo(point.x, point.y - size - 1);
          context.lineTo(point.x + size + 1, point.y);
          context.lineTo(point.x, point.y + size + 1);
          context.lineTo(point.x - size - 1, point.y);
          context.closePath();
        } else if (node.kind === 'sensor') {
          context.moveTo(point.x, point.y - size - 1);
          context.lineTo(point.x + size + 1, point.y + size);
          context.lineTo(point.x - size - 1, point.y + size);
          context.closePath();
        } else {
          context.arc(point.x, point.y, size, 0, Math.PI * 2);
        }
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

    const onVisibilityChange = () => {
      if (document.hidden) {
        if (animation) {
          cancelAnimationFrame(animation);
          animation = 0;
        }
      } else {
        draw(performance.now());
      }
    };
    if (!document.hidden) {
      draw(performance.now());
    }
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      if (animation) cancelAnimationFrame(animation);
    };
  }, [
    size,
    plotted,
    effectiveRange,
    pulse,
    reduceMotion,
    showBasemapUnderlay,
    distanceUnit,
    i18n.language,
  ]);

  const handlePointer = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    const cx = size.width / 2;
    const cy = size.height / 2;
    const radius = radarCircleRadiusPx(size.width, size.height);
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
    <div
      ref={wrapRef}
      className="relative h-full min-h-0 w-full"
      onWheel={(event) => {
        if (event.deltaY === 0) return;
        zoomBy(event.deltaY < 0 ? 1 : -1);
      }}
    >
      <div className="absolute top-3 left-3 z-[500] flex items-start gap-1">
        <div
          className="border-ink-700 bg-deep-black/90 shadow-level-1 rounded-control flex flex-col overflow-hidden border"
          role="group"
          aria-label={t('liveTraffic.zoomControls')}
        >
          <IconButton
            size="sm"
            variant="ghost"
            className="rounded-none"
            aria-label={t('liveTraffic.zoomIn')}
            title={t('liveTraffic.zoomIn')}
            disabled={rangeKm !== 'auto' && effectiveRange <= minRange}
            onClick={() => {
              zoomBy(1);
            }}
            icon={<Plus aria-hidden className="h-4 w-4" />}
          />
          <IconButton
            size="sm"
            variant="ghost"
            className="border-ink-700 rounded-none border-t"
            aria-label={t('liveTraffic.zoomOut')}
            title={t('liveTraffic.zoomOut')}
            disabled={rangeKm !== 'auto' && effectiveRange >= maxRange}
            onClick={() => {
              zoomBy(-1);
            }}
            icon={<Minus aria-hidden className="h-4 w-4" />}
          />
        </div>
        <label className="bg-deep-black/90 text-ink-200 shadow-level-2 rounded-control border-ink-700 flex h-8 items-center gap-1.5 border px-2 text-xs font-medium backdrop-blur-sm">
          <span className="text-muted">{t('meshRadar.range')}</span>
          <select
            id="meshRadarRange"
            className={SELECT_BOX_SM_CLASS}
            value={String(rangeKm)}
            onChange={(event) => {
              const value = event.target.value;
              setRangeKm(value === 'auto' ? 'auto' : Number(value));
            }}
            aria-label={t('meshRadar.range')}
          >
            <option value="auto">{t('meshRadar.auto')}</option>
            {RADAR_RANGE_STEPS_KM.map((value) => (
              <option key={value} value={value}>
                {t('meshRadar.km', {
                  count: formatDroneDistance(value, distanceUnit, i18n.language),
                })}
              </option>
            ))}
          </select>
        </label>
        <IconButton
          size="sm"
          variant="ghost"
          active={showBasemapUnderlay ? 'brand' : false}
          className="bg-deep-black/90 border-ink-700 shadow-level-1 border"
          aria-label={t('meshRadar.basemapUnderlay')}
          aria-pressed={showBasemapUnderlay}
          title={t('meshRadar.basemapUnderlay')}
          disabled={!tilesAvailable}
          onClick={() => {
            setBasemapUnderlay((value) => !value);
          }}
          icon={<Layers aria-hidden className="h-4 w-4" />}
        />
      </div>
      {showBasemapUnderlay && ourPosition ? (
        <MeshRadarBasemapUnderlay
          lat={ourPosition.lat}
          lon={ourPosition.lon}
          rangeKm={effectiveRange}
          width={size.width}
          height={size.height}
        />
      ) : null}
      <canvas
        ref={canvasRef}
        role="img"
        aria-label={t('meshRadar.aria')}
        className="focus-visible:outline-brand-green relative z-[1] h-full w-full cursor-crosshair focus-visible:outline-2"
        tabIndex={0}
        onPointerMove={handlePointer}
        onClick={handlePointer}
        onKeyDown={(event) => {
          if (event.key === '+' || event.key === '=') {
            event.preventDefault();
            zoomBy(1);
          } else if (event.key === '-' || event.key === '_') {
            event.preventDefault();
            zoomBy(-1);
          }
        }}
      />
      {hovered ? (
        <div className="bg-deep-black/90 text-ink-100 border-ink-700 text-2xs pointer-events-none absolute right-2 bottom-2 z-[2] rounded border px-2 py-1">
          <div className="font-semibold">{hovered.name}</div>
          <div className="text-ink-300">
            {formatDroneDistance(hovered.distanceKm, distanceUnit, i18n.language)} ·{' '}
            {Math.round(hovered.bearing)}°
            {hovered.hops != null ? ` · ${t('meshRadar.hops', { count: hovered.hops })}` : ''}
            {hovered.snr != null ? ` · SNR ${hovered.snr.toFixed(1)} dB` : ''}
          </div>
          <div className="text-ink-400">{lastHeardLabel(hovered)}</div>
        </div>
      ) : null}
      <ul className="focus-within:border-ink-700 focus-within:bg-deep-black/95 sr-only focus-within:not-sr-only focus-within:absolute focus-within:right-2 focus-within:bottom-2 focus-within:z-[600] focus-within:max-h-48 focus-within:overflow-auto focus-within:rounded focus-within:border focus-within:p-2 focus-within:text-xs">
        {plotted.map((node) => {
          const label = `${node.name}: ${t('meshRadar.listItem', {
            distance: formatDroneDistance(node.distanceKm, distanceUnit, i18n.language),
            bearing: Math.round(node.bearing),
            kind: node.kind,
          })}`;
          return (
            <li key={node.id}>
              {onNodeClick ? (
                <button
                  type="button"
                  className="focus-visible:outline-brand-green text-left focus-visible:outline-2"
                  aria-label={t('meshRadar.openNode', { name: node.name })}
                  onClick={() => {
                    onNodeClick(node.id);
                  }}
                >
                  {label}
                </button>
              ) : (
                label
              )}
            </li>
          );
        })}
      </ul>
      {selfNode ? null : <span className="sr-only">{t('meshRadar.selfUnknown')}</span>}
      <div className="text-ink-400 text-2xs pointer-events-none absolute bottom-2 left-2 z-[2]">
        {t('meshRadar.footer', {
          plotted: plotted.length,
          noPosition: withoutPosition,
        })}
      </div>
    </div>
  );
}
