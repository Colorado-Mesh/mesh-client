import { isMeshcoreChannelSecretConfigured } from '@/renderer/lib/meshcoreConfiguredChatChannels';
import type {
  DeviceBackupConflictMode,
  MeshcoreChannelImportPlan,
  MeshcoreContactImportPlan,
} from '@/shared/deviceBackupTypes';

import { jsonToByteArray, parseMeshcorePublicKey } from './bytesJson';

export interface MeshcoreChannelSlot {
  index: number;
  name: string;
  secret: Uint8Array;
}

export interface MeshcoreContactSlot {
  publicKey: Uint8Array;
  type: number;
  flags: number;
  outPathLen: number;
  outPath: Uint8Array;
  advName: string;
  lastAdvert: number;
  advLat: number;
  advLon: number;
}

/** The companion's AddUpdateContact frame carries a fixed 64-byte path field. */
const MESHCORE_CONTACT_OUT_PATH_BYTES = 64;

/** `out_path_len` for a contact with no known route (the radio floods to it). */
const MESHCORE_OUT_PATH_LEN_FLOOD = -1;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * One backup channel entry as a radio slot, or null when the entry is not a valid channel.
 * All-zero PSK (unused slot) returns null with `unconfigured: true` so callers can drop it
 * without counting it as invalidContents.
 */
function normalizeMeshcoreBackupChannel(
  raw: unknown,
): { slot: MeshcoreChannelSlot; unconfigured: boolean } | null {
  if (!isRecord(raw)) return null;
  const { index, name } = raw;
  if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index > 39) {
    return null;
  }
  if (typeof name !== 'string') return null;
  const secret = jsonToByteArray(raw.secret);
  if (secret?.length !== 16) return null;
  if (!isMeshcoreChannelSecretConfigured(secret)) {
    return { slot: { index, name, secret }, unconfigured: true };
  }
  if (name.trim() === '') return null;
  return { slot: { index, name, secret }, unconfigured: false };
}

interface NormalizedBackupContact {
  slot: MeshcoreContactSlot;
  /** False when the file left `flags` out, so a merge keeps the radio's own flags byte. */
  flagsGiven: boolean;
}

function fixedOutPath(path: Uint8Array): Uint8Array {
  const out = new Uint8Array(MESHCORE_CONTACT_OUT_PATH_BYTES);
  out.set(path.subarray(0, MESHCORE_CONTACT_OUT_PATH_BYTES));
  return out;
}

function normalizeContact(raw: unknown): NormalizedBackupContact | null {
  if (!isRecord(raw)) return null;
  const publicKey = parseMeshcorePublicKey(raw.public_key);
  if (!publicKey) return null;
  const pathBytes = jsonToByteArray(raw.out_path) ?? new Uint8Array(0);
  // Trust the length byte: zero path bytes can be a valid direct/zero-hop route or 0x00 hash
  // segments. Only fall back to flood when the file omitted out_path_len and has no path buffer.
  const outPathLen =
    typeof raw.out_path_len === 'number'
      ? raw.out_path_len
      : pathBytes.length > 0
        ? Math.min(pathBytes.length, MESHCORE_CONTACT_OUT_PATH_BYTES)
        : MESHCORE_OUT_PATH_LEN_FLOOD;
  return {
    slot: {
      publicKey,
      type: typeof raw.type === 'number' ? raw.type : 0,
      flags: typeof raw.flags === 'number' ? raw.flags : 0,
      outPathLen,
      outPath: fixedOutPath(pathBytes),
      advName: typeof raw.adv_name === 'string' ? raw.adv_name : '',
      lastAdvert: typeof raw.last_advert === 'number' ? raw.last_advert : 0,
      advLat: typeof raw.adv_lat === 'number' ? raw.adv_lat : 0,
      advLon: typeof raw.adv_lon === 'number' ? raw.adv_lon : 0,
    },
    flagsGiven: typeof raw.flags === 'number',
  };
}

function pubkeyEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export function planMeshcoreChannelImport(
  existing: readonly MeshcoreChannelSlot[],
  /** Raw `channels` entries from a backup file; entries that are not channels are skipped. */
  imported: readonly unknown[],
  mode: DeviceBackupConflictMode,
): MeshcoreChannelImportPlan {
  const normalized: MeshcoreChannelSlot[] = [];
  let skipped = 0;
  for (const raw of imported) {
    const parsed = normalizeMeshcoreBackupChannel(raw);
    if (!parsed) {
      skipped++;
      continue;
    }
    // Unused all-zero PSK slots are absent, not invalid — legacy full-slot exports must import.
    if (parsed.unconfigured) continue;
    normalized.push(parsed.slot);
  }
  const existingByIndex = new Map(existing.map((c) => [c.index, c]));
  const toApply: MeshcoreChannelSlot[] = [];

  if (mode === 'replace') {
    for (const ch of normalized) {
      toApply.push(ch);
    }
    const importedIndexes = new Set(normalized.map((c) => c.index));
    const toDelete = existing
      .map((c) => c.index)
      .filter((idx) => !importedIndexes.has(idx) && idx !== 0);
    return {
      toApply: toApply.map((c) => ({ index: c.index, name: c.name, secret: c.secret })),
      toDelete,
      skipped,
    };
  }

  for (const ch of normalized) {
    const slot = existingByIndex.get(ch.index);
    if (!slot || slot.name.trim() === '' || !isMeshcoreChannelSecretConfigured(slot.secret)) {
      toApply.push(ch);
    } else {
      skipped++;
    }
  }

  return {
    toApply: toApply.map((c) => ({ index: c.index, name: c.name, secret: c.secret })),
    toDelete: [],
    skipped,
  };
}

export function planMeshcoreContactImport(
  existing: readonly MeshcoreContactSlot[],
  /** Raw `contacts` entries from a backup file; entries that are not contacts are skipped. */
  imported: readonly unknown[],
  mode: DeviceBackupConflictMode,
): MeshcoreContactImportPlan {
  const normalized = imported
    .map(normalizeContact)
    .filter((c): c is NormalizedBackupContact => !!c);
  const toApply: MeshcoreContactSlot[] = [];
  const skipped = imported.length - normalized.length;

  if (mode === 'replace') {
    return { toApply: normalized.map((c) => c.slot), skipped };
  }

  for (const { slot: contact, flagsGiven } of normalized) {
    const match = existing.find((e) => pubkeyEqual(e.publicKey, contact.publicKey));
    if (!match) {
      toApply.push(contact);
    } else {
      toApply.push({
        ...match,
        advName: contact.advName || match.advName,
        advLat: contact.advLat || match.advLat,
        advLon: contact.advLon || match.advLon,
        type: contact.type || match.type,
        flags: flagsGiven ? contact.flags : match.flags,
      });
    }
  }

  return { toApply, skipped };
}
