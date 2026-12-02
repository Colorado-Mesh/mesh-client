import { useMemo, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';

import { getIdentityIdForProtocol } from '@/renderer/lib/identityByProtocol';
import {
  buildMeshcomChatChannels,
  type MeshcomChatChannelPill,
  parseMeshcomGrcIdList,
} from '@/renderer/lib/meshcom/meshcomGrcGroups';
import {
  getMeshcomGrcHiddenChannels,
  subscribeMeshcomGrcHiddenChannels,
} from '@/renderer/lib/meshcom/meshcomGrcHiddenChannels';
import {
  getMeshcomGrcLocalChannels,
  subscribeMeshcomGrcLocalChannels,
} from '@/renderer/lib/meshcom/meshcomGrcLocalChannels';
import {
  getMeshcomListenGroupIds,
  subscribeMeshcomListenGroupIds,
} from '@/renderer/lib/meshcom/meshcomListenGroups';
import { useMessageStore } from '@/renderer/stores/messageStore';

/** Positive GRC ids already seen in stored MeshCom chat, as a stable key string. */
function useMeshcomHistoryIdsKey(): string {
  return useMessageStore((s) => {
    const identityId = getIdentityIdForProtocol('meshcom');
    if (!identityId) return '';
    const bucket = s.messages[identityId];
    if (!bucket) return '';
    const ids = new Set<number>();
    for (const msg of Object.values(bucket)) {
      const ch = msg.channelIndex;
      if (Number.isInteger(ch) && ch > 0) ids.add(ch);
    }
    return [...ids].sort((a, b) => a - b).join(';');
  });
}

/**
 * MeshCom chat channels (`ALL (*)` + device listen + locally opened + history-discovered GRC ids)
 * for pickers that need a protocol-complete target list. Same source as the Chat pill strip.
 */
export function useMeshcomBroadcastChannels(): MeshcomChatChannelPill[] {
  const { t } = useTranslation();
  const listenKey = useSyncExternalStore(
    subscribeMeshcomListenGroupIds,
    () => getMeshcomListenGroupIds().join(';'),
    () => '',
  );
  const localKey = useSyncExternalStore(
    subscribeMeshcomGrcLocalChannels,
    () => getMeshcomGrcLocalChannels().join(';'),
    () => '',
  );
  const hiddenKey = useSyncExternalStore(
    subscribeMeshcomGrcHiddenChannels,
    () => getMeshcomGrcHiddenChannels().join(';'),
    () => '',
  );
  const historyKey = useMeshcomHistoryIdsKey();

  return useMemo(
    () =>
      buildMeshcomChatChannels({
        listenGroupIds: parseMeshcomGrcIdList(listenKey),
        localGroupIds: parseMeshcomGrcIdList(localKey),
        historyGroupIds: parseMeshcomGrcIdList(historyKey),
        hiddenGroupIds: parseMeshcomGrcIdList(hiddenKey),
        labelAll: t('meshcom.channelAll'),
        labelGroup: (id) => t('meshcom.channelGroup', { id }),
      }),
    [hiddenKey, historyKey, listenKey, localKey, t],
  );
}
