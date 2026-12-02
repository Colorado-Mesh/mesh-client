import { useMemo, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';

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
import { useIdentityStore } from '@/renderer/stores/identityStore';
import { useMessageStore } from '@/renderer/stores/messageStore';

/**
 * MeshCom chat channels (`ALL (*)` + device listen + locally opened + history-discovered GRC ids)
 * for pickers that need a protocol-complete target list. Same source as the Chat pill strip.
 *
 * History is merged across every MeshCom identity so a picker showing any of them does not miss
 * groups that only appeared on another identity. GRC ids themselves are radio-independent.
 */
export function useMeshcomBroadcastChannels(): MeshcomChatChannelPill[] {
  const { t } = useTranslation();
  const identities = useIdentityStore((s) => s.identities);
  const meshcomIdentityIds = useMemo(
    () =>
      Object.values(identities)
        .filter((identity) => identity.protocol.type === 'meshcom')
        .map((identity) => identity.id)
        .sort(),
    [identities],
  );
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
  const historyKey = useMessageStore((s) => {
    if (meshcomIdentityIds.length === 0) return '';
    const ids = new Set<number>();
    for (const identityId of meshcomIdentityIds) {
      const bucket = s.messages[identityId];
      if (!bucket) continue;
      for (const msg of Object.values(bucket)) {
        const ch = msg.channelIndex;
        if (Number.isInteger(ch) && ch > 0) ids.add(ch);
      }
    }
    return [...ids].sort((a, b) => a - b).join(';');
  });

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
