/**
 * In-memory MeshCom peer-ACK attribution for the chat coverage line
 * (“Acknowledged by N” + hover callsigns).
 */

import { type HeardRepeater, useRelayCoverageStore } from '../relayCoverage/relayCoverageStore';
import type { IdentityId } from '../types';

export function recordMeshcomPeerAck(opts: {
  identityId: IdentityId;
  messageId: string;
  nodeId: number;
  name?: string;
}): void {
  const { identityId, messageId, nodeId } = opts;
  if (!Number.isFinite(nodeId) || nodeId === 0) return;
  const store = useRelayCoverageStore.getState();
  const prior = store.coverageFor(identityId, messageId);
  const byId = new Map<number, HeardRepeater>();
  if (prior?.protocol === 'meshcom' && prior.mode === 'peer-ack') {
    for (const r of prior.heardRepeaters ?? []) byId.set(r.nodeId, r);
  }
  const name = opts.name?.trim();
  const existing = byId.get(nodeId);
  byId.set(nodeId, {
    nodeId,
    ...(name ? { name } : existing?.name ? { name: existing.name } : {}),
  });
  store.set(identityId, messageId, {
    protocol: 'meshcom',
    mode: 'peer-ack',
    heardRepeaters: [...byId.values()],
  });
}
