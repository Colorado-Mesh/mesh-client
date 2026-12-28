import type { LeafletMouseEvent } from 'leaflet';
import { DomEvent } from 'leaflet';
import { RadioTower } from 'lucide-react-motion';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMap } from 'react-leaflet';

import { getAppSettingsRaw } from '@/renderer/lib/appSettingsStorage';
import {
  canonicalMeshcomCountryCode,
  formatMeshcomCountryFrequency,
  getMeshcomCountryByCode,
  MESHCOM_COUNTRY_PROFILES,
  meshcomCountryOptionLabel,
  meshcomCountryToSitePlannerRf,
} from '@/renderer/lib/meshcom/meshcomCountryProfiles';
import { parseStoredJson } from '@/renderer/lib/parseStoredJson';
import { useRadioProvider } from '@/renderer/lib/radio/providerFactory';
import { persistSitesToMapOverlay } from '@/renderer/lib/sitePlanner/persistSitesOverlay';
import { useMapToolStore } from '@/renderer/stores/mapToolStore';
import {
  SITE_PLANNER_BW_OPTIONS,
  SITE_PLANNER_FREQ_OPTIONS,
  SITE_PLANNER_SF_OPTIONS,
  useSitePlannerStore,
} from '@/renderer/stores/sitePlannerStore';
import type { MeshProtocol } from '@/shared/meshProtocol';
import type {
  SitePlannerBandwidthKhz,
  SitePlannerFrequencyMhz,
  SitePlannerSpreadingFactor,
} from '@/shared/sitePlanner/linkBudget';
import { estimateMaxRangeM, siteToLinkBudgetParams } from '@/shared/sitePlanner/linkBudget';
import {
  computeTerrainCoveragePolygon,
  type TerrainCoveragePolygonResult,
} from '@/shared/sitePlanner/terrainCoveragePolygon';
import type { SitePlannerSite } from '@/shared/sitePlanner/types';

/** Match computeTerrainCoveragePolygon default ray count so samples cover query bearings. */
const SITE_DEM_RAY_COUNT = 24;
const SITE_DEM_SAMPLE_COUNT = 16;
const SITE_COVERAGE_RAY_COUNT = 24;

function elevSampleKey(lat: number, lon: number): string {
  return `${lat.toFixed(4)},${lon.toFixed(4)}`;
}

function destinationLatLon(
  lat: number,
  lon: number,
  bearingDeg: number,
  distanceM: number,
): { lat: number; lon: number } {
  const R = 6371000;
  const δ = distanceM / R;
  const θ = (bearingDeg * Math.PI) / 180;
  const φ1 = (lat * Math.PI) / 180;
  const λ1 = (lon * Math.PI) / 180;
  const sinφ2 = Math.sin(φ1) * Math.cos(δ) + Math.cos(φ1) * Math.sin(δ) * Math.cos(θ);
  const φ2 = Math.asin(sinφ2);
  const λ2 =
    λ1 + Math.atan2(Math.sin(θ) * Math.sin(δ) * Math.cos(φ1), Math.cos(δ) - Math.sin(φ1) * sinφ2);
  return { lat: (φ2 * 180) / Math.PI, lon: (((λ2 * 180) / Math.PI + 540) % 360) - 180 };
}

import { SiteRangeChart } from '../charts/SiteRangeChart';
import { MAP_CONTROL_CLASS, MAP_OVERLAY_PANEL_CLASS } from './mapControlClasses';
import { MapLeftToolSlot } from './MapLeftToolRail';
import { SitePlannerLayer } from './SitePlannerLayer';

/** Fixed Mid/Long-Fast-equivalent defaults when SF/BW UI is hidden (Meshtastic / Reticulum). */
const SITE_PLANNER_FIXED_SF = 9 as SitePlannerSpreadingFactor;
const SITE_PLANNER_FIXED_BW = 125 as SitePlannerBandwidthKhz;

/** Two selected sites, or both sites when the planner only has a pair. */
function resolveSitePlannerLinkPair(
  sites: readonly SitePlannerSite[],
  linkSelectionIds: readonly string[],
): [SitePlannerSite, SitePlannerSite] | null {
  if (linkSelectionIds.length >= 2) {
    const byId = new Map(sites.map((site) => [site.id, site]));
    const a = byId.get(linkSelectionIds[0]);
    const b = byId.get(linkSelectionIds[1]);
    if (a && b) return [a, b];
  }
  if (sites.length === 2) return [sites[0], sites[1]];
  return null;
}

function readStoredMeshcomCountryCode(): string {
  const parsed = parseStoredJson<{ meshcomCountryCode?: unknown }>(
    getAppSettingsRaw(),
    'SitePlanner meshcomCountry',
  );
  return typeof parsed?.meshcomCountryCode === 'string' && parsed.meshcomCountryCode
    ? canonicalMeshcomCountryCode(parsed.meshcomCountryCode)
    : 'EU8';
}

export interface SitePlannerControlsProps {
  protocol?: MeshProtocol;
}

/** Map tool: place LoRa sites, preview coverage rings, open terrain profile for a link. */
export function SitePlannerControls({
  protocol = 'meshtastic',
}: SitePlannerControlsProps): React.JSX.Element {
  const map = useMap();
  const { t } = useTranslation();
  const controlRef = useRef<HTMLDivElement>(null);
  const capabilities = useRadioProvider(protocol);
  // MeshCore exposes raw SF+BW; MeshCom firmware fixes SF/BW/freq per country; Meshtastic
  // uses modem presets; Reticulum uses RNode fields.
  const isMeshcom = protocol === 'meshcom';
  const showSfBwControls = !capabilities.hasModemPresets && !isMeshcom && protocol !== 'reticulum';
  const showFreeFreqControls = !isMeshcom;

  const [meshcomCountryCode, setMeshcomCountryCode] = useState(readStoredMeshcomCountryCode);
  const [terrainCoverage, setTerrainCoverage] = useState(false);
  /** Lat/lon → elevation meters sampled before DEM coverage polygons are shown. */
  const [terrainElevByKey, setTerrainElevByKey] = useState<ReadonlyMap<string, number>>(
    () => new Map(),
  );

  const active = useMapToolStore((s) => s.sitePlannerActive);
  const setSitePlannerActive = useMapToolStore((s) => s.setSitePlannerActive);
  const setMeasureActive = useMapToolStore((s) => s.setMeasureActive);
  const setProfileActive = useMapToolStore((s) => s.setProfileActive);
  const activateProfileWithEndpoints = useMapToolStore((s) => s.activateProfileWithEndpoints);

  const sites = useSitePlannerStore((s) => s.sitesByProtocol[protocol] ?? []);
  const rangeSites = useMemo(
    () =>
      sites.map((site) => ({
        name: site.name,
        rangeKm: estimateMaxRangeM(siteToLinkBudgetParams(site)) / 1000,
      })),
    [sites],
  );

  useEffect(() => {
    if (!terrainCoverage || sites.length === 0) return;
    const api = window.electronAPI?.elevation;
    if (!api?.sampleProfile) return;
    let cancelled = false;
    void (async () => {
      const next = new Map<string, number>();
      for (const site of sites) {
        if (cancelled) return;
        const maxRangeM = estimateMaxRangeM(siteToLinkBudgetParams(site));
        if (!(maxRangeM > 1)) continue;
        for (let i = 0; i < SITE_DEM_RAY_COUNT; i++) {
          if (cancelled) return;
          const bearing = (360 * i) / SITE_DEM_RAY_COUNT;
          const end = destinationLatLon(site.lat, site.lon, bearing, maxRangeM);
          try {
            const res = await api.sampleProfile({
              start: { lat: site.lat, lon: site.lon },
              end,
              frequencyMhz: site.frequencyMhz,
              antennaHeightStartM: site.antennaHeightM,
              antennaHeightEndM: site.antennaHeightM,
              sampleCount: SITE_DEM_SAMPLE_COUNT,
            });
            if (!res.ok) continue;
            for (const sample of res.data.samples) {
              if (sample.elevationM == null || !Number.isFinite(sample.elevationM)) continue;
              next.set(elevSampleKey(sample.lat, sample.lon), sample.elevationM);
            }
          } catch (err: unknown) {
            console.debug('[SitePlannerControls] elevation sample failed:', err);
          }
        }
      }
      if (cancelled) return;
      setTerrainElevByKey(next);
    })();
    return () => {
      cancelled = true;
    };
  }, [terrainCoverage, sites]);

  const terrainElevSamples = useMemo(() => {
    const samples: { lat: number; lon: number; elev: number }[] = [];
    for (const [key, elev] of terrainElevByKey) {
      const [lat, lon] = key.split(',').map(Number);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
      samples.push({ lat, lon, elev });
    }
    return samples;
  }, [terrainElevByKey]);

  const terrainCoverageBySiteId = useMemo(() => {
    const map = new Map<string, TerrainCoveragePolygonResult>();
    // Until DEM samples load, omit polygons so SitePlannerLayer keeps range-circle fallback.
    if (!terrainCoverage || terrainElevSamples.length === 0) return map;
    const elevationAt = (lat: number, lon: number): number | null => {
      const exact = terrainElevByKey.get(elevSampleKey(lat, lon));
      if (exact != null) return exact;
      // Nearest-neighbor on a pre-parsed numeric index (no per-lookup string splits).
      let best: number | null = null;
      let bestDist = Number.POSITIVE_INFINITY;
      for (const sample of terrainElevSamples) {
        const d = (sample.lat - lat) ** 2 + (sample.lon - lon) ** 2;
        if (d < bestDist) {
          bestDist = d;
          best = sample.elev;
        }
      }
      return bestDist <= 0.0002 ? best : null;
    };
    for (const site of sites) {
      const maxRangeM = estimateMaxRangeM(siteToLinkBudgetParams(site));
      const result = computeTerrainCoveragePolygon(
        {
          lat: site.lat,
          lon: site.lon,
          antennaHeightM: site.antennaHeightM,
          frequencyMhz: site.frequencyMhz,
          maxRangeM,
        },
        elevationAt,
        { rayCount: SITE_COVERAGE_RAY_COUNT },
      );
      map.set(site.id, result);
    }
    return map;
  }, [terrainCoverage, terrainElevByKey, terrainElevSamples, sites]);
  const defaults = useSitePlannerStore((s) => s.defaultsByProtocol[protocol]);
  const setDefaults = useSitePlannerStore((s) => s.setDefaults);
  const addSite = useSitePlannerStore((s) => s.addSite);
  const removeSite = useSitePlannerStore((s) => s.removeSite);
  const linkSelectionIds = useSitePlannerStore((s) => s.linkSelectionIdsByProtocol[protocol] ?? []);
  const toggleLinkSelection = useSitePlannerStore((s) => s.toggleLinkSelection);
  const clearLinkSelection = useSitePlannerStore((s) => s.clearLinkSelection);
  const hydrateProtocol = useSitePlannerStore((s) => s.hydrateProtocol);

  useEffect(() => {
    hydrateProtocol(protocol);
  }, [hydrateProtocol, protocol]);

  useEffect(() => {
    if (!isMeshcom) return;
    setDefaults('meshcom', meshcomCountryToSitePlannerRf(meshcomCountryCode));
  }, [isMeshcom, meshcomCountryCode, setDefaults]);

  // Keep the protocol overlay in sync while the tool is open (including empty → remove layer).
  // Read from the store after hydrateProtocol (declared above) so a protocol switch cannot
  // persist the pre-hydration empty list and wipe the just-loaded overlay.
  useEffect(() => {
    if (!active) return;
    const latest = useSitePlannerStore.getState().sitesByProtocol[protocol] ?? [];
    persistSitesToMapOverlay(latest, protocol, t('sitePlanner.overlayName'));
  }, [active, sites, protocol, t]);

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
      setSitePlannerActive(false);
    };
  }, [setSitePlannerActive]);

  useEffect(() => {
    if (!active) return;
    const onClick = (e: LeafletMouseEvent) => {
      addSite(protocol, { lat: e.latlng.lat, lon: e.latlng.lng });
    };
    map.on('click', onClick);
    return () => {
      map.off('click', onClick);
    };
  }, [active, map, addSite, protocol]);

  const toggle = () => {
    if (active) {
      setSitePlannerActive(false);
      return;
    }
    setMeasureActive(false);
    setProfileActive(false);
    setSitePlannerActive(true);
  };

  const linkPair = resolveSitePlannerLinkPair(sites, linkSelectionIds);

  const planLink = () => {
    if (!linkPair) return;
    const [a, b] = linkPair;
    clearLinkSelection(protocol);
    // Atomic activate + endpoints so a click-through from closing this panel cannot
    // shift the pair to [site2, map-click] via addProfileEndpoint's former slice(-2).
    activateProfileWithEndpoints(
      [
        {
          lat: a.lat,
          lon: a.lon,
          antennaHeightM: a.antennaHeightM,
          groundAltitudeM: a.groundElevationM ?? undefined,
        },
        {
          lat: b.lat,
          lon: b.lon,
          antennaHeightM: b.antennaHeightM,
          groundAltitudeM: b.groundElevationM ?? undefined,
        },
      ],
      a.frequencyMhz,
    );
  };

  const linkDefaults =
    showSfBwControls || isMeshcom
      ? defaults
      : {
          ...defaults,
          spreadingFactor: SITE_PLANNER_FIXED_SF,
          bandwidthKhz: SITE_PLANNER_FIXED_BW,
        };
  const previewRangeKm =
    estimateMaxRangeM(
      siteToLinkBudgetParams({ ...linkDefaults, antennaHeightM: linkDefaults.antennaHeightM }),
    ) / 1000;

  const meshcomProfile = isMeshcom ? getMeshcomCountryByCode(meshcomCountryCode) : undefined;
  const meshcomFreqLabel = meshcomProfile ? formatMeshcomCountryFrequency(meshcomProfile) : '';

  return (
    <>
      <MapLeftToolSlot
        chrome={
          <div ref={controlRef} className="flex flex-col items-start gap-1">
            <button
              type="button"
              aria-pressed={active}
              aria-label={t(active ? 'sitePlanner.stopAria' : 'sitePlanner.startAria')}
              title={t(active ? 'sitePlanner.stopAria' : 'sitePlanner.startAria')}
              className={MAP_CONTROL_CLASS}
              onClick={(e) => {
                e.stopPropagation();
                toggle();
              }}
            >
              <RadioTower aria-hidden className="h-3.5 w-3.5" />
              {t('sitePlanner.button')}
            </button>
            {active ? (
              <div
                className={`${MAP_OVERLAY_PANEL_CLASS} w-64 text-xs`}
                role="region"
                aria-label={t('sitePlanner.panelAria')}
              >
                <p className="text-ink-300">{t('sitePlanner.hintHorizon')}</p>
                <p className="text-ink-400 text-2xs">
                  {sites.length > 2
                    ? t('sitePlanner.hintSelectPair')
                    : sites.length === 2
                      ? t('sitePlanner.hintPlanPair')
                      : t('sitePlanner.rangeEstimate', { km: previewRangeKm.toFixed(1) })}
                </p>
                <label className="text-ink-300 col-span-2 mt-2 flex flex-col gap-0.5">
                  <span>{t('sitePlanner.antennaHeight')}</span>
                  <input
                    type="number"
                    min={0}
                    step={0.5}
                    className="bg-ink-900 border-ink-600 rounded-control border px-2 py-1"
                    aria-label={t('sitePlanner.antennaHeightAria')}
                    value={defaults.antennaHeightM}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      if (Number.isFinite(v))
                        setDefaults(protocol, { antennaHeightM: Math.max(0, v) });
                    }}
                  />
                </label>
                <div className="mt-2 grid grid-cols-2 gap-2">
                  {isMeshcom ? (
                    <label className="text-ink-300 col-span-2 flex flex-col gap-0.5">
                      <span>{t('sitePlanner.meshcomCountry')}</span>
                      <select
                        className="bg-ink-900 border-ink-600 rounded-control border px-1 py-1"
                        aria-label={t('sitePlanner.meshcomCountryAria')}
                        value={meshcomCountryCode}
                        onChange={(e) => {
                          setMeshcomCountryCode(e.target.value);
                        }}
                      >
                        {MESHCOM_COUNTRY_PROFILES.map((profile) => (
                          <option key={profile.code} value={profile.code}>
                            {meshcomCountryOptionLabel(profile)}
                          </option>
                        ))}
                      </select>
                      <span className="text-ink-400 text-2xs">
                        {t('sitePlanner.meshcomFixedRf', {
                          freq: meshcomFreqLabel || t('common.emDash'),
                          sf: defaults.spreadingFactor,
                          bw: defaults.bandwidthKhz,
                        })}
                      </span>
                    </label>
                  ) : null}
                  {showFreeFreqControls ? (
                    <label className="text-ink-300 flex flex-col gap-0.5">
                      <span>{t('sitePlanner.frequency')}</span>
                      <select
                        className="bg-ink-900 border-ink-600 rounded-control border px-1 py-1"
                        aria-label={t('sitePlanner.frequencyAria')}
                        value={defaults.frequencyMhz}
                        onChange={(e) => {
                          setDefaults(protocol, {
                            frequencyMhz: Number(e.target.value) as SitePlannerFrequencyMhz,
                          });
                        }}
                      >
                        {SITE_PLANNER_FREQ_OPTIONS.map((mhz) => (
                          <option key={mhz} value={mhz}>
                            {mhz}
                          </option>
                        ))}
                      </select>
                    </label>
                  ) : null}
                  <label
                    className={`text-ink-300 flex flex-col gap-0.5 ${isMeshcom ? 'col-span-2' : ''}`}
                  >
                    <span>{t('sitePlanner.txPower')}</span>
                    <input
                      type="number"
                      className="bg-ink-900 border-ink-600 rounded-control border px-2 py-1"
                      aria-label={t('sitePlanner.txPowerAria')}
                      value={defaults.txPowerDbm}
                      onChange={(e) => {
                        const v = Number(e.target.value);
                        if (Number.isFinite(v)) setDefaults(protocol, { txPowerDbm: v });
                      }}
                    />
                  </label>
                  {showSfBwControls ? (
                    <label className="text-ink-300 flex flex-col gap-0.5">
                      <span>{t('sitePlanner.spreadingFactor')}</span>
                      <select
                        className="bg-ink-900 border-ink-600 rounded-control border px-1 py-1"
                        aria-label={t('sitePlanner.spreadingFactorAria')}
                        value={defaults.spreadingFactor}
                        onChange={(e) => {
                          setDefaults(protocol, {
                            spreadingFactor: Number(e.target.value) as SitePlannerSpreadingFactor,
                          });
                        }}
                      >
                        {SITE_PLANNER_SF_OPTIONS.map((sf) => (
                          <option key={sf} value={sf}>
                            SF{sf}
                          </option>
                        ))}
                      </select>
                    </label>
                  ) : null}
                  {showSfBwControls ? (
                    <label className="text-ink-300 flex flex-col gap-0.5">
                      <span>{t('sitePlanner.bandwidth')}</span>
                      <select
                        className="bg-ink-900 border-ink-600 rounded-control border px-1 py-1"
                        aria-label={t('sitePlanner.bandwidthAria')}
                        value={defaults.bandwidthKhz}
                        onChange={(e) => {
                          setDefaults(protocol, {
                            bandwidthKhz: Number(e.target.value) as SitePlannerBandwidthKhz,
                          });
                        }}
                      >
                        {SITE_PLANNER_BW_OPTIONS.map((bw) => (
                          <option key={bw} value={bw}>
                            {bw}
                          </option>
                        ))}
                      </select>
                    </label>
                  ) : null}
                </div>
                {sites.length > 0 ? (
                  <ul
                    className="border-ink-700 max-h-32 space-y-1 overflow-y-auto border-t pt-2"
                    aria-label={t('sitePlanner.siteListAria')}
                  >
                    {sites.map((site) => {
                      const rangeKm = estimateMaxRangeM(siteToLinkBudgetParams(site)) / 1000;
                      const selected = linkSelectionIds.includes(site.id);
                      return (
                        <li key={site.id} className="flex items-center justify-between gap-2">
                          <button
                            type="button"
                            className={`min-w-0 flex-1 truncate text-left ${selected ? 'text-bright-green' : 'text-ink-100'}`}
                            aria-pressed={selected}
                            aria-label={t('sitePlanner.selectSiteAria', { name: site.name })}
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleLinkSelection(protocol, site.id);
                            }}
                          >
                            {site.name}
                            <span className="text-ink-400 text-2xs ml-1">
                              {t('sitePlanner.siteRange', { km: rangeKm.toFixed(1) })}
                            </span>
                          </button>
                          <button
                            type="button"
                            className="text-ink-400 shrink-0 hover:text-red-400"
                            aria-label={t('sitePlanner.removeSiteAria', { name: site.name })}
                            onClick={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              removeSite(protocol, site.id);
                            }}
                          >
                            ×
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <p className="text-ink-400 text-2xs">{t('sitePlanner.emptySites')}</p>
                )}
                {rangeSites.length > 0 ? <SiteRangeChart sites={rangeSites} /> : null}
                <label
                  className="text-ink-300 mt-2 flex items-center gap-2"
                  title={t('sitePlanner.terrainCoverageComputing')}
                >
                  <input
                    type="checkbox"
                    checked={terrainCoverage}
                    aria-label={t('sitePlanner.terrainCoverageAria')}
                    onChange={(e) => {
                      const enabled = e.target.checked;
                      setTerrainCoverage(enabled);
                      if (!enabled) setTerrainElevByKey(new Map());
                    }}
                  />
                  <span>{t('sitePlanner.terrainCoverage')}</span>
                </label>
                {terrainCoverage &&
                Array.from(terrainCoverageBySiteId.values()).some((r) => r.approximate) ? (
                  <p className="text-ink-400 text-2xs">
                    {t('sitePlanner.terrainCoverageApproximate')}
                  </p>
                ) : null}
                <div className="flex flex-wrap gap-2 pt-1">
                  <button
                    type="button"
                    className="bg-brand-green text-app-bg rounded-control text-2xs px-2 py-1 font-medium disabled:opacity-50"
                    disabled={!linkPair}
                    aria-label={t('sitePlanner.planLinkAria')}
                    onClick={planLink}
                  >
                    {t('sitePlanner.planLink')}
                  </button>
                  {linkSelectionIds.length > 0 ? (
                    <button
                      type="button"
                      className="border-ink-600 rounded-control text-2xs border px-2 py-1"
                      aria-label={t('sitePlanner.clearSelectionAria')}
                      onClick={() => {
                        clearLinkSelection(protocol);
                      }}
                    >
                      {t('sitePlanner.clearSelection')}
                    </button>
                  ) : null}
                </div>
              </div>
            ) : null}
          </div>
        }
      />
      {sites.length > 0 ? (
        <SitePlannerLayer
          sites={sites}
          linkSelectionIds={linkSelectionIds}
          terrainCoverageBySiteId={terrainCoverage ? terrainCoverageBySiteId : undefined}
        />
      ) : null}
    </>
  );
}
