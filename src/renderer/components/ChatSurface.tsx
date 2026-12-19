/* eslint-disable react-hooks/refs -- parked freeze latch: hold last active messages for memo */
import { type ComponentProps, memo, useMemo, useRef } from 'react';

import type { SatellitePanelSlot } from '@/shared/satellitePanel';

import { buildChatSnapshot } from '../lib/satellite/satelliteSnapshots';
import type { ChatMessage } from '../lib/types';
import ChatPanel from './ChatPanel';
import { SatellitePanelSlot as SatelliteSlot } from './satellite/SatellitePanelSlot';

type ChatPanelProps = ComponentProps<typeof ChatPanel>;

type ChatSurfaceProps = ChatPanelProps;

/**
 * Chat panel shell. Message derivation still runs in App (`useProtocolChatMessages`) for
 * roster/notifier consumers; this wrapper freezes the `messages` prop while parked so
 * `memo` can skip ChatPanel work when a background protocol's list identity churns.
 * A popped-out chat keeps receiving the live message list.
 */
function ChatSurface(props: ChatSurfaceProps) {
  const { isActive = true, messages, protocol = 'meshtastic', ...rest } = props;
  const frozenMessagesRef = useRef<ChatMessage[]>(messages);
  if (isActive) {
    frozenMessagesRef.current = messages;
  }
  const stableMessages = isActive ? messages : frozenMessagesRef.current;
  const slot = `chat:${protocol}` as SatellitePanelSlot;
  const snapshot = useMemo(
    () =>
      buildChatSnapshot({
        protocol,
        identityId: rest.identityId,
        myNodeNum: rest.myNodeNum,
        ownNodeIds: rest.ownNodeIds,
        messages,
        channels: rest.channels,
        nodes: rest.nodes,
        isConnected: rest.isConnected,
        isMqttOnly: rest.isMqttOnly,
        connectionType: rest.connectionType,
        dmOnlyChat: rest.dmOnlyChat,
        channelSendBlockedUntilDump: rest.channelSendBlockedUntilDump,
      }),
    [
      messages,
      protocol,
      rest.channelSendBlockedUntilDump,
      rest.channels,
      rest.connectionType,
      rest.dmOnlyChat,
      rest.identityId,
      rest.isConnected,
      rest.isMqttOnly,
      rest.myNodeNum,
      rest.nodes,
      rest.ownNodeIds,
    ],
  );
  return (
    <SatelliteSlot slot={slot} snapshot={snapshot} active={isActive}>
      {(windowActions) => (
        <ChatPanel
          {...rest}
          protocol={protocol}
          isActive={isActive}
          messages={stableMessages}
          windowActions={windowActions}
        />
      )}
    </SatelliteSlot>
  );
}

export default memo(ChatSurface);
