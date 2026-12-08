import { Layers } from 'lucide-react-motion';
import { type ReactNode, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { isValidMapBasemapId } from '@/renderer/lib/mapBasemapUtils';
import { useCustomMapSourcesStore } from '@/renderer/stores/customMapSourcesStore';
import { useMapLayerStore } from '@/renderer/stores/mapLayerStore';

import { CHECKBOX_CLASS, SELECT_BOX_SM_CLASS } from '../ui/formClasses';
import { MAP_CONTROL_CLASS, MAP_OVERLAY_PANEL_CLASS } from './mapControlClasses';

/**
 * Shared top-right Layers button and popover frame used by every map view
 * (Overview, Reticulum, and Live traffic inline/pop-out).
 */
export function MapLayersPopover({
  open,
  onToggle,
  children,
}: {
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col items-end gap-2">
      <button
        type="button"
        aria-label={t('mapPanel.layerControlsAria')}
        aria-expanded={open}
        className={MAP_CONTROL_CLASS}
        onClick={onToggle}
      >
        <Layers aria-hidden className="h-3.5 w-3.5" />
        {t('mapPanel.layerControls')}
      </button>
      {open ? <div className={MAP_OVERLAY_PANEL_CLASS}>{children}</div> : null}
    </div>
  );
}

/**
 * Shared basemap selector backed by `useMapLayerStore`. Loads custom map sources on demand
 * when mounted inside an open Layers popover.
 */
export function MapBasemapSection({
  includeLocalOnlyTiles = true,
}: {
  /** When false (plain browser dev preview without `mesh-tiles:`), show only dark/osm options. */
  includeLocalOnlyTiles?: boolean;
}) {
  const { t } = useTranslation();
  const basemapId = useMapLayerStore((s) => s.basemapId);
  const setBasemapId = useMapLayerStore((s) => s.setBasemapId);
  const basemapAutoDayNight = useMapLayerStore((s) => s.basemapAutoDayNight);
  const setBasemapAutoDayNight = useMapLayerStore((s) => s.setBasemapAutoDayNight);
  const customSources = useCustomMapSourcesStore((s) => s.sources);
  const ensureCustomSources = useCustomMapSourcesStore((s) => s.ensureLoaded);

  useEffect(() => {
    if (includeLocalOnlyTiles && customSources === null) void ensureCustomSources();
  }, [customSources, ensureCustomSources, includeLocalOnlyTiles]);

  const selectValue = includeLocalOnlyTiles || basemapId === 'dark' ? basemapId : 'osm';

  return (
    <div className="space-y-1">
      <div className="text-2xs text-ink-400 font-medium">{t('mapPanel.basemapHeading')}</div>
      <select
        aria-label={t('mapPanel.basemapSelectAria')}
        className={`${SELECT_BOX_SM_CLASS} w-full`}
        value={selectValue}
        onChange={(e) => {
          const v = e.target.value;
          if (isValidMapBasemapId(v)) setBasemapId(v);
        }}
      >
        <option value="dark">{t('mapPanel.basemapDark')}</option>
        <option value="osm">{t('mapPanel.basemapOsm')}</option>
        {includeLocalOnlyTiles ? (
          <>
            <option value="opentopo">{t('mapPanel.basemapOpentopo')}</option>
            <option value="hot">{t('mapPanel.basemapHot')}</option>
            <option value="cyclosm">{t('mapPanel.basemapCyclosm')}</option>
            <option value="oepnv">{t('mapPanel.basemapOepnv')}</option>
            <option value="usgs-topo">{t('mapPanel.basemapUsgsTopo')}</option>
            {customSources?.map((source) => (
              <option key={source.id} value={source.id}>
                {source.name}
              </option>
            ))}
          </>
        ) : null}
      </select>
      <label
        className="text-muted flex items-center gap-2 text-xs"
        title={t('mapPanel.basemapAutoDayNightHint')}
      >
        <input
          type="checkbox"
          className={CHECKBOX_CLASS}
          aria-label={t('mapPanel.basemapAutoDayNight')}
          checked={basemapAutoDayNight}
          onChange={(e) => {
            setBasemapAutoDayNight(e.target.checked);
          }}
        />
        {t('mapPanel.basemapAutoDayNight')}
      </label>
    </div>
  );
}

/**
 * Top-right Layers control for maps whose only layer choice is the basemap (Live traffic).
 * Matches `MapLayerControl`'s trigger, popover style, option labels, and shared persisted store.
 */
export function MapBasemapControl({
  includeLocalOnlyTiles = true,
}: {
  includeLocalOnlyTiles?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <MapLayersPopover
      open={open}
      onToggle={() => {
        setOpen((current) => !current);
      }}
    >
      <MapBasemapSection includeLocalOnlyTiles={includeLocalOnlyTiles} />
    </MapLayersPopover>
  );
}
