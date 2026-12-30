import { act, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useRemapPersistedReticulumDmMutes } from '../hooks/useRemapPersistedReticulumDmMutes';
import { loadMutedViews } from '../lib/chatPanelProtocolStorage';
import { saveConversationMutes } from '../lib/conversationMuteStorage';
import {
  clearReticulumHashRegistry,
  registerReticulumDestinationHash,
  reticulumHashToNodeId,
} from '../lib/reticulum/destHash';
import { LXMF_DELIVERY_ASPECT } from '../lib/reticulum/resolveReticulumChatLxmfDest';
import { LXST_TELEPHONY_ASPECT } from '../lib/reticulumVoiceCapability';
import type { ChatMessage, MeshNode, MeshProtocol } from '../lib/types';
import { REGISTERED_MESH_PROTOCOLS } from '../lib/types';
import { useReticulumIdentityActivityStore } from '../stores/reticulumIdentityActivityStore';
import { useReticulumIdentityStore } from '../stores/reticulumIdentityStore';
import { useReticulumPeerStore } from '../stores/reticulumPeerStore';
import ChatPanel, { type ChatPanelProps } from './ChatPanel';
import { ToastProvider } from './Toast';

let virtualizerCalls = 0;

vi.mock('../lib/chatNotifications', () => ({
  playMessageNotification: vi.fn(),
  playMecpSiren: vi.fn(),
  playMecpEasAttention: vi.fn(),
}));

vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: (opts: { count: number }) => {
    virtualizerCalls += 1;
    return {
      getVirtualItems: () =>
        Array.from({ length: opts.count }, (_, index) => ({
          index,
          key: index,
          start: index * 96,
        })),
      getTotalSize: () => opts.count * 96,
      measureElement: () => {},
      resizeItem: () => {},
      containerRef: { current: null },
      isAtEnd: () => true,
      scrollToEnd: vi.fn(),
      scrollToIndex: vi.fn(),
      scrollDirection: 'forward',
      shouldAdjustScrollPositionOnItemSizeChange: undefined,
    };
  },
}));

function props(protocol: MeshProtocol, extra: Partial<ChatPanelProps> = {}): ChatPanelProps {
  return {
    protocol,
    messages: [] as ChatMessage[],
    channels: [{ index: 0, name: 'General' }],
    myNodeNum: 1,
    onSend: vi.fn().mockResolvedValue(undefined),
    onReact: vi.fn().mockResolvedValue(undefined),
    onResend: vi.fn(),
    onNodeClick: vi.fn(),
    isConnected: true,
    nodes: new Map<number, MeshNode>(),
    isActive: true,
    dmOnlyChat: protocol === 'reticulum',
    ...extra,
  };
}

function bumpReticulumAnnounceStores(): void {
  act(() => {
    useReticulumPeerStore.setState((state) => ({ peersRevision: state.peersRevision + 1 }));
    useReticulumIdentityActivityStore.setState({
      byDestination: new Map(useReticulumIdentityActivityStore.getState().byDestination),
    });
    useReticulumPeerStore.setState((state) => ({
      peerAppearanceByHash: new Map(state.peerAppearanceByHash),
    }));
  });
}

beforeEach(() => {
  virtualizerCalls = 0;
  localStorage.clear();
  clearReticulumHashRegistry();
  useReticulumIdentityActivityStore.setState({ byDestination: new Map() });
  useReticulumIdentityStore.getState().setIdentity(null);
  useReticulumPeerStore.setState({
    peers: new Map(),
    contacts: new Map(),
    history: new Map(),
    peerAppearanceByHash: new Map(),
    peersRevision: 0,
  });
});

describe('ChatPanel Reticulum store gate', () => {
  it.each([...REGISTERED_MESH_PROTOCOLS].filter((protocol) => protocol !== 'reticulum'))(
    'does not re-render %s Chat when Reticulum announce stores churn',
    async (protocol) => {
      render(
        <ToastProvider>
          <ChatPanel {...props(protocol)} />
        </ToastProvider>,
      );
      await screen.findByRole('region', { name: 'Channels' });
      const afterMount = virtualizerCalls;
      bumpReticulumAnnounceStores();
      expect(virtualizerCalls).toBe(afterMount);
    },
  );

  it('does not remap parked Reticulum Chat on announce churn, then remaps when active', async () => {
    const telephony = 'ab'.repeat(16);
    const lxmf = 'cd'.repeat(16);
    const identity = 'ef'.repeat(16);
    const telephonyId = reticulumHashToNodeId(telephony);
    const lxmfId = reticulumHashToNodeId(lxmf);
    registerReticulumDestinationHash(telephonyId, telephony);
    registerReticulumDestinationHash(lxmfId, lxmf);
    localStorage.setItem(
      'mesh-client:dismissedDmTabs:reticulum',
      JSON.stringify({ [telephonyId]: 1 }),
    );

    const activity = new Map([
      [
        telephony,
        [
          {
            destination_hash: telephony,
            aspect: LXST_TELEPHONY_ASPECT,
            identity_hash: identity,
            last_seen: 1,
          },
        ],
      ],
      [
        lxmf,
        [
          {
            destination_hash: lxmf,
            aspect: LXMF_DELIVERY_ASPECT,
            identity_hash: identity,
            last_seen: 2,
          },
        ],
      ],
    ]);

    const view = render(
      <ToastProvider>
        <ChatPanel {...props('reticulum', { isActive: false })} />
      </ToastProvider>,
    );
    await screen.findByRole('textbox', { name: 'Destination address' });
    const parkedCalls = virtualizerCalls;

    act(() => {
      useReticulumIdentityActivityStore.setState({ byDestination: activity });
      useReticulumPeerStore.setState((state) => ({ peersRevision: state.peersRevision + 1 }));
    });
    expect(virtualizerCalls).toBe(parkedCalls);
    expect(localStorage.getItem('mesh-client:dismissedDmTabs:reticulum')).toBe(
      JSON.stringify({ [telephonyId]: 1 }),
    );

    view.rerender(
      <ToastProvider>
        <ChatPanel {...props('reticulum', { isActive: true })} />
      </ToastProvider>,
    );
    await waitFor(() => {
      expect(localStorage.getItem('mesh-client:dismissedDmTabs:reticulum')).toBe(
        JSON.stringify({ [lxmfId]: 1 }),
      );
    });
  });

  it('migrates a parked telephony mute onto the LXMF key without remapping dismissed tabs', async () => {
    const telephony = 'ab'.repeat(16);
    const lxmf = 'cd'.repeat(16);
    const identity = 'ef'.repeat(16);
    const telephonyId = reticulumHashToNodeId(telephony);
    const lxmfId = reticulumHashToNodeId(lxmf);
    registerReticulumDestinationHash(telephonyId, telephony);
    registerReticulumDestinationHash(lxmfId, lxmf);
    useReticulumIdentityStore.getState().setIdentity({
      configured: true,
      identity_hash: '1'.repeat(32),
      lxmf_hash: '2'.repeat(32),
    });
    expect(saveConversationMutes('reticulum', new Set(), new Set([`dm:${telephonyId}`]))).toBe(
      true,
    );
    localStorage.setItem(
      'mesh-client:dismissedDmTabs:reticulum',
      JSON.stringify({ [telephonyId]: 1 }),
    );

    function ParkedChatWithMuteRemap() {
      useRemapPersistedReticulumDmMutes();
      return <ChatPanel {...props('reticulum', { isActive: false })} />;
    }

    render(
      <ToastProvider>
        <ParkedChatWithMuteRemap />
      </ToastProvider>,
    );
    await screen.findByRole('textbox', { name: 'Destination address' });
    const parkedCalls = virtualizerCalls;

    act(() => {
      useReticulumIdentityActivityStore.setState({
        byDestination: new Map([
          [
            telephony,
            [
              {
                destination_hash: telephony,
                aspect: LXST_TELEPHONY_ASPECT,
                identity_hash: identity,
                last_seen: 1,
              },
            ],
          ],
          [
            lxmf,
            [
              {
                destination_hash: lxmf,
                aspect: LXMF_DELIVERY_ASPECT,
                identity_hash: identity,
                last_seen: 2,
              },
            ],
          ],
        ]),
      });
      useReticulumPeerStore.setState((state) => ({ peersRevision: state.peersRevision + 1 }));
    });
    expect(virtualizerCalls).toBe(parkedCalls);
    expect(loadMutedViews('reticulum')).toEqual(new Set([`dm:${lxmfId}`]));
    expect(localStorage.getItem('mesh-client:dismissedDmTabs:reticulum')).toBe(
      JSON.stringify({ [telephonyId]: 1 }),
    );
  });

  it('still remaps active Reticulum Chat when peersRevision bumps', async () => {
    const telephony = 'ab'.repeat(16);
    const lxmf = 'cd'.repeat(16);
    const identity = 'ef'.repeat(16);
    const telephonyId = reticulumHashToNodeId(telephony);
    const lxmfId = reticulumHashToNodeId(lxmf);
    localStorage.setItem(
      'mesh-client:dismissedDmTabs:reticulum',
      JSON.stringify({ [telephonyId]: 1 }),
    );
    useReticulumIdentityActivityStore.setState({
      byDestination: new Map([
        [
          telephony,
          [
            {
              destination_hash: telephony,
              aspect: LXST_TELEPHONY_ASPECT,
              identity_hash: identity,
              last_seen: 1,
            },
          ],
        ],
        [
          lxmf,
          [
            {
              destination_hash: lxmf,
              aspect: LXMF_DELIVERY_ASPECT,
              identity_hash: identity,
              last_seen: 2,
            },
          ],
        ],
      ]),
    });

    render(
      <ToastProvider>
        <ChatPanel {...props('reticulum')} />
      </ToastProvider>,
    );
    await screen.findByRole('textbox', { name: 'Destination address' });
    act(() => {
      registerReticulumDestinationHash(telephonyId, telephony);
      registerReticulumDestinationHash(lxmfId, lxmf);
    });
    expect(localStorage.getItem('mesh-client:dismissedDmTabs:reticulum')).toBe(
      JSON.stringify({ [telephonyId]: 1 }),
    );
    act(() => {
      useReticulumPeerStore.setState((state) => ({ peersRevision: state.peersRevision + 1 }));
    });
    await waitFor(() => {
      expect(localStorage.getItem('mesh-client:dismissedDmTabs:reticulum')).toBe(
        JSON.stringify({ [lxmfId]: 1 }),
      );
    });
  });
});
