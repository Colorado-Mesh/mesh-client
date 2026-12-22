/**
 * Safe, display-only metadata for a Meshtastic Mesh Beacon row.
 *
 * `port37` marks a real `MESH_BEACON_APP` packet. `own-text` marks a
 * `TEXT_MESSAGE_APP` from our own node that matched the connected radio's
 * configured MeshBeacon broadcast. Offered channel PSKs are intentionally
 * never part of this shape and must not be persisted with chat rows.
 */
export type MeshBeaconMessageSource = 'port37' | 'own-text';

export interface MeshBeaconMessageMeta {
  source: MeshBeaconMessageSource;
  /** Offered channel name only; never the PSK. */
  offerChannelName?: string;
  /** Non-zero `RegionCode` when advertised. */
  offerRegion?: number;
  /** `ModemPreset` enum value when advertised (0 is a valid preset). */
  offerPreset?: number;
  /** 1-based frequency slot when advertised. */
  offerFrequencySlot?: number;
  /** Own-node broadcast interval from MeshBeacon config (seconds). */
  ownBroadcastIntervalSecs?: number;
}

const MAX_OFFER_CHANNEL_NAME_CHARS = 64;
const MAX_UINT32 = 0xffffffff;

function optionalUint32(value: unknown, allowZero: boolean): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  const n = Math.trunc(value);
  if (n < 0 || n > MAX_UINT32) return undefined;
  if (!allowZero && n === 0) return undefined;
  return n;
}

/** Validate and strip beacon metadata to known, non-secret display fields. */
export function normalizeMeshBeaconMessageMeta(raw: unknown): MeshBeaconMessageMeta | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (r.source !== 'port37' && r.source !== 'own-text') return null;
  const out: MeshBeaconMessageMeta = { source: r.source };
  if (typeof r.offerChannelName === 'string') {
    const name = r.offerChannelName.trim().slice(0, MAX_OFFER_CHANNEL_NAME_CHARS);
    if (name) out.offerChannelName = name;
  }
  const region = optionalUint32(r.offerRegion, false);
  if (region !== undefined) out.offerRegion = region;
  const preset = optionalUint32(r.offerPreset, true);
  if (preset !== undefined) out.offerPreset = preset;
  const slot = optionalUint32(r.offerFrequencySlot, false);
  if (slot !== undefined) out.offerFrequencySlot = slot;
  const interval = optionalUint32(r.ownBroadcastIntervalSecs, false);
  if (interval !== undefined) out.ownBroadcastIntervalSecs = interval;
  return out;
}

/** Parse a persisted metadata column (JSON string) or an already-decoded object. */
export function parseMeshBeaconMessageMeta(raw: unknown): MeshBeaconMessageMeta | null {
  if (typeof raw === 'string') {
    if (raw.trim() === '') return null;
    try {
      return normalizeMeshBeaconMessageMeta(JSON.parse(raw));
    } catch {
      return null;
    }
  }
  return normalizeMeshBeaconMessageMeta(raw);
}

export function serializeMeshBeaconMessageMeta(meta: unknown): string | null {
  const normalized = normalizeMeshBeaconMessageMeta(meta);
  return normalized ? JSON.stringify(normalized) : null;
}

export function meshBeaconMessageMetaHasOffer(meta: MeshBeaconMessageMeta): boolean {
  return (
    meta.offerChannelName != null ||
    meta.offerRegion != null ||
    meta.offerPreset != null ||
    meta.offerFrequencySlot != null
  );
}
