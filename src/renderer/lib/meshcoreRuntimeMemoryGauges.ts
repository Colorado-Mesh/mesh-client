/** Count-only MeshCore runtime collections exposed to the memory gauge registry. */
export interface MeshcoreRuntimeMemorySnapshot {
  contacts: number;
  waitingMessages: number;
  pubKeyHexEntries: number;
}

let snapshot: MeshcoreRuntimeMemorySnapshot = {
  contacts: 0,
  waitingMessages: 0,
  pubKeyHexEntries: 0,
};

/** Called from useMeshcoreRuntime after contact/waiting/key-map state commits. */
export function setMeshcoreRuntimeMemorySnapshot(next: MeshcoreRuntimeMemorySnapshot): void {
  snapshot = next;
}

export function getMeshcoreRuntimeMemorySnapshot(): MeshcoreRuntimeMemorySnapshot {
  return snapshot;
}
