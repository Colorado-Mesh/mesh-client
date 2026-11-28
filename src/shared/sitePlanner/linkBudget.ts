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

export function estimateMaxRangeM(
  params: LoRaLinkBudgetParams,
  opts?: { maxDistanceM?: number; requiredMarginDb?: number },
): number {
  const maxM = opts?.maxDistanceM ?? 50_000;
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
