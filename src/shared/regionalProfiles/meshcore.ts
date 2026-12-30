import meshcorePresetsData from './meshcorePresets.json';
import type { RegionalRadioProfile } from './types';

export interface MeshcoreSuggestedRadioPreset {
  id: string;
  title: string;
  description: string;
  frequencyMhz: number;
  spreadingFactor: number;
  bandwidthKhz: number;
  codingRate: number;
  pathHashSize?: number;
}

function slug(value: string): string {
  return value
    .toLowerCase()
    .replace(/&/g, 'and')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

function parsePositiveNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? value : null;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

/**
 * Parse the MeshCore app config endpoint (`/api/v1/config`) `suggested_radio_settings`.
 * Missing or malformed entries/keys are skipped — the upstream format is documented as
 * subject to change without notice and any key may be omitted.
 */
export function parseMeshcoreSuggestedRadioSettings(raw: unknown): MeshcoreSuggestedRadioPreset[] {
  if (typeof raw !== 'object' || raw === null) return [];
  const record = raw as { config?: unknown };
  const config =
    typeof record.config === 'object' && record.config !== null
      ? (record.config as { suggested_radio_settings?: unknown })
      : null;
  const settings = config?.suggested_radio_settings;
  if (typeof settings !== 'object' || settings === null) return [];
  const entries = (settings as { entries?: unknown }).entries;
  if (!Array.isArray(entries)) return [];

  const out: MeshcoreSuggestedRadioPreset[] = [];
  const seenIds = new Set<string>();
  for (const entry of entries) {
    if (typeof entry !== 'object' || entry === null) continue;
    const row = entry as Record<string, unknown>;
    const title = typeof row.title === 'string' ? row.title.trim() : '';
    const frequencyMhz = parsePositiveNumber(row.frequency);
    const spreadingFactor = parsePositiveNumber(row.spreading_factor);
    const bandwidthKhz = parsePositiveNumber(row.bandwidth);
    const codingRate = parsePositiveNumber(row.coding_rate);
    if (
      !title ||
      frequencyMhz == null ||
      spreadingFactor == null ||
      bandwidthKhz == null ||
      codingRate == null
    ) {
      continue;
    }
    if (spreadingFactor < 5 || spreadingFactor > 12 || codingRate < 5 || codingRate > 8) continue;
    let id = `meshcore_${slug(title)}`;
    if (seenIds.has(id)) {
      let suffix = 2;
      while (seenIds.has(`${id}-${suffix}`)) suffix += 1;
      id = `${id}-${suffix}`;
    }
    seenIds.add(id);
    const network =
      typeof row.network_settings === 'object' && row.network_settings !== null
        ? (row.network_settings as { path_hash_size?: unknown })
        : null;
    const pathHashSize = parsePositiveNumber(network?.path_hash_size);
    out.push({
      id,
      title,
      description: typeof row.description === 'string' ? row.description : '',
      frequencyMhz,
      spreadingFactor,
      bandwidthKhz,
      codingRate,
      ...(pathHashSize != null && pathHashSize >= 1 && pathHashSize <= 3
        ? { pathHashSize: Math.trunc(pathHashSize) }
        : {}),
    });
  }
  return out;
}

export const MESHCORE_PRESETS: readonly MeshcoreSuggestedRadioPreset[] =
  meshcorePresetsData.profiles;

function meshcorePresetToRadioProfile(preset: MeshcoreSuggestedRadioPreset): RegionalRadioProfile {
  return {
    id: preset.id,
    protocol: 'meshcore',
    label: preset.title,
    frequencyHz: Math.round(preset.frequencyMhz * 1_000_000),
    bandwidthHz: Math.round(preset.bandwidthKhz * 1000),
    spreadingFactor: preset.spreadingFactor,
    codingRate: preset.codingRate,
    ...(preset.pathHashSize != null ? { pathHashSize: preset.pathHashSize } : {}),
    notes: preset.description,
    ...(preset.pathHashSize != null ? { extras: { pathHashSize: preset.pathHashSize } } : {}),
  };
}

export function meshcorePresetRadioProfiles(): RegionalRadioProfile[] {
  return MESHCORE_PRESETS.map(meshcorePresetToRadioProfile);
}
