import { useEffect, useMemo, useState } from 'react';

import { MESHCORE_ROOM_STALE_SENDING_MS } from '@/shared/meshcoreContactHwLabels';

import { isChatMessageSenderBlocked } from '../lib/loraBlocklist';
import { meshcoreChatMessagesForDisplay } from '../lib/meshcoreChannelText';
import { repairMeshcoreHydratedMessages } from '../lib/meshcoreDbCacheHydration';
import { syncMeshcoreDisplayReplyRepairs } from '../lib/meshcoreStoreDedup';
import { filterHiddenMeshBeaconMessages } from '../lib/meshtastic/meshBeaconChannelView';
import { annotateOwnMeshBeaconTextMessages } from '../lib/meshtastic/meshBeaconOwnNode';
import { perfSpanSync } from '../lib/perfTrace';
import {
  type ChannelRemapContext,
  remapChannelMessagesToLiveSlots,
} from '../lib/remapChannelMessagesToLiveSlots';
import { repairMeshtasticReplyPreviews } from '../lib/replyPreview';
import { messageRecordsToChatMessages } from '../lib/storeRecordAdapters';
import type { ChatMessage, IdentityId, MeshProtocol } from '../lib/types';
import { useBlockStore } from '../stores/blockStore';
import { getConnection } from '../stores/connectionStore';
import { useMeshBeaconStore } from '../stores/meshBeaconStore';
import { useNodeStore } from '../stores/nodeStore';
import { useReticulumIdentityActivityStore } from '../stores/reticulumIdentityActivityStore';
import { useReticulumPeerStore } from '../stores/reticulumPeerStore';
import { isMeshcoreRoomChatMessage } from './meshcore/meshcoreHookPreamble';
import { useMessages } from './useMessages';

export interface UseProtocolChatMessagesOptions {
  remap?: ChannelRemapContext | null;
  meshcoreSelfNodeId?: number;
}

/**
 * Store → ChatMessage[] for one protocol, including reply repair and channel-slot remap.
 * Mount from App for chat UI maps and from Team Roster / notifiers; ChatSurface receives
 * the derived list so the pipeline runs once per protocol.
 */
export function useProtocolChatMessages(
  protocol: MeshProtocol,
  identityId: IdentityId | null,
  options?: UseProtocolChatMessagesOptions,
): ChatMessage[] {
  const storeMessages = useMessages(identityId);
  const meshBeaconFingerprints = useMeshBeaconStore((s) => s.fingerprints);
  const hiddenMeshBeaconChannels = useMeshBeaconStore((s) => s.hiddenChannels);
  // Subscribed for re-render; the filter below reads the store. A block/unblock swaps the Set.
  const blockedHashes = useBlockStore((s) => s.byProtocol[protocol]?.hashes);
  // Re-filter when a correlation map arrives after the first render, and only while
  // the Reticulum blocklist is nonempty (an empty list does not scan those maps).
  const reticulumPeerRevision = useReticulumPeerStore((s) => {
    if (protocol !== 'reticulum') return 0;
    const blocked = useBlockStore.getState().byProtocol.reticulum?.hashes.size ?? 0;
    return blocked === 0 ? 0 : s.peersRevision;
  });
  const reticulumActivity = useReticulumIdentityActivityStore((s) => {
    if (protocol !== 'reticulum') return 0;
    const blocked = useBlockStore.getState().byProtocol.reticulum?.hashes.size ?? 0;
    return blocked === 0 ? 0 : s.byDestination;
  });
  const remap = options?.remap ?? null;
  const meshcoreSelfNodeId = options?.meshcoreSelfNodeId ?? 0;
  // Subscribe only to the sorted set of MeshCore Room node ids (primitive string | null) so
  // routine non-Room adverts / RSSI updates do not rebuild the full 2k-message display list.
  const meshcoreRoomIdsKey = useNodeStore((s): string | null => {
    if (protocol !== 'meshcore' || !identityId) return null;
    const nodes = s.nodes[identityId];
    if (!nodes) return '';
    const ids: number[] = [];
    for (const record of Object.values(nodes)) {
      if (record.hwModel === 'Room') ids.push(record.nodeId);
    }
    if (ids.length === 0) return '';
    ids.sort((a, b) => a - b);
    return ids.join(',');
  });

  const [staleRoomRepairTick, setStaleRoomRepairTick] = useState(0);

  const meshcoreRepaired = useMemo(() => {
    if (protocol !== 'meshcore' || staleRoomRepairTick < 0) return null;
    return perfSpanSync('store->chat:meshcore', () => {
      const mapped = meshcoreChatMessagesForDisplay(messageRecordsToChatMessages(storeMessages), {
        selfNodeId: meshcoreSelfNodeId,
      });
      if (meshcoreRoomIdsKey === null) return mapped;
      const roomIds = new Set<number>(
        meshcoreRoomIdsKey ? meshcoreRoomIdsKey.split(',').map(Number) : [],
      );
      return repairMeshcoreHydratedMessages(mapped, roomIds, meshcoreSelfNodeId);
    });
  }, [protocol, storeMessages, meshcoreRoomIdsKey, meshcoreSelfNodeId, staleRoomRepairTick]);

  // Schedule one targeted expiry tick when a MeshCore room post is still within its 30 s
  // `sending` window so it ages to `acked` even without another message or Room-node change.
  useEffect(() => {
    if (protocol !== 'meshcore' || !meshcoreRepaired) return;
    const now = Date.now();
    let earliestTs = Infinity;
    for (const msg of meshcoreRepaired) {
      if (
        msg.status === 'sending' &&
        isMeshcoreRoomChatMessage(msg) &&
        now - msg.timestamp <= MESHCORE_ROOM_STALE_SENDING_MS &&
        msg.timestamp < earliestTs
      ) {
        earliestTs = msg.timestamp;
      }
    }
    if (!Number.isFinite(earliestTs)) return;
    const delayMs = Math.max(1, MESHCORE_ROOM_STALE_SENDING_MS - (now - earliestTs) + 1);
    const timer = window.setTimeout(() => {
      setStaleRoomRepairTick((n) => n + 1);
    }, delayMs);
    return () => {
      window.clearTimeout(timer);
    };
  }, [protocol, meshcoreRepaired]);

  useEffect(() => {
    if (protocol !== 'meshcore' || !identityId || !meshcoreRepaired) return;
    const timer = window.setTimeout(() => {
      syncMeshcoreDisplayReplyRepairs(identityId, storeMessages, meshcoreRepaired);
    }, 500);
    return () => {
      window.clearTimeout(timer);
    };
  }, [protocol, identityId, storeMessages, meshcoreRepaired]);

  const chatMessages = useMemo(() => {
    if (protocol === 'meshtastic') {
      return perfSpanSync('store->chat:meshtastic', () => {
        // Annotate against the stored physical slots first; remapping to live slots after
        // must not break matching with the fingerprint owner's saved channel indices.
        const annotated = annotateOwnMeshBeaconTextMessages(
          repairMeshtasticReplyPreviews(messageRecordsToChatMessages(storeMessages)),
          meshBeaconFingerprints,
        );
        const remapped = remapChannelMessagesToLiveSlots(annotated, remap);
        return filterHiddenMeshBeaconMessages(remapped, hiddenMeshBeaconChannels);
      });
    }
    if (protocol === 'meshcore') {
      return remapChannelMessagesToLiveSlots(meshcoreRepaired ?? [], remap);
    }
    return perfSpanSync('store->chat:reticulum', () => messageRecordsToChatMessages(storeMessages));
  }, [
    protocol,
    storeMessages,
    remap,
    meshcoreRepaired,
    meshBeaconFingerprints,
    hiddenMeshBeaconChannels,
  ]);

  // Rows from blocked senders are hidden, not deleted, so unblocking brings them back. Own rows
  // are never hidden, and nothing is filtered while the blocklist is empty or not yet loaded.
  return useMemo(() => {
    // Correlation revisions are not read for the predicate; they invalidate this memo
    // when identity-activity or peer maps change after the first render.
    if (reticulumPeerRevision < 0 || reticulumActivity === null) return chatMessages;
    if (!blockedHashes || blockedHashes.size === 0) return chatMessages;
    const selfNodeId = identityId ? (getConnection(identityId)?.myNodeNum ?? 0) : 0;
    return chatMessages.filter((m) => !isChatMessageSenderBlocked(protocol, m, selfNodeId));
  }, [chatMessages, blockedHashes, identityId, protocol, reticulumPeerRevision, reticulumActivity]);
}
