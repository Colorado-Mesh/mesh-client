import { useCayenneTelemetryStore } from '../stores/cayenneTelemetryStore';
import { useDeviceStore } from '../stores/deviceStore';
import { useDiagnosticsStore } from '../stores/diagnosticsStore';
import { useEnvironmentTelemetryStore } from '../stores/environmentTelemetryStore';
import { useIdentityStore } from '../stores/identityStore';
import { useMeshcoreChannelDataStore } from '../stores/meshcoreChannelDataStore';
import { useMessageStore } from '../stores/messageStore';
import { useNodeStore } from '../stores/nodeStore';
import { useNoiseFloorHistoryStore } from '../stores/noiseFloorHistoryStore';
import { useNomadNetworkStore } from '../stores/nomadNetworkStore';
import { usePathHistoryStore } from '../stores/pathHistoryStore';
import { usePositionHistoryStore } from '../stores/positionHistoryStore';
import { useRepeaterSignalStore } from '../stores/repeaterSignalStore';
import { useReticulumAttachmentSendStore } from '../stores/reticulumAttachmentSendStore';
import { useReticulumDiscoveryMapStore } from '../stores/reticulumDiscoveryMapStore';
import { useReticulumGamesStore } from '../stores/reticulumGamesStore';
import {
  getReticulumIdentityActivityPendingSnapshot,
  useReticulumIdentityActivityStore,
} from '../stores/reticulumIdentityActivityStore';
import {
  getReticulumPacketPendingSnapshot,
  useReticulumPacketStore,
} from '../stores/reticulumPacketStore';
import { useReticulumPeerStore } from '../stores/reticulumPeerStore';
import { useReticulumPropagationStore } from '../stores/reticulumPropagationStore';
import { useReticulumRemoteAddressStore } from '../stores/reticulumRemoteAddressStore';
import { useReticulumStampActivityStore } from '../stores/reticulumStampActivityStore';
import { useReticulumVoiceMemoStore } from '../stores/reticulumVoiceMemoStore';
import { useRncpTransferStore } from '../stores/rncpTransferStore';
import { useRrcSessionStore } from '../stores/rrcSessionStore';
import { useTakContactStore } from '../stores/takContactStore';
import { useTakTrackerStore } from '../stores/takTrackerStore';
import { useWardriveStore } from '../stores/wardriveStore';
import { getChatUiMessageGauges } from './chatUiMessageMetrics';
import { getCoalescedMeshcoreMessageWritePendingCount } from './ingest/coalescedMeshcoreMessageWrites';
import { getCoalescedNodeWritePendingCount } from './ingest/coalescedNodeWrites';
import {
  registerMemoryGaugeProvider,
  sumArrayLengths,
  sumByteLengths,
  sumLengths,
  sumStringChars,
} from './memoryGaugeRegistry';
import { getMeshcoreRuntimeMemorySnapshot } from './meshcoreRuntimeMemoryGauges';
import { getRendererPerfGauges } from './rendererPerfTelemetry';
import type { MeshProtocol } from './types';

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

function protocolCounts(
  byIdentity: Record<string, Record<PropertyKey, unknown>> | undefined,
): Record<MeshProtocol, number> {
  const counts: Record<MeshProtocol, number> = {
    meshtastic: 0,
    meshcore: 0,
    reticulum: 0,
    meshcom: 0,
  };
  if (!byIdentity) return counts;
  const identities = useIdentityStore.getState().identities;
  for (const [identityId, bucket] of Object.entries(byIdentity)) {
    const identity = Object.hasOwn(identities, identityId) ? identities[identityId] : undefined;
    const protocol = identity?.protocol.type;
    if (
      protocol === 'meshtastic' ||
      protocol === 'meshcore' ||
      protocol === 'reticulum' ||
      protocol === 'meshcom'
    ) {
      counts[protocol] += Object.keys(bucket).length;
    }
  }
  return counts;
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
    const nodes = useNodeStore.getState().nodes;
    const t = bucketTotals(nodes);
    const byProtocol = protocolCounts(nodes);
    const pathArrays: (readonly unknown[] | undefined)[] = [];
    const neighborArrays: (readonly unknown[] | undefined)[] = [];
    const publicKeys: (Uint8Array | undefined)[] = [];
    for (const bucket of Object.values(nodes)) {
      for (const node of Object.values(bucket)) {
        const record = node as {
          path?: number[];
          neighbors?: unknown[];
          publicKey?: Uint8Array;
        };
        pathArrays.push(record.path);
        neighborArrays.push(record.neighbors);
        publicKeys.push(record.publicKey);
      }
    }
    return {
      'node.total': t.total,
      'node.maxBucket': t.max,
      'node.identities': t.buckets,
      'node.meshtastic': byProtocol.meshtastic,
      'node.meshcore': byProtocol.meshcore,
      'node.reticulum': byProtocol.reticulum,
      'node.meshcom': byProtocol.meshcom,
      'node.pathElements': sumArrayLengths(pathArrays),
      'node.neighborElements': sumArrayLengths(neighborArrays),
      'node.publicKeyBytes': sumByteLengths(publicKeys),
    };
  });

  registerMemoryGaugeProvider('messageStore', () => {
    const messages = useMessageStore.getState().messages;
    const t = bucketTotals(messages);
    const byProtocol = protocolCounts(messages);
    let payloadChars = 0;
    const nestedArrays: (readonly unknown[] | undefined)[] = [];
    for (const bucket of Object.values(messages)) {
      for (const record of Object.values(bucket)) {
        const row = record as {
          payload?: unknown;
          rxPathCallsigns?: string[];
          reticulumAttachments?: unknown[];
        };
        if (typeof row.payload === 'string') payloadChars += row.payload.length;
        nestedArrays.push(row.rxPathCallsigns, row.reticulumAttachments);
      }
    }
    return {
      'msg.total': t.total,
      'msg.maxBucket': t.max,
      'msg.meshtastic': byProtocol.meshtastic,
      'msg.meshcore': byProtocol.meshcore,
      'msg.reticulum': byProtocol.reticulum,
      'msg.meshcom': byProtocol.meshcom,
      'msg.payloadChars': payloadChars,
      'msg.nestedElements': sumArrayLengths(nestedArrays),
    };
  });

  registerMemoryGaugeProvider('reticulumPeerStore', () => {
    const s = useReticulumPeerStore.getState();
    const allPeers = [...s.peers.values(), ...s.contacts.values(), ...s.history.values()];
    return {
      'rns.peers': s.peers.size,
      'rns.contacts': s.contacts.size,
      'rns.history': s.history.size,
      'rns.peerAppearances': s.peerAppearanceByHash.size,
      'rns.dismissedContacts': s.dismissedContactHashes.size,
      'rns.publicKeyChars': sumStringChars(allPeers.map((peer) => peer.public_key)),
    };
  });

  registerMemoryGaugeProvider('reticulumIdentityActivityStore', () => {
    const byDestination = useReticulumIdentityActivityStore.getState().byDestination;
    const pending = getReticulumIdentityActivityPendingSnapshot();
    return {
      'rnsActivity.destinations': byDestination.size,
      'rnsActivity.rows': sumLengths(byDestination.values()),
      'rnsActivity.pendingStore': pending.pendingStoreDestinations,
      'rnsActivity.pendingStoreRows': pending.pendingStoreRows,
      'rnsActivity.pendingActivity': pending.pendingActivityRows,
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
      'diag.nodeRedundancy': s.nodeRedundancy.size,
      'diag.rows': s.diagnosticRows.length,
      'diag.meshcoreHopNodes': s.meshcoreHopHistory.size,
      'diag.meshcoreTraceNodes': s.meshcoreTraceHistory.size,
    };
  });

  registerMemoryGaugeProvider('positionHistoryStore', () => {
    const history = usePositionHistoryStore.getState().history;
    return { 'pos.nodes': history.size, 'pos.points': sumLengths(history.values()) };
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
    const rawPayloads: Uint8Array[] = [];
    for (const device of Object.values(useDeviceStore.getState().devices)) {
      rawPackets += device.rawPackets.length;
      deviceLogs += device.deviceLogs.length;
      meshcoreContacts += device.meshcoreContacts?.length ?? 0;
      for (const entry of device.rawPackets) rawPayloads.push(entry.raw);
    }
    return {
      'raw.device': rawPackets,
      'raw.device.bytes': sumByteLengths(rawPayloads),
      'deviceLog.total': deviceLogs,
      'device.meshcoreContacts': meshcoreContacts,
    };
  });

  registerMemoryGaugeProvider('reticulumPacketStore', () => {
    const packets = useReticulumPacketStore.getState().packets;
    const pending = getReticulumPacketPendingSnapshot();
    return {
      'raw.reticulum': packets.length,
      'raw.reticulum.bytes': sumByteLengths(packets.map((entry) => entry.raw)),
      'raw.reticulum.pending': pending.pendingPackets,
      'raw.reticulum.pendingBytes': pending.pendingPacketBytes,
    };
  });

  registerMemoryGaugeProvider('meshcoreRuntime', () => {
    const s = getMeshcoreRuntimeMemorySnapshot();
    return {
      'meshcore.contacts': s.contacts,
      'meshcore.waitingMessages': s.waitingMessages,
      'meshcore.pubKeyHexEntries': s.pubKeyHexEntries,
    };
  });

  registerMemoryGaugeProvider('nomadNetworkStore', () => ({
    'nomad.nodes': useNomadNetworkStore.getState().nodes.size,
  }));

  registerMemoryGaugeProvider('reticulumPropagationStore', () => {
    const s = useReticulumPropagationStore.getState();
    return {
      'rnsp.nodes': s.nodes.length,
      'rnsp.discovered': s.discovered.length,
      'rnsp.blacklist': s.autoBlacklist.length,
    };
  });

  registerMemoryGaugeProvider('reticulumDiscoveryMapStore', () => ({
    'rnsDiscovery.rows': useReticulumDiscoveryMapStore.getState().discovered.length,
  }));

  registerMemoryGaugeProvider('rncpTransferStore', () => {
    const s = useRncpTransferStore.getState();
    return {
      'rncp.transfers': s.transfers.size,
      'rncp.pendingOffers': s.pendingOffers.size,
    };
  });

  registerMemoryGaugeProvider('reticulumAttachmentSendStore', () => ({
    'rnsAttachment.transfers': useReticulumAttachmentSendStore.getState().transfers.length,
  }));

  registerMemoryGaugeProvider('reticulumRemoteAddressStore', () => ({
    'rnsRemote.addresses': useReticulumRemoteAddressStore.getState().addresses.size,
  }));

  registerMemoryGaugeProvider('reticulumVoiceMemoStore', () => ({
    'rnsVoiceMemo.oggChars': sumStringChars([useReticulumVoiceMemoStore.getState().oggBase64]),
  }));

  registerMemoryGaugeProvider('reticulumGamesStore', () => ({
    'rnsGames.sessions': useReticulumGamesStore.getState().sessions.length,
  }));

  registerMemoryGaugeProvider('rrcSessionStore', () => {
    const s = useRrcSessionStore.getState();
    let nicks = 0;
    for (const list of s.nicksByHub.values()) nicks += list.length;
    return {
      'rrc.sessions': s.sessionsByHub.size,
      'rrc.messageBuckets': s.messages.size,
      'rrc.messageRows': sumLengths(s.messages.values()),
      'rrc.nickHubs': s.nicksByHub.size,
      'rrc.nicks': nicks,
    };
  });

  registerMemoryGaugeProvider('ingestQueues', () => ({
    'coalesce.nodePending': getCoalescedNodeWritePendingCount(),
    'coalesce.meshcoreMsgPending': getCoalescedMeshcoreMessageWritePendingCount(),
  }));

  registerMemoryGaugeProvider('pathHistoryStore', () => {
    const records = usePathHistoryStore.getState().records;
    let total = 0;
    let pathBytes = 0;
    let maxNodeRecords = 0;
    for (const list of records.values()) {
      total += list.length;
      if (list.length > maxNodeRecords) maxNodeRecords = list.length;
      for (const record of list) pathBytes += record.pathBytes.length;
    }
    return {
      'path.nodes': records.size,
      'path.records': total,
      'path.pathBytes': pathBytes,
      'path.maxNodeRecords': maxNodeRecords,
    };
  });

  registerMemoryGaugeProvider('meshcoreChannelDataStore', () => {
    let entries = 0;
    let dataHexChars = 0;
    let pathBytes = 0;
    for (const list of Object.values(useMeshcoreChannelDataStore.getState().byIdentity)) {
      entries += list.length;
      for (const entry of list) {
        dataHexChars += entry.dataHex.length;
        pathBytes += entry.pathBytes.length;
      }
    }
    return {
      'mcChannelData.entries': entries,
      'mcChannelData.dataHexChars': dataHexChars,
      'mcChannelData.pathBytes': pathBytes,
    };
  });

  registerMemoryGaugeProvider('repeaterSignalStore', () => {
    const history = useRepeaterSignalStore.getState().history;
    return {
      'repeaterSignal.nodes': history.size,
      'repeaterSignal.points': sumLengths(history.values()),
    };
  });

  registerMemoryGaugeProvider('noiseFloorHistoryStore', () => {
    const history = useNoiseFloorHistoryStore.getState().history;
    return { 'noiseFloor.nodes': history.size, 'noiseFloor.points': sumLengths(history.values()) };
  });

  registerMemoryGaugeProvider('cayenneTelemetryStore', () => {
    let nodes = 0;
    let series = 0;
    let points = 0;
    for (const byNode of Object.values(useCayenneTelemetryStore.getState().byIdentity)) {
      nodes += byNode.size;
      for (const node of byNode.values()) {
        series += node.series.size;
        for (const s of node.series.values()) points += s.points.length;
      }
    }
    return { 'cayenne.nodes': nodes, 'cayenne.series': series, 'cayenne.points': points };
  });

  registerMemoryGaugeProvider('takWardriveStores', () => {
    const wardrive = useWardriveStore.getState();
    const stamp = useReticulumStampActivityStore.getState();
    return {
      'wardrive.sessions': wardrive.sessions.length,
      'wardrive.trackPoints': wardrive.trackPoints.length,
      'tak.trackers': Object.keys(useTakTrackerStore.getState().fixes).length,
      'tak.contacts': useTakContactStore.getState().contacts.size,
      'rnsStamp.active': Object.keys(stamp.active).length,
      'rnsStamp.recent': stamp.recent.length,
    };
  });

  registerMemoryGaugeProvider('rendererPerf', () => ({
    ...getRendererPerfGauges(),
    ...getChatUiMessageGauges(),
  }));
}

/** Test helper. */
export function resetStoreMemoryGaugesRegisteredForTests(): void {
  registered = false;
}
