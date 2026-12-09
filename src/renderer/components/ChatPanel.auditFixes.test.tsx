import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { LORA_BLOCKLIST_SCOPE_ID } from '@/renderer/lib/loraBlocklist';
import { resetMecpAlertDedupeForTests } from '@/renderer/lib/mecp/mecpAlert';
import type { ChatMessage, MeshNode, MeshProtocol } from '@/renderer/lib/types';
import { REGISTERED_MESH_PROTOCOLS } from '@/renderer/lib/types';
import { useAiSummaryStore } from '@/renderer/stores/aiSummaryStore';
import { useBlockStore } from '@/renderer/stores/blockStore';
import { useMecpBlockStore } from '@/renderer/stores/mecpBlockStore';
import { useWordFilterStore } from '@/renderer/stores/wordFilterStore';

import { resetActiveChatPanelProtocolsForTests } from '../lib/chatInactiveNotifications';
import * as chatNotifications from '../lib/chatNotifications';
import * as mecpAlert from '../lib/mecp/mecpAlert';
import ChatPanel, { type ChatPanelProps } from './ChatPanel';
import { ToastProvider } from './Toast';

vi.mock('../lib/chatNotifications', () => ({
  playMessageNotification: vi.fn(),
  playMecpSiren: vi.fn(),
  playMecpEasAttention: vi.fn(),
}));

vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: (opts: { count: number }) => ({
    getVirtualItems: () =>
      Array.from({ length: opts.count }, (_, index) => ({
        index,
        key: index,
        start: index * 80,
      })),
    getTotalSize: () => opts.count * 80,
    measureElement: () => {},
    resizeItem: () => {},
    containerRef: { current: null },
    isAtEnd: () => true,
    scrollToEnd: () => {},
    scrollToIndex: () => {},
    scrollDirection: null,
  }),
}));

const summarizeMock = vi.fn();
const getHistoryMock = vi.fn();

function makeNodes(ids: number[]): Map<number, MeshNode> {
  const m = new Map<number, MeshNode>();
  for (const id of ids) {
    m.set(id, {
      node_id: id,
      long_name: `Node ${id}`,
      short_name: `N${id}`,
      last_heard: Math.floor(Date.now() / 1000),
      snr: 10,
      hops_away: 0,
      role: 0,
    } as MeshNode);
  }
  return m;
}

function makeProps(overrides: Partial<ChatPanelProps> = {}): ChatPanelProps {
  return {
    messages: [],
    channels: [
      { index: 0, name: 'Primary' },
      { index: 1, name: 'Ops' },
    ],
    myNodeNum: 1,
    ownNodeIds: [1],
    onSend: vi.fn(),
    onReact: vi.fn().mockResolvedValue(undefined),
    onResend: vi.fn(),
    onNodeClick: vi.fn(),
    isConnected: true,
    nodes: makeNodes([1, 2, 3, 4]),
    isActive: true,
    protocol: 'meshtastic',
    ...overrides,
  };
}

function renderChat(props: ChatPanelProps) {
  return render(
    <ToastProvider>
      <ChatPanel {...props} />
    </ToastProvider>,
  );
}

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  resetMecpAlertDedupeForTests();
  resetActiveChatPanelProtocolsForTests();
  useBlockStore.setState({ byProtocol: {} });
  useMecpBlockStore.setState({ blocked: {} });
  useWordFilterStore.setState({
    enabled: false,
    words: [],
    disabledConversations: new Set(),
  });
  useAiSummaryStore.setState({ status: null, summaries: {} });
  summarizeMock.mockReset().mockResolvedValue({ ok: true, requestId: 'req-1' });
  getHistoryMock.mockReset().mockResolvedValue([]);
  Object.defineProperty(window, 'electronAPI', {
    value: {
      ...(window.electronAPI ?? {}),
      getPlatform: () => 'darwin',
      chat: {
        ...(window.electronAPI?.chat ?? {}),
        linkPreview: { fetch: vi.fn().mockResolvedValue(null) },
        outbox: {
          list: vi.fn().mockResolvedValue([]),
          add: vi.fn(),
          updateStatus: vi.fn().mockResolvedValue(undefined),
          remove: vi.fn().mockResolvedValue(undefined),
          clear: vi.fn().mockResolvedValue(undefined),
        },
      },
      ai: {
        getStatus: vi.fn().mockResolvedValue({
          enabled: true,
          engine: 'remote',
          configured: true,
          remoteAllowed: true,
          provider: 'openai',
          model: 'test-model',
          baseUrl: 'https://api.example.com',
        }),
        summarize: summarizeMock,
        getHistory: getHistoryMock,
        cancel: vi.fn().mockResolvedValue(undefined),
        onSummaryChunk: vi.fn(() => () => {}),
        onSummaryDone: vi.fn(() => () => {}),
        onSummaryError: vi.fn(() => () => {}),
        onStatusChanged: vi.fn(() => () => {}),
      },
    },
    writable: true,
    configurable: true,
  });
});

describe('ChatPanel audit fixes', () => {
  it('CHAT-02: mixed batch with MAYDAY + routine message on another channel does not call regular playMessageNotification', () => {
    const sirenSpy = vi.spyOn(mecpAlert, 'triggerMecpAlert');
    const baseProps = makeProps({ messages: [] });
    const { rerender } = renderChat(baseProps);

    rerender(
      <ToastProvider>
        <ChatPanel
          {...baseProps}
          messages={[
            {
              storeId: 'mayday-1',
              sender_id: 2,
              sender_name: 'Ada',
              payload: 'MECP/0/M01 injured',
              channel: 0,
              timestamp: Date.now(),
            },
            {
              storeId: 'routine-1',
              sender_id: 3,
              sender_name: 'Bob',
              payload: 'hello ops',
              channel: 1,
              timestamp: Date.now() + 1,
            },
          ]}
        />
      </ToastProvider>,
    );

    expect(sirenSpy).toHaveBeenCalledTimes(1);
    expect(chatNotifications.playMessageNotification).not.toHaveBeenCalled();
    sirenSpy.mockRestore();
  });

  it('CHAT-17: skips MAYDAY siren on S&F replays, tapbacks, sending/failed rows, and MeshCom own sender_id===0', () => {
    const sirenSpy = vi.spyOn(mecpAlert, 'triggerMecpAlert');
    const baseProps = makeProps({ protocol: 'meshcom', messages: [] });
    const { rerender } = renderChat(baseProps);

    rerender(
      <ToastProvider>
        <ChatPanel
          {...baseProps}
          messages={[
            {
              storeId: 'sf-1',
              sender_id: 2,
              sender_name: 'Ada',
              payload: 'MECP/0/M01 sf replay',
              channel: 0,
              timestamp: Date.now(),
              viaStoreForward: true,
            },
            {
              storeId: 'tap-1',
              sender_id: 2,
              sender_name: 'Ada',
              payload: 'MECP/0/M01',
              channel: 0,
              timestamp: Date.now(),
              emoji: 128077,
            },
            {
              storeId: 'send-1',
              sender_id: 2,
              sender_name: 'Ada',
              payload: 'MECP/0/M01 sending',
              channel: 0,
              timestamp: Date.now(),
              status: 'sending',
            },
            {
              storeId: 'mc0-1',
              sender_id: 0,
              sender_name: 'KD0TEST',
              payload: 'MECP/0/M01 own echo',
              channel: 0,
              timestamp: Date.now(),
            },
          ]}
        />
      </ToastProvider>,
    );

    expect(sirenSpy).not.toHaveBeenCalled();
    sirenSpy.mockRestore();
  });

  it('CHAT-05: notifies at in-memory cap (500 → 500) and does not double-beep when returning to Chat', () => {
    const initial: ChatMessage[] = Array.from({ length: 500 }, (_, i) => ({
      storeId: `m-${i}`,
      sender_id: 2,
      sender_name: 'Ada',
      payload: `old ${i}`,
      channel: 1,
      timestamp: 1000 + i,
    }));
    const baseProps = makeProps({ messages: initial, isActive: true });
    const { rerender } = renderChat(baseProps);
    expect(chatNotifications.playMessageNotification).not.toHaveBeenCalled();

    // Rotate at cap 500 → 500 with one new message on channel 1 while viewing channel 0.
    const atCap: ChatMessage[] = [
      ...initial.slice(1),
      {
        storeId: 'm-500',
        sender_id: 2,
        sender_name: 'Ada',
        payload: 'new at cap',
        channel: 1,
        timestamp: 2000,
      },
    ];
    rerender(
      <ToastProvider>
        <ChatPanel {...baseProps} messages={atCap} isActive />
      </ToastProvider>,
    );
    expect(chatNotifications.playMessageNotification).toHaveBeenCalledTimes(1);

    // Leave Chat (isActive=false), arrive another message while parked, then return (isActive=true).
    vi.mocked(chatNotifications.playMessageNotification).mockClear();
    rerender(
      <ToastProvider>
        <ChatPanel {...baseProps} messages={atCap} isActive={false} />
      </ToastProvider>,
    );
    const afterReturn: ChatMessage[] = [
      ...atCap,
      {
        storeId: 'm-501',
        sender_id: 2,
        sender_name: 'Ada',
        payload: 'arrived while parked',
        channel: 1,
        timestamp: 2001,
      },
    ];
    rerender(
      <ToastProvider>
        <ChatPanel {...baseProps} messages={afterReturn} isActive />
      </ToastProvider>,
    );
    expect(chatNotifications.playMessageNotification).not.toHaveBeenCalled();
  });

  it('CHAT-06: Escape does not leave DM when isActive=false or on Reticulum dmOnlyChat', () => {
    const rtProps = makeProps({
      protocol: 'reticulum',
      dmOnlyChat: true,
      initialDmTarget: 2,
      messages: [
        {
          storeId: 'rt-1',
          sender_id: 2,
          sender_name: 'Peer 2',
          to: 1,
          payload: 'hello reticulum',
          channel: -1,
          timestamp: Date.now(),
        },
      ],
    });
    renderChat(rtProps);
    expect(screen.getByText('hello reticulum')).toBeTruthy();

    fireEvent.keyDown(document, { key: 'Escape' });
    // Reticulum dmOnlyChat must remain in DM view with message visible.
    expect(screen.getByText('hello reticulum')).toBeTruthy();

    // Inactive ChatPanel must ignore Escape completely.
    const mtProps = makeProps({
      protocol: 'meshtastic',
      isActive: false,
      initialDmTarget: 2,
      messages: [
        {
          storeId: 'mt-dm-1',
          sender_id: 2,
          sender_name: 'Node 2',
          to: 1,
          payload: 'parked dm text',
          channel: 0,
          timestamp: Date.now(),
        },
      ],
    });
    const { rerender } = renderChat(mtProps);
    fireEvent.keyDown(document, { key: 'Escape' });
    rerender(
      <ToastProvider>
        <ChatPanel {...mtProps} isActive />
      </ToastProvider>,
    );
    expect(screen.getByText('parked dm text')).toBeTruthy();
  });

  it.each([...REGISTERED_MESH_PROTOCOLS])(
    'CHAT-10: clicking close on an unread DM tab closes it on %s',
    async (protocol: MeshProtocol) => {
      const dmMsg: ChatMessage = {
        storeId: `${protocol}-dm-1`,
        sender_id: 2,
        sender_name: 'Peer 2',
        to: protocol === 'meshcore' ? undefined : 1,
        payload: `unread dm on ${protocol}`,
        channel: protocol === 'meshtastic' ? 0 : -1,
        timestamp: Date.now(),
      };
      renderChat(
        makeProps({
          protocol,
          dmOnlyChat: protocol === 'reticulum',
          messages: [dmMsg],
        }),
      );

      const closeBtn = screen.getByRole('button', { name: /close dm/i });
      fireEvent.click(closeBtn);

      await waitFor(() => {
        expect(screen.queryByRole('button', { name: /close dm/i })).toBeNull();
      });
    },
  );

  it.each([...REGISTERED_MESH_PROTOCOLS])(
    'CHAT-30: AI Catch-up excludes word-filtered messages and blocked senders on %s',
    async (protocol: MeshProtocol) => {
      useWordFilterStore.setState({
        enabled: true,
        words: ['secretword'],
        disabledConversations: new Set(),
      });
      const blockedSenderHash = 'aabbccddeeff00112233445566778899';
      useBlockStore.setState({
        byProtocol: {
          [protocol]: {
            identityId: protocol === 'reticulum' ? 'rt-id' : LORA_BLOCKLIST_SCOPE_ID,
            hashes: new Set([protocol === 'reticulum' ? blockedSenderHash : '3']),
            entries: [{ hash: protocol === 'reticulum' ? blockedSenderHash : '3', createdAt: 1 }],
            loaded: true,
          },
        },
      });
      useAiSummaryStore.setState({
        status: {
          enabled: true,
          engine: 'remote',
          configured: true,
          remoteAllowed: true,
          provider: 'openai',
          model: 'test-model',
          baseUrl: 'https://api.example.com',
          supportsFollowUp: true,
          availableEngines: ['remote'],
        } as unknown as ReturnType<typeof useAiSummaryStore.getState>['status'],
        summaries: {},
      });

      const now = Date.now();
      const isDm = protocol === 'reticulum';
      getHistoryMock.mockResolvedValue([
        {
          id: 1,
          at: now - 30_000,
          order: now - 30_000,
          senderId: 2,
          sender: 'Node 2',
          body: 'history visible update',
        },
        {
          id: 2,
          at: now - 25_000,
          order: now - 25_000,
          senderId: 2,
          sender: 'Node 2',
          body: 'history secretword leak',
        },
        {
          id: 3,
          at: now - 20_000,
          order: now - 20_000,
          senderId: 3,
          sender: 'Node 3',
          body: 'history blocked spam',
        },
      ]);
      const messages: ChatMessage[] = [
        {
          storeId: `${protocol}-ok`,
          sender_id: 2,
          sender_name: 'Node 2',
          to: isDm ? 1 : undefined,
          payload: 'normal visible update',
          channel: isDm ? -1 : 0,
          timestamp: now - 10_000,
        },
        {
          storeId: `${protocol}-filtered`,
          sender_id: 2,
          sender_name: 'Node 2',
          to: isDm ? 1 : undefined,
          payload: 'contains secretword leak',
          channel: isDm ? -1 : 0,
          timestamp: now - 5_000,
        },
        {
          storeId: `${protocol}-blocked`,
          sender_id: 3,
          sender_name: 'Node 3',
          reticulum_sender_hash: isDm ? blockedSenderHash : undefined,
          to: isDm ? 1 : undefined,
          payload: 'blocked spam payload',
          channel: isDm ? -1 : 0,
          timestamp: now - 2_000,
        },
      ];

      renderChat(
        makeProps({
          protocol,
          dmOnlyChat: isDm,
          initialDmTarget: isDm ? 2 : null,
          messages,
        }),
      );

      const scopeSelect = screen.getByRole('combobox');
      fireEvent.change(scopeSelect, { target: { value: '24' } });
      const catchUpBtn = screen.getByRole('button', { name: /catch up/i });
      fireEvent.click(catchUpBtn);

      await waitFor(() => {
        expect(summarizeMock).toHaveBeenCalled();
      });
      const req = summarizeMock.mock.calls[0]?.[0] as { messages: { body: string }[] };
      const bodies = req.messages.map((m) => m.body);
      expect(bodies).toContain('normal visible update');
      expect(bodies).toContain('history visible update');
      expect(bodies).not.toContain('contains secretword leak');
      expect(bodies).not.toContain('history secretword leak');
      expect(bodies).not.toContain('blocked spam payload');
      if (!isDm) {
        expect(bodies).not.toContain('history blocked spam');
      }
    },
  );
});
