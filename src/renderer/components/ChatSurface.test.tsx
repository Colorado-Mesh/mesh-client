import { render, screen } from '@testing-library/react';
import { type ComponentProps } from 'react';
import { describe, expect, it, vi } from 'vitest';

import type { ChatMessage } from '../lib/types';
import type ChatPanel from './ChatPanel';
import ChatSurface from './ChatSurface';

vi.mock('./ChatPanel', () => ({
  default: function MockChatPanel(props: { messages: ChatMessage[]; isActive?: boolean }) {
    return (
      <div
        data-testid="chat-panel"
        data-active={props.isActive ? '1' : '0'}
        data-count={props.messages.length}
        data-first={props.messages[0]?.payload ?? ''}
      />
    );
  },
}));

function msg(payload: string): ChatMessage {
  return {
    sender_id: 1,
    sender_name: 'n',
    payload,
    channel: 0,
    timestamp: 1,
  };
}

type ChatPanelProps = ComponentProps<typeof ChatPanel>;

const baseProps = {
  protocol: 'meshtastic' as const,
  identityId: 'id-1',
  nodes: new Map(),
  channels: [],
  connectionState: { status: 'configured' },
} as unknown as ChatPanelProps;

describe('ChatSurface parked message freeze', () => {
  it('passes live messages while active and freezes them when parked', () => {
    const first = [msg('a')];
    const { rerender } = render(<ChatSurface {...baseProps} messages={first} isActive />);
    expect(screen.getByTestId('chat-panel')).toHaveAttribute('data-first', 'a');

    const second = [msg('b'), msg('c')];
    rerender(<ChatSurface {...baseProps} messages={second} isActive={false} />);
    expect(screen.getByTestId('chat-panel')).toHaveAttribute('data-first', 'a');
    expect(screen.getByTestId('chat-panel')).toHaveAttribute('data-count', '1');
    expect(screen.getByTestId('chat-panel')).toHaveAttribute('data-active', '0');

    rerender(<ChatSurface {...baseProps} messages={second} isActive />);
    expect(screen.getByTestId('chat-panel')).toHaveAttribute('data-first', 'b');
    expect(screen.getByTestId('chat-panel')).toHaveAttribute('data-count', '2');
  });

  it('keeps parked sibling frozen when another active surface receives new messages', () => {
    const meshtasticLive = [msg('mt-live')];
    const meshcoreParked = [msg('mc-old')];
    const meshcoreInject = [msg('mc-new')];

    const { rerender } = render(
      <>
        <ChatSurface {...baseProps} protocol="meshtastic" messages={meshtasticLive} isActive />
        <ChatSurface
          {...baseProps}
          protocol="meshcore"
          identityId="mc-id"
          messages={meshcoreParked}
          isActive={false}
        />
      </>,
    );

    const panels = () => screen.getAllByTestId('chat-panel');
    expect(panels()[1]).toHaveAttribute('data-first', 'mc-old');

    rerender(
      <>
        <ChatSurface {...baseProps} protocol="meshtastic" messages={[msg('mt-next')]} isActive />
        <ChatSurface
          {...baseProps}
          protocol="meshcore"
          identityId="mc-id"
          messages={meshcoreInject}
          isActive={false}
        />
      </>,
    );

    expect(panels()[0]).toHaveAttribute('data-first', 'mt-next');
    expect(panels()[1]).toHaveAttribute('data-first', 'mc-old');
    expect(panels()[1]).toHaveAttribute('data-count', '1');
  });
});
