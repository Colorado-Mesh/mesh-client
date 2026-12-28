const RECOVERY_STORAGE_KEY = 'mesh-client:profileScanRecovery:v1';

interface StoredRecoveryEntry {
  snapshot: unknown;
  applied: unknown;
  updatedAt: number;
}

type StoredRecoveryMap = Record<string, StoredRecoveryEntry>;

let memoryFallback: string | null = null;
let hasUnpersistedFallback = false;

function readRaw(): string | null {
  if (hasUnpersistedFallback) return memoryFallback;
  if (typeof localStorage === 'undefined') {
    hasUnpersistedFallback = true;
    return memoryFallback;
  }
  try {
    return localStorage.getItem(RECOVERY_STORAGE_KEY);
  } catch (error) {
    console.debug('[profileScanRecovery] read failed ' + String(error));
    hasUnpersistedFallback = true;
    return memoryFallback;
  }
}

function writeRaw(raw: string | null): void {
  memoryFallback = raw;
  if (typeof localStorage === 'undefined') {
    hasUnpersistedFallback = true;
    return;
  }
  try {
    if (raw === null) localStorage.removeItem(RECOVERY_STORAGE_KEY);
    else localStorage.setItem(RECOVERY_STORAGE_KEY, raw);
    hasUnpersistedFallback = false;
  } catch (error) {
    // Keep the newer in-memory value authoritative until a later write persists.
    hasUnpersistedFallback = true;
    console.debug('[profileScanRecovery] write failed ' + String(error));
  }
}

function readAll(): StoredRecoveryMap {
  try {
    const raw = readRaw();
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {};
    const out: StoredRecoveryMap = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value !== 'object' || value === null) continue;
      const entry = value as Partial<StoredRecoveryEntry>;
      if (entry.snapshot == null || entry.applied == null) continue;
      out[key] = {
        snapshot: entry.snapshot,
        applied: entry.applied,
        updatedAt: typeof entry.updatedAt === 'number' ? entry.updatedAt : 0,
      };
    }
    return out;
  } catch (error) {
    // catch-no-log-ok malformed recovery data falls back to empty
    console.debug('[profileScanRecovery] parse failed ' + String(error));
    return {};
  }
}

function writeAll(map: StoredRecoveryMap): void {
  writeRaw(Object.keys(map).length === 0 ? null : JSON.stringify(map));
}

export interface ProfileScanRecoveryRecord {
  key: string;
  snapshot: unknown;
  applied: unknown;
}

export function saveProfileScanRecovery(key: string, snapshot: unknown, applied: unknown): void {
  const map = readAll();
  map[key] = { snapshot, applied, updatedAt: Date.now() };
  writeAll(map);
}

export function clearProfileScanRecovery(key: string): void {
  const map = readAll();
  if (!(key in map)) return;
  const next: StoredRecoveryMap = {};
  for (const [entryKey, entry] of Object.entries(map)) {
    if (entryKey !== key) next[entryKey] = entry;
  }
  writeAll(next);
}

export function listProfileScanRecoveries(keyPrefix: string): ProfileScanRecoveryRecord[] {
  const map = readAll();
  return Object.entries(map)
    .filter(([key]) => key.startsWith(keyPrefix))
    .map(([key, entry]) => ({
      key,
      snapshot: entry.snapshot,
      applied: entry.applied,
    }));
}
