import { useDeviceStore } from '../stores/deviceStore';
import { useDiagnosticsStore } from '../stores/diagnosticsStore';
import { useEnvironmentTelemetryStore } from '../stores/environmentTelemetryStore';
import { useMessageStore } from '../stores/messageStore';
import { useNodeStore } from '../stores/nodeStore';
import { usePositionHistoryStore } from '../stores/positionHistoryStore';
import { useReticulumIdentityActivityStore } from '../stores/reticulumIdentityActivityStore';
import { useReticulumPacketStore } from '../stores/reticulumPacketStore';
import { useReticulumPeerStore } from '../stores/reticulumPeerStore';
import { registerMemoryGaugeProvider, sumLengths } from './memoryGaugeRegistry';
import { meshcoreSessionCacheSizes } from './meshcore/meshcoreSessionCaches';

/** Total entries and largest per-identity bucket for an `identity → record` map. */
function bucketTotals(byIdentity: Record<string, Record<PropertyKey, unknown>>): {
  total: number;
  max: number;
  buckets: number;
} {
  let total = 0;
  let max = 0;
  let buckets = 0;
  for (const bucket of Object.values(byIdentity)) {
    const n = Object.keys(bucket).length;
    total += n;
    if (n > max) max = n;
    buckets += 1;
  }
  return { total, max, buckets };
}

let registered = false;

/**
 * Register count gauges for the renderer's long-lived collections (idempotent).
 * Called once from `App` next to the memory sampler; counts only, never content.
 */
export function registerStoreMemoryGauges(): void {
  if (registered) return;
  registered = true;

  registerMemoryGaugeProvider('nodeStore', () => {
    const t = bucketTotals(useNodeStore.getState().nodes);
    return { 'node.total': t.total, 'node.maxBucket': t.max, 'node.identities': t.buckets };
  });

  registerMemoryGaugeProvider('messageStore', () => {
    const t = bucketTotals(useMessageStore.getState().messages);
    return { 'msg.total': t.total, 'msg.maxBucket': t.max };
  });

  registerMemoryGaugeProvider('reticulumPeerStore', () => {
    const s = useReticulumPeerStore.getState();
    return {
      'rns.peers': s.peers.size,
      'rns.contacts': s.contacts.size,
      'rns.history': s.history.size,
    };
  });

  registerMemoryGaugeProvider('reticulumIdentityActivityStore', () => {
    const byDestination = useReticulumIdentityActivityStore.getState().byDestination;
    return {
      'rnsActivity.destinations': byDestination.size,
      'rnsActivity.rows': sumLengths(byDestination.values()),
    };
  });

  registerMemoryGaugeProvider('diagnosticsStore', () => {
    const s = useDiagnosticsStore.getState();
    let paths = 0;
    for (const rec of s.packetCache.values()) paths += rec.paths.length;
    return {
      'diag.hopNodes': s.hopHistory.size,
      'diag.hopPoints': sumLengths(s.hopHistory.values()),
      'diag.cuNodes': s.cuHistory.size,
      'diag.cuPoints': sumLengths(s.cuHistory.values()),
      'diag.packetCache': s.packetCache.size,
      'diag.packetPaths': paths,
    };
  });

  registerMemoryGaugeProvider('positionHistoryStore', () => {
    const history = usePositionHistoryStore.getState().history;
    return { 'pos.nodes': history.size, 'pos.points': sumLengths(history.values()) };
  });

  // Only the per-node growth caches are trended; capped/sparse counts would read flat.
  registerMemoryGaugeProvider('meshcoreModuleCaches', () => {
    const s = meshcoreSessionCacheSizes();
    return {
      'mcCache.advertNames': s.advertNames,
      'mcCache.rfTransport': s.rfTransport,
      'mcCache.rfHopThrottle': s.rfHopThrottle,
    };
  });

  registerMemoryGaugeProvider('environmentTelemetryStore', () => {
    let nodes = 0;
    let points = 0;
    for (const byIdentity of useEnvironmentTelemetryStore.getState().history.values()) {
      for (const byNode of byIdentity.values()) {
        nodes += byNode.size;
        points += sumLengths(byNode.values());
      }
    }
    return { 'env.nodes': nodes, 'env.points': points };
  });

  registerMemoryGaugeProvider('deviceStore', () => {
    let rawPackets = 0;
    let deviceLogs = 0;
    let meshcoreContacts = 0;
    for (const device of Object.values(useDeviceStore.getState().devices)) {
      rawPackets += device.rawPackets.length;
      deviceLogs += device.deviceLogs.length;
      meshcoreContacts += device.meshcoreContacts?.length ?? 0;
    }
    return {
      'raw.device': rawPackets,
      'deviceLog.total': deviceLogs,
      'device.meshcoreContacts': meshcoreContacts,
    };
  });

  registerMemoryGaugeProvider('reticulumPacketStore', () => ({
    'raw.reticulum': useReticulumPacketStore.getState().packets.length,
  }));
}

/** Test helper. */
export function resetStoreMemoryGaugesRegisteredForTests(): void {
  registered = false;
}
