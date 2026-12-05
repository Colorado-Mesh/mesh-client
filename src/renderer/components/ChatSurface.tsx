/* eslint-disable react-hooks/refs -- parked freeze latch: hold last active messages for memo */
import { type ComponentProps, memo, useRef } from 'react';

import type { ChatMessage } from '../lib/types';
import ChatPanel from './ChatPanel';

type ChatPanelProps = ComponentProps<typeof ChatPanel>;

type ChatSurfaceProps = ChatPanelProps;

/**
 * Chat panel shell. Message derivation still runs in App (`useProtocolChatMessages`) for
 * roster/notifier consumers; this wrapper freezes the `messages` prop while parked so
 * `memo` can skip ChatPanel work when a background protocol's list identity churns.
 */
function ChatSurface(props: ChatSurfaceProps) {
  const { isActive = true, messages, ...rest } = props;
  const frozenMessagesRef = useRef<ChatMessage[]>(messages);
  if (isActive) {
    frozenMessagesRef.current = messages;
  }
  const stableMessages = isActive ? messages : frozenMessagesRef.current;
  return <ChatPanel {...rest} isActive={isActive} messages={stableMessages} />;
}

export default memo(ChatSurface);
