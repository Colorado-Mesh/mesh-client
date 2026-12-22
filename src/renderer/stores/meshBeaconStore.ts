import { create } from 'zustand';

import {
  buildMeshBeaconOwnNodeFingerprint,
  type MeshBeaconOwnNodeFingerprint,
  normalizeMeshBeaconOwnNodeFingerprint,
} from '../lib/meshtastic/meshBeaconOwnNode';

const MESH_BEACON_PREFS_KEY = 'mesh-client:meshBeaconPrefs:v1';
const MAX_FINGERPRINTS = 16;
const MAX_HIDDEN_CHANNELS = 128;

interface PersistedMeshBeaconPrefs {
  fingerprints: Record<string, MeshBeaconOwnNodeFingerprint>;
  hiddenChannels: string[];
}

interface MeshBeaconState {
  fingerprints: Readonly<Record<number, MeshBeaconOwnNodeFingerprint>>;
  hiddenChannels: ReadonlySet<string>;
  syncOwnFingerprint: (nodeNum: number, meshBeaconConfig: unknown) => void;
  setChannelHidden: (token: string, hidden: boolean) => void;
}

function trimFingerprintMap(
  fingerprints: Readonly<Record<number, MeshBeaconOwnNodeFingerprint>>,
  keepNode?: number,
): Record<number, MeshBeaconOwnNodeFingerprint> {
  const entries = Object.entries(fingerprints);
  entries.sort(([, a], [, b]) => {
    if (a.nodeNum === keepNode && b.nodeNum !== keepNode) return -1;
    if (b.nodeNum === keepNode && a.nodeNum !== keepNode) return 1;
    return b.updatedAt - a.updatedAt || b.nodeNum - a.nodeNum;
  });
  const out: Record<number, MeshBeaconOwnNodeFingerprint> = {};
  for (const [key, value] of entries.slice(0, MAX_FINGERPRINTS)) {
    out[Number(key)] = value;
  }
  return out;
}

function loadPrefs(): {
  fingerprints: Record<number, MeshBeaconOwnNodeFingerprint>;
  hiddenChannels: Set<string>;
} {
  let fingerprints: Record<number, MeshBeaconOwnNodeFingerprint> = {};
  const hiddenChannels = new Set<string>();
  if (typeof window === 'undefined') return { fingerprints, hiddenChannels };
  try {
    const raw = window.localStorage.getItem(MESH_BEACON_PREFS_KEY);
    if (!raw) return { fingerprints, hiddenChannels };
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== 'object' || parsed === null) return { fingerprints, hiddenChannels };
    const obj = parsed as { fingerprints?: unknown; hiddenChannels?: unknown };
    const rawFingerprints =
      typeof obj.fingerprints === 'object' && obj.fingerprints !== null
        ? (obj.fingerprints as Record<string, unknown>)
        : {};
    const loaded: Record<number, MeshBeaconOwnNodeFingerprint> = {};
    for (const value of Object.values(rawFingerprints)) {
      const fp = normalizeMeshBeaconOwnNodeFingerprint(value);
      if (fp) loaded[fp.nodeNum] = fp;
    }
    fingerprints = trimFingerprintMap(loaded);
    if (Array.isArray(obj.hiddenChannels)) {
      for (const token of obj.hiddenChannels) {
        if (typeof token !== 'string' || token.trim() === '') continue;
        hiddenChannels.add(token);
        if (hiddenChannels.size >= MAX_HIDDEN_CHANNELS) break;
      }
    }
  } catch (err) {
    console.debug('[meshBeaconStore] load prefs failed', err);
  }
  return { fingerprints, hiddenChannels };
}

function persistPrefs(
  fingerprints: Readonly<Record<number, MeshBeaconOwnNodeFingerprint>>,
  hiddenChannels: ReadonlySet<string>,
): void {
  if (typeof window === 'undefined') return;
  try {
    const payload: PersistedMeshBeaconPrefs = {
      fingerprints: Object.fromEntries(Object.entries(trimFingerprintMap(fingerprints))),
      hiddenChannels: [...hiddenChannels].slice(-MAX_HIDDEN_CHANNELS),
    };
    window.localStorage.setItem(MESH_BEACON_PREFS_KEY, JSON.stringify(payload));
  } catch (err) {
    console.debug('[meshBeaconStore] persist prefs failed', err);
  }
}

const initial = loadPrefs();

export const useMeshBeaconStore = create<MeshBeaconState>()((set, get) => ({
  fingerprints: initial.fingerprints,
  hiddenChannels: initial.hiddenChannels,
  syncOwnFingerprint: (nodeNum, meshBeaconConfig) => {
    if (!Number.isFinite(nodeNum) || nodeNum <= 0) return;
    const node = nodeNum >>> 0;
    const fingerprint = buildMeshBeaconOwnNodeFingerprint(node, meshBeaconConfig);
    const current = get().fingerprints;
    if (!fingerprint) {
      if (!(node in current)) return;
      const next: Record<number, MeshBeaconOwnNodeFingerprint> = {};
      for (const [key, value] of Object.entries(current)) {
        if (Number(key) !== node) next[Number(key)] = value;
      }
      persistPrefs(next, get().hiddenChannels);
      set({ fingerprints: next });
      return;
    }
    const previous = current[node];
    if (
      previous?.message === fingerprint.message &&
      previous.channelIndices.join(',') === fingerprint.channelIndices.join(',') &&
      previous.intervalSecs === fingerprint.intervalSecs
    ) {
      return;
    }
    const next = trimFingerprintMap({ ...current, [node]: fingerprint }, node);
    persistPrefs(next, get().hiddenChannels);
    set({ fingerprints: next });
  },
  setChannelHidden: (token, hidden) => {
    const cleaned = token.trim();
    if (!cleaned) return;
    const current = get().hiddenChannels;
    if (current.has(cleaned) === hidden) return;
    const next = new Set(current);
    if (hidden) next.add(cleaned);
    else next.delete(cleaned);
    persistPrefs(get().fingerprints, next);
    set({ hiddenChannels: next });
  },
}));

/** @internal Test helper. */
export function resetMeshBeaconStoreForTests(): void {
  useMeshBeaconStore.setState({
    fingerprints: {},
    hiddenChannels: new Set<string>(),
  });
}

/** @internal Test helper: re-read local storage. */
export function reloadMeshBeaconStoreForTests(): void {
  const loaded = loadPrefs();
  useMeshBeaconStore.setState({
    fingerprints: loaded.fingerprints,
    hiddenChannels: loaded.hiddenChannels,
  });
}
