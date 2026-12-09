import { DomEvent, type LeafletMouseEvent } from 'leaflet';
import { Ruler } from 'lucide-react-motion';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CircleMarker, Polyline, Rectangle, Tooltip, useMap } from 'react-leaflet';

import { isDisplayableCoord } from '@/renderer/lib/coordUtils';
import { type LatLon, polylineLengthKm } from '@/renderer/lib/map/measureMath';
import {
  type MgrsGridSquare,
  mgrsSquaresInBbox,
  pickMgrsPrecisionForBbox,
} from '@/renderer/lib/map/mgrsGrid';
import type { EmergencyIncident } from '@/renderer/lib/mecp/incidentTypes';
import { useIncidentStore } from '@/renderer/stores/incidentStore';
import { useMapToolStore } from '@/renderer/stores/mapToolStore';

import { MAP_CONTROL_CLASS } from './mapControlClasses';
import { MapLeftToolSlot } from './MapLeftToolRail';

/** Labels stay readable only when few squares are on screen. */
const MGRS_LABEL_MAX_SQUARES = 60;
const KM_TO_MI = 0.621371;

const MGRS_LINE_COLOR = '#93a0b7';
const MEASURE_LINE_COLOR = '#facc15';
const INCIDENT_SEVERITY_COLORS: Record<number, string> = {
  0: '#dc2626',
  1: '#ea580c',
  2: '#d97706',
  3: '#2563eb',
};

export function incidentMarkersFrom(
  incidents: Record<string, EmergencyIncident>,
): (EmergencyIncident & { lat: number; lon: number })[] {
  return Object.values(incidents).filter(
    (inc): inc is EmergencyIncident & { lat: number; lon: number } =>
      inc.status !== 'resolved' &&
      typeof inc.lat === 'number' &&
      typeof inc.lon === 'number' &&
      isDisplayableCoord(inc.lat, inc.lon),
  );
}

/** Unresolved incidents with coordinates (message or last-known sender position). */
export function IncidentMarkersLayer() {
  const { t } = useTranslation();
  const incidents = useIncidentStore((s) => s.incidents);
  const markers = useMemo(() => incidentMarkersFrom(incidents), [incidents]);
  if (markers.length === 0) return null;
  return (
    <>
      {markers.map((inc) => {
        const color = INCIDENT_SEVERITY_COLORS[inc.severity] ?? INCIDENT_SEVERITY_COLORS[3];
        return (
          <CircleMarker
            key={`incident-${inc.id}`}
            center={[inc.lat, inc.lon]}
            radius={11}
            pathOptions={{
              color,
              fillColor: color,
              fillOpacity: 0.35,
              weight: 3,
              ...(inc.isDrill ? { dashArray: '4 4' } : {}),
            }}
          >
            <Tooltip direction="top">
              {t(inc.isDrill ? 'mapPanel.incidentMarkerDrill' : 'mapPanel.incidentMarker', {
                sender: inc.senderName,
                codes: inc.codes.join(' '),
              })}
            </Tooltip>
          </CircleMarker>
        );
      })}
    </>
  );
}

/** MGRS squares for the current viewport at the finest precision under the square cap. */
export function MgrsGridLayer() {
  const map = useMap();
  const [squares, setSquares] = useState<MgrsGridSquare[]>([]);

  useEffect(() => {
    const update = () => {
      const b = map.getBounds();
      const south = b.getSouth();
      const west = b.getWest();
      const north = b.getNorth();
      const east = b.getEast();
      const precision = pickMgrsPrecisionForBbox(south, west, north, east);
      setSquares(precision == null ? [] : mgrsSquaresInBbox(south, west, north, east, precision));
    };
    map.whenReady(update);
    map.on('moveend', update);
    return () => {
      map.off('moveend', update);
    };
  }, [map]);

  const showLabels = squares.length <= MGRS_LABEL_MAX_SQUARES;
  return (
    <>
      {squares.map((sq) => (
        <Rectangle
          key={sq.label}
          bounds={sq.bounds}
          pathOptions={{ color: MGRS_LINE_COLOR, weight: 1, fill: false, interactive: false }}
        >
          {showLabels ? (
            <Tooltip permanent direction="center" className="mgrs-grid-label" opacity={0.8}>
              {sq.label}
            </Tooltip>
          ) : null}
        </Rectangle>
      ))}
    </>
  );
}

/** Click-to-measure polyline; toggling off clears the points. */
export function MeasureControl() {
  const map = useMap();
  const { t } = useTranslation();
  const controlRef = useRef<HTMLDivElement>(null);
  const [points, setPoints] = useState<LatLon[]>([]);
  const active = useMapToolStore((s) => s.measureActive);
  const setMeasureActive = useMapToolStore((s) => s.setMeasureActive);
  const setProfileActive = useMapToolStore((s) => s.setProfileActive);
  const setSitePlannerActive = useMapToolStore((s) => s.setSitePlannerActive);

  useEffect(() => {
    const el = controlRef.current;
    if (!el) return;
    DomEvent.disableClickPropagation(el);
    DomEvent.disableScrollPropagation(el);
    return () => {
      DomEvent.off(el);
    };
  }, []);

  useEffect(() => {
    return () => {
      setMeasureActive(false);
    };
  }, [setMeasureActive]);

  useEffect(() => {
    if (!active) return;
    const onClick = (e: LeafletMouseEvent) => {
      setPoints((prev) => [...prev, [e.latlng.lat, e.latlng.lng]]);
    };
    map.on('click', onClick);
    return () => {
      map.off('click', onClick);
    };
  }, [active, map]);

  const km = polylineLengthKm(points);
  return (
    <>
      <MapLeftToolSlot
        chrome={
          <div ref={controlRef} className="flex flex-col items-start gap-1">
            <button
              type="button"
              aria-pressed={active}
              aria-label={t(active ? 'mapPanel.measureStopAria' : 'mapPanel.measureStartAria')}
              title={t(active ? 'mapPanel.measureStopAria' : 'mapPanel.measureStartAria')}
              className={MAP_CONTROL_CLASS}
              onClick={(e) => {
                e.stopPropagation();
                const next = !active;
                if (next) {
                  setProfileActive(false);
                  setSitePlannerActive(false);
                }
                setMeasureActive(next);
                setPoints([]);
              }}
            >
              <Ruler aria-hidden className="h-3.5 w-3.5" />
              {t('mapPanel.measure')}
            </button>
            {active ? (
              <div
                role="status"
                className="bg-deep-black/90 border-ink-700 text-ink-100 rounded-lg border px-2.5 py-1.5 text-xs"
              >
                {points.length < 2
                  ? t('mapPanel.measureHint')
                  : t('mapPanel.measureTotal', {
                      km: km.toFixed(2),
                      mi: (km * KM_TO_MI).toFixed(2),
                    })}
              </div>
            ) : null}
          </div>
        }
      />
      {active && points.length >= 2 ? (
        <Polyline
          positions={points.map(([lat, lon]) => [lat, lon] as [number, number])}
          pathOptions={{ color: MEASURE_LINE_COLOR, weight: 3, dashArray: '6 6' }}
        />
      ) : null}
      {active
        ? points.map(([lat, lon], i) => (
            <CircleMarker
              key={`measure-${i}`}
              center={[lat, lon]}
              radius={4}
              pathOptions={{ color: MEASURE_LINE_COLOR, fillOpacity: 1, weight: 1 }}
            />
          ))
        : null}
    </>
  );
}
