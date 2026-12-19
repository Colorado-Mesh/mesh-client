import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import ChatPanel from '@/renderer/components/ChatPanel';
import { readChatSnapshot, satelliteNodesToMap } from '@/renderer/lib/satellite/satelliteSnapshots';
import type { ChatMessage, MeshNode } from '@/renderer/lib/types';

import type { SatelliteHostProps } from '../SatellitePanelWindow';

/**
 * Full Chat panel in the pop-out. Sends/reactions go back to the main window, which owns the radio.
 * Keep-on-top arrives via `windowActions` beside the conversation toolbar.
 */
export function SatelliteChatHost({
  snapshot,
  command,
  commandWithAck,
  windowActions,
}: SatelliteHostProps) {
  const { t } = useTranslation();
  const data = readChatSnapshot(snapshot);
  const nodes = useMemo(
    () => (data ? satelliteNodesToMap(data.nodes) : new Map<number, MeshNode>()),
    [data],
  );
  const identityId = data?.identityId ?? null;

  if (!data) {
    return <p className="text-muted p-4 text-sm">{t('satellitePanel.waiting')}</p>;
  }

  return (
    <div className="h-full min-h-0">
      <ChatPanel
        messages={data.messages}
        channels={data.channels}
        myNodeNum={data.myNodeNum}
        ownNodeIds={data.ownNodeIds.length > 0 ? data.ownNodeIds : [data.myNodeNum]}
        nodes={nodes}
        isConnected={data.isConnected}
        isMqttOnly={data.isMqttOnly}
        connectionType={data.connectionType}
        composerDisabled={!data.isConnected}
        channelSendBlockedUntilDump={data.channelSendBlockedUntilDump}
        dmOnlyChat={data.dmOnlyChat}
        protocol={data.protocol}
        identityId={identityId}
        isActive
        windowActions={windowActions}
        onSend={async (text, channel, destination, replyRef) => {
          if (!commandWithAck) throw new Error('unavailable');
          const res = await commandWithAck('sendChat', {
            text,
            channel,
            destination: destination ?? null,
            replyRef: replyRef ?? null,
            identityId,
          });
          if (!res.ok) throw new Error(res.error ?? 'unavailable');
          return null;
        }}
        onReact={async (glyph, replyId, channel) => {
          const res = await commandWithAck('reactChat', { glyph, replyId, channel, identityId });
          if (!res.ok) throw new Error(res.error ?? 'reaction');
        }}
        onResend={(msg: ChatMessage) => {
          command('resendChat', {
            id: msg.id,
            storeId: msg.storeId,
            identityId,
          });
        }}
        onNodeClick={(nodeId) => {
          command('selectNode', { nodeId });
        }}
        onOpenGlobalMessageSearch={() => {
          command('openGlobalSearch', { identityId });
        }}
      />
    </div>
  );
}
