import { render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { buildChatSnapshot } from '@/renderer/lib/satellite/satelliteSnapshots';

import { SatelliteChatHost } from './SatelliteChatHost';

const chatProbe = vi.hoisted(() => ({
  composerDisabled: undefined as boolean | undefined,
  channelSendBlockedUntilDump: undefined as boolean | undefined,
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('@/renderer/components/ChatPanel', () => ({
  default: function ChatPanelProbe(props: {
    composerDisabled?: boolean;
    channelSendBlockedUntilDump?: boolean;
  }) {
    chatProbe.composerDisabled = props.composerDisabled;
    chatProbe.channelSendBlockedUntilDump = props.channelSendBlockedUntilDump;
    return <div>chat-probe</div>;
  },
}));

function renderHost(isConnected: boolean, channelSendBlockedUntilDump = false) {
  const snapshot = buildChatSnapshot({
    protocol: 'meshcore',
    identityId: 'mc-1',
    myNodeNum: 1,
    messages: [],
    channels: [{ index: 0, name: 'Primary' }],
    nodes: new Map(),
    isConnected,
    channelSendBlockedUntilDump,
  });
  return render(
    <SatelliteChatHost
      snapshot={snapshot}
      command={() => {}}
      commandWithAck={() => Promise.resolve({ ok: true })}
      windowActions={null}
    />,
  );
}

describe('SatelliteChatHost composer state', () => {
  it('disables the pop-out composer only while the radio is disconnected', () => {
    renderHost(false);
    expect(chatProbe.composerDisabled).toBe(true);
    renderHost(true);
    expect(chatProbe.composerDisabled).toBe(false);
  });

  it('keeps channel send blocked in the pop-out until the live dump arrives', () => {
    renderHost(true, true);
    expect(chatProbe.channelSendBlockedUntilDump).toBe(true);
    renderHost(true, false);
    expect(chatProbe.channelSendBlockedUntilDump).toBe(false);
  });
});
