import { render, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ChatMessage, MeshProtocol } from '@/renderer/lib/types';

const addToast = vi.hoisted(() => vi.fn());
const playMessageNotification = vi.hoisted(() => vi.fn());
const notifyInactiveChat = vi.hoisted(() => vi.fn());
const isAppWindowInactive = vi.hoisted(() => vi.fn(() => false));
const matchChatKeywordAlertRules = vi.hoisted(() =>
  vi.fn<(text: string, protocol: string) => unknown[]>(() => []),
);
const getChatKeywordAlertRules = vi.hoisted(() => vi.fn<() => unknown[]>(() => []));
const fireNotification = vi.hoisted(() =>
  vi.fn<(title: string, body: string, opts?: { silent?: boolean }) => void>(),
);

vi.mock('./Toast', () => ({
  useToast: () => ({ addToast }),
}));

vi.mock('../lib/chatNotifications', () => ({
  playMessageNotification: (...args: unknown[]) => playMessageNotification(...args),
}));

vi.mock('../lib/chatDesktopNotifications', () => ({
  notifyInactiveChat: (...args: unknown[]) => notifyInactiveChat(...args),
}));

vi.mock('../lib/appWindowActivity', () => ({
  isAppWindowInactive: () => isAppWindowInactive(),
}));

vi.mock('../lib/chatKeywordAlerts', () => ({
  CHAT_KEYWORD_ALERT_COOLDOWN_MS: 30_000,
  getChatKeywordAlertRules: () => getChatKeywordAlertRules(),
  matchChatKeywordAlertRules: (text: string, protocol: string) =>
    matchChatKeywordAlertRules(text, protocol),
}));

vi.mock('../lib/desktopNotification', () => ({
  fireNotification: (title: string, body: string, opts?: { silent?: boolean }) => {
    fireNotification(title, body, opts);
  },
}));

import { resetActiveChatPanelProtocolsForTests } from '../lib/chatInactiveNotifications';
import { useMeshBeaconStore } from '../stores/meshBeaconStore';
import { InactiveProtocolNotifier } from './InactiveProtocolNotifier';

function msg(id: number): ChatMessage {
  return {
    sender_id: id,
    sender_name: `n${id}`,
    payload: 'hi',
    channel: 0,
    timestamp: id,
  };
}

function byProtocol(meshcoreCount: number): Record<MeshProtocol, ChatMessage[]> {
  return {
    meshtastic: [],
    meshcore: Array.from({ length: meshcoreCount }, (_, i) => msg(i + 1)),
    reticulum: [],
    meshcom: [],
  };
}

describe('InactiveProtocolNotifier', () => {
  beforeEach(() => {
    addToast.mockReset();
    playMessageNotification.mockReset();
    notifyInactiveChat.mockReset();
    isAppWindowInactive.mockReturnValue(false);
    matchChatKeywordAlertRules.mockReset();
    matchChatKeywordAlertRules.mockReturnValue([]);
    getChatKeywordAlertRules.mockReset();
    getChatKeywordAlertRules.mockReturnValue([]);
    fireNotification.mockReset();
    resetActiveChatPanelProtocolsForTests();
    localStorage.clear();
  });

  it('fires keyword alerts independently of the conversation mute bell', async () => {
    localStorage.setItem('mesh-client:mutedViews:meshcore', '["ch:0"]');
    const rule = {
      id: 'rule-1',
      pattern: 'mayday',
      regex: false,
      caseSensitive: false,
      scope: 'all',
    };
    matchChatKeywordAlertRules.mockReturnValue([rule]);
    getChatKeywordAlertRules.mockReturnValue([rule]);
    const { rerender } = render(
      <InactiveProtocolNotifier activeProtocol="meshtastic" messagesByProtocol={byProtocol(1)} />,
    );
    const next = byProtocol(1);
    next.meshcore.push({ ...msg(2), payload: 'MAYDAY relay' });
    rerender(<InactiveProtocolNotifier activeProtocol="meshtastic" messagesByProtocol={next} />);
    await waitFor(() => {
      expect(fireNotification).toHaveBeenCalledWith(
        expect.stringContaining('mayday'),
        expect.stringContaining('MAYDAY relay'),
        { silent: false },
      );
    });
    expect(playMessageNotification).toHaveBeenCalledWith('dm');
  });

  it('does not deliver a queued keyword alert after the protocol is disabled', async () => {
    const rule = {
      id: 'rule-1',
      pattern: 'mayday',
      regex: true,
      caseSensitive: false,
      scope: 'all',
    };
    let resolveMatch: ((value: unknown[]) => void) | undefined;
    matchChatKeywordAlertRules.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveMatch = resolve;
        }) as unknown as unknown[],
    );
    getChatKeywordAlertRules.mockReturnValue([rule]);
    const enabled: MeshProtocol[] = ['meshtastic', 'meshcore'];
    const { rerender } = render(
      <InactiveProtocolNotifier
        activeProtocol="meshtastic"
        messagesByProtocol={byProtocol(1)}
        enabledProtocols={enabled}
      />,
    );
    const next = byProtocol(1);
    next.meshcore.push({ ...msg(2), payload: 'MAYDAY relay' });
    rerender(
      <InactiveProtocolNotifier
        activeProtocol="meshtastic"
        messagesByProtocol={next}
        enabledProtocols={enabled}
      />,
    );
    rerender(
      <InactiveProtocolNotifier
        activeProtocol="meshtastic"
        messagesByProtocol={next}
        enabledProtocols={['meshtastic']}
      />,
    );
    resolveMatch?.([rule]);
    await Promise.resolve();
    expect(fireNotification).not.toHaveBeenCalled();
  });

  it('toasts new messages on an enabled inactive protocol', () => {
    const { rerender } = render(
      <InactiveProtocolNotifier activeProtocol="meshtastic" messagesByProtocol={byProtocol(1)} />,
    );
    rerender(
      <InactiveProtocolNotifier activeProtocol="meshtastic" messagesByProtocol={byProtocol(2)} />,
    );
    expect(addToast).toHaveBeenCalledTimes(1);
  });

  it.each(['global', 'conversation', 'mentions'])(
    'honors %s filtering without replaying earlier messages',
    (mode) => {
      const { rerender } = render(
        <InactiveProtocolNotifier activeProtocol="meshtastic" messagesByProtocol={byProtocol(1)} />,
      );
      if (mode === 'global') localStorage.setItem('mesh-client:notifMuted', '1');
      if (mode === 'conversation')
        localStorage.setItem('mesh-client:mutedViews:meshcore', '["ch:0"]');
      if (mode === 'mentions') localStorage.setItem('mesh-client:chatNotificationMode', 'mentions');
      rerender(
        <InactiveProtocolNotifier activeProtocol="meshtastic" messagesByProtocol={byProtocol(2)} />,
      );
      expect(addToast).not.toHaveBeenCalled();
      localStorage.clear();
      rerender(
        <InactiveProtocolNotifier activeProtocol="meshtastic" messagesByProtocol={byProtocol(2)} />,
      );
      expect(addToast).not.toHaveBeenCalled();
      rerender(
        <InactiveProtocolNotifier activeProtocol="meshtastic" messagesByProtocol={byProtocol(3)} />,
      );
      expect(addToast).toHaveBeenCalledTimes(1);
    },
  );

  it('never toasts for a protocol disabled in App → Protocols', () => {
    const enabled: MeshProtocol[] = ['meshtastic', 'reticulum'];
    const { rerender } = render(
      <InactiveProtocolNotifier
        activeProtocol="meshtastic"
        messagesByProtocol={byProtocol(1)}
        enabledProtocols={enabled}
      />,
    );
    rerender(
      <InactiveProtocolNotifier
        activeProtocol="meshtastic"
        messagesByProtocol={byProtocol(3)}
        enabledProtocols={enabled}
      />,
    );
    expect(addToast).not.toHaveBeenCalled();
  });

  it('preserves the existing passive MECP toast independently of chat filtering', () => {
    localStorage.setItem('mesh-client:chatNotificationMode', 'mentions');
    localStorage.setItem('mesh-client:notifMuted', '1');
    const { rerender } = render(
      <InactiveProtocolNotifier activeProtocol="meshtastic" messagesByProtocol={byProtocol(1)} />,
    );
    rerender(
      <InactiveProtocolNotifier
        activeProtocol="meshtastic"
        messagesByProtocol={{
          ...byProtocol(1),
          meshcore: [msg(1), { ...msg(2), payload: 'MECP/0/M01' }],
        }}
      />,
    );
    expect(addToast).toHaveBeenCalledTimes(1);
  });

  it('does not play ordinary sound or OS notifications for hidden-channel Mesh Beacons', () => {
    isAppWindowInactive.mockReturnValue(true);
    useMeshBeaconStore.getState().setChannelHidden('meshtastic:ch:0', true);
    try {
      const { rerender } = render(
        <InactiveProtocolNotifier activeProtocol="meshcore" messagesByProtocol={byProtocol(0)} />,
      );
      rerender(
        <InactiveProtocolNotifier
          activeProtocol="meshcore"
          messagesByProtocol={{
            ...byProtocol(0),
            meshtastic: [
              {
                storeId: 'beacon-1',
                sender_id: 42,
                sender_name: 'BEACON',
                payload: 'beacon text',
                channel: 0,
                timestamp: 1000,
                meshBeacon: { source: 'port37' },
              },
            ],
          }}
        />,
      );
      expect(playMessageNotification).not.toHaveBeenCalled();
      expect(notifyInactiveChat).not.toHaveBeenCalled();
      expect(addToast).not.toHaveBeenCalled();
    } finally {
      useMeshBeaconStore.getState().setChannelHidden('meshtastic:ch:0', false);
    }
  });

  it('plays sound and raises OS desktop notifications for MeshCom while inactive or backgrounded', () => {
    isAppWindowInactive.mockReturnValue(true);
    const { rerender } = render(
      <InactiveProtocolNotifier activeProtocol="meshtastic" messagesByProtocol={byProtocol(0)} />,
    );
    rerender(
      <InactiveProtocolNotifier
        activeProtocol="meshtastic"
        messagesByProtocol={{
          ...byProtocol(0),
          meshcom: [
            {
              storeId: 'mc-1',
              sender_id: 42,
              sender_name: 'OE1ABC',
              payload: 'CQ MeshCom',
              channel: 0,
              timestamp: 1000,
            },
          ],
        }}
      />,
    );
    expect(addToast).toHaveBeenCalledTimes(1);
    expect(playMessageNotification).toHaveBeenCalledWith('channel');
    expect(notifyInactiveChat).toHaveBeenCalledWith(
      expect.objectContaining({ protocol: 'meshcom' }),
    );
  });

  it.each(['meshtastic', 'meshcore', 'reticulum', 'meshcom'] as const)(
    'continues notifying %s when list stays at in-memory cap (500 → 500 eviction)',
    (proto) => {
      const activeProto: MeshProtocol = proto === 'meshtastic' ? 'meshcore' : 'meshtastic';
      const initial = Array.from({ length: 500 }, (_, i) => ({
        storeId: `${proto}-${i}`,
        sender_id: 10 + (i % 5),
        sender_name: `Node${i}`,
        payload: `msg ${i}`,
        channel: proto === 'reticulum' ? -1 : 0,
        to: proto === 'reticulum' ? 1 : undefined,
        timestamp: 1000 + i,
      }));
      const rotated = [
        ...initial.slice(1),
        {
          storeId: `${proto}-500`,
          sender_id: 99,
          sender_name: 'FreshPeer',
          payload: 'new at cap',
          channel: proto === 'reticulum' ? -1 : 0,
          to: proto === 'reticulum' ? 1 : undefined,
          timestamp: 2000,
        },
      ];
      expect(initial).toHaveLength(500);
      expect(rotated).toHaveLength(500);
      const own = { [proto]: new Set([1]) };
      const { rerender } = render(
        <InactiveProtocolNotifier
          activeProtocol={activeProto}
          ownNodeIdsByProtocol={own}
          messagesByProtocol={{ ...byProtocol(0), [proto]: initial }}
        />,
      );
      rerender(
        <InactiveProtocolNotifier
          activeProtocol={activeProto}
          ownNodeIdsByProtocol={own}
          messagesByProtocol={{ ...byProtocol(0), [proto]: rotated }}
        />,
      );
      expect(addToast).toHaveBeenCalledTimes(1);
      expect(playMessageNotification).toHaveBeenCalledTimes(1);
    },
  );

  it('treats initial async DB hydration after empty mount as baseline without notifying', () => {
    isAppWindowInactive.mockReturnValue(true);
    const { rerender } = render(
      <InactiveProtocolNotifier activeProtocol="meshcore" messagesByProtocol={byProtocol(0)} />,
    );
    // Async SQLite hydration lands 3 restored rows on Meshtastic.
    rerender(
      <InactiveProtocolNotifier
        activeProtocol="meshcore"
        messagesByProtocol={{
          ...byProtocol(0),
          meshtastic: [msg(1), msg(2), msg(3)],
        }}
      />,
    );
    expect(addToast).not.toHaveBeenCalled();
    expect(playMessageNotification).not.toHaveBeenCalled();
    expect(notifyInactiveChat).not.toHaveBeenCalled();
  });

  it('defers 0 → 1 sound/OS notification to App after a cleared non-empty Meshtastic list', () => {
    isAppWindowInactive.mockReturnValue(true);
    const { rerender } = render(
      <InactiveProtocolNotifier
        activeProtocol="meshcore"
        messagesByProtocol={{ ...byProtocol(0), meshtastic: [msg(1)] }}
      />,
    );
    // User clears messages (1 → 0); App retains isInitialRef=false.
    rerender(
      <InactiveProtocolNotifier activeProtocol="meshcore" messagesByProtocol={byProtocol(0)} />,
    );
    // Next 0 → 1 live message is owned by App's length effect (no duplicate beep/desktop alert).
    rerender(
      <InactiveProtocolNotifier
        activeProtocol="meshcore"
        messagesByProtocol={{ ...byProtocol(0), meshtastic: [msg(2)] }}
      />,
    );
    expect(playMessageNotification).not.toHaveBeenCalled();
    expect(notifyInactiveChat).not.toHaveBeenCalled();
  });
});
