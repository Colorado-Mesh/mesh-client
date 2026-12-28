export type RegionalProfileProtocol = 'meshtastic' | 'meshcore' | 'reticulum' | 'meshcom';

/** Protocol-agnostic radio profile used by the regional catalog and profile scanner. */
export interface RegionalRadioProfile {
  id: string;
  protocol: RegionalProfileProtocol;
  label: string;
  region?: string;
  regions?: readonly string[];
  frequencyHz: number;
  bandwidthHz: number;
  spreadingFactor: number;
  /** LoRa coding-rate denominator (4/5 → 5, 4/6 → 6, …). */
  codingRate: number;
  preambleLength?: number;
  /** Optional MeshCore network hint from the curated preset. */
  pathHashSize?: number;
  /** Catalog tier/source grouping, e.g. coordinated/community/fallback. */
  tier?: string;
  notes?: string;
  extras?: Readonly<Record<string, string | number | boolean>>;
}
