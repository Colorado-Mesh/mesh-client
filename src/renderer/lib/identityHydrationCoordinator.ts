import type { IdentityId, MeshProtocol } from './types';

type HydrationKey = `${MeshProtocol}:${IdentityId}`;

const nodeHydrationGeneration = new Map<HydrationKey, number>();
const messageHydrationGeneration = new Map<HydrationKey, number>();

function hydrationKey(protocol: MeshProtocol, identityId: IdentityId): HydrationKey {
  return `${protocol}:${identityId}`;
}

/**
 * Gate for one hydration pass. Callable form is true only while every slice this pass
 * started is still the latest. `nodes` and `messages` are independent, so a nodes-only
 * load (Load older) does not drop a startup pass that is still applying messages.
 */
export interface IdentityHydrationGate {
  (): boolean;
  nodes: () => boolean;
  messages: () => boolean;
}

/**
 * Marks the start of a hydration pass for protocol+identity. Returns `isCurrent` to drop
 * stale results when a newer hydration supersedes this one (overlapping App/runtime calls).
 * Omit a slice (`nodes: false` or `messages: false`) to leave that generation untouched.
 */
export function beginIdentityHydration(
  protocol: MeshProtocol,
  identityId: IdentityId,
  parts: { nodes?: boolean; messages?: boolean } = {},
): IdentityHydrationGate {
  const key = hydrationKey(protocol, identityId);
  const touchNodes = parts.nodes !== false;
  const touchMessages = parts.messages !== false;
  if (touchNodes) {
    nodeHydrationGeneration.set(key, (nodeHydrationGeneration.get(key) ?? 0) + 1);
  }
  if (touchMessages) {
    messageHydrationGeneration.set(key, (messageHydrationGeneration.get(key) ?? 0) + 1);
  }
  const nodeToken = nodeHydrationGeneration.get(key) ?? 0;
  const messageToken = messageHydrationGeneration.get(key) ?? 0;
  const nodes = () => (nodeHydrationGeneration.get(key) ?? 0) === nodeToken;
  const messages = () => (messageHydrationGeneration.get(key) ?? 0) === messageToken;
  const gate = (() => nodes() && messages()) as IdentityHydrationGate;
  gate.nodes = nodes;
  gate.messages = messages;
  return gate;
}

/** True when a deferred nodes DB refresh still belongs to the session that started it. */
export function sameIdentityRefreshSession(
  started: { identityId: IdentityId | null; generation: number },
  current: { identityId: IdentityId | null; generation: number },
): boolean {
  return started.generation === current.generation && started.identityId === current.identityId;
}

/** Test-only reset. */
export function resetIdentityHydrationCoordinatorForTests(): void {
  nodeHydrationGeneration.clear();
  messageHydrationGeneration.clear();
}
