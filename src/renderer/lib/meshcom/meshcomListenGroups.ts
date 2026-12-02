/**
 * MeshCom device listen-filter GRC ids (`--setgrc` / GCBn), published from the live runtime
 * settings snapshot so pickers (scheduled broadcasts, chat macros) can list the groups the node
 * is actually listening to without threading runtime props through every panel.
 */

export type Listener = () => void;

const listeners = new Set<Listener>();
let cached: number[] = [];

function normalize(ids: readonly number[]): number[] {
  const out: number[] = [];
  for (const id of ids) {
    if (!Number.isInteger(id) || id < 1 || id > 99999) continue;
    if (!out.includes(id)) out.push(id);
  }
  return out;
}

export function getMeshcomListenGroupIds(): readonly number[] {
  return cached;
}

/** Publish the radio's listen-filter ids; no-op when unchanged so subscribers do not churn. */
export function setMeshcomListenGroupIds(ids: readonly number[]): void {
  const next = normalize(ids);
  if (next.length === cached.length && next.every((id, i) => id === cached[i])) return;
  cached = next;
  for (const listener of listeners) listener();
}

export function subscribeMeshcomListenGroupIds(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** @internal Test helper. */
export function resetMeshcomListenGroupIdsForTests(): void {
  cached = [];
}
