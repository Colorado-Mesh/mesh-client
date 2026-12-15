import { render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { buildChatSnapshot } from '@/renderer/lib/satellite/satelliteSnapshots';

import { SatelliteChatHost } from './SatelliteChatHost';

const chatProbe = vi.hoisted(() => ({ composerDisabled: undefined as boolean | undefined }));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('@/renderer/components/ChatPanel', () => ({
  default: function ChatPanelProbe(props: { composerDisabled?: boolean }) {
    chatProbe.composerDisabled = props.composerDisabled;
    return <div>chat-probe</div>;
  },
}));

function renderHost(isConnected: boolean) {
  const snapshot = buildChatSnapshot({
    protocol: 'meshcore',
    identityId: 'mc-1',
    myNodeNum: 1,
    messages: [],
    channels: [{ index: 0, name: 'Primary' }],
    nodes: new Map(),
    isConnected,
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
});
