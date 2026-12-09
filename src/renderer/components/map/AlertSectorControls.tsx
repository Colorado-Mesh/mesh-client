import { DomEvent, type LeafletMouseEvent } from 'leaflet';
import { ShieldAlert, X } from 'lucide-react-motion';
import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useMap } from 'react-leaflet';

import { defaultAlertSectorNodeIds } from '@/renderer/lib/map/defaultAlertSectorNodeIds';
import { getRadioCapabilities } from '@/renderer/lib/radio/providerFactory';
import {
  alertSectorMatchesProtocol,
  useAlertSectorStore,
} from '@/renderer/stores/alertSectorStore';
import { useMapToolStore } from '@/renderer/stores/mapToolStore';
import type { MeshProtocol } from '@/shared/meshProtocol';

import { useToast } from '../Toast';
import { MAP_CONTROL_CLASS, MAP_OVERLAY_PANEL_CLASS } from './mapControlClasses';
import { MapLeftToolSlot } from './MapLeftToolRail';

const DEFAULT_RADIUS_M = 500;

export interface AlertSectorControlsProps {
  /** Active protocol — gates Alert Sectors by protocol capabilities and scopes created sectors. */
  protocol?: MeshProtocol;
  /** Plotted nodes with displayable GPS — default watch list when placing sectors. */
  monitoredNodeIds?: readonly number[];
  /** When set and plotted, new sectors watch only this node. */
  selectedNodeId?: number | null;
}

/** Left-rail tool: place circle alert sectors by clicking the map. */
export function AlertSectorControls({
  protocol,
  monitoredNodeIds = [],
  selectedNodeId = null,
}: AlertSectorControlsProps): React.JSX.Element | null {
  const map = useMap();
  const { t } = useTranslation();
  const { addToast } = useToast();
  const controlRef = useRef<HTMLDivElement>(null);

  const supported =
    protocol === undefined || !getRadioCapabilities(protocol).hasReticulumDiscoveryMap;
  const drawActive = useAlertSectorStore((s) => s.drawActive);
  const allSectors = useAlertSectorStore((s) => s.sectors);
  const sectors = allSectors.filter((s) => alertSectorMatchesProtocol(s, protocol));
  const setDrawActive = useAlertSectorStore((s) => s.setDrawActive);
  const addSector = useAlertSectorStore((s) => s.addSector);
  const removeSector = useAlertSectorStore((s) => s.removeSector);
  const exportLogCsv = useAlertSectorStore((s) => s.exportLogCsv);
  const setMeasureActive = useMapToolStore((s) => s.setMeasureActive);
  const setProfileActive = useMapToolStore((s) => s.setProfileActive);
  const setSitePlannerActive = useMapToolStore((s) => s.setSitePlannerActive);
  const setWardrivePanelOpen = useMapToolStore((s) => s.setWardrivePanelOpen);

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
    if (!supported || !drawActive) return;
    const onClick = (e: LeafletMouseEvent) => {
      const count = useAlertSectorStore
        .getState()
        .sectors.filter((s) => alertSectorMatchesProtocol(s, protocol)).length;
      const nodeIds = defaultAlertSectorNodeIds({
        monitoredNodeIds,
        selectedNodeId,
      });
      const result = addSector({
        name: t('mapPanel.alertSectors.defaultName', { n: count + 1 }),
        shape: {
          kind: 'circle',
          center: { lat: e.latlng.lat, lon: e.latlng.lng },
          radiusM: DEFAULT_RADIUS_M,
        },
        nodeIds,
        ...(protocol !== undefined ? { protocol } : {}),
      });
      if (!result.ok && result.code === 'cap') {
        addToast(t('mapPanel.alertSectors.sectorLimit'), 'warning');
      }
    };
    map.on('click', onClick);
    return () => {
      map.off('click', onClick);
    };
  }, [
    supported,
    drawActive,
    map,
    addSector,
    addToast,
    t,
    monitoredNodeIds,
    selectedNodeId,
    protocol,
  ]);

  if (!supported) return null;

  const toggle = () => {
    if (drawActive) {
      setDrawActive(false);
      return;
    }
    setMeasureActive(false);
    setProfileActive(false);
    setSitePlannerActive(false);
    setWardrivePanelOpen(false);
    setDrawActive(true);
  };

  const panelOpen = drawActive || sectors.length > 0;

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
          {panelOpen ? (
            <div
              className={`${MAP_OVERLAY_PANEL_CLASS} w-56 text-xs`}
              role="region"
              aria-label={t('mapPanel.alertSectors.panelAria')}
            >
              {drawActive ? (
                <p className="text-ink-300">{t('mapPanel.alertSectors.hintCircle')}</p>
              ) : null}
              {sectors.length > 0 ? (
                <ul
                  className={`text-ink-200 max-h-32 space-y-1 overflow-y-auto ${drawActive ? 'mt-2' : ''}`}
                  aria-label={t('mapPanel.alertSectors.sectorListAria')}
                >
                  {sectors.map((sector) => (
                    <li key={sector.id} className="flex items-center justify-between gap-2">
                      <span className="truncate">{sector.name}</span>
                      <button
                        type="button"
                        className={`${MAP_CONTROL_CLASS} shrink-0 px-1.5 py-0.5`}
                        aria-label={t('mapPanel.alertSectors.removeSectorAria', {
                          name: sector.name,
                        })}
                        onClick={() => {
                          removeSector(sector.id);
                        }}
                      >
                        <X aria-hidden className="h-3 w-3" />
                      </button>
                    </li>
                  ))}
                </ul>
              ) : null}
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
