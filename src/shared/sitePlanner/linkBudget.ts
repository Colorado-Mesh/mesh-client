import {
  computeTerrainClearance,
  type TerrainClearanceSummary,
  type TerrainFrequencyMhz,
} from '../elevation/profileMath';

export const SITE_PLANNER_BANDWIDTHS_KHZ = [125, 250, 500] as const;
export const SITE_PLANNER_SPREADING_FACTORS = [7, 8, 9, 10, 11, 12] as const;

export type SitePlannerBandwidthKhz = (typeof SITE_PLANNER_BANDWIDTHS_KHZ)[number];
export type SitePlannerSpreadingFactor = (typeof SITE_PLANNER_SPREADING_FACTORS)[number];
export type SitePlannerFrequencyMhz = TerrainFrequencyMhz;

export interface LoRaLinkBudgetParams {
  frequencyMhz: SitePlannerFrequencyMhz;
  spreadingFactor: SitePlannerSpreadingFactor;
  bandwidthKhz: SitePlannerBandwidthKhz;
  txPowerDbm: number;
  txAntennaHeightM: number;
  rxAntennaHeightM?: number;
  rxSensitivityDbm?: number;
  implementationLossDb?: number;
}

export type LinkTerrainFeasibility = 'yes' | 'no' | 'unknown';

export interface LinkTerrainAssessment {
  distanceM: number;
  rfMarginDb: number;
  terrain: TerrainClearanceSummary;
  feasible: LinkTerrainFeasibility;
}

const SENSITIVITY_125KHZ: Record<SitePlannerSpreadingFactor, number> = {
  7: -123,
  8: -126,
  9: -129,
  10: -132,
  11: -134.5,
  12: -137,
};

export function freeSpacePathLossDb(distanceM: number, frequencyMhz: number): number {
  if (!(distanceM > 0) || !(frequencyMhz > 0)) return 0;
  const dKm = distanceM / 1000;
  return 32.44 + 20 * Math.log10(dKm) + 20 * Math.log10(frequencyMhz);
}

export function defaultLoRaSensitivityDbm(
  spreadingFactor: SitePlannerSpreadingFactor,
  bandwidthKhz: SitePlannerBandwidthKhz,
): number {
  const bwOffset = bandwidthKhz === 250 ? 3 : bandwidthKhz === 500 ? 6 : 0;
  return SENSITIVITY_125KHZ[spreadingFactor] + bwOffset;
}

export function clampSpreadingFactor(value: number): SitePlannerSpreadingFactor {
  const rounded = Math.round(value);
  if (rounded < 7) return 7;
  if (rounded > 12) return 12;
  return rounded as SitePlannerSpreadingFactor;
}

export function clampBandwidthKhz(value: number): SitePlannerBandwidthKhz {
  if (value <= 125) return 125;
  if (value <= 250) return 250;
  return 500;
}

export function linkMarginDb(params: LoRaLinkBudgetParams, distanceM: number): number {
  const rxSens =
    params.rxSensitivityDbm ??
    defaultLoRaSensitivityDbm(params.spreadingFactor, params.bandwidthKhz);
  const implLoss = params.implementationLossDb ?? 6;
  return (
    params.txPowerDbm - freeSpacePathLossDb(distanceM, params.frequencyMhz) - rxSens - implLoss
  );
}

/** Effective earth radius factor for standard atmospheric refraction. */
const EARTH_RADIUS_K = 4 / 3;
const EARTH_RADIUS_M = 6_371_000;
/** sqrt(2 * k * R) in metres per sqrt(metre of height): about 4,122 m, i.e. 4.12 km. */
const HORIZON_M_PER_SQRT_M = Math.sqrt(2 * EARTH_RADIUS_K * EARTH_RADIUS_M);

/**
 * Radio horizon between two antennas over a smooth 4/3 earth:
 * d = sqrt(2kR h1) + sqrt(2kR h2), so d km is about 4.12 * (sqrt(h1 m) + sqrt(h2 m)).
 * Negative heights count as 0.
 */
export function radioHorizonM(heightAM: number, heightBM: number): number {
  const a = Number.isFinite(heightAM) ? Math.max(0, heightAM) : 0;
  const b = Number.isFinite(heightBM) ? Math.max(0, heightBM) : 0;
  return HORIZON_M_PER_SQRT_M * (Math.sqrt(a) + Math.sqrt(b));
}

/**
 * Free-space range at which the margin falls to `requiredMarginDb`, capped at the radio horizon
 * of both antenna heights (the far end defaults to the transmit height) and at `maxDistanceM`.
 */
export function estimateMaxRangeM(
  params: LoRaLinkBudgetParams,
  opts?: { maxDistanceM?: number; requiredMarginDb?: number },
): number {
  const horizonM = radioHorizonM(
    params.txAntennaHeightM,
    params.rxAntennaHeightM ?? params.txAntennaHeightM,
  );
  const maxM = Math.min(opts?.maxDistanceM ?? 50_000, horizonM);
  if (!(maxM > 0)) return 0;
  const required = opts?.requiredMarginDb ?? 0;
  if (linkMarginDb(params, 1) < required) return 0;
  if (linkMarginDb(params, maxM) >= required) return maxM;
  let lo = 1;
  let hi = maxM;
  while (hi - lo > 5) {
    const mid = (lo + hi) / 2;
    if (linkMarginDb(params, mid) >= required) lo = mid;
    else hi = mid;
  }
  return lo;
}

export function siteToLinkBudgetParams(site: {
  frequencyMhz: SitePlannerFrequencyMhz;
  spreadingFactor: SitePlannerSpreadingFactor;
  bandwidthKhz: SitePlannerBandwidthKhz;
  txPowerDbm: number;
  antennaHeightM: number;
}): LoRaLinkBudgetParams {
  return {
    frequencyMhz: site.frequencyMhz,
    spreadingFactor: site.spreadingFactor,
    bandwidthKhz: site.bandwidthKhz,
    txPowerDbm: site.txPowerDbm,
    txAntennaHeightM: site.antennaHeightM,
    rxAntennaHeightM: site.antennaHeightM,
  };
}

export function assessLinkWithTerrain(args: {
  budget: LoRaLinkBudgetParams;
  distancesM: readonly number[];
  elevationsM: readonly (number | null)[];
  antennaHeightStartM: number;
  antennaHeightEndM: number;
}): LinkTerrainAssessment {
  const distanceM = args.distancesM[args.distancesM.length - 1] ?? 0;
  const rfMarginDb = linkMarginDb(args.budget, distanceM);
  const terrain = computeTerrainClearance({
    distancesM: args.distancesM,
    elevationsM: args.elevationsM,
    frequencyMhz: args.budget.frequencyMhz,
    antennaHeightStartM: args.antennaHeightStartM,
    antennaHeightEndM: args.antennaHeightEndM,
  });
  let feasible: LinkTerrainFeasibility = 'unknown';
  if (rfMarginDb < 0 || terrain.clearance === 'obstructed') feasible = 'no';
  else if (terrain.clearance === 'clear' && rfMarginDb >= 0) feasible = 'yes';
  return { distanceM, rfMarginDb, terrain, feasible };
}
