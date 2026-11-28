import type { MeshProfileId, MeshProfileRecord } from '@/shared/hobbyistGapsContracts';

export interface MeshProfileState {
  profiles: MeshProfileRecord[];
  activeProfileId: MeshProfileId | null;
  loaded: boolean;
}

let state: MeshProfileState = {
  profiles: [],
  activeProfileId: null,
  loaded: false,
};

const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

export function subscribeMeshProfileState(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getMeshProfileState(): MeshProfileState {
  return state;
}

export function setMeshProfileState(patch: Partial<MeshProfileState>): void {
  state = { ...state, ...patch };
  emit();
}
