import type {
  DeviceBackupConflictMode,
  MeshcoreBackupChannelJson,
  MeshcoreBackupContactJson,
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

function normalizeChannel(raw: MeshcoreBackupChannelJson): MeshcoreChannelSlot | null {
  if (!Number.isInteger(raw.index) || raw.index < 0 || raw.index > 39) return null;
  if (typeof raw.name !== 'string') return null;
  const secret = jsonToByteArray(raw.secret);
  if (secret?.length !== 16) return null;
  return { index: raw.index, name: raw.name, secret };
}

function normalizeContact(raw: MeshcoreBackupContactJson): MeshcoreContactSlot | null {
  const publicKey = parseMeshcorePublicKey(raw.public_key);
  if (!publicKey) return null;
  const outPath = jsonToByteArray(raw.out_path) ?? new Uint8Array(0);
  return {
    publicKey,
    type: typeof raw.type === 'number' ? raw.type : 0,
    flags: typeof raw.flags === 'number' ? raw.flags : 0,
    outPathLen: typeof raw.out_path_len === 'number' ? raw.out_path_len : outPath.length,
    outPath,
    advName: typeof raw.adv_name === 'string' ? raw.adv_name : '',
    lastAdvert: typeof raw.last_advert === 'number' ? raw.last_advert : 0,
    advLat: typeof raw.adv_lat === 'number' ? raw.adv_lat : 0,
    advLon: typeof raw.adv_lon === 'number' ? raw.adv_lon : 0,
  };
}

function pubkeyEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export function planMeshcoreChannelImport(
  existing: readonly MeshcoreChannelSlot[],
  imported: readonly MeshcoreBackupChannelJson[],
  mode: DeviceBackupConflictMode,
): MeshcoreChannelImportPlan {
  const normalized = imported.map(normalizeChannel).filter((c): c is MeshcoreChannelSlot => !!c);
  const existingByIndex = new Map(existing.map((c) => [c.index, c]));
  const toApply: MeshcoreChannelSlot[] = [];
  let skipped = 0;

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
    if (!slot || slot.name.trim() === '' || slot.secret.every((b) => b === 0)) {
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
  imported: readonly MeshcoreBackupContactJson[],
  mode: DeviceBackupConflictMode,
): MeshcoreContactImportPlan {
  const normalized = imported.map(normalizeContact).filter((c): c is MeshcoreContactSlot => !!c);
  const toApply: MeshcoreContactSlot[] = [];
  const skipped = imported.length - normalized.length;

  if (mode === 'replace') {
    return { toApply: normalized, skipped };
  }

  for (const contact of normalized) {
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
        flags: typeof contact.flags === 'number' ? contact.flags : match.flags,
      });
    }
  }

  return { toApply, skipped };
}
