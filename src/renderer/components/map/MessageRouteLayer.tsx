import L, { DomEvent } from 'leaflet';
import { ChevronLeft, ChevronRight, Pause, Play, X } from 'lucide-react-motion';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CircleMarker, Polyline, Popup, useMap } from 'react-leaflet';

import type { ChatMessageRouteMapStep } from '@/renderer/lib/chatMessageRouteView';
import { isDisplayableCoord } from '@/renderer/lib/coordUtils';
import type { OurPosition } from '@/renderer/lib/gpsSource';
import { useReduceMotion } from '@/renderer/lib/icons/iconMotionContext';
import { buildMapMessageRouteOverlay } from '@/renderer/lib/mapMessageRouteOverlay';
import type { MeshNode } from '@/renderer/lib/types';

const CONFIRMED_COLOR = '#38bdf8';
const POSSIBLE_COLOR = '#f59e0b';
const SELECTED_COLOR = '#4ade80';

export interface MessageRouteLayerProps {
  steps: readonly ChatMessageRouteMapStep[];
  nodes: ReadonlyMap<number, MeshNode>;
  ourPosition?: OurPosition | null;
  resolvePosition?: (nodeId: number) => { lat: number; lon: number } | null;
  /** False while the map panel is parked/hidden; gates Escape handling and map camera fitting. */
  active?: boolean;
  onClose: () => void;
}

function stepTitle(
  t: ReturnType<typeof useTranslation>['t'],
  step: ChatMessageRouteMapStep,
): string {
  if (step.kind === 'self') return t('chatPanel.messageRoute.toYou');
  if (step.kind === 'sender') return step.label || t('common.unknown');
  const hash = step.hash ?? '';
  if (hash.length === 1 && hash.charCodeAt(0) === 63) {
    return t('mapPanel.messageRoute.earlierHopsUnknown');
  }
  if (step.candidates.length === 0) {
    return t('mapPanel.messageRoute.unknownRepeater', { hash });
  }
  if (step.candidates.length > 1) {
    return t('mapPanel.messageRoute.possibleRepeaters', {
      count: step.candidates.length,
      hash,
    });
  }
  const name = step.candidates[0]?.name ?? hash;
  // Display-only comparison of two public labels; nothing here is a secret.
  if (name.localeCompare(hash) === 0) return name;
  return step.candidates[0]?.name
    ? t('mapPanel.messageRoute.namedRepeater', { name, hash })
    : t('mapPanel.messageRoute.unknownRepeater', { hash });
}

export function MessageRouteLayer({
  steps,
  nodes,
  ourPosition,
  resolvePosition,
  active = true,
  onClose,
}: MessageRouteLayerProps) {
  const { t } = useTranslation();
  const map = useMap();
  const reduceMotion = useReduceMotion();
  const [selectedKey, setSelectedKey] = useState<string>(steps[0]?.key ?? '');
  const [playing, setPlaying] = useState(false);
  const fitSignatureRef = useRef<string>('');
  const drawerRef = useRef<HTMLDivElement>(null);

  const positions = useMemo(() => {
    const out = new Map<number, { lat: number; lon: number }>();
    const candidateIds = new Set<number>();
    for (const step of steps) {
      for (const candidate of step.candidates) {
        candidateIds.add(candidate.nodeId);
      }
    }
    for (const nodeId of candidateIds) {
      if (resolvePosition) {
        const resolved = resolvePosition(nodeId);
        if (resolved) out.set(nodeId, resolved);
      } else {
        const node = nodes.get(nodeId);
        if (
          node?.latitude != null &&
          node.longitude != null &&
          isDisplayableCoord(node.latitude, node.longitude)
        ) {
          out.set(nodeId, { lat: node.latitude, lon: node.longitude });
        }
      }
    }
    if (ourPosition && isDisplayableCoord(ourPosition.lat, ourPosition.lon)) {
      const self = steps.find((step) => step.kind === 'self');
      const selfId = self?.candidates[0]?.nodeId;
      if (selfId != null) out.set(selfId, { lat: ourPosition.lat, lon: ourPosition.lon });
    }
    return out;
  }, [nodes, ourPosition, resolvePosition, steps]);

  const overlay = useMemo(
    () =>
      buildMapMessageRouteOverlay({
        steps,
        positions,
        selectedStepKey: selectedKey,
      }),
    [positions, selectedKey, steps],
  );

  const fitPointsSignature = overlay.steps
    .flatMap((step) => step.positioned)
    .map((candidate) => `${candidate.lat},${candidate.lon}`)
    .join(';');
  useEffect(() => {
    if (!active) return;
    if (fitSignatureRef.current === fitPointsSignature) return;
    fitSignatureRef.current = fitPointsSignature;
    const points = overlay.steps.flatMap((step) =>
      step.positioned.map((candidate) => [candidate.lat, candidate.lon] as [number, number]),
    );
    if (points.length === 0) return;
    if (typeof map.invalidateSize === 'function') map.invalidateSize(false);
    if (points.length === 1) {
      if (typeof map.flyTo === 'function') {
        map.flyTo(points[0], 14, {
          animate: !reduceMotion,
          duration: reduceMotion ? 0 : 0.35,
        });
      }
      return;
    }
    if (typeof map.fitBounds === 'function') {
      map.fitBounds(L.latLngBounds(points), {
        padding: [48, 48],
        maxZoom: 14,
        animate: !reduceMotion,
      });
    }
  }, [active, fitPointsSignature, map, overlay.steps, reduceMotion]);

  useEffect(() => {
    if (!active) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [active, onClose]);

  const selectedIndex = Math.max(
    0,
    steps.findIndex((step) => step.key === selectedKey),
  );
  const atStart = selectedIndex <= 0;
  const atEnd = selectedIndex >= steps.length - 1;

  const playingActive = playing && !reduceMotion && !atEnd;
  useEffect(() => {
    if (!playingActive) return;
    const timer = window.setTimeout(() => {
      const next = steps[selectedIndex + 1];
      if (next) setSelectedKey(next.key);
    }, 1600);
    return () => {
      window.clearTimeout(timer);
    };
  }, [playingActive, selectedIndex, steps]);

  const stepByKey = useCallback(
    (key: string) => overlay.steps.find((step) => step.key === key),
    [overlay.steps],
  );
  useEffect(() => {
    const el = drawerRef.current;
    if (!el) return;
    DomEvent.disableClickPropagation(el);
    DomEvent.disableScrollPropagation(el);
    return () => {
      DomEvent.off(el);
    };
  }, []);

  const selectedOverlay = stepByKey(selectedKey);

  return (
    <>
      {overlay.edges.map((edge, index) => (
        <Polyline
          key={`mr-edge-${index}`}
          positions={[edge.from, edge.to]}
          pathOptions={{
            color:
              edge.kind === 'possible'
                ? POSSIBLE_COLOR
                : edge.selected
                  ? SELECTED_COLOR
                  : CONFIRMED_COLOR,
            weight: edge.selected ? 4 : 2.5,
            dashArray: edge.kind === 'possible' ? '6 6' : undefined,
            opacity: edge.selected ? 0.95 : 0.7,
          }}
        />
      ))}
      {overlay.steps.flatMap((step) =>
        step.positioned.map((candidate) => (
          <CircleMarker
            key={`mr-node-${step.key}-${candidate.nodeId}`}
            center={[candidate.lat, candidate.lon]}
            radius={candidate.selected ? 9 : candidate.ambiguous ? 7 : 6}
            pathOptions={{
              color: candidate.selected
                ? SELECTED_COLOR
                : candidate.ambiguous
                  ? POSSIBLE_COLOR
                  : CONFIRMED_COLOR,
              fillColor: candidate.selected
                ? SELECTED_COLOR
                : candidate.ambiguous
                  ? POSSIBLE_COLOR
                  : CONFIRMED_COLOR,
              fillOpacity: candidate.selected
                ? 0.85
                : candidate.ambiguous && !candidate.preferred
                  ? 0.25
                  : 0.6,
              weight: candidate.selected ? 3 : 2,
              dashArray: candidate.ambiguous ? '4 4' : undefined,
            }}
          >
            <Popup>
              <div className="text-sm">
                {candidate.name || stepTitle(t, steps.find((s) => s.key === step.key) ?? steps[0])}
              </div>
            </Popup>
          </CircleMarker>
        )),
      )}
      <div
        ref={drawerRef}
        role="region"
        aria-label={t('mapPanel.messageRoute.heading')}
        style={{ zIndex: 600 }}
        className="bg-ink-900/95 border-ink-700 rounded-card shadow-level-3 absolute top-3 right-3 left-3 border p-3 text-xs sm:left-auto sm:w-80"
      >
        <div className="mb-2 flex items-start justify-between gap-2">
          <h3 className="text-ink-100 text-sm font-semibold">
            {t('mapPanel.messageRoute.heading')}
          </h3>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('mapPanel.messageRoute.close')}
            title={t('mapPanel.messageRoute.close')}
            className="text-muted hover:text-ink-100 rounded p-0.5"
          >
            <X aria-hidden size={14} />
          </button>
        </div>
        <ol className="max-h-56 space-y-1 overflow-y-auto">
          {overlay.steps.map((step, index) => {
            const model = steps.find((s) => s.key === step.key) ?? steps[0];
            const title = stepTitle(t, model);
            const missing = step.totalCandidates > 0 && step.positioned.length === 0;
            return (
              <li key={step.key}>
                <button
                  type="button"
                  aria-current={step.selected ? 'step' : undefined}
                  onClick={() => {
                    setSelectedKey(step.key);
                    setPlaying(false);
                  }}
                  className={`w-full rounded px-2 py-1 text-left ${
                    step.selected
                      ? 'bg-ink-700 text-ink-100'
                      : 'text-ink-300 hover:bg-ink-800 hover:text-ink-100'
                  }`}
                >
                  <span className="text-2xs text-muted mr-1.5 font-mono">{index + 1}</span>
                  <span>{title}</span>
                  {missing && (
                    <span className="text-badge ml-1 text-orange-400">
                      {t('mapPanel.messageRoute.positionUnknown')}
                    </span>
                  )}
                  {step.positioned.length > 1 && (
                    <span className="text-2xs text-muted mt-0.5 block pl-5">
                      {step.positioned.map((c) => c.name || t('common.unknown')).join(' · ')}
                    </span>
                  )}
                </button>
              </li>
            );
          })}
        </ol>
        <div className="text-muted text-2xs mt-2 space-y-0.5">
          {(overlay.steps.some((step) => step.totalCandidates > 1) ||
            overlay.edges.some((edge) => edge.kind === 'possible')) && (
            <p>{t('mapPanel.messageRoute.possibleNote')}</p>
          )}
          {!overlay.hasKnownPositions && (
            <p role="status">{t('mapPanel.messageRoute.noPositions')}</p>
          )}
          {selectedOverlay &&
          selectedOverlay.totalCandidates > 0 &&
          selectedOverlay.positioned.length === 0 ? (
            <p role="status">{t('mapPanel.messageRoute.selectedMissingPosition')}</p>
          ) : null}
        </div>
        {steps.length > 1 && (
          <div className="mt-2 flex items-center gap-1.5">
            <button
              type="button"
              disabled={atStart}
              onClick={() => {
                const prev = steps[selectedIndex - 1];
                if (prev) setSelectedKey(prev.key);
                setPlaying(false);
              }}
              aria-label={t('mapPanel.messageRoute.previous')}
              title={t('mapPanel.messageRoute.previous')}
              className="border-ink-700 text-ink-200 hover:bg-ink-800 rounded border p-1 disabled:opacity-40"
            >
              <ChevronLeft aria-hidden size={14} />
            </button>
            {!reduceMotion && (
              <button
                type="button"
                onClick={() => {
                  if (atEnd) {
                    setSelectedKey(steps[0]?.key ?? '');
                    setPlaying(true);
                    return;
                  }
                  setPlaying(!playingActive);
                }}
                aria-label={
                  playingActive ? t('mapPanel.messageRoute.pause') : t('mapPanel.messageRoute.play')
                }
                title={
                  playingActive ? t('mapPanel.messageRoute.pause') : t('mapPanel.messageRoute.play')
                }
                className="border-ink-700 text-ink-200 hover:bg-ink-800 rounded border p-1"
              >
                {playingActive ? <Pause aria-hidden size={14} /> : <Play aria-hidden size={14} />}
              </button>
            )}
            <button
              type="button"
              disabled={atEnd}
              onClick={() => {
                const next = steps[selectedIndex + 1];
                if (next) setSelectedKey(next.key);
                setPlaying(false);
              }}
              aria-label={t('mapPanel.messageRoute.next')}
              title={t('mapPanel.messageRoute.next')}
              className="border-ink-700 text-ink-200 hover:bg-ink-800 rounded border p-1 disabled:opacity-40"
            >
              <ChevronRight aria-hidden size={14} />
            </button>
          </div>
        )}
      </div>
    </>
  );
}
