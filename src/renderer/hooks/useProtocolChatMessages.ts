import { useEffect, useMemo } from 'react';

import { meshcoreChatMessagesForDisplay } from '../lib/meshcoreChannelText';
import { repairMeshcoreHydratedMessages } from '../lib/meshcoreDbCacheHydration';
import { syncMeshcoreDisplayReplyRepairs } from '../lib/meshcoreStoreDedup';
import { perfSpanSync } from '../lib/perfTrace';
import {
  type ChannelRemapContext,
  remapChannelMessagesToLiveSlots,
} from '../lib/remapChannelMessagesToLiveSlots';
import { repairMeshtasticReplyPreviews } from '../lib/replyPreview';
import { messageRecordsToChatMessages } from '../lib/storeRecordAdapters';
import type { ChatMessage, IdentityId, MeshProtocol } from '../lib/types';
import { useNodeStore } from '../stores/nodeStore';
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

  const meshcoreRepaired = useMemo(() => {
    if (protocol !== 'meshcore') return null;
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
  }, [protocol, storeMessages, meshcoreRoomIdsKey, meshcoreSelfNodeId]);

  useEffect(() => {
    if (protocol !== 'meshcore' || !identityId || !meshcoreRepaired) return;
    const timer = window.setTimeout(() => {
      syncMeshcoreDisplayReplyRepairs(identityId, storeMessages, meshcoreRepaired);
    }, 500);
    return () => {
      window.clearTimeout(timer);
    };
  }, [protocol, identityId, storeMessages, meshcoreRepaired]);

  return useMemo(() => {
    if (protocol === 'meshtastic') {
      return perfSpanSync('store->chat:meshtastic', () =>
        remapChannelMessagesToLiveSlots(
          repairMeshtasticReplyPreviews(messageRecordsToChatMessages(storeMessages)),
          remap,
        ),
      );
    }
    if (protocol === 'meshcore') {
      return remapChannelMessagesToLiveSlots(meshcoreRepaired ?? [], remap);
    }
    return perfSpanSync('store->chat:reticulum', () => messageRecordsToChatMessages(storeMessages));
  }, [protocol, storeMessages, remap, meshcoreRepaired]);
}
