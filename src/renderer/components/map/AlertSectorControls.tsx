import { DomEvent, type LeafletMouseEvent } from 'leaflet';
import { ShieldAlert } from 'lucide-react-motion';
import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useMap } from 'react-leaflet';

import { useAlertSectorStore } from '@/renderer/stores/alertSectorStore';
import { useMapToolStore } from '@/renderer/stores/mapToolStore';

import { MAP_CONTROL_CLASS, MAP_OVERLAY_PANEL_CLASS } from './mapControlClasses';
import { MapLeftToolSlot } from './MapLeftToolRail';

const DEFAULT_RADIUS_M = 500;

/** Left-rail tool: place circle alert sectors by clicking the map. */
export function AlertSectorControls(): React.JSX.Element {
  const map = useMap();
  const { t } = useTranslation();
  const controlRef = useRef<HTMLDivElement>(null);
  const drawActive = useAlertSectorStore((s) => s.drawActive);
  const setDrawActive = useAlertSectorStore((s) => s.setDrawActive);
  const addSector = useAlertSectorStore((s) => s.addSector);
  const exportLogCsv = useAlertSectorStore((s) => s.exportLogCsv);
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
    if (!drawActive) return;
    const onClick = (e: LeafletMouseEvent) => {
      addSector({
        name: `Sector ${useAlertSectorStore.getState().sectors.length + 1}`,
        shape: {
          kind: 'circle',
          center: { lat: e.latlng.lat, lon: e.latlng.lng },
          radiusM: DEFAULT_RADIUS_M,
        },
        nodeIds: [],
      });
    };
    map.on('click', onClick);
    return () => {
      map.off('click', onClick);
    };
  }, [drawActive, map, addSector]);

  const toggle = () => {
    if (drawActive) {
      setDrawActive(false);
      return;
    }
    setMeasureActive(false);
    setProfileActive(false);
    setSitePlannerActive(false);
    setDrawActive(true);
  };

  return (
    <MapLeftToolSlot
      chrome={
        <div ref={controlRef} className="flex flex-col items-start gap-1">
          <button
            type="button"
            aria-pressed={drawActive}
            aria-label={t(
              drawActive ? 'mapPanel.alertSectors.stopAria' : 'mapPanel.alertSectors.startAria',
            )}
            title={t(
              drawActive ? 'mapPanel.alertSectors.stopAria' : 'mapPanel.alertSectors.startAria',
            )}
            className={MAP_CONTROL_CLASS}
            onClick={(e) => {
              e.stopPropagation();
              toggle();
            }}
          >
            <ShieldAlert aria-hidden className="h-3.5 w-3.5" />
            {t('mapPanel.alertSectors.button')}
          </button>
          {drawActive ? (
            <div
              className={`${MAP_OVERLAY_PANEL_CLASS} w-56 text-xs`}
              role="region"
              aria-label={t('mapPanel.alertSectors.panelAria')}
            >
              <p className="text-ink-300">{t('mapPanel.alertSectors.hintCircle')}</p>
              <button
                type="button"
                className={`${MAP_CONTROL_CLASS} mt-2`}
                aria-label={t('mapPanel.alertSectors.exportLogAria')}
                onClick={() => {
                  const csv = exportLogCsv();
                  void navigator.clipboard?.writeText(csv).catch((err: unknown) => {
                    console.debug('[AlertSectorControls] clipboard failed:', err);
                  });
                }}
              >
                {t('mapPanel.alertSectors.exportLog')}
              </button>
            </div>
          ) : null}
        </div>
      }
    />
  );
}
