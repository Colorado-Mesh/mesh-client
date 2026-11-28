import { randomUUID } from 'node:crypto';

import {
  HOBBYIST_SETTING_KEYS,
  type MeshProfileId,
  type MeshProfileRecord,
} from '../shared/hobbyistGapsContracts';
import {
  MESH_PROFILE_DEFAULT_ID,
  meshProfileMtMcIdentityIds,
} from '../shared/meshProfileIdentityIds';
import type { NodeSqliteDB } from './db-compat';
import { clampMtMcIdentityId } from './mtMcIdentityDb';

export const MESH_PROFILE_REGISTRY_KEY = 'meshProfiles.registry';
export { MESH_PROFILE_DEFAULT_ID };
const MESH_PROFILE_NAME_MAX = 80;
const MESH_PROFILE_NOTES_MAX = 400;
const MESH_PROFILE_REGISTRY_MAX = 64_000;

export interface MeshProfileStored extends MeshProfileRecord {
  meshtasticIdentityId: string;
  meshcoreIdentityId: string;
}

function readAppSetting(db: NodeSqliteDB, key: string): string | null {
  const row = db.prepareOnce('SELECT value FROM app_settings WHERE key = ?').get(key) as
    { value: string } | undefined;
  return row?.value ?? null;
}

function writeAppSetting(db: NodeSqliteDB, key: string, value: string): void {
  db.prepareOnce('INSERT OR REPLACE INTO app_settings(key, value) VALUES (?, ?)').run(key, value);
}

function deleteAppSetting(db: NodeSqliteDB, key: string): void {
  db.prepareOnce('DELETE FROM app_settings WHERE key = ?').run(key);
}

function normalizeName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) throw new Error('meshProfile:name required');
  if (trimmed.length > MESH_PROFILE_NAME_MAX) {
    throw new Error('meshProfile:name too long');
  }
  return trimmed;
}

function normalizeNotes(notes: string | undefined): string | undefined {
  if (notes == null) return undefined;
  const trimmed = notes.trim();
  if (!trimmed) return undefined;
  if (trimmed.length > MESH_PROFILE_NOTES_MAX) throw new Error('meshProfile:notes too long');
  return trimmed;
}

function meshProfileIdentityIds(id: MeshProfileId): {
  meshtasticIdentityId: string;
  meshcoreIdentityId: string;
} {
  const ids = meshProfileMtMcIdentityIds(id);
  return {
    meshtasticIdentityId: clampMtMcIdentityId(ids.meshtastic),
    meshcoreIdentityId: clampMtMcIdentityId(ids.meshcore),
  };
}

function parseRegistry(raw: string | null): MeshProfileStored[] {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    // catch-no-log-ok corrupt registry replaced on next ensure
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const out: MeshProfileStored[] = [];
  for (const item of parsed) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    const id = typeof row.id === 'string' ? row.id.trim() : '';
    const name = typeof row.name === 'string' ? row.name.trim() : '';
    const createdAt = typeof row.createdAt === 'number' ? row.createdAt : 0;
    const meshtasticIdentityId =
      typeof row.meshtasticIdentityId === 'string'
        ? clampMtMcIdentityId(row.meshtasticIdentityId)
        : '';
    const meshcoreIdentityId =
      typeof row.meshcoreIdentityId === 'string' ? clampMtMcIdentityId(row.meshcoreIdentityId) : '';
    if (!id || !name || !meshtasticIdentityId || !meshcoreIdentityId) continue;
    const notes = typeof row.notes === 'string' ? row.notes : undefined;
    const archived = row.archived === true;
    out.push({
      id,
      name,
      createdAt,
      notes,
      archived,
      meshtasticIdentityId,
      meshcoreIdentityId,
    });
  }
  return out;
}

function toPublicRecord(stored: MeshProfileStored): MeshProfileRecord {
  return {
    id: stored.id,
    name: stored.name,
    createdAt: stored.createdAt,
    notes: stored.notes,
    archived: stored.archived,
  };
}

function writeRegistry(db: NodeSqliteDB, profiles: MeshProfileStored[]): void {
  const json = JSON.stringify(profiles);
  if (json.length > MESH_PROFILE_REGISTRY_MAX) {
    throw new Error('meshProfile:registry too large');
  }
  writeAppSetting(db, MESH_PROFILE_REGISTRY_KEY, json);
}

export function readMeshProfileRegistry(db: NodeSqliteDB): MeshProfileStored[] {
  return parseRegistry(readAppSetting(db, MESH_PROFILE_REGISTRY_KEY));
}

function readActiveProfileId(db: NodeSqliteDB): MeshProfileId | null {
  const raw = readAppSetting(db, HOBBYIST_SETTING_KEYS.activeMeshProfileId);
  if (!raw?.trim()) return null;
  return raw.trim();
}

export function ensureMeshProfileRegistry(db: NodeSqliteDB): MeshProfileStored[] {
  let registry = readMeshProfileRegistry(db);
  if (registry.length === 0) {
    const ids = meshProfileIdentityIds(MESH_PROFILE_DEFAULT_ID);
    registry = [
      {
        id: MESH_PROFILE_DEFAULT_ID,
        name: 'Home',
        createdAt: Date.now(),
        ...ids,
      },
    ];
    writeRegistry(db, registry);
    writeAppSetting(db, HOBBYIST_SETTING_KEYS.activeMeshProfileId, MESH_PROFILE_DEFAULT_ID);
    return registry;
  }
  const active = readActiveProfileId(db);
  if (!active || !registry.some((p) => p.id === active && !p.archived)) {
    const first = registry.find((p) => !p.archived) ?? registry[0];
    if (first) writeAppSetting(db, HOBBYIST_SETTING_KEYS.activeMeshProfileId, first.id);
  }
  return registry;
}

export function listMeshProfiles(db: NodeSqliteDB): MeshProfileRecord[] {
  const registry = ensureMeshProfileRegistry(db);
  return registry.filter((p) => !p.archived).map(toPublicRecord);
}

export function getMeshProfileStored(
  db: NodeSqliteDB,
  id: MeshProfileId,
): MeshProfileStored | null {
  ensureMeshProfileRegistry(db);
  return readMeshProfileRegistry(db).find((p) => p.id === id) ?? null;
}

export function getActiveMeshProfileStored(db: NodeSqliteDB): MeshProfileStored | null {
  const registry = ensureMeshProfileRegistry(db);
  const activeId = readActiveProfileId(db);
  if (!activeId) return registry.find((p) => !p.archived) ?? null;
  return registry.find((p) => p.id === activeId) ?? registry.find((p) => !p.archived) ?? null;
}

export function createMeshProfile(
  db: NodeSqliteDB,
  name: string,
  notes?: string,
): MeshProfileRecord {
  const registry = ensureMeshProfileRegistry(db);
  const activeCount = registry.filter((p) => !p.archived).length;
  if (activeCount >= 50) throw new Error('meshProfile:limit reached');
  const id = randomUUID();
  const ids = meshProfileIdentityIds(id);
  const stored: MeshProfileStored = {
    id,
    name: normalizeName(name),
    createdAt: Date.now(),
    notes: normalizeNotes(notes),
    ...ids,
  };
  writeRegistry(db, [...registry, stored]);
  return toPublicRecord(stored);
}

export function renameMeshProfile(
  db: NodeSqliteDB,
  id: MeshProfileId,
  name: string,
): MeshProfileRecord {
  const registry = ensureMeshProfileRegistry(db);
  const idx = registry.findIndex((p) => p.id === id);
  if (idx < 0) throw new Error('meshProfile:not found');
  const next = { ...registry[idx], name: normalizeName(name) };
  const updated = [...registry];
  updated[idx] = next;
  writeRegistry(db, updated);
  return toPublicRecord(next);
}

export function archiveMeshProfile(db: NodeSqliteDB, id: MeshProfileId): void {
  const registry = ensureMeshProfileRegistry(db);
  const target = registry.find((p) => p.id === id);
  if (!target) throw new Error('meshProfile:not found');
  const activeNonArchived = registry.filter((p) => !p.archived);
  if (activeNonArchived.length <= 1 && !target.archived) {
    throw new Error('meshProfile:cannot archive last');
  }
  const updated = registry.map((p) => (p.id === id ? { ...p, archived: true } : p));
  writeRegistry(db, updated);
  const activeId = readActiveProfileId(db);
  if (activeId === id) {
    const fallback = updated.find((p) => !p.archived);
    if (fallback) writeAppSetting(db, HOBBYIST_SETTING_KEYS.activeMeshProfileId, fallback.id);
    else deleteAppSetting(db, HOBBYIST_SETTING_KEYS.activeMeshProfileId);
  }
}

export function setActiveMeshProfile(db: NodeSqliteDB, id: MeshProfileId | null): void {
  ensureMeshProfileRegistry(db);
  if (id == null) {
    deleteAppSetting(db, HOBBYIST_SETTING_KEYS.activeMeshProfileId);
    return;
  }
  const profile = readMeshProfileRegistry(db).find((p) => p.id === id && !p.archived);
  if (!profile) throw new Error('meshProfile:not found');
  writeAppSetting(db, HOBBYIST_SETTING_KEYS.activeMeshProfileId, id);
}
