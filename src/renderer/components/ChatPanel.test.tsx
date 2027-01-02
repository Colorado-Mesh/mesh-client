import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

import { resetTranslation } from '@/renderer/lib/translation/translationTestFixtures';
import { disposeAiSummaries, useAiSummaryStore } from '@/renderer/stores/aiSummaryStore';
import { formatIsoDate, formatIsoDateTime } from '@/shared/formatIsoDate';

import { hydrateAxeThemeColors } from '../lib/a11yTestHelpers';
import * as chatNotifications from '../lib/chatNotifications';
import {
  draftsStorageKey,
  lastReadStorageKey,
  loadActiveChannelInitial,
  loadMutedViews,
  saveActiveChannel,
  saveDraft,
  saveFloodScopeOverride,
} from '../lib/chatPanelProtocolStorage';
import { CHAT_SCROLL_END_THRESHOLD, getDistFromChatBottom } from '../lib/chatScrollUtils';
import { computeChannelUnreadCounts, totalUnreadCount } from '../lib/chatUnreadCounts';
import i18n from '../lib/i18n';
import { ensureLocaleLoaded } from '../lib/localeResources';
import {
  clearReticulumHashRegistry,
  registerReticulumDestinationHash,
  reticulumHashToNodeId,
} from '../lib/reticulum/destHash';
import { LXMF_DELIVERY_ASPECT } from '../lib/reticulum/resolveReticulumChatLxmfDest';
import { LXST_TELEPHONY_ASPECT } from '../lib/reticulumVoiceCapability';
import { messageRecordsToChatMessages } from '../lib/storeRecordAdapters';
import type { ChatMessage, MeshNode } from '../lib/types';
import {
  resetLiveChannelKeyStoreForTests,
  setLiveChannelKeys,
} from '../stores/liveChannelKeyStore';
import { useMeshBeaconStore } from '../stores/meshBeaconStore';
import type { MessageRecord } from '../stores/messageStore';
import { useReticulumIdentityActivityStore } from '../stores/reticulumIdentityActivityStore';
import { useReticulumIdentityStore } from '../stores/reticulumIdentityStore';
import { useReticulumPeerStore } from '../stores/reticulumPeerStore';
import { useWeatherFilterStore } from '../stores/weatherFilterStore';
import { channelButtonLabel } from './chat/ChatChannelSwitcher';
import ChatPanel, { type ChatPanelProps } from './ChatPanel';
import { ToastProvider } from './Toast';

const probeReticulumPeerMock = vi.hoisted(() => vi.fn());
const requestReticulumPeerPathMock = vi.hoisted(() => vi.fn());
const isReticulumSidecarRunningMock = vi.hoisted(() => vi.fn());
const refreshReticulumPeersFromSidecarMock = vi.hoisted(() => vi.fn());

vi.mock('@/renderer/lib/reticulum/reticulumSidecarReads', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    probeReticulumPeer: (...args: unknown[]) => probeReticulumPeerMock(...args),
    requestReticulumPeerPath: (...args: unknown[]) => requestReticulumPeerPathMock(...args),
    isReticulumSidecarRunning: (...args: unknown[]) => isReticulumSidecarRunningMock(...args),
  };
});

vi.mock('@/renderer/stores/reticulumPeerStore', async (importOriginal) => {
  // eslint-disable-next-line @typescript-eslint/consistent-type-imports -- vi.importOriginal needs typeof import()
  const actual = await importOriginal<typeof import('@/renderer/stores/reticulumPeerStore')>();
  return {
    ...actual,
    refreshReticulumPeersFromSidecar: (...args: unknown[]) =>
      refreshReticulumPeersFromSidecarMock(...args),
  };
});

function getComposer(): HTMLTextAreaElement {
  // Prefer the composer textarea; WordFilterSettings also exposes a textbox.
  const byLabel = screen.queryByRole('textbox', {
    name: /enter message|message here|write a message/i,
  });
  if (byLabel instanceof HTMLTextAreaElement) return byLabel;
  const boxes = screen.getAllByRole('textbox');
  const textarea = boxes.find((el): el is HTMLTextAreaElement => el.tagName === 'TEXTAREA');
  if (!textarea) throw new Error('Chat composer textarea not found');
  return textarea;
}

async function waitForComposer(): Promise<HTMLTextAreaElement> {
  await screen.findAllByRole('textbox');
  return getComposer();
}

vi.mock('../lib/chatNotifications', () => ({
  playMessageNotification: vi.fn(),
  playMecpSiren: vi.fn(),
  playMecpEasAttention: vi.fn(),
}));

let mockIsAtEnd = true;
let mockScrollDirection: 'forward' | 'backward' | null = 'forward';
const mockScrollToEnd = vi.fn();
const mockScrollToIndex = vi.fn();
let lastVirtualizerOptions: Record<string, unknown> | undefined;
let lastVirtualizerInstance: Record<string, unknown> | undefined;

vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: (opts: Record<string, unknown> & { count: number }) => {
    lastVirtualizerOptions = opts;
    const count = opts.count;
    const instance = {
      getVirtualItems: () =>
        Array.from({ length: count }, (_, index) => ({
          index,
          key: index,
          start: index * 96,
        })),
      getTotalSize: () => count * 96,
      measureElement: () => {},
      resizeItem: () => {},
      containerRef: { current: null },
      isAtEnd: () => mockIsAtEnd,
      scrollToEnd: mockScrollToEnd,
      scrollToIndex: mockScrollToIndex,
      get scrollDirection() {
        return mockScrollDirection;
      },
      shouldAdjustScrollPositionOnItemSizeChange: undefined as
        | ((
            item: { index: number },
            delta: number,
            inst: { scrollDirection: string | null },
          ) => boolean)
        | undefined,
    };
    lastVirtualizerInstance = instance;
    return instance;
  },
}));

beforeEach(() => {
  disposeAiSummaries();
  useAiSummaryStore.setState({ status: null });
  localStorage.clear();
  mockIsAtEnd = true;
  mockScrollDirection = 'forward';
  mockScrollToEnd.mockClear();
  mockScrollToIndex.mockClear();
  lastVirtualizerOptions = undefined;
  lastVirtualizerInstance = undefined;
  probeReticulumPeerMock.mockReset();
  probeReticulumPeerMock.mockResolvedValue({ ok: true, hops: 1 });
  requestReticulumPeerPathMock.mockReset();
  requestReticulumPeerPathMock.mockResolvedValue({ ok: true });
  isReticulumSidecarRunningMock.mockReset();
  isReticulumSidecarRunningMock.mockResolvedValue(true);
  refreshReticulumPeersFromSidecarMock.mockReset();
  refreshReticulumPeersFromSidecarMock.mockResolvedValue([]);
});

describe('ChatPanel accessibility', () => {
  const defaultProps = {
    messages: [],
    channels: [{ index: 0, name: 'General' }],
    myNodeNum: 0,
    onSend: vi.fn().mockResolvedValue(undefined),
    onReact: vi.fn().mockResolvedValue(undefined),
    onResend: vi.fn(),
    onNodeClick: vi.fn(),
    isConnected: false,
    nodes: new Map(),
    isActive: true,
  };

  it('has no axe violations with empty messages', async () => {
    const { container } = render(
      <ToastProvider>
        <ChatPanel {...defaultProps} />
      </ToastProvider>,
    );
    await screen.findByPlaceholderText('Connect to send messages');
    hydrateAxeThemeColors(container);
    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });

  it('does not render the top-right globe global-search button', () => {
    render(
      <ToastProvider>
        <ChatPanel {...defaultProps} />
      </ToastProvider>,
    );
    expect(screen.queryByLabelText('Search all channels')).not.toBeInTheDocument();
  });

  it('clears message filter when search is closed', async () => {
    const now = Date.now();
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <ChatPanel
          {...defaultProps}
          isConnected
          messages={[
            {
              sender_id: 1,
              sender_name: 'A',
              payload: 'alpha message',
              channel: 0,
              timestamp: now - 2000,
              status: 'acked',
            },
            {
              sender_id: 1,
              sender_name: 'A',
              payload: 'beta message',
              channel: 0,
              timestamp: now - 1000,
              status: 'acked',
            },
          ]}
        />
      </ToastProvider>,
    );
    await user.click(screen.getByLabelText('Search messages'));
    const searchInput = screen.getByLabelText('Search messages...');
    await user.type(searchInput, 'alpha');
    await waitFor(() => {
      expect(lastVirtualizerOptions?.count).toBe(1);
    });
    // Search highlight wraps matches in <mark>, so assert the highlighted token.
    expect(screen.getByText('alpha')).toBeInTheDocument();
    expect(screen.queryByText('beta message')).not.toBeInTheDocument();
    await user.click(screen.getByLabelText('Search messages'));
    expect(screen.queryByLabelText('Search messages...')).not.toBeInTheDocument();
    await waitFor(() => {
      expect(lastVirtualizerOptions?.count).toBe(2);
    });
    expect(screen.getByText('alpha message')).toBeInTheDocument();
    expect(screen.getByText('beta message')).toBeInTheDocument();
  });

  it('clears message filter via search clear button without closing search', async () => {
    const now = Date.now();
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <ChatPanel
          {...defaultProps}
          isConnected
          messages={[
            {
              sender_id: 1,
              sender_name: 'A',
              payload: 'alpha message',
              channel: 0,
              timestamp: now - 2000,
              status: 'acked',
            },
            {
              sender_id: 1,
              sender_name: 'A',
              payload: 'beta message',
              channel: 0,
              timestamp: now - 1000,
              status: 'acked',
            },
          ]}
        />
      </ToastProvider>,
    );
    await user.click(screen.getByLabelText('Search messages'));
    const searchInput = screen.getByLabelText('Search messages...');
    await user.type(searchInput, 'alpha');
    await waitFor(() => {
      expect(lastVirtualizerOptions?.count).toBe(1);
    });
    await user.click(screen.getByLabelText('Clear'));
    expect(searchInput).toHaveValue('');
    await waitFor(() => {
      expect(lastVirtualizerOptions?.count).toBe(2);
    });
    expect(screen.getByLabelText('Search messages...')).toBeInTheDocument();
  });

  it('emoji picker opens for the correct message when messages have no packetId', async () => {
    // Messages without packetId must use timestamp as picker key so re-renders
    // don't shift the picker to a different message (regression: was using -(i+1)).
    const now = Date.now();
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <ChatPanel
          {...defaultProps}
          isConnected
          myNodeNum={999}
          messages={[
            {
              sender_id: 1,
              sender_name: 'A',
              payload: 'first',
              channel: 0,
              timestamp: now - 2000,
              status: 'acked',
            },
            {
              sender_id: 1,
              sender_name: 'A',
              payload: 'second',
              channel: 0,
              timestamp: now - 1000,
              status: 'acked',
            },
          ]}
        />
      </ToastProvider>,
    );
    // Open picker for the second message (Linux default mock → emoji-picker-element)
    const reactButtons = screen.getAllByTitle('React');
    await user.click(reactButtons[1]);
    await waitFor(() => {
      expect(document.querySelector('emoji-picker')).toBeInTheDocument();
    });
  });

  it('displays full hex ID for stub nodes with no short_name', () => {
    // Regression: stub nodes (chat-only, no NodeInfo) were shown with only
    // the last 4 hex chars of their ID (e.g. "4697") instead of the full
    // "!be1f4697". This happened because short_name was set to hex.slice(-4)
    // and ChatPanel preferred short_name over long_name.
    const stubId = 0xbe1f4697;
    const stubNode: MeshNode = {
      node_id: stubId,
      long_name: '!be1f4697',
      short_name: '',
      hw_model: '',
      snr: 0,
      battery: 0,
      last_heard: Date.now(),
      latitude: null,
      longitude: null,
    };
    render(
      <ToastProvider>
        <ChatPanel
          {...defaultProps}
          myNodeNum={1}
          nodes={new Map([[stubId, stubNode]])}
          messages={[
            {
              sender_id: stubId,
              sender_name: '!be1f4697',
              payload: 'Hello',
              channel: 0,
              timestamp: Date.now(),
              status: 'acked',
            },
          ]}
        />
      </ToastProvider>,
    );
    expect(screen.getByText('!be1f4697')).toBeInTheDocument();
    // The 4-char suffix should not appear as a standalone sender label
    expect(screen.queryByText('4697')).not.toBeInTheDocument();
  });

  it('shows RF transport badge for incoming messages with receivedVia rf', () => {
    render(
      <ToastProvider>
        <ChatPanel
          {...defaultProps}
          myNodeNum={1}
          messages={[
            {
              sender_id: 2,
              sender_name: 'Other',
              payload: 'Hello',
              channel: 0,
              timestamp: Date.now(),
              status: 'acked',
              receivedVia: 'rf',
            },
          ]}
        />
      </ToastProvider>,
    );
    expect(screen.getByTitle('Received via RF')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Received via RF' })).toBeInTheDocument();
  });

  it('shows hybrid RF + MQTT transport badge for incoming messages with receivedVia both', () => {
    render(
      <ToastProvider>
        <ChatPanel
          {...defaultProps}
          myNodeNum={1}
          messages={[
            {
              sender_id: 2,
              sender_name: 'Other',
              payload: 'Hello',
              channel: 0,
              timestamp: Date.now(),
              status: 'acked',
              receivedVia: 'both',
            },
          ]}
        />
      </ToastProvider>,
    );
    expect(screen.getByTitle('Received via RF + MQTT')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Received via RF + MQTT' })).toBeInTheDocument();
  });

  it('shows Store & Forward badge alongside RF transport badge', () => {
    render(
      <ToastProvider>
        <ChatPanel
          {...defaultProps}
          myNodeNum={1}
          messages={[
            {
              sender_id: 2,
              sender_name: 'Other',
              payload: 'Cached hello',
              channel: 0,
              timestamp: Date.now(),
              receivedVia: 'rf',
              viaStoreForward: true,
            },
          ]}
        />
      </ToastProvider>,
    );
    expect(screen.getByTitle('Replayed from Store & Forward')).toBeInTheDocument();
    expect(screen.getByTitle('Received via RF')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Replayed from Store & Forward' })).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Received via RF' })).toBeInTheDocument();
  });

  it('shows RF transport badge in MeshCore mode', () => {
    render(
      <ToastProvider>
        <ChatPanel
          {...defaultProps}
          protocol="meshcore"
          myNodeNum={1}
          messages={[
            {
              sender_id: 2,
              sender_name: 'Other',
              payload: 'Hello',
              channel: 0,
              timestamp: Date.now(),
              status: 'acked',
              receivedVia: 'rf',
            },
          ]}
        />
      </ToastProvider>,
    );
    expect(screen.queryByTitle('Received via RF')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Received via RF' })).toBeInTheDocument();
  });

  it('still shows MQTT transport badge in MeshCore mode when receivedVia is mqtt', () => {
    render(
      <ToastProvider>
        <ChatPanel
          {...defaultProps}
          protocol="meshcore"
          myNodeNum={1}
          messages={[
            {
              sender_id: 2,
              sender_name: 'Other',
              payload: 'Hello',
              channel: 0,
              timestamp: Date.now(),
              status: 'acked',
              receivedVia: 'mqtt',
            },
          ]}
        />
      </ToastProvider>,
    );
    expect(screen.getByTitle('Received via MQTT')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Received via MQTT' })).toBeInTheDocument();
  });

  it('localizes MeshCore Unknown sender sentinel via common.unknown', async () => {
    await ensureLocaleLoaded(i18n, 'es');
    await i18n.changeLanguage('es');
    try {
      expect(i18n.t('common.unknown')).toBe('Desconocido');
      render(
        <ToastProvider>
          <ChatPanel
            {...defaultProps}
            protocol="meshcore"
            myNodeNum={1}
            messages={[
              {
                sender_id: 2,
                sender_name: 'Unknown',
                payload: 'hola',
                channel: 0,
                timestamp: Date.now(),
                status: 'acked',
              },
            ]}
          />
        </ToastProvider>,
      );
      expect(screen.getByRole('button', { name: 'Desconocido' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Unknown' })).not.toBeInTheDocument();
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  it.each(['meshtastic', 'reticulum'] as const)(
    'preserves literal Unknown sender name for %s',
    async (protocol) => {
      await ensureLocaleLoaded(i18n, 'es');
      await i18n.changeLanguage('es');
      try {
        render(
          <ToastProvider>
            <ChatPanel
              {...defaultProps}
              protocol={protocol}
              myNodeNum={1}
              {...(protocol === 'reticulum'
                ? { dmOnlyChat: true, ownNodeIds: [1], initialDmTarget: 2 }
                : {})}
              messages={[
                {
                  sender_id: 2,
                  sender_name: 'Unknown',
                  payload: 'hello',
                  channel: 0,
                  timestamp: Date.now(),
                  status: 'acked',
                },
              ]}
            />
          </ToastProvider>,
        );
        expect(screen.getByRole('button', { name: 'Unknown' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Desconocido' })).not.toBeInTheDocument();
      } finally {
        await i18n.changeLanguage('en');
      }
    },
  );

  it('shows Reticulum RF/TCP/network transport badges for incoming messages', async () => {
    const { rerender } = render(
      <ToastProvider>
        <ChatPanel
          {...defaultProps}
          protocol="reticulum"
          dmOnlyChat
          myNodeNum={1}
          ownNodeIds={[1]}
          initialDmTarget={2}
          messages={[
            {
              sender_id: 2,
              sender_name: 'Peer',
              payload: 'RF hello',
              channel: 0,
              timestamp: Date.now(),
              status: 'acked',
              receivedVia: 'rf',
            },
          ]}
        />
      </ToastProvider>,
    );
    await waitFor(() => {
      expect(screen.getByTitle('Received via RF')).toBeInTheDocument();
    });

    rerender(
      <ToastProvider>
        <ChatPanel
          {...defaultProps}
          protocol="reticulum"
          dmOnlyChat
          myNodeNum={1}
          ownNodeIds={[1]}
          initialDmTarget={2}
          messages={[
            {
              sender_id: 2,
              sender_name: 'Peer',
              payload: 'TCP hello',
              channel: 0,
              timestamp: Date.now(),
              status: 'acked',
              receivedVia: 'tcp',
            },
          ]}
        />
      </ToastProvider>,
    );
    await waitFor(() => {
      expect(screen.getByLabelText('Received via TCP')).toHaveTextContent('TCP');
    });

    rerender(
      <ToastProvider>
        <ChatPanel
          {...defaultProps}
          protocol="reticulum"
          dmOnlyChat
          myNodeNum={1}
          ownNodeIds={[1]}
          initialDmTarget={2}
          messages={[
            {
              sender_id: 2,
              sender_name: 'Peer',
              payload: 'Network hello',
              channel: 0,
              timestamp: Date.now(),
              status: 'acked',
              receivedVia: 'network',
            },
          ]}
        />
      </ToastProvider>,
    );
    await waitFor(() => {
      expect(screen.getByTitle('Received via network')).toBeInTheDocument();
    });
  });

  it('shows Reticulum outbound transport status for own messages', () => {
    render(
      <ToastProvider>
        <ChatPanel
          {...defaultProps}
          protocol="reticulum"
          dmOnlyChat
          isConnected
          showLxmfDeliveryStatus
          myNodeNum={42}
          messages={[
            {
              sender_id: 42,
              sender_name: 'Self',
              payload: 'Outbound',
              channel: 0,
              timestamp: Date.now(),
              status: 'acked',
              receivedVia: 'tcp',
              to: 2,
            },
          ]}
        />
      </ToastProvider>,
    );
    // Prefer the accessible name over getByText(/TCP/) — HelpTooltip keeps an sr-only
    // description that also contains "TCP".
    expect(screen.getByLabelText(/Sent via TCP/i)).toBeInTheDocument();
  });

  it('forwards blocked status to the Reticulum delivery badge', () => {
    render(
      <ToastProvider>
        <ChatPanel
          {...defaultProps}
          protocol="reticulum"
          dmOnlyChat
          isConnected
          showLxmfDeliveryStatus
          myNodeNum={42}
          messages={[
            {
              sender_id: 42,
              sender_name: 'Self',
              payload: 'Orphan DM',
              channel: 0,
              timestamp: Date.now(),
              status: 'blocked',
              error: 'chatPanel.sendErrors.destKey',
              receivedVia: 'tcp',
              to: 2,
            },
          ]}
        />
      </ToastProvider>,
    );
    // Badge forwards `blocked` (lock + blocked tooltip), not a substituted Failed status.
    expect(screen.getByLabelText(/chatPanel\.sendErrors\.destKey/i)).toBeInTheDocument();
    expect(screen.getByText(/\uD83D\uDD12/)).toBeInTheDocument();
  });

  it('shows explicit multi-egress Reticulum outbound badge (RF+TCP)', () => {
    render(
      <ToastProvider>
        <ChatPanel
          {...defaultProps}
          protocol="reticulum"
          dmOnlyChat
          isConnected
          showLxmfDeliveryStatus
          myNodeNum={42}
          messages={[
            {
              sender_id: 42,
              sender_name: 'Self',
              payload: 'Outbound dual',
              channel: 0,
              timestamp: Date.now(),
              status: 'sending',
              receivedVia: 'rf+tcp',
              to: 2,
            },
          ]}
        />
      </ToastProvider>,
    );
    // Prefer accessible name — HelpTooltip sr-only description also mentions RF+TCP.
    expect(screen.getByLabelText(/RF\+TCP/i)).toBeInTheDocument();
  });

  it('surfaces incoming DM conversations and renders them in DM view', async () => {
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <ChatPanel
          {...defaultProps}
          protocol="meshtastic"
          isConnected
          myNodeNum={1}
          messages={[
            {
              sender_id: 2,
              sender_name: 'Alice',
              payload: 'Private hello',
              channel: -1,
              timestamp: Date.now(),
              status: 'acked',
              to: 1,
            },
          ]}
          nodes={
            new Map([
              [
                2,
                {
                  node_id: 2,
                  long_name: 'Alice',
                  short_name: '',
                  hw_model: '',
                  snr: 0,
                  battery: 0,
                  last_heard: Date.now(),
                  latitude: null,
                  longitude: null,
                },
              ],
            ])
          }
        />
      </ToastProvider>,
    );

    expect(screen.queryByText('Private hello')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Alice 1' }));
    await waitFor(() => {
      expect(screen.getByText('Private hello')).toBeInTheDocument();
    });
  });

  it('shows close button for inferred DM tabs in Meshtastic', () => {
    render(
      <ToastProvider>
        <ChatPanel
          {...defaultProps}
          protocol="meshtastic"
          isConnected
          myNodeNum={1}
          nodes={
            new Map([
              [
                2,
                {
                  node_id: 2,
                  long_name: 'Alice',
                  short_name: 'Alice',
                  hw_model: '',
                  snr: 0,
                  battery: 0,
                  last_heard: Date.now(),
                  latitude: null,
                  longitude: null,
                },
              ],
            ])
          }
          messages={[
            {
              sender_id: 2,
              sender_name: 'Alice',
              payload: 'Private hello',
              channel: -1,
              timestamp: Date.now(),
              status: 'acked',
              to: 1,
            },
          ]}
        />
      </ToastProvider>,
    );

    expect(screen.getByTitle('Close DM')).toBeInTheDocument();
  });

  it('does not infer a DM tab for Meshtastic broadcast (!ffffffff)', () => {
    render(
      <ToastProvider>
        <ChatPanel
          {...defaultProps}
          protocol="meshtastic"
          isConnected
          myNodeNum={1}
          messages={[
            {
              sender_id: 1,
              sender_name: 'Me',
              payload: 'history request',
              channel: 0,
              timestamp: Date.now(),
              to: 0xffffffff,
            },
          ]}
        />
      </ToastProvider>,
    );

    expect(screen.queryByText('!ffffffff')).not.toBeInTheDocument();
    expect(screen.queryByText('DMs', { exact: true })).not.toBeInTheDocument();
    expect(
      within(screen.getByRole('group', { name: 'DMs' })).getByRole('button', {
        name: 'Order chats',
      }),
    ).toBeDisabled();
  });

  it('allows closing inferred DM tab and resurfaces on subsequent message (even if timestamp is stale)', async () => {
    const user = userEvent.setup();
    const firstTs = Date.now();
    const { rerender } = render(
      <ToastProvider>
        <ChatPanel
          {...defaultProps}
          protocol="meshtastic"
          isConnected
          myNodeNum={1}
          nodes={
            new Map([
              [
                2,
                {
                  node_id: 2,
                  long_name: 'Alice',
                  short_name: 'Alice',
                  hw_model: '',
                  snr: 0,
                  battery: 0,
                  last_heard: Date.now(),
                  latitude: null,
                  longitude: null,
                },
              ],
            ])
          }
          messages={[
            {
              sender_id: 2,
              sender_name: 'Alice',
              payload: 'First DM',
              channel: -1,
              timestamp: firstTs,
              status: 'acked',
              to: 1,
            },
          ]}
        />
      </ToastProvider>,
    );

    expect(screen.getByRole('button', { name: 'Alice 1' })).toBeInTheDocument();
    await user.click(screen.getByTitle('Close DM'));
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: /Alice/ })).not.toBeInTheDocument();
    });

    rerender(
      <ToastProvider>
        <ChatPanel
          {...defaultProps}
          isConnected
          myNodeNum={1}
          nodes={
            new Map([
              [
                2,
                {
                  node_id: 2,
                  long_name: 'Alice',
                  short_name: 'Alice',
                  hw_model: '',
                  snr: 0,
                  battery: 0,
                  last_heard: Date.now(),
                  latitude: null,
                  longitude: null,
                },
              ],
            ])
          }
          messages={[
            {
              sender_id: 2,
              sender_name: 'Alice',
              payload: 'First DM',
              channel: -1,
              timestamp: firstTs,
              status: 'acked',
              to: 1,
            },
            {
              sender_id: 2,
              sender_name: 'Alice',
              payload: 'Second DM',
              channel: -1,
              // Must resurface even if timestamp is not newer (regression: older/stale timestamps
              // can happen across transports/hydration).
              timestamp: firstTs,
              status: 'acked',
              to: 1,
            },
          ]}
        />
      </ToastProvider>,
    );

    expect(screen.getByRole('button', { name: 'Alice' })).toBeInTheDocument();
  });

  it('shows close button for inferred DM tabs in MeshCore', () => {
    render(
      <ToastProvider>
        <ChatPanel
          {...defaultProps}
          protocol="meshcore"
          isConnected
          myNodeNum={1}
          nodes={
            new Map([
              [
                2,
                {
                  node_id: 2,
                  long_name: 'Alice',
                  short_name: 'Alice',
                  hw_model: '',
                  snr: 0,
                  battery: 0,
                  last_heard: Date.now(),
                  latitude: null,
                  longitude: null,
                },
              ],
            ])
          }
          messages={[
            {
              sender_id: 2,
              sender_name: 'Alice',
              payload: 'Private hello',
              channel: -1,
              timestamp: Date.now(),
              status: 'acked',
              to: 1,
            },
          ]}
        />
      </ToastProvider>,
    );

    expect(screen.getByTitle('Close DM')).toBeInTheDocument();
  });

  it('allows closing inferred DM tab in MeshCore and does not resurface without new messages', async () => {
    const user = userEvent.setup();
    const ts = Date.now();
    localStorage.setItem('mesh-client:lastRead:meshcore', JSON.stringify({ 'dm:2': ts }));
    const messages = [
      {
        sender_id: 2,
        sender_name: 'Alice',
        payload: 'Private hello',
        channel: -1,
        timestamp: ts,
        status: 'acked' as const,
        to: 1,
      },
    ];
    const nodes = new Map([
      [
        2,
        {
          node_id: 2,
          long_name: 'Alice',
          short_name: 'Alice',
          hw_model: '',
          snr: 0,
          battery: 0,
          last_heard: Date.now(),
          latitude: null,
          longitude: null,
        },
      ],
    ]);
    const { rerender } = render(
      <ToastProvider>
        <ChatPanel
          {...defaultProps}
          protocol="meshcore"
          isConnected
          myNodeNum={1}
          nodes={nodes}
          messages={messages}
        />
      </ToastProvider>,
    );

    expect(screen.getByRole('button', { name: 'Alice' })).toBeInTheDocument();
    await user.click(screen.getByTitle('Close DM'));
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Alice' })).not.toBeInTheDocument();
    });

    // Re-render with same messages — tab should stay dismissed
    rerender(
      <ToastProvider>
        <ChatPanel
          {...defaultProps}
          protocol="meshcore"
          isConnected
          myNodeNum={1}
          nodes={nodes}
          messages={messages}
        />
      </ToastProvider>,
    );

    expect(screen.queryByRole('button', { name: 'Alice' })).not.toBeInTheDocument();
  });

  it('shows Jump to Latest when content overflows without manual scroll event', async () => {
    const baseTs = Date.now() - 50_000;
    const longMessages = Array.from({ length: 30 }, (_, idx) => ({
      sender_id: idx % 2 === 0 ? 2 : 1,
      sender_name: idx % 2 === 0 ? 'Alice' : 'Me',
      payload: `message ${idx} `.repeat(20),
      channel: 0,
      timestamp: baseTs + idx * 1000,
      status: 'acked' as const,
    }));

    const { container } = render(
      <ToastProvider>
        <ChatPanel {...defaultProps} isConnected myNodeNum={1} messages={longMessages} />
      </ToastProvider>,
    );

    const scrollContainer = container.querySelector('[data-chat-scroll-root]')!;
    Object.defineProperty(scrollContainer, 'scrollHeight', { value: 2000, configurable: true });
    Object.defineProperty(scrollContainer, 'clientHeight', { value: 400, configurable: true });
    Object.defineProperty(scrollContainer, 'scrollTop', {
      value: 0,
      writable: true,
      configurable: true,
    });

    // The useLayoutEffect RAF already fired during render() before mock properties were
    // set. Fire a scroll event so handleScroll re-evaluates with the mocked dimensions.
    fireEvent.scroll(scrollContainer);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Jump to Latest' })).toBeInTheDocument();
    });
  });

  it('shows Jump to Latest when slightly scrolled from bottom', async () => {
    const baseTs = Date.now() - 50_000;
    const longMessages = Array.from({ length: 30 }, (_, idx) => ({
      sender_id: idx % 2 === 0 ? 2 : 1,
      sender_name: idx % 2 === 0 ? 'Alice' : 'Me',
      payload: `message ${idx} `.repeat(20),
      channel: 0,
      timestamp: baseTs + idx * 1000,
      status: 'acked' as const,
    }));

    const { container } = render(
      <ToastProvider>
        <ChatPanel {...defaultProps} isConnected myNodeNum={1} messages={longMessages} />
      </ToastProvider>,
    );

    const scrollContainer = container.querySelector('[data-chat-scroll-root]')!;
    Object.defineProperty(scrollContainer, 'scrollHeight', { value: 2000, configurable: true });
    Object.defineProperty(scrollContainer, 'clientHeight', { value: 400, configurable: true });
    // distFromBottom = 300 → showScrollButton on (>200), label should be "Jump to Latest" (no divider)
    Object.defineProperty(scrollContainer, 'scrollTop', {
      value: 1300,
      writable: true,
      configurable: true,
    });
    fireEvent.scroll(scrollContainer);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Jump to Latest' })).toBeInTheDocument();
    });
    expect(screen.queryByRole('button', { name: 'Jump to Unread' })).not.toBeInTheDocument();
  }, 15_000);

  it('queues failed send to outbox when onSend rejects', async () => {
    const user = userEvent.setup();
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const onSend = vi.fn().mockRejectedValue(new Error('send failed'));
    render(
      <ToastProvider>
        <ChatPanel {...defaultProps} isConnected onSend={onSend} />
      </ToastProvider>,
    );
    const input = screen.getByPlaceholderText('Enter message here');
    await user.type(input, 'hello');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    expect(onSend).toHaveBeenCalled();
    await waitFor(() => {
      expect(screen.getByText('hello')).toBeInTheDocument();
    });
    expect(screen.getByText(/Failed|Queued/)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      expect.stringMatching(/\[ChatComposer\].*Send failed/s),
    );
    consoleErrorSpy.mockRestore();
  });
});

describe('ChatPanel compact mode', () => {
  const defaultProps = {
    messages: [] as ChatMessage[],
    channels: [{ index: 0, name: 'General' }],
    myNodeNum: 1,
    onSend: vi.fn().mockResolvedValue(undefined),
    onReact: vi.fn().mockResolvedValue(undefined),
    onResend: vi.fn(),
    onNodeClick: vi.fn(),
    isConnected: true,
    nodes: new Map(),
    isActive: true,
    compactMode: true,
  };

  it('merges consecutive same-sender channel bubbles and shows only one sender header', () => {
    const base = new Date('2026-05-09T12:00:00').getTime();
    render(
      <ToastProvider>
        <ChatPanel
          {...defaultProps}
          messages={[
            {
              sender_id: 2,
              sender_name: 'JCR2',
              payload: 'Painting the front door',
              channel: 0,
              timestamp: base,
              status: 'acked',
            },
            {
              sender_id: 2,
              sender_name: 'JCR2',
              payload: 'Test 123',
              channel: 0,
              timestamp: base + 10 * 60 * 1000,
              status: 'acked',
            },
          ]}
        />
      </ToastProvider>,
    );

    expect(screen.getAllByRole('button', { name: 'JCR2' })).toHaveLength(1);
    expect(screen.getByText('Painting the front door')).toBeInTheDocument();
    expect(screen.getByText('Test 123')).toBeInTheDocument();
  });

  it('renders compact continuation segment with flush top border so bubbles visually merge', () => {
    const base = new Date('2026-05-09T12:00:00').getTime();
    render(
      <ToastProvider>
        <ChatPanel
          {...defaultProps}
          messages={[
            {
              sender_id: 2,
              sender_name: 'JCR2',
              payload: 'first line',
              channel: 0,
              timestamp: base,
              status: 'acked',
            },
            {
              sender_id: 2,
              sender_name: 'JCR2',
              payload: 'second line',
              channel: 0,
              timestamp: base + 60_000,
              status: 'acked',
            },
          ]}
        />
      </ToastProvider>,
    );

    const firstBubble = screen.getByText('first line').closest('.rounded-b-none');
    const secondBubble = screen.getByText('second line').closest('.rounded-t-none');
    expect(firstBubble).not.toBeNull();
    expect(secondBubble).not.toBeNull();
    expect(firstBubble).toHaveClass('border-b-0');
    expect(secondBubble).toHaveClass('border-t-0');
  });

  describe('continuation time', () => {
    const base = new Date('2026-05-09T12:00:00').getTime();
    const MINUTE = 60_000;

    function renderPair(
      second: { timestamp: number; receivedAt: number },
      first: { timestamp: number; receivedAt: number } = { timestamp: base, receivedAt: base },
    ) {
      render(
        <ToastProvider>
          <ChatPanel
            {...defaultProps}
            messages={[
              {
                sender_id: 2,
                sender_name: 'JCR2',
                payload: 'first line',
                channel: 0,
                timestamp: first.timestamp,
                receivedAt: first.receivedAt,
                status: 'acked',
              },
              {
                sender_id: 2,
                sender_name: 'JCR2',
                payload: 'second line',
                channel: 0,
                timestamp: second.timestamp,
                receivedAt: second.receivedAt,
                status: 'acked',
              },
            ]}
          />
        </ToastProvider>,
      );
      // One sender header: the second line renders as a continuation.
      expect(screen.getAllByRole('button', { name: 'JCR2' })).toHaveLength(1);
      const row = screen.getByText('second line').closest('[data-chat-message-key]');
      expect(row).not.toBeNull();
      return row!.querySelector(`[title="${formatIsoDateTime(second.timestamp)}"]`);
    }

    it('shows the time when the line arrived five or more minutes after the one above', () => {
      const label = renderPair({ timestamp: base + MINUTE, receivedAt: base + 6 * MINUTE });
      expect(label).not.toBeNull();
    });

    it('shows the time when the stamp jumps five or more minutes, even if it arrived soon after', () => {
      const label = renderPair({ timestamp: base + 10 * MINUTE, receivedAt: base + MINUTE });
      expect(label).not.toBeNull();
    });

    it('shows the sender date on a continuation stamped two days before it arrived', () => {
      const stamped = base - 2 * 86_400_000;
      const label = renderPair({ timestamp: stamped, receivedAt: base + MINUTE });
      expect(label).not.toBeNull();
      expect(label?.textContent?.startsWith(`${formatIsoDate(stamped)} `)).toBe(true);
    });

    // Both lines arrived just after midnight, a minute apart, stamped just before it: the gaps are
    // small, but the day separator above says today, so the line shows yesterday's date.
    it('shows the sender date on a close continuation stamped the day before it arrived', () => {
      const midnight = new Date('2026-05-10T00:00:00').getTime();
      const label = renderPair(
        { timestamp: midnight - MINUTE, receivedAt: midnight + MINUTE },
        { timestamp: midnight - 2 * MINUTE, receivedAt: midnight + 30_000 },
      );
      expect(label).not.toBeNull();
      expect(label?.textContent?.startsWith(`${formatIsoDate(midnight - MINUTE)} `)).toBe(true);
    });

    it('hides the time when both the stamps and the arrivals are close', () => {
      const label = renderPair({ timestamp: base + MINUTE, receivedAt: base + MINUTE });
      expect(label).toBeNull();
    });
  });
});

describe('getDistFromChatBottom', () => {
  it('uses inner scroller when it overflows', () => {
    const inner = document.createElement('div');
    Object.defineProperty(inner, 'scrollHeight', { value: 500, configurable: true });
    Object.defineProperty(inner, 'clientHeight', { value: 100, configurable: true });
    inner.scrollTop = 50;
    expect(getDistFromChatBottom(inner, null, null)).toBe(350);
  });

  it('uses max of inner and sentinel when inner is at bottom but end is below outer root', () => {
    const inner = document.createElement('div');
    Object.defineProperty(inner, 'scrollHeight', { value: 500, configurable: true });
    Object.defineProperty(inner, 'clientHeight', { value: 100, configurable: true });
    inner.scrollTop = 400;

    const root = document.createElement('div');
    const end = document.createElement('div');
    vi.spyOn(root, 'getBoundingClientRect').mockReturnValue({
      top: 0,
      left: 0,
      right: 800,
      bottom: 600,
      width: 800,
      height: 600,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    vi.spyOn(end, 'getBoundingClientRect').mockReturnValue({
      top: 100,
      left: 0,
      right: 400,
      bottom: 680,
      width: 400,
      height: 580,
      x: 0,
      y: 100,
      toJSON: () => ({}),
    });
    expect(getDistFromChatBottom(inner, end, root)).toBe(80);
  });

  it('uses message end vs outer root when inner does not overflow', () => {
    const inner = document.createElement('div');
    Object.defineProperty(inner, 'scrollHeight', { value: 400, configurable: true });
    Object.defineProperty(inner, 'clientHeight', { value: 400, configurable: true });

    const root = document.createElement('div');
    const end = document.createElement('div');
    vi.spyOn(root, 'getBoundingClientRect').mockReturnValue({
      top: 0,
      left: 0,
      right: 800,
      bottom: 600,
      width: 800,
      height: 600,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    vi.spyOn(end, 'getBoundingClientRect').mockReturnValue({
      top: 100,
      left: 0,
      right: 400,
      bottom: 750,
      width: 400,
      height: 650,
      x: 0,
      y: 100,
      toJSON: () => ({}),
    });
    expect(getDistFromChatBottom(inner, end, root)).toBe(150);
  });
});

describe('ChatPanel scroll pinning', () => {
  const baseProps = {
    channels: [{ index: 0, name: 'General' }],
    myNodeNum: 1,
    onSend: vi.fn().mockResolvedValue(undefined),
    onReact: vi.fn().mockResolvedValue(undefined),
    onResend: vi.fn(),
    onNodeClick: vi.fn(),
    isConnected: true,
    nodes: new Map(),
    isActive: true,
  };

  const makeMsg = (idx: number): ChatMessage => ({
    sender_id: 2,
    sender_name: 'Alice',
    payload: `message ${idx}`,
    channel: 0,
    timestamp: Date.now() - (100 - idx) * 1000,
    status: 'acked',
  });

  it('configures TanStack Virtual with chat scroll contract', () => {
    const { container } = render(
      <ToastProvider>
        <ChatPanel {...baseProps} messages={[makeMsg(0)]} />
      </ToastProvider>,
    );
    expect(lastVirtualizerOptions?.anchorTo).toBe('end');
    expect(lastVirtualizerOptions?.followOnAppend).toBe(true);
    expect(lastVirtualizerOptions?.scrollEndThreshold).toBe(CHAT_SCROLL_END_THRESHOLD);
    expect(lastVirtualizerOptions?.measureElement).toBeTypeOf('function');
    expect(lastVirtualizerOptions?.directDomUpdates).toBe(true);
    // directDomUpdates owns the container height and row transforms.
    const rowEl = container.querySelector('[data-index="0"]');
    expect(rowEl?.getAttribute('style')).toBeNull();
    expect(rowEl?.parentElement?.getAttribute('style')).toBeNull();
    const adjust = lastVirtualizerInstance?.shouldAdjustScrollPositionOnItemSizeChange as (
      item: { index: number; key: string; start: number },
      delta: number,
      instance: {
        scrollDirection: 'forward' | 'backward' | null;
        isAtEnd: () => boolean;
        itemSizeCache: Map<string, number>;
        scrollOffset: number;
      },
    ) => boolean;
    expect(adjust).toBeTypeOf('function');
    const row = { index: 0, key: 'k0', start: 0 };
    const measured = {
      itemSizeCache: new Map([['k0', 96]]),
      scrollOffset: 0,
    };
    expect(adjust(row, 0, { scrollDirection: 'forward', isAtEnd: () => true, ...measured })).toBe(
      true,
    );
    expect(adjust(row, 0, { scrollDirection: 'backward', isAtEnd: () => true, ...measured })).toBe(
      false,
    );
    expect(adjust(row, 0, { scrollDirection: 'forward', isAtEnd: () => false, ...measured })).toBe(
      false,
    );
  });

  it('scrolls to unread via scrollToIndex on view switch, not scrollIntoView', async () => {
    mockIsAtEnd = false;
    const scrollIntoView = vi.fn();
    vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(scrollIntoView);

    const ts = Date.now();
    localStorage.setItem(lastReadStorageKey('meshtastic'), JSON.stringify({ 'ch:0': ts - 5000 }));

    const messages: ChatMessage[] = [
      {
        sender_id: 1,
        sender_name: 'Me',
        payload: 'Old message',
        channel: 0,
        timestamp: ts - 3000,
        status: 'acked',
      },
      {
        sender_id: 2,
        sender_name: 'Alice',
        payload: 'Unread message',
        channel: 0,
        timestamp: ts,
        status: 'acked',
      },
    ];

    render(
      <ToastProvider>
        <ChatPanel {...baseProps} messages={messages} />
      </ToastProvider>,
    );

    await waitFor(() => {
      expect(mockScrollToIndex).toHaveBeenCalledWith(1, { align: 'center' });
    });
    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  it.each(['meshtastic', 'meshcore', 'reticulum', 'meshcom'] as const)(
    'scrolls to the unread divider when messages hydrate after mount with stored unread (%s)',
    async (protocol) => {
      mockIsAtEnd = false;
      const ts = Date.now();
      localStorage.setItem(lastReadStorageKey(protocol), JSON.stringify({ 'ch:0': ts - 5000 }));
      const oldMsg: ChatMessage = {
        sender_id: 1,
        sender_name: 'Me',
        payload: 'Old message',
        channel: 0,
        timestamp: ts - 3000,
        status: 'acked',
      };
      const newMsg: ChatMessage = {
        sender_id: 2,
        sender_name: 'Alice',
        payload: 'Hydrated unread message',
        channel: 0,
        timestamp: ts,
        status: 'acked',
      };
      const { rerender } = render(
        <ToastProvider>
          <ChatPanel {...baseProps} protocol={protocol} messages={[]} />
        </ToastProvider>,
      );
      mockScrollToEnd.mockClear();
      mockScrollToIndex.mockClear();
      rerender(
        <ToastProvider>
          <ChatPanel {...baseProps} protocol={protocol} messages={[oldMsg, newMsg]} />
        </ToastProvider>,
      );
      await waitFor(() => {
        expect(mockScrollToIndex).toHaveBeenCalledWith(1, { align: 'center' });
      });
      expect(mockScrollToEnd).not.toHaveBeenCalled();
      await screen.findByText('New messages');
      const stored = JSON.parse(
        localStorage.getItem(lastReadStorageKey(protocol)) ?? '{}',
      ) as Record<string, number>;
      expect(stored['ch:0']).toBe(ts - 5000);
    },
  );

  it('processes pending initial unread positioning when focus returns after hydration', async () => {
    const ts = Date.now();
    localStorage.setItem(lastReadStorageKey('meshtastic'), JSON.stringify({ 'ch:0': ts - 5000 }));
    const oldMsg: ChatMessage = {
      sender_id: 1,
      sender_name: 'Me',
      payload: 'Old message',
      channel: 0,
      timestamp: ts - 3000,
      status: 'acked',
    };
    const newMsg: ChatMessage = {
      sender_id: 2,
      sender_name: 'Alice',
      payload: 'Hydrated unread while unfocused',
      channel: 0,
      timestamp: ts,
      status: 'acked',
    };
    const hasFocus = vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    try {
      const { rerender } = render(
        <ToastProvider>
          <ChatPanel {...baseProps} messages={[]} />
        </ToastProvider>,
      );
      mockScrollToIndex.mockClear();
      rerender(
        <ToastProvider>
          <ChatPanel {...baseProps} messages={[oldMsg, newMsg]} />
        </ToastProvider>,
      );
      await act(async () => {
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => {
            resolve();
          }),
        );
      });
      expect(mockScrollToIndex).not.toHaveBeenCalled();
      hasFocus.mockReturnValue(true);
      fireEvent(window, new Event('focus'));
      await waitFor(() => {
        expect(mockScrollToIndex).toHaveBeenCalledWith(1, { align: 'center' });
      });
      const stored = JSON.parse(
        localStorage.getItem(lastReadStorageKey('meshtastic')) ?? '{}',
      ) as Record<string, number>;
      expect(stored['ch:0']).toBe(ts - 5000);
      expect(screen.getByRole('button', { name: /General 1/ })).toHaveAttribute(
        'data-channel-unread',
        '1',
      );
    } finally {
      hasFocus.mockRestore();
    }
  });

  it('Jump to Unread uses scrollToIndex with align start', async () => {
    mockIsAtEnd = false;
    const user = userEvent.setup();
    const ts = Date.now();
    localStorage.setItem(lastReadStorageKey('meshtastic'), JSON.stringify({ 'ch:0': ts - 5000 }));

    const messages: ChatMessage[] = [
      {
        sender_id: 1,
        sender_name: 'Me',
        payload: 'Old message',
        channel: 0,
        timestamp: ts - 3000,
        status: 'acked',
      },
      {
        sender_id: 2,
        sender_name: 'Alice',
        payload: 'Unread message',
        channel: 0,
        timestamp: ts,
        status: 'acked',
      },
    ];

    const { container } = render(
      <ToastProvider>
        <ChatPanel {...baseProps} messages={messages} />
      </ToastProvider>,
    );

    mockScrollToIndex.mockClear();

    const scrollContainer = container.querySelector('[data-chat-scroll-root]')!;
    Object.defineProperty(scrollContainer, 'scrollHeight', { value: 2000, configurable: true });
    Object.defineProperty(scrollContainer, 'clientHeight', { value: 400, configurable: true });
    Object.defineProperty(scrollContainer, 'scrollTop', {
      value: 0,
      writable: true,
      configurable: true,
    });
    fireEvent.scroll(scrollContainer);

    await user.click(await screen.findByRole('button', { name: 'Jump to Unread' }));

    expect(mockScrollToIndex).toHaveBeenCalledWith(1, { align: 'start', behavior: 'smooth' });
  });

  it('dismisses unread divider when scrolled past without marking read until near bottom', async () => {
    mockIsAtEnd = false;
    const ts = Date.now();
    localStorage.setItem(lastReadStorageKey('meshtastic'), JSON.stringify({ 'ch:0': ts - 5000 }));

    const messages: ChatMessage[] = [
      {
        sender_id: 1,
        sender_name: 'Me',
        payload: 'Old message',
        channel: 0,
        timestamp: ts - 3000,
        status: 'acked',
      },
      {
        sender_id: 2,
        sender_name: 'Alice',
        payload: 'Unread message',
        channel: 0,
        timestamp: ts,
        status: 'acked',
      },
    ];

    const { container } = render(
      <ToastProvider>
        <ChatPanel {...baseProps} messages={messages} />
      </ToastProvider>,
    );

    const scrollContainer = container.querySelector('[data-chat-scroll-root]')!;
    Object.defineProperty(scrollContainer, 'scrollHeight', { value: 2000, configurable: true });
    Object.defineProperty(scrollContainer, 'clientHeight', { value: 400, configurable: true });
    Object.defineProperty(scrollContainer, 'scrollTop', {
      value: 0,
      writable: true,
      configurable: true,
    });

    await screen.findByText('New messages');

    Object.defineProperty(scrollContainer, 'scrollTop', {
      value: 1500,
      writable: true,
      configurable: true,
    });

    const divider = container.querySelector('[class*="border-red-500"]')?.parentElement;
    expect(divider).toBeTruthy();
    vi.spyOn(scrollContainer, 'getBoundingClientRect').mockReturnValue({
      top: 100,
      bottom: 500,
      left: 0,
      right: 400,
      width: 400,
      height: 400,
      x: 0,
      y: 100,
      toJSON: () => ({}),
    });
    vi.spyOn(divider!, 'getBoundingClientRect').mockReturnValue({
      top: 50,
      bottom: 90,
      left: 0,
      right: 400,
      width: 400,
      height: 40,
      x: 0,
      y: 50,
      toJSON: () => ({}),
    });

    fireEvent.scroll(scrollContainer);

    await waitFor(() => {
      expect(screen.queryByText('New messages')).not.toBeInTheDocument();
    });

    const stored = JSON.parse(
      localStorage.getItem(lastReadStorageKey('meshtastic')) ?? '{}',
    ) as Record<string, number>;
    expect(stored['ch:0']).toBe(ts - 5000);
  });

  it('does not scroll to end when message count increases while reading history', async () => {
    mockIsAtEnd = false;
    const scrollIntoView = vi.fn();
    vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(scrollIntoView);

    const initial = Array.from({ length: 5 }, (_, i) => makeMsg(i));
    const { container, rerender } = render(
      <ToastProvider>
        <ChatPanel {...baseProps} messages={initial} />
      </ToastProvider>,
    );

    const scrollContainer = container.querySelector('[data-chat-scroll-root]')!;
    Object.defineProperty(scrollContainer, 'scrollHeight', { value: 2000, configurable: true });
    Object.defineProperty(scrollContainer, 'clientHeight', { value: 400, configurable: true });
    Object.defineProperty(scrollContainer, 'scrollTop', {
      value: 0,
      writable: true,
      configurable: true,
    });
    fireEvent.scroll(scrollContainer);

    mockScrollToEnd.mockClear();
    scrollIntoView.mockClear();

    const more = [...initial, makeMsg(5), makeMsg(6)];
    rerender(
      <ToastProvider>
        <ChatPanel {...baseProps} messages={more} />
      </ToastProvider>,
    );

    await waitFor(() => {
      expect(mockScrollToEnd).not.toHaveBeenCalled();
    });
    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  it.each(
    (['linux', 'darwin', 'win32'] as const).flatMap((platform) =>
      (
        [
          { protocol: 'meshtastic', view: 'channel' },
          { protocol: 'meshtastic', view: 'dm' },
          { protocol: 'meshcore', view: 'channel' },
          { protocol: 'meshcore', view: 'dm' },
          { protocol: 'reticulum', view: 'dm' },
        ] as const
      ).map((chat) => ({ platform, ...chat })),
    ),
  )(
    'preserves a small scroll away from latest through repeated $protocol $view arrivals on $platform',
    async ({ platform, protocol, view }) => {
      vi.mocked(window.electronAPI.getPlatform).mockReturnValue(platform);
      const props = {
        ...baseProps,
        protocol,
        dmOnlyChat: protocol === 'reticulum',
        initialDmTarget: view === 'dm' ? 2 : undefined,
        ownNodeIds: [1],
      };
      const makeViewMessage = (index: number): ChatMessage => {
        const msg = makeMsg(index);
        if (view === 'dm') {
          msg.channel = -1;
          msg.to = 1;
        }
        return msg;
      };
      let messages = Array.from({ length: 5 }, (_, i) => makeViewMessage(i));
      const { container, rerender } = render(
        <ToastProvider>
          <ChatPanel {...props} messages={messages} />
        </ToastProvider>,
      );
      const stream = container.querySelector<HTMLDivElement>('[data-chat-scroll-root]')!;
      Object.defineProperties(stream, {
        scrollHeight: { value: 2000, configurable: true },
        clientHeight: { value: 400, configurable: true },
        scrollTop: { value: 1600, writable: true, configurable: true },
      });
      for (const distance of [3, 8, 60, 150]) {
        stream.scrollTop = 1600 - distance;
        fireEvent.scroll(stream);
        mockScrollToEnd.mockClear();
        messages = messages.concat(makeViewMessage(messages.length));
        rerender(
          <ToastProvider>
            <ChatPanel {...props} messages={messages} />
          </ToastProvider>,
        );
        await waitFor(() => {
          expect(screen.getByText(messages.at(-1)!.payload)).toBeInTheDocument();
          expect(
            screen.getByRole('button', { name: /Jump to (Latest|Unread)/ }),
          ).toBeInTheDocument();
        });
        expect(mockScrollToEnd).not.toHaveBeenCalled();
        expect(stream.scrollTop).toBe(1600 - distance);
      }
      stream.scrollTop = 1600 - 2;
      fireEvent.scroll(stream);
      mockScrollToEnd.mockClear();
      messages = messages.concat(makeViewMessage(messages.length));
      rerender(
        <ToastProvider>
          <ChatPanel {...props} messages={messages} />
        </ToastProvider>,
      );
      await waitFor(() => {
        expect(mockScrollToEnd).toHaveBeenCalled();
      });
    },
    15_000,
  );

  it.each(['linux', 'darwin', 'win32'] as const)(
    'hides Jump to Latest on reaching the bottom before the virtualizer catches up on %s',
    async (platform) => {
      vi.mocked(window.electronAPI.getPlatform).mockReturnValue(platform);
      mockIsAtEnd = false;
      const { container } = render(
        <ToastProvider>
          <ChatPanel {...baseProps} protocol="meshcore" messages={[makeMsg(0), makeMsg(1)]} />
        </ToastProvider>,
      );
      const stream = container.querySelector<HTMLDivElement>('[data-chat-scroll-root]')!;
      Object.defineProperties(stream, {
        scrollHeight: { value: 2000, configurable: true },
        clientHeight: { value: 400, configurable: true },
        scrollTop: { value: 1000, writable: true, configurable: true },
      });
      fireEvent.scroll(stream);
      expect(await screen.findByRole('button', { name: 'Jump to Latest' })).toBeInTheDocument();

      // React's scroll handler can run before the virtualizer updates its cached offset.
      stream.scrollTop = 1600;
      fireEvent.scroll(stream);
      await waitFor(() => {
        expect(screen.queryByRole('button', { name: 'Jump to Latest' })).not.toBeInTheDocument();
      });
    },
  );

  it.each(['linux', 'darwin', 'win32'] as const)(
    'clears a stale Jump to Latest button when clicking at the bottom causes no scroll event on %s',
    async (platform) => {
      vi.mocked(window.electronAPI.getPlatform).mockReturnValue(platform);
      mockIsAtEnd = false;
      const { container } = render(
        <ToastProvider>
          <ChatPanel {...baseProps} protocol="meshcore" messages={[makeMsg(0), makeMsg(1)]} />
        </ToastProvider>,
      );
      const stream = container.querySelector<HTMLDivElement>('[data-chat-scroll-root]')!;
      Object.defineProperties(stream, {
        scrollHeight: { value: 2000, configurable: true },
        clientHeight: { value: 400, configurable: true },
        scrollTop: { value: 1000, writable: true, configurable: true },
      });
      fireEvent.scroll(stream);
      const jump = await screen.findByRole('button', { name: 'Jump to Latest' });
      stream.scrollTop = 1600;
      mockScrollToEnd.mockClear();
      fireEvent.click(jump);
      expect(mockScrollToEnd).toHaveBeenCalledWith({ behavior: 'smooth' });
      await waitFor(() => {
        expect(screen.queryByRole('button', { name: 'Jump to Latest' })).not.toBeInTheDocument();
      });
    },
  );

  it('shows Jump to Latest when virtualizer reports not at end', async () => {
    mockIsAtEnd = false;
    const longMessages = Array.from({ length: 20 }, (_, idx) => makeMsg(idx));

    const { container } = render(
      <ToastProvider>
        <ChatPanel {...baseProps} messages={longMessages} />
      </ToastProvider>,
    );

    const scrollContainer = container.querySelector('[data-chat-scroll-root]')!;
    Object.defineProperty(scrollContainer, 'scrollHeight', { value: 2000, configurable: true });
    Object.defineProperty(scrollContainer, 'clientHeight', { value: 400, configurable: true });
    Object.defineProperty(scrollContainer, 'scrollTop', {
      value: 0,
      writable: true,
      configurable: true,
    });

    fireEvent.scroll(scrollContainer);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Jump to Latest' })).toBeInTheDocument();
    });
  });

  it('jumps to quoted parent via scrollToIndex, not scrollIntoView', async () => {
    mockScrollToIndex.mockClear();
    const scrollIntoView = vi.fn();
    vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(scrollIntoView);
    const t0 = Date.now() - 5000;
    const t1 = t0 + 1000;
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <ChatPanel
          {...baseProps}
          messages={[
            {
              sender_id: 2,
              sender_name: 'Alice',
              payload: 'original',
              channel: 0,
              timestamp: t0,
              packetId: 77,
              status: 'acked',
            },
            {
              sender_id: 3,
              sender_name: 'Bob',
              payload: 'reply text',
              channel: 0,
              timestamp: t1,
              replyId: 77,
              status: 'acked',
            },
          ]}
        />
      </ToastProvider>,
    );
    await user.click(screen.getByRole('button', { name: /Jump to quoted message from Alice/i }));
    expect(mockScrollToIndex).toHaveBeenCalledWith(0, { align: 'center', behavior: 'smooth' });
    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  it('restores scrollTop on tab re-entry instead of leaving it at the value set while hidden', () => {
    mockIsAtEnd = false;
    const { container, rerender } = render(
      <ToastProvider>
        <ChatPanel {...baseProps} messages={[makeMsg(0)]} isActive />
      </ToastProvider>,
    );

    const scrollContainer = container.querySelector('[data-chat-scroll-root]')!;
    Object.defineProperty(scrollContainer, 'scrollHeight', { value: 2000, configurable: true });
    Object.defineProperty(scrollContainer, 'clientHeight', { value: 400, configurable: true });
    Object.defineProperty(scrollContainer, 'scrollTop', {
      value: 500,
      writable: true,
      configurable: true,
    });
    fireEvent.scroll(scrollContainer);

    rerender(
      <ToastProvider>
        <ChatPanel {...baseProps} messages={[makeMsg(0)]} isActive={false} />
      </ToastProvider>,
    );

    // Simulate the scroll position drifting while the tab is hidden (e.g. a stale
    // virtualizer recalculation against the collapsed 0x0 `display: none` container).
    (scrollContainer as HTMLDivElement).scrollTop = 0;

    rerender(
      <ToastProvider>
        <ChatPanel {...baseProps} messages={[makeMsg(0)]} isActive />
      </ToastProvider>,
    );

    expect((scrollContainer as HTMLDivElement).scrollTop).toBe(500);
  });

  it('restores the pinned position on tab re-entry instead of auto-following unread messages', () => {
    mockIsAtEnd = true;
    const initialMessages = Array.from({ length: 5 }, (_, i) => makeMsg(i));
    const { container, rerender } = render(
      <ToastProvider>
        <ChatPanel {...baseProps} messages={initialMessages} isActive />
      </ToastProvider>,
    );

    const scrollContainer = container.querySelector('[data-chat-scroll-root]')!;
    Object.defineProperty(scrollContainer, 'scrollTop', {
      value: 400,
      writable: true,
      configurable: true,
    });
    fireEvent.scroll(scrollContainer);

    rerender(
      <ToastProvider>
        <ChatPanel {...baseProps} messages={initialMessages} isActive={false} />
      </ToastProvider>,
    );

    mockScrollToEnd.mockClear();
    mockScrollToEnd.mockImplementation(() => {
      (scrollContainer as HTMLDivElement).scrollTop = 900;
    });

    const messagesWhileAway = Array.from({ length: 10 }, (_, i) => makeMsg(i));
    rerender(
      <ToastProvider>
        <ChatPanel {...baseProps} messages={messagesWhileAway} isActive />
      </ToastProvider>,
    );

    expect(mockScrollToEnd).not.toHaveBeenCalled();
    expect((scrollContainer as HTMLDivElement).scrollTop).toBe(400);
  });

  it('keeps the visible scroll position when the hidden panel reports scrollTop 0 at tab exit', () => {
    mockIsAtEnd = false;
    const ts = Date.now();
    localStorage.setItem(lastReadStorageKey('meshtastic'), JSON.stringify({ 'ch:0': ts - 5000 }));
    const messages = [{ ...makeMsg(0), timestamp: ts }];
    const view = (active: boolean) => (
      <div hidden={!active}>
        <ToastProvider>
          <ChatPanel {...baseProps} messages={messages} isActive={active} />
        </ToastProvider>
      </div>
    );
    const { container, rerender } = render(view(true));
    const wrapper = container.firstElementChild as HTMLElement;
    const scrollContainer = container.querySelector('[data-chat-scroll-root]')!;
    let storedTop = 250;
    Object.defineProperty(scrollContainer, 'scrollHeight', { value: 2000, configurable: true });
    Object.defineProperty(scrollContainer, 'clientHeight', { value: 400, configurable: true });
    // Chromium reports scrollTop 0 while an ancestor has the `hidden` attribute, but restores
    // the layout scroll offset once visible again.
    Object.defineProperty(scrollContainer, 'scrollTop', {
      configurable: true,
      get: () => (wrapper.hasAttribute('hidden') ? 0 : storedTop),
      set: (value: number) => {
        storedTop = value;
      },
    });
    fireEvent.scroll(scrollContainer);
    mockScrollToIndex.mockClear();

    rerender(view(false));
    expect(scrollContainer.scrollTop).toBe(0);
    rerender(view(true));

    expect(scrollContainer.scrollTop).toBe(250);
  });

  it('restores raw scrollTop on tab re-entry instead of re-centering on a still-present unread divider', () => {
    mockIsAtEnd = false;
    const ts = Date.now();
    localStorage.setItem(lastReadStorageKey('meshtastic'), JSON.stringify({ 'ch:0': ts - 5000 }));

    const messages: ChatMessage[] = [
      {
        sender_id: 1,
        sender_name: 'Me',
        payload: 'Old message',
        channel: 0,
        timestamp: ts - 3000,
        status: 'acked',
      },
      {
        sender_id: 2,
        sender_name: 'Alice',
        payload: 'Unread message',
        channel: 0,
        timestamp: ts,
        status: 'acked',
      },
    ];

    const { container, rerender } = render(
      <ToastProvider>
        <ChatPanel {...baseProps} messages={messages} isActive />
      </ToastProvider>,
    );

    const scrollContainer = container.querySelector('[data-chat-scroll-root]')!;
    // Keep distFromBottom large so applyNearBottomReadState doesn't clear the
    // divider via setUnreadDividerTimestamp(0) before the test exercises it.
    Object.defineProperty(scrollContainer, 'scrollHeight', { value: 2000, configurable: true });
    Object.defineProperty(scrollContainer, 'clientHeight', { value: 400, configurable: true });
    Object.defineProperty(scrollContainer, 'scrollTop', {
      value: 250,
      writable: true,
      configurable: true,
    });
    fireEvent.scroll(scrollContainer);

    mockScrollToIndex.mockClear();

    rerender(
      <ToastProvider>
        <ChatPanel {...baseProps} messages={messages} isActive={false} />
      </ToastProvider>,
    );

    rerender(
      <ToastProvider>
        <ChatPanel {...baseProps} messages={messages} isActive />
      </ToastProvider>,
    );

    // A bare tab return must not re-fire the unread-divider scroll (it would
    // clobber the restored position with a re-center on the divider — the jump).
    expect(mockScrollToIndex).not.toHaveBeenCalled();
    expect((scrollContainer as HTMLDivElement).scrollTop).toBe(250);
  });
});

describe('ChatPanel StatusBadge', () => {
  const baseProps = {
    messages: [],
    channels: [{ index: 0, name: 'General' }],
    myNodeNum: 1,
    onSend: vi.fn().mockResolvedValue(undefined),
    onReact: vi.fn().mockResolvedValue(undefined),
    onResend: vi.fn(),
    onNodeClick: vi.fn(),
    isConnected: true,
    nodes: new Map(),
    isActive: true,
  };

  const failedMsg = {
    sender_id: 1,
    sender_name: 'Me',
    payload: 'Hello',
    channel: 0,
    timestamp: Date.now(),
    status: 'failed' as const,
  };

  it('renders "USB no ACK" with a space (not "USBno ACK") for serial failed messages', () => {
    render(
      <ToastProvider>
        <ChatPanel {...baseProps} connectionType="serial" messages={[failedMsg]} />
      </ToastProvider>,
    );
    expect(screen.getByText('USB no ACK')).toBeInTheDocument();
    expect(screen.queryByText('USBno ACK')).not.toBeInTheDocument();
  });

  it('passes full message to onResend so App can forward replyId', async () => {
    const user = userEvent.setup();
    const onResend = vi.fn();
    const failedWithReply = {
      ...failedMsg,
      replyId: 4242,
      packetId: 99,
    };
    render(
      <ToastProvider>
        <ChatPanel {...baseProps} onResend={onResend} messages={[failedWithReply]} />
      </ToastProvider>,
    );
    await user.click(screen.getByTitle('Resend message'));
    expect(onResend).toHaveBeenCalledTimes(1);
    expect(onResend.mock.calls[0][0]).toMatchObject({
      payload: 'Hello',
      replyId: 4242,
      channel: 0,
    });
  });

  it('does not show Resend for Reticulum messages that are still sending', () => {
    render(
      <ToastProvider>
        <ChatPanel
          {...baseProps}
          protocol="reticulum"
          messages={[{ ...failedMsg, status: 'sending' }]}
        />
      </ToastProvider>,
    );
    expect(screen.queryByTitle('Resend message')).not.toBeInTheDocument();
  });

  it('shows Resend for failed Reticulum messages', () => {
    render(
      <ToastProvider>
        <ChatPanel
          {...baseProps}
          protocol="reticulum"
          messages={[{ ...failedMsg, status: 'failed', storeId: 'reticulum-pending-1' }]}
        />
      </ToastProvider>,
    );
    expect(screen.getByTitle('Resend message')).toBeInTheDocument();
  });

  it('renders "BT ✓" with a space for BLE acked messages', () => {
    render(
      <ToastProvider>
        <ChatPanel
          {...baseProps}
          connectionType="ble"
          messages={[{ ...failedMsg, status: 'acked' }]}
        />
      </ToastProvider>,
    );
    expect(screen.getByText('BT ✓')).toBeInTheDocument();
  });

  it('shows per-reactor tap-back labels; hides own name on others’ messages', () => {
    const t0 = Date.now() - 10_000;
    const t1 = t0 + 1000;
    const t2 = t0 + 2000;
    render(
      <ToastProvider>
        <ChatPanel
          {...baseProps}
          myNodeNum={99}
          messages={[
            {
              sender_id: 2,
              sender_name: 'Alice',
              payload: 'hi',
              channel: 0,
              timestamp: t0,
              packetId: 100,
              status: 'acked',
            },
            {
              sender_id: 3,
              sender_name: 'Bob',
              payload: '👍',
              channel: 0,
              timestamp: t1,
              emoji: 0x1f44d,
              replyId: 100,
              status: 'acked',
            },
            {
              sender_id: 99,
              sender_name: 'Me',
              payload: '❤️',
              channel: 0,
              timestamp: t2,
              emoji: 0x2764,
              replyId: 100,
              status: 'acked',
            },
          ]}
        />
      </ToastProvider>,
    );
    expect(screen.getByLabelText(/Bob reacted with Like/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/Your reaction: Love/i)).toBeInTheDocument();
  });

  // aria-label on a role-less span is not exposed; screen readers read only the emoji.
  it.each(['meshtastic', 'meshcore', 'reticulum'] as const)(
    'exposes each reaction chip by name as an image (%s)',
    async (protocol) => {
      const t0 = Date.now() - 10_000;
      const { container } = render(
        <ToastProvider>
          <ChatPanel
            {...baseProps}
            protocol={protocol}
            myNodeNum={99}
            messages={[
              {
                sender_id: 2,
                sender_name: 'Alice',
                payload: 'hi',
                channel: 0,
                timestamp: t0,
                packetId: 100,
                status: 'acked',
              },
              {
                sender_id: 3,
                sender_name: 'Bob',
                payload: '👍',
                channel: 0,
                timestamp: t0 + 1000,
                emoji: 0x1f44d,
                replyId: 100,
                status: 'acked',
              },
              {
                sender_id: 99,
                sender_name: 'Me',
                payload: '❤️',
                channel: 0,
                timestamp: t0 + 2000,
                emoji: 0x2764,
                replyId: 100,
                status: 'acked',
              },
            ]}
          />
        </ToastProvider>,
      );
      const other = screen.getByRole('img', { name: 'Bob reacted with Like' });
      expect(screen.getByRole('img', { name: 'Your reaction: Love' })).toBeInTheDocument();
      hydrateAxeThemeColors(container);
      expect(await axe(other.parentElement!)).toHaveNoViolations();
    },
  );

  it('renders US flag tapback from full payload when stored scalar is first regional indicator only', () => {
    const US_FLAG = '\u{1F1FA}\u{1F1F8}';
    const t0 = Date.now() - 10_000;
    const t1 = t0 + 1000;
    render(
      <ToastProvider>
        <ChatPanel
          {...baseProps}
          messages={[
            {
              sender_id: 2,
              sender_name: 'Alice',
              payload: 'hello',
              channel: 0,
              timestamp: t0,
              packetId: 200,
              status: 'acked',
            },
            {
              sender_id: 3,
              sender_name: 'Bob',
              payload: US_FLAG,
              channel: 0,
              timestamp: t1,
              emoji: 0x1f1fa,
              replyId: 200,
              status: 'acked',
            },
          ]}
        />
      </ToastProvider>,
    );
    const badge = screen.getByLabelText(`Bob reacted with ${US_FLAG}`);
    expect(badge).toBeInTheDocument();
    expect(badge.textContent).toContain(US_FLAG);
  });

  it('renders quoted reply control with jump label for Meshtastic-style replyId', () => {
    const t0 = Date.now() - 5000;
    const t1 = t0 + 1000;
    render(
      <ToastProvider>
        <ChatPanel
          {...baseProps}
          messages={[
            {
              sender_id: 2,
              sender_name: 'Alice',
              payload: 'original',
              channel: 0,
              timestamp: t0,
              packetId: 77,
              status: 'acked',
            },
            {
              sender_id: 3,
              sender_name: 'Bob',
              payload: 'reply text',
              channel: 0,
              timestamp: t1,
              replyId: 77,
              status: 'acked',
            },
          ]}
        />
      </ToastProvider>,
    );
    expect(
      screen.getByRole('button', { name: /Jump to quoted message from Alice/i }),
    ).toBeInTheDocument();
  });

  it('renders quoted preview from replyPreviewSender without replyId (MeshCore unresolved parent)', () => {
    render(
      <ToastProvider>
        <ChatPanel
          {...baseProps}
          protocol="meshcore"
          messages={[
            {
              sender_id: 2,
              sender_name: 'TB-Dek',
              payload: 'agreed, coffee',
              channel: 0,
              timestamp: Date.now(),
              replyPreviewSender: '🛩️ W0STR mobl',
              status: 'acked',
            },
          ]}
        />
      </ToastProvider>,
    );
    expect(screen.getByText(/W0STR mobl/)).toBeInTheDocument();
    expect(screen.getByText('agreed, coffee')).toBeInTheDocument();
    expect(screen.queryByText('@[')).not.toBeInTheDocument();
  });

  it('renders quoted preview from stored replyPreview fields when parent is not in messages', () => {
    render(
      <ToastProvider>
        <ChatPanel
          {...baseProps}
          messages={[
            {
              sender_id: 3,
              sender_name: 'Bob',
              payload: 'reply text',
              channel: 0,
              timestamp: Date.now(),
              replyId: 424242,
              replyPreviewText: 'Saved parent snippet',
              replyPreviewSender: 'Alice',
              status: 'acked',
            },
          ]}
        />
      </ToastProvider>,
    );
    expect(screen.getByLabelText(/Jump to quoted message from Alice/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Jump to quoted message from Alice/i })).toBeNull();
    expect(screen.getByText('Saved parent snippet')).toBeInTheDocument();
  });

  it('renders Reticulum quote bubble from reticulum_reply_to_hash and jumps to parent', () => {
    const parentHash = 'ab'.repeat(32);
    const t0 = Date.now() - 5000;
    const t1 = t0 + 1000;
    render(
      <ToastProvider>
        <ChatPanel
          {...baseProps}
          protocol="reticulum"
          dmOnlyChat
          myNodeNum={1}
          ownNodeIds={[1]}
          initialDmTarget={2}
          messages={[
            {
              sender_id: 2,
              sender_name: 'Alice',
              payload: 'Parent LXMF text',
              channel: 0,
              timestamp: t0,
              status: 'acked',
              to: 1,
              reticulum_message_hash: parentHash,
            },
            {
              sender_id: 1,
              sender_name: 'Me',
              payload: 'Child reply',
              channel: 0,
              timestamp: t1,
              status: 'acked',
              to: 2,
              reticulum_message_hash: 'cd'.repeat(32),
              reticulum_reply_to_hash: parentHash,
            },
          ]}
        />
      </ToastProvider>,
    );
    expect(
      screen.getByRole('button', { name: /Jump to quoted message from Alice/i }),
    ).toBeInTheDocument();
    // Parent payload appears in the original bubble and again in the quote strip.
    expect(screen.getAllByText('Parent LXMF text').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText('Child reply')).toBeInTheDocument();
  });

  it('renders Reticulum quote from stored preview when parent hash is missing from thread', () => {
    render(
      <ToastProvider>
        <ChatPanel
          {...baseProps}
          protocol="reticulum"
          dmOnlyChat
          myNodeNum={1}
          ownNodeIds={[1]}
          initialDmTarget={2}
          messages={[
            {
              sender_id: 2,
              sender_name: 'Bob',
              payload: 'orphan reply',
              channel: 0,
              timestamp: Date.now(),
              status: 'acked',
              to: 1,
              reticulum_reply_to_hash: 'ef'.repeat(32),
              replyPreviewText: 'Remote parent quote',
              replyPreviewSender: 'Alice',
            },
          ]}
        />
      </ToastProvider>,
    );
    expect(screen.getByText('Remote parent quote')).toBeInTheDocument();
    expect(screen.getByText('Alice')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Jump to quoted message from Alice/i })).toBeNull();
  });

  it('shows tooltip on hover and does not use a native title attribute', async () => {
    // Regression: StatusBadge previously used `title` which is silently dropped
    // in Electron. It must use HelpTooltip so the tooltip mounts in the DOM.
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <ChatPanel {...baseProps} connectionType="serial" messages={[failedMsg]} />
      </ToastProvider>,
    );
    const badge = screen.getByText('USB no ACK').closest('.cursor-help')!;
    expect(badge.getAttribute('title')).toBeNull();
    await user.hover(badge);
    const tooltip = await screen.findByRole('tooltip');
    expect(tooltip.textContent?.trim()).toBeTruthy();
  });
});

describe('ChatPanel unread watermarks', () => {
  const baseProps = {
    messages: [],
    channels: [
      { index: 0, name: 'General' },
      { index: 1, name: 'Ops' },
    ],
    myNodeNum: 1,
    onSend: vi.fn().mockResolvedValue(undefined),
    onReact: vi.fn().mockResolvedValue(undefined),
    onResend: vi.fn(),
    onNodeClick: vi.fn(),
    isConnected: true,
    nodes: new Map(),
    isActive: true,
  };

  it.each(
    (['meshtastic', 'meshcore'] as const).flatMap((protocol) =>
      [
        { range: 'unread', hide: true },
        { range: '1', hide: true },
        { range: 'unread', hide: false },
      ].map((options) => ({ protocol, ...options })),
    ),
  )(
    'respects history weather visibility ($protocol, $range, hide=$hide)',
    async ({ protocol, range, hide }) => {
      const weather = useWeatherFilterStore.getState();
      weather.setHideInChannels(hide);
      weather.setPattern('^CUSTOMWX');
      weather.setSenderMarked(protocol, 7, true);
      useAiSummaryStore.getState().setStatus({
        ...(await window.electronAPI.ai.getStatus()),
        enabled: true,
        engine: 'local',
        model: 'test',
        baseUrl: 'http://127.0.0.1:1234',
      });
      const at = Date.now() - 1000;
      const history = [
        { at, sender: 'Weather', senderId: 7, body: 'Morning report' },
        { at, sender: 'Weather', senderId: 8, body: 'Ordinary check-in' },
        { at, sender: 'Bot', senderId: 9, body: 'Forecast: 60F now' },
        { at, sender: 'Bot', senderId: 10, body: 'CUSTOMWX report' },
        { at, sender: 'Alice', senderId: 2, body: 'East repeater is online.' },
      ];
      vi.mocked(window.electronAPI.ai.getHistory).mockResolvedValue(history);
      vi.mocked(window.electronAPI.ai.summarize).mockClear();
      const { unmount } = render(
        <ToastProvider>
          <ChatPanel {...baseProps} protocol={protocol} messages={[]} />
        </ToastProvider>,
      );
      try {
        if (range !== 'unread')
          fireEvent.change(screen.getByRole('combobox', { name: 'Summary range' }), {
            target: { value: range },
          });
        fireEvent.click(screen.getByRole('button', { name: 'Catch up' }));
        await waitFor(() => {
          expect(window.electronAPI.ai.summarize).toHaveBeenCalledOnce();
        });
        const request = vi.mocked(window.electronAPI.ai.summarize).mock.calls[0][0];
        expect(request.messages.map((message) => message.body)).toEqual(
          (hide ? [history[1], history[4]] : history).map((message) => message.body),
        );
      } finally {
        unmount();
        weather.setHideInChannels(false);
        weather.setPattern('');
        weather.setSenderMarked(protocol, 7, false);
      }
    },
  );

  it.each(['meshtastic', 'meshcore', 'reticulum'] as const)(
    'retains weather text in %s DM history with channel hiding enabled',
    async (protocol) => {
      useWeatherFilterStore.getState().setHideInChannels(true);
      useAiSummaryStore.getState().setStatus({
        ...(await window.electronAPI.ai.getStatus()),
        enabled: true,
        engine: 'local',
        model: 'test',
        baseUrl: 'http://127.0.0.1:1234',
      });
      const history = [
        { at: Date.now() - 1000, sender: 'Alice', senderId: 2, body: 'Forecast: 60F now' },
      ];
      vi.mocked(window.electronAPI.ai.getHistory).mockResolvedValue(history);
      vi.mocked(window.electronAPI.ai.summarize).mockClear();
      const { unmount } = render(
        <ToastProvider>
          <ChatPanel
            {...baseProps}
            protocol={protocol}
            dmOnlyChat
            initialDmTarget={2}
            messages={[]}
          />
        </ToastProvider>,
      );
      try {
        fireEvent.click(screen.getByRole('button', { name: 'Catch up' }));
        await waitFor(() => {
          expect(window.electronAPI.ai.summarize).toHaveBeenCalledOnce();
        });
        expect(vi.mocked(window.electronAPI.ai.summarize).mock.calls[0][0].messages).toEqual(
          history.map(({ at, sender, body }) => ({ at, sender, body })),
        );
      } finally {
        unmount();
        useWeatherFilterStore.getState().setHideInChannels(false);
      }
    },
  );

  it.each(['meshtastic', 'meshcore', 'reticulum'] as const)(
    'does not summarize read history after the %s unread divider clears',
    async (protocol) => {
      const ts = Date.now() - 1000;
      const isDm = protocol === 'reticulum';
      const readKey = isDm ? 'dm:2' : 'ch:0';
      localStorage.setItem(lastReadStorageKey(protocol), JSON.stringify({ [readKey]: ts - 1000 }));
      useAiSummaryStore.getState().setStatus({
        ...(await window.electronAPI.ai.getStatus()),
        enabled: true,
        engine: 'local',
        model: 'test',
        baseUrl: 'http://127.0.0.1:1234',
      });
      const history = [{ at: ts, sender: 'Alice', body: 'Already read' }];
      vi.mocked(window.electronAPI.ai.getHistory).mockResolvedValue(history);
      vi.mocked(window.electronAPI.ai.summarize).mockClear();
      const { container } = render(
        <ToastProvider>
          <ChatPanel
            {...baseProps}
            protocol={protocol}
            dmOnlyChat={isDm}
            initialDmTarget={isDm ? 2 : undefined}
            messages={[
              {
                to: isDm ? 1 : undefined,
                sender_id: 2,
                sender_name: 'Alice',
                payload: 'Already read',
                channel: 0,
                timestamp: ts,
                status: 'acked',
              },
            ]}
          />
        </ToastProvider>,
      );
      await waitFor(() => {
        const stored = JSON.parse(
          localStorage.getItem(lastReadStorageKey(protocol)) ?? '{}',
        ) as Record<string, number>;
        expect(stored[readKey]).toBe(ts);
      });
      fireEvent.scroll(container.querySelector('[data-chat-scroll-root]')!);
      await waitFor(() => {
        expect(screen.queryByText('New messages')).not.toBeInTheDocument();
      });
      fireEvent.click(screen.getByRole('button', { name: 'Catch up' }));
      await waitFor(() => {
        expect(screen.getByRole('status')).toHaveTextContent('No messages in this range');
      });
      // Chat read marks are arrival times, so their history is asked for by arrival.
      expect(window.electronAPI.ai.getHistory).toHaveBeenLastCalledWith(
        expect.objectContaining({ sinceMs: ts, byArrival: true }),
      );
      expect(window.electronAPI.ai.summarize).not.toHaveBeenCalled();
    },
  );

  it.each(
    (['meshtastic', 'meshcore'] as const).flatMap((protocol) =>
      (['linux', 'darwin', 'win32'] as const).map((platform) => ({ protocol, platform })),
    ),
  )(
    'keeps selected channel unread visible until read ($protocol, $platform)',
    async ({ protocol, platform }) => {
      vi.mocked(window.electronAPI.getPlatform).mockReturnValue(platform);
      const hasFocus = vi.spyOn(document, 'hasFocus').mockReturnValue(false);
      const ts = Date.now() - 120_000;
      localStorage.setItem(lastReadStorageKey(protocol), JSON.stringify({ 'ch:0': ts }));
      const messages: ChatMessage[] = Array.from({ length: 69 }, (_, index) => ({
        sender_id: 2,
        sender_name: 'Alice',
        channel: 0,
        payload: `Unread ${index}`,
        timestamp: ts + index + 1,
        status: 'acked',
      }));
      const { container, rerender } = render(
        <ToastProvider>
          <ChatPanel {...baseProps} protocol={protocol} isActive={false} messages={messages} />
        </ToastProvider>,
      );
      const stored = () =>
        JSON.parse(localStorage.getItem(lastReadStorageKey(protocol)) ?? '{}') as Record<
          string,
          number
        >;
      try {
        rerender(
          <ToastProvider>
            <ChatPanel {...baseProps} protocol={protocol} messages={messages} />
          </ToastProvider>,
        );
        const selected = within(screen.getByRole('region', { name: 'Channels' })).getByRole(
          'button',
          { name: 'General 69' },
        );
        expect(selected).toHaveAttribute('aria-pressed', 'true');
        expect(selected).toHaveAttribute('data-channel-unread', '69');
        if (platform === 'linux') {
          hydrateAxeThemeColors(selected);
          expect(await axe(selected)).toHaveNoViolations();
        }
        expect(totalUnreadCount(messages, stored(), new Set([1]), protocol)).toBe(69);

        const stream = container.querySelector<HTMLDivElement>('[data-chat-scroll-root]')!;
        Object.defineProperties(stream, {
          scrollHeight: { value: 2000, configurable: true },
          clientHeight: { value: 400, configurable: true },
          scrollTop: { value: 1000, writable: true, configurable: true },
        });
        hasFocus.mockReturnValue(true);
        await act(async () => {
          fireEvent(window, new Event('focus'));
          await new Promise<void>((resolve) =>
            requestAnimationFrame(() => {
              resolve();
            }),
          );
        });
        expect(selected).toHaveAttribute('data-channel-unread', '69');
        expect(stored()['ch:0']).toBe(ts);

        stream.scrollTop = 1600;
        fireEvent.wheel(stream);
        fireEvent.scroll(stream);
        await waitFor(() => {
          expect(selected).toHaveAttribute('data-channel-unread', '0');
          expect(totalUnreadCount(messages, stored(), new Set([1]), protocol)).toBe(0);
        });
      } finally {
        hasFocus.mockRestore();
        vi.mocked(window.electronAPI.getPlatform).mockReturnValue('linux');
      }
    },
    // Each case renders the whole panel twice (2-5 s alone), so the 5 s default fails under the
    // load of a full CI shard.
    30_000,
  );

  it('keeps DM tab open after unread clears when conversation was opened via DM tab', async () => {
    const user = userEvent.setup();
    const ts = Date.now();
    const nodes = new Map([
      [
        2,
        {
          node_id: 2,
          long_name: 'Alice',
          short_name: 'Alice',
          hw_model: '',
          snr: 0,
          battery: 0,
          last_heard: ts,
          latitude: null,
          longitude: null,
        },
      ],
    ]);
    const { rerender } = render(
      <ToastProvider>
        <ChatPanel
          {...baseProps}
          protocol="meshcore"
          myNodeNum={0x12345678}
          ownNodeIds={[0x12345678]}
          nodes={nodes}
          messages={[
            {
              sender_id: 2,
              sender_name: 'Alice',
              payload: 'DM ping',
              channel: 0,
              timestamp: ts,
              status: 'acked',
              to: 0x12345678,
            },
          ]}
        />
      </ToastProvider>,
    );

    await user.click(screen.getByRole('button', { name: 'Alice 1' }));

    rerender(
      <ToastProvider>
        <ChatPanel
          {...baseProps}
          protocol="meshcore"
          myNodeNum={0x12345678}
          ownNodeIds={[0x12345678]}
          nodes={nodes}
          messages={[
            {
              sender_id: 0x12345678,
              sender_name: 'Me',
              payload: 'My reply',
              channel: 0,
              timestamp: ts + 1,
              status: 'acked',
              to: 2,
            },
          ]}
        />
      </ToastProvider>,
    );

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Alice' })).toBeInTheDocument();
    });
  });

  it('shows MeshCore inbound DM with to:0 in thread and clears DM unread when opened', async () => {
    const user = userEvent.setup();
    const ts = Date.now();
    const selfId = 0x12345678;
    const nodes = new Map([
      [
        2,
        {
          node_id: 2,
          long_name: 'Alice',
          short_name: 'Alice',
          hw_model: '',
          snr: 0,
          battery: 0,
          last_heard: ts,
          latitude: null,
          longitude: null,
        },
      ],
    ]);
    render(
      <ToastProvider>
        <ChatPanel
          {...baseProps}
          protocol="meshcore"
          myNodeNum={selfId}
          ownNodeIds={[selfId]}
          nodes={nodes}
          messages={[
            {
              sender_id: 2,
              sender_name: 'Alice',
              payload: 'orphan DM',
              channel: -1,
              timestamp: ts,
              status: 'acked',
              to: 0,
            },
          ]}
        />
      </ToastProvider>,
    );

    expect(screen.getByRole('button', { name: 'Alice 1' })).toBeInTheDocument();
    const aliceTab = screen.getByRole('button', { name: 'Alice 1' }).parentElement;
    expect(aliceTab?.querySelector('.bg-red-600')?.textContent).toBe('1');

    await user.click(screen.getByRole('button', { name: 'Alice 1' }));
    expect(screen.getByText('orphan DM')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'General' }));

    await waitFor(() => {
      expect(aliceTab?.querySelector('.bg-red-600')).toBeNull();
    });
  });

  it('closes unread DM tab and clears its unread badge on explicit close (CHAT-10)', async () => {
    const user = userEvent.setup();
    const ts = Date.now();
    render(
      <ToastProvider>
        <ChatPanel
          {...baseProps}
          protocol="meshcore"
          myNodeNum={0x12345678}
          ownNodeIds={[0x12345678]}
          nodes={
            new Map([
              [
                2,
                {
                  node_id: 2,
                  long_name: 'Alice',
                  short_name: 'Alice',
                  hw_model: '',
                  snr: 0,
                  battery: 0,
                  last_heard: ts,
                  latitude: null,
                  longitude: null,
                },
              ],
            ])
          }
          messages={[
            {
              sender_id: 2,
              sender_name: 'Alice',
              payload: 'DM ping',
              channel: 0,
              timestamp: ts,
              status: 'acked',
              to: 0x12345678,
            },
          ]}
        />
      </ToastProvider>,
    );

    expect(screen.getByRole('button', { name: 'Alice 1' })).toBeInTheDocument();
    await user.click(screen.getByTitle('Close DM'));
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: /Alice/ })).not.toBeInTheDocument();
    });
    const savedLastRead = JSON.parse(
      localStorage.getItem('mesh-client:lastRead:meshcore') ?? '{}',
    ) as Record<string, number>;
    expect(savedLastRead['dm:2']).toBeGreaterThanOrEqual(ts);
  });

  it('does not count MeshCore unread on unconfigured zero-PSK channel slots', () => {
    const ts = Date.now();
    render(
      <ToastProvider>
        <ChatPanel
          {...baseProps}
          protocol="meshcore"
          myNodeNum={0x12345678}
          ownNodeIds={[0x12345678]}
          channels={[{ index: 0, name: 'General' }]}
          meshcoreChannelSources={[
            { index: 0, name: 'General', secret: new Uint8Array(16).fill(0x11) },
            { index: 1, name: 'Unset', secret: new Uint8Array(16) },
          ]}
          messages={[
            {
              sender_id: 2,
              sender_name: 'Alice',
              payload: 'Stale channel 1',
              channel: 1,
              timestamp: ts,
              status: 'acked' as const,
            },
          ]}
        />
      </ToastProvider>,
    );

    expect(screen.getByRole('button', { name: 'General' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /General 1/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Unset/ })).not.toBeInTheDocument();
  });

  it('clears a non-primary channel badge after that channel is viewed', async () => {
    const user = userEvent.setup();
    const ts = Date.now();
    render(
      <ToastProvider>
        <ChatPanel
          {...baseProps}
          messages={[
            {
              sender_id: 2,
              sender_name: 'Alice',
              payload: 'Ops ping',
              channel: 1,
              timestamp: ts,
              status: 'acked',
            },
          ]}
        />
      </ToastProvider>,
    );

    expect(screen.getByRole('button', { name: 'Ops 1' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Ops 1' }));
    await user.click(screen.getByRole('button', { name: 'General' }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Ops' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Ops 1' })).not.toBeInTheDocument();
    });
  });

  it('keeps a read channel cleared when delayed history rows are merged later', async () => {
    const user = userEvent.setup();
    const ts = Date.now();
    const { rerender } = render(
      <ToastProvider>
        <ChatPanel
          {...baseProps}
          messages={[
            {
              sender_id: 2,
              sender_name: 'Alice',
              payload: 'Ops ping',
              channel: 1,
              timestamp: ts,
              status: 'acked',
            },
          ]}
        />
      </ToastProvider>,
    );

    await user.click(screen.getByRole('button', { name: 'Ops 1' }));
    await user.click(screen.getByRole('button', { name: 'General' }));
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Ops 1' })).not.toBeInTheDocument();
    });

    rerender(
      <ToastProvider>
        <ChatPanel
          {...baseProps}
          messages={[
            {
              sender_id: 2,
              sender_name: 'Alice',
              payload: 'Ops ping',
              channel: 1,
              timestamp: ts,
              status: 'acked',
            },
            {
              sender_id: 2,
              sender_name: 'Alice',
              payload: 'Delayed history replay',
              channel: 1,
              timestamp: ts + 60_000,
              status: 'acked',
              isHistory: true,
            },
          ]}
        />
      </ToastProvider>,
    );

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Ops' })).toBeInTheDocument();
    });
    expect(screen.queryByRole('button', { name: 'Ops 1' })).not.toBeInTheDocument();
  });

  it('clears future-dated channel messages once that channel is read', async () => {
    const user = userEvent.setup();
    const futureTs = Date.now() + 300_000;
    render(
      <ToastProvider>
        <ChatPanel
          {...baseProps}
          messages={[
            {
              sender_id: 2,
              sender_name: 'Alice',
              payload: 'Clock skewed future message',
              channel: 1,
              timestamp: futureTs,
              status: 'acked',
            },
          ]}
        />
      </ToastProvider>,
    );

    expect(screen.getByRole('button', { name: 'Ops 1' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Ops 1' }));
    await user.click(screen.getByRole('button', { name: 'General' }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Ops' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Ops 1' })).not.toBeInTheDocument();
    });
  });

  it('does not render the All channel button', () => {
    render(
      <ToastProvider>
        <ChatPanel {...baseProps} />
      </ToastProvider>,
    );
    expect(screen.queryByRole('button', { name: 'All' })).not.toBeInTheDocument();
  });

  it.each(['meshtastic', 'meshcore'] as const)(
    'keeps unread badge on another channel when isActive becomes true (%s)',
    (protocol) => {
      const ts = Date.now();
      const unreadMsg = {
        sender_id: 2,
        sender_name: 'Alice',
        payload: 'Ops ping',
        channel: 1,
        timestamp: ts,
        status: 'acked' as const,
      };
      const { rerender } = render(
        <ToastProvider>
          <ChatPanel {...baseProps} protocol={protocol} isActive={false} messages={[unreadMsg]} />
        </ToastProvider>,
      );
      expect(screen.getByRole('button', { name: 'Ops 1' })).toBeInTheDocument();

      rerender(
        <ToastProvider>
          <ChatPanel {...baseProps} protocol={protocol} isActive messages={[unreadMsg]} />
        </ToastProvider>,
      );
      expect(screen.getByRole('button', { name: 'Ops 1' })).toBeInTheDocument();
    },
  );

  it.each(['meshtastic', 'meshcore'] as const)(
    'does not advance last-read when isActive toggles on the same view (%s)',
    (protocol) => {
      const ts = Date.now();
      localStorage.removeItem(`mesh-client:lastRead:${protocol}`);
      const unreadMsg = {
        sender_id: 2,
        sender_name: 'Alice',
        payload: 'General ping',
        channel: 0,
        timestamp: ts,
        status: 'acked' as const,
      };
      const { rerender } = render(
        <ToastProvider>
          <ChatPanel {...baseProps} protocol={protocol} isActive={false} messages={[unreadMsg]} />
        </ToastProvider>,
      );

      rerender(
        <ToastProvider>
          <ChatPanel {...baseProps} protocol={protocol} isActive messages={[unreadMsg]} />
        </ToastProvider>,
      );

      const stored = JSON.parse(
        localStorage.getItem(`mesh-client:lastRead:${protocol}`) ?? '{}',
      ) as Record<string, number>;
      expect(stored['ch:0']).toBeUndefined();
    },
  );

  it.each(['meshtastic', 'meshcore'] as const)(
    'keeps unread and does not advance last-read when new messages arrive while parked then isActive returns (%s)',
    async (protocol) => {
      const now = Date.now();
      const lastRead = now - 60_000;
      localStorage.setItem(lastReadStorageKey(protocol), JSON.stringify({ 'ch:0': lastRead }));
      const oldMsg = {
        sender_id: 2,
        sender_name: 'Alice',
        payload: 'old',
        channel: 0,
        timestamp: lastRead - 1000,
        status: 'acked' as const,
      };
      const newMsg = {
        sender_id: 3,
        sender_name: 'Bob',
        payload: 'new while parked',
        channel: 0,
        timestamp: now,
        status: 'acked' as const,
      };
      const { rerender } = render(
        <ToastProvider>
          <ChatPanel {...baseProps} protocol={protocol} isActive={false} messages={[oldMsg]} />
        </ToastProvider>,
      );
      rerender(
        <ToastProvider>
          <ChatPanel
            {...baseProps}
            protocol={protocol}
            isActive={false}
            messages={[oldMsg, newMsg]}
          />
        </ToastProvider>,
      );
      mockScrollToEnd.mockClear();
      rerender(
        <ToastProvider>
          <ChatPanel {...baseProps} protocol={protocol} isActive messages={[oldMsg, newMsg]} />
        </ToastProvider>,
      );
      await act(async () => {
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => {
            resolve();
          }),
        );
      });
      const stored = JSON.parse(
        localStorage.getItem(lastReadStorageKey(protocol)) ?? '{}',
      ) as Record<string, number>;
      expect(stored['ch:0']).toBe(lastRead);
      expect(screen.getByRole('button', { name: /General 1/ })).toHaveAttribute(
        'data-channel-unread',
        '1',
      );
      expect(mockScrollToEnd).not.toHaveBeenCalled();
      const jump = await screen.findByRole('button', { name: 'Jump to Unread' });
      fireEvent.click(jump);
      await waitFor(() => {
        const updated = JSON.parse(
          localStorage.getItem(lastReadStorageKey(protocol)) ?? '{}',
        ) as Record<string, number>;
        expect(updated['ch:0']).toBe(newMsg.timestamp);
      });
    },
  );

  it('does not mark channel read while hidden when a new message arrives on another channel', () => {
    const ts = Date.now();
    const { rerender } = render(
      <ToastProvider>
        <ChatPanel {...baseProps} isActive={false} messages={[]} />
      </ToastProvider>,
    );

    const newMsg = {
      sender_id: 2,
      sender_name: 'Alice',
      payload: 'New while away',
      channel: 1,
      timestamp: ts,
      status: 'acked' as const,
    };
    rerender(
      <ToastProvider>
        <ChatPanel {...baseProps} isActive={false} messages={[newMsg]} />
      </ToastProvider>,
    );
    expect(screen.getByRole('button', { name: 'Ops 1' })).toBeInTheDocument();

    rerender(
      <ToastProvider>
        <ChatPanel {...baseProps} isActive messages={[newMsg]} />
      </ToastProvider>,
    );
    expect(screen.getByRole('button', { name: 'Ops 1' })).toBeInTheDocument();
  });

  it('keeps every channel choice in the header alongside the conversation tools', async () => {
    const user = userEvent.setup();
    const manyChannels = Array.from({ length: 25 }, (_, index) => ({
      index,
      name: `Ch${index}`,
    }));
    render(
      <ToastProvider>
        <ChatPanel {...baseProps} channels={manyChannels} />
      </ToastProvider>,
    );
    const channels = screen.getByRole('region', { name: 'Channels' });
    expect(within(channels).getAllByRole('button')).toHaveLength(25);
    const headerRow = channels.closest('.grid');
    const exportBtn = screen.getByRole('button', { name: 'Export chat' });
    expect(channels.contains(exportBtn)).toBe(false);
    expect(headerRow?.contains(exportBtn)).toBe(true);
    expect(screen.queryByRole('button', { name: 'All channels (25)' })).not.toBeInTheDocument();
    await user.click(within(channels).getByRole('button', { name: 'Ch24' }));
    expect(within(channels).getByRole('button', { name: 'Ch24' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  it('focuses the composer when a channel pill is clicked', async () => {
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <ChatPanel
          {...baseProps}
          channels={[
            { index: 0, name: 'Primary' },
            { index: 1, name: 'Ops' },
          ]}
        />
      </ToastProvider>,
    );
    const channels = screen.getByRole('region', { name: 'Channels' });
    await user.click(within(channels).getByRole('button', { name: 'Ops' }));
    await waitFor(() => {
      expect(getComposer()).toHaveFocus();
    });
  });

  it('clears the unread divider without scrolling when all unread messages are visible', async () => {
    const ts = 1_781_469_336_193;
    // Seed a stored watermark so the component treats the last message as unread.
    localStorage.setItem(lastReadStorageKey('meshtastic'), JSON.stringify({ 'ch:0': ts - 1000 }));

    render(
      <ToastProvider>
        <ChatPanel
          {...baseProps}
          messages={[
            {
              sender_id: 2,
              sender_name: 'Alice',
              payload: 'Old message',
              channel: 0,
              timestamp: ts - 2000,
              status: 'acked',
            },
            {
              sender_id: 2,
              sender_name: 'Alice',
              payload: 'Unread message',
              channel: 0,
              timestamp: ts,
              status: 'acked',
            },
          ]}
          isActive={true}
        />
      </ToastProvider>,
    );

    // The divider should disappear via the layout-effect rAF without requiring a scroll event.
    await waitFor(() => {
      expect(screen.queryByText('New messages')).not.toBeInTheDocument();
    });

    // Persist runs in a useEffect after setPersistedLastRead — wait for localStorage on slow CI.
    await waitFor(() => {
      const stored = JSON.parse(
        localStorage.getItem(lastReadStorageKey('meshtastic')) ?? '{}',
      ) as Record<string, number>;
      expect(stored['ch:0']).toBe(ts);
    });
  });

  describe('read marks by arrival', () => {
    const HOUR = 3_600_000;
    const storedMarks = () =>
      JSON.parse(localStorage.getItem(lastReadStorageKey('meshtastic')) ?? '{}') as Record<
        string,
        number
      >;

    it('puts the unread divider above a slow-clock line that arrived after the read mark', async () => {
      mockIsAtEnd = false;
      const ts = Date.now();
      localStorage.setItem(lastReadStorageKey('meshtastic'), JSON.stringify({ 'ch:0': ts - 5000 }));
      render(
        <ToastProvider>
          <ChatPanel
            {...baseProps}
            messages={[
              {
                sender_id: 2,
                sender_name: 'Alice',
                payload: 'Read line',
                channel: 0,
                timestamp: ts - 6000,
                receivedAt: ts - 6000,
                status: 'acked',
              },
              {
                sender_id: 3,
                sender_name: 'Bob',
                payload: 'Slow clock line',
                channel: 0,
                timestamp: ts - 2 * HOUR,
                receivedAt: ts - 1000,
                status: 'acked',
              },
            ]}
          />
        </ToastProvider>,
      );

      const divider = await screen.findByText('New messages');
      expect(
        screen.getByText('Read line').compareDocumentPosition(divider) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(
        divider.compareDocumentPosition(screen.getByText('Slow clock line')) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    });

    it('stores the newest arrival as the read mark when the view is read', async () => {
      const ts = Date.now();
      localStorage.setItem(lastReadStorageKey('meshtastic'), JSON.stringify({ 'ch:0': ts - 3000 }));
      render(
        <ToastProvider>
          <ChatPanel
            {...baseProps}
            messages={[
              {
                sender_id: 2,
                sender_name: 'Alice',
                payload: 'Read line',
                channel: 0,
                timestamp: ts - 4000,
                receivedAt: ts - 4000,
                status: 'acked',
              },
              {
                sender_id: 3,
                sender_name: 'Bob',
                payload: 'Slow clock line',
                channel: 0,
                timestamp: ts - 2 * HOUR,
                receivedAt: ts,
                status: 'acked',
              },
            ]}
          />
        </ToastProvider>,
      );

      await waitFor(() => {
        expect(storedMarks()['ch:0']).toBe(ts);
      });
    });

    it('recalculates clock-dependent read eligibility when marking read', async () => {
      const initialNow = Date.now();
      const futureTs = initialNow + 10 * 60_000;
      const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(initialNow);
      try {
        const { container } = render(
          <ToastProvider>
            <ChatPanel
              {...baseProps}
              messages={[
                {
                  sender_id: 2,
                  sender_name: 'Alice',
                  payload: 'Future clock line',
                  channel: 0,
                  timestamp: futureTs,
                  status: 'acked',
                },
              ]}
            />
          </ToastProvider>,
        );

        await screen.findByText('Future clock line');
        expect(storedMarks()['ch:0']).toBeUndefined();

        // Once the clock advances, the sender stamp is no longer poisoned and can set the mark.
        nowSpy.mockReturnValue(futureTs - 4 * 60_000);
        fireEvent.scroll(container.querySelector('[data-chat-scroll-root]')!);
        await waitFor(() => {
          expect(storedMarks()['ch:0']).toBe(futureTs);
        });
      } finally {
        nowSpy.mockRestore();
      }
    });

    it('Mark unread leaves the newest arrival unread', async () => {
      mockIsAtEnd = false;
      const ts = Date.now();
      localStorage.setItem(lastReadStorageKey('meshtastic'), JSON.stringify({ 'ch:0': ts }));
      render(
        <ToastProvider>
          <ChatPanel
            {...baseProps}
            messages={[
              {
                sender_id: 2,
                sender_name: 'Alice',
                payload: 'On time line',
                channel: 0,
                timestamp: ts - 6000,
                receivedAt: ts - 6000,
                status: 'acked',
              },
              {
                sender_id: 3,
                sender_name: 'Bob',
                payload: 'Slow clock line',
                channel: 0,
                timestamp: ts - 2 * HOUR,
                receivedAt: ts - 1000,
                status: 'acked',
              },
            ]}
          />
        </ToastProvider>,
      );

      fireEvent.click(screen.getByRole('button', { name: 'Mark unread' }));
      await waitFor(() => {
        expect(storedMarks()['ch:0']).toBe(ts - 1001);
      });
    });

    it.each(['meshtastic', 'meshcore', 'reticulum'] as const)(
      'catches up %s lines that arrived after the read mark, whatever their stamps',
      async (protocol) => {
        useAiSummaryStore.getState().setStatus({
          ...(await window.electronAPI.ai.getStatus()),
          enabled: true,
          engine: 'local',
          model: 'test',
          baseUrl: 'http://127.0.0.1:1234',
        });
        vi.mocked(window.electronAPI.ai.getHistory).mockResolvedValue([]);
        vi.mocked(window.electronAPI.ai.summarize).mockClear();
        mockIsAtEnd = false;
        const ts = Date.now();
        localStorage.setItem(lastReadStorageKey(protocol), JSON.stringify({ 'ch:0': ts - 5000 }));
        const { unmount } = render(
          <ToastProvider>
            <ChatPanel
              {...baseProps}
              protocol={protocol}
              messages={[
                {
                  sender_id: 2,
                  sender_name: 'Alice',
                  payload: 'Read fast clock line',
                  channel: 0,
                  timestamp: ts + 2 * 60_000,
                  receivedAt: ts - 6000,
                  status: 'acked',
                },
                {
                  sender_id: 3,
                  sender_name: 'Bob',
                  payload: 'Unread slow clock line',
                  channel: 0,
                  timestamp: ts - 2 * HOUR,
                  receivedAt: ts - 1000,
                  status: 'acked',
                },
              ]}
            />
          </ToastProvider>,
        );
        try {
          fireEvent.click(screen.getByRole('button', { name: 'Catch up' }));
          await waitFor(() => {
            expect(window.electronAPI.ai.summarize).toHaveBeenCalledOnce();
          });
          const request = vi.mocked(window.electronAPI.ai.summarize).mock.calls[0][0];
          expect(request.messages.map((message) => message.body)).toEqual([
            'Unread slow clock line',
          ]);
        } finally {
          unmount();
        }
      },
    );
  });

  it('marks MeshCore DM read when opened with all messages visible', async () => {
    const user = userEvent.setup();
    const ts = Date.now();
    const selfId = 0x12345678;
    const peerId = 2;
    localStorage.removeItem('mesh-client:lastRead:meshcore');
    const nodes = new Map([
      [
        peerId,
        {
          node_id: peerId,
          long_name: 'Alice',
          short_name: 'Alice',
          hw_model: '',
          snr: 0,
          battery: 0,
          last_heard: ts,
          latitude: null,
          longitude: null,
        },
      ],
    ]);
    render(
      <ToastProvider>
        <ChatPanel
          {...baseProps}
          protocol="meshcore"
          myNodeNum={selfId}
          ownNodeIds={[selfId]}
          nodes={nodes}
          messages={[
            {
              sender_id: peerId,
              sender_name: 'Alice',
              payload: 'DM ping',
              channel: -1,
              timestamp: ts,
              status: 'acked',
              to: selfId,
            },
          ]}
        />
      </ToastProvider>,
    );

    await user.click(screen.getByRole('button', { name: 'Alice 1' }));

    await waitFor(() => {
      const stored = JSON.parse(
        localStorage.getItem('mesh-client:lastRead:meshcore') ?? '{}',
      ) as Record<string, number>;
      expect(stored[`dm:${peerId}`]).toBe(ts);
    });
  });

  it('marks active MeshCore DM read when a new inbound message arrives near the bottom', async () => {
    const user = userEvent.setup();
    const ts = Date.now();
    const selfId = 0x12345678;
    const peerId = 2;
    localStorage.removeItem('mesh-client:lastRead:meshcore');
    const nodes = new Map([
      [
        peerId,
        {
          node_id: peerId,
          long_name: 'Alice',
          short_name: 'Alice',
          hw_model: '',
          snr: 0,
          battery: 0,
          last_heard: ts,
          latitude: null,
          longitude: null,
        },
      ],
    ]);
    const firstMsg = {
      sender_id: peerId,
      sender_name: 'Alice',
      payload: 'first',
      channel: -1,
      timestamp: ts,
      status: 'acked' as const,
      to: selfId,
    };
    const { rerender } = render(
      <ToastProvider>
        <ChatPanel
          {...baseProps}
          protocol="meshcore"
          myNodeNum={selfId}
          ownNodeIds={[selfId]}
          nodes={nodes}
          messages={[firstMsg]}
        />
      </ToastProvider>,
    );

    await user.click(screen.getByRole('button', { name: 'Alice 1' }));
    await waitFor(() => {
      expect(screen.getByText('first')).toBeInTheDocument();
    });

    const secondTs = ts + 5000;
    rerender(
      <ToastProvider>
        <ChatPanel
          {...baseProps}
          protocol="meshcore"
          myNodeNum={selfId}
          ownNodeIds={[selfId]}
          nodes={nodes}
          messages={[
            firstMsg,
            {
              sender_id: peerId,
              sender_name: 'Alice',
              payload: 'second',
              channel: -1,
              timestamp: secondTs,
              status: 'acked' as const,
              to: selfId,
            },
          ]}
        />
      </ToastProvider>,
    );

    await waitFor(() => {
      const stored = JSON.parse(
        localStorage.getItem('mesh-client:lastRead:meshcore') ?? '{}',
      ) as Record<string, number>;
      expect(stored[`dm:${peerId}`]).toBe(secondTs);
    });
  });

  it.each(
    (['meshtastic', 'meshcore', 'reticulum'] as const).flatMap((protocol) =>
      (['linux', 'darwin', 'win32'] as const).map((platform) => ({ protocol, platform })),
    ),
  )(
    'holds unread on the open DM while unfocused and on plain refocus, then clears when scrolled to bottom ($protocol, $platform)',
    async ({ protocol, platform }) => {
      vi.mocked(window.electronAPI.getPlatform).mockReturnValue(platform);
      const user = userEvent.setup();
      const ts = Date.now();
      const selfId = 0x12345678;
      const peerId = 2;
      // Seed the open DM as already read so any advance is attributable to the new inbound.
      localStorage.setItem(lastReadStorageKey(protocol), JSON.stringify({ [`dm:${peerId}`]: ts }));
      const readStored = () =>
        JSON.parse(localStorage.getItem(lastReadStorageKey(protocol)) ?? '{}') as Record<
          string,
          number
        >;
      const nodes = new Map<number, MeshNode>([
        [
          peerId,
          {
            node_id: peerId,
            long_name: 'Alice',
            short_name: 'Alice',
            hw_model: '',
            snr: 0,
            battery: 0,
            last_heard: ts,
            latitude: null,
            longitude: null,
          },
        ],
      ]);
      const firstMsg = {
        sender_id: peerId,
        sender_name: 'Alice',
        payload: 'first',
        channel: -1,
        timestamp: ts,
        status: 'acked' as const,
        to: selfId,
      };
      const { container, rerender } = render(
        <ToastProvider>
          <ChatPanel
            {...baseProps}
            protocol={protocol}
            dmOnlyChat={protocol === 'reticulum'}
            myNodeNum={selfId}
            ownNodeIds={[selfId]}
            nodes={nodes}
            messages={[firstMsg]}
          />
        </ToastProvider>,
      );

      if (protocol !== 'reticulum') {
        await user.click(screen.getByRole('button', { name: 'Alice' }));
      }
      await waitFor(() => {
        expect(screen.getByText('first')).toBeInTheDocument();
      });

      // Window is visible but not focused (e.g. user switched to another app).
      const hasFocusSpy = vi.spyOn(document, 'hasFocus').mockReturnValue(false);

      try {
        const secondTs = ts + 5000;
        const withSecond = [
          firstMsg,
          {
            sender_id: peerId,
            sender_name: 'Alice',
            payload: 'second',
            channel: -1,
            timestamp: secondTs,
            status: 'acked' as const,
            to: selfId,
          },
        ];
        rerender(
          <ToastProvider>
            <ChatPanel
              {...baseProps}
              protocol={protocol}
              dmOnlyChat={protocol === 'reticulum'}
              myNodeNum={selfId}
              ownNodeIds={[selfId]}
              nodes={nodes}
              messages={withSecond}
            />
          </ToastProvider>,
        );

        // Give the inbound mark-read effect (rAF) a chance to run and confirm it stayed read-gated.
        await new Promise((resolve) => setTimeout(resolve, 30));
        expect(readStored()[`dm:${peerId}`]).toBe(ts);
        expect(screen.getByRole('button', { name: 'Alice 1', pressed: true })).toHaveAttribute(
          'data-dm-unread',
          '1',
        );
        expect(totalUnreadCount(withSecond, readStored(), new Set([selfId]), protocol)).toBe(1);

        // Plain refocus must not advance the watermark or hide the new-message indicator.
        hasFocusSpy.mockReturnValue(true);
        await act(async () => {
          fireEvent(window, new Event('focus'));
          await new Promise<void>((resolve) =>
            requestAnimationFrame(() => {
              resolve();
            }),
          );
        });
        expect(readStored()[`dm:${peerId}`]).toBe(ts);
        expect(totalUnreadCount(withSecond, readStored(), new Set([selfId]), protocol)).toBe(1);

        const stream = container.querySelector<HTMLDivElement>('[data-chat-scroll-root]')!;
        Object.defineProperties(stream, {
          scrollHeight: { value: 2000, configurable: true },
          clientHeight: { value: 400, configurable: true },
          scrollTop: { value: 1600, writable: true, configurable: true },
        });
        // A programmatic scroll event while the focus hold is active must not clear unread.
        fireEvent.scroll(stream);
        await act(async () => {
          await new Promise<void>((resolve) =>
            requestAnimationFrame(() => {
              resolve();
            }),
          );
        });
        expect(readStored()[`dm:${peerId}`]).toBe(ts);
        expect(totalUnreadCount(withSecond, readStored(), new Set([selfId]), protocol)).toBe(1);
        fireEvent.wheel(stream);
        stream.scrollTop = 1200;
        fireEvent.scroll(stream);
        await act(async () => {
          await new Promise<void>((resolve) =>
            requestAnimationFrame(() => {
              resolve();
            }),
          );
        });
        expect(readStored()[`dm:${peerId}`]).toBe(ts);
        stream.scrollTop = 1600;
        fireEvent.scroll(stream);
        await waitFor(() => {
          expect(readStored()[`dm:${peerId}`]).toBe(secondTs);
          expect(screen.getByRole('button', { name: 'Alice', pressed: true })).toHaveAttribute(
            'data-dm-unread',
            '0',
          );
          expect(totalUnreadCount(withSecond, readStored(), new Set([selfId]), protocol)).toBe(0);
        });
      } finally {
        hasFocusSpy.mockRestore();
        vi.mocked(window.electronAPI.getPlatform).mockReturnValue('linux');
      }
    },
  );
});

describe('ChatPanel compose emoji picker', () => {
  const defaultProps = {
    messages: [],
    channels: [{ index: 0, name: 'General' }],
    myNodeNum: 1,
    onSend: vi.fn().mockResolvedValue(undefined),
    onReact: vi.fn().mockResolvedValue(undefined),
    onResend: vi.fn(),
    onNodeClick: vi.fn(),
    isConnected: true,
    nodes: new Map(),
    isActive: true,
  };

  beforeEach(() => {
    vi.mocked(window.electronAPI.getPlatform).mockReturnValue('linux');
    vi.mocked(window.electronAPI.showEmojiPanel).mockClear().mockResolvedValue(undefined);
  });

  it('shows emoji-picker element on Linux when emoji button is clicked', async () => {
    vi.mocked(window.electronAPI.getPlatform).mockReturnValue('linux');
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <ChatPanel {...defaultProps} />
      </ToastProvider>,
    );
    const emojiBtn = screen.getByRole('button', { name: 'Emoji' });
    await user.click(emojiBtn);
    expect(document.querySelector('emoji-picker')).toBeInTheDocument();
    expect(window.electronAPI.showEmojiPanel).not.toHaveBeenCalled();
  });

  it('calls showEmojiPanel and does not render emoji-picker on macOS', async () => {
    vi.mocked(window.electronAPI.getPlatform).mockReturnValue('darwin');
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <ChatPanel {...defaultProps} />
      </ToastProvider>,
    );
    const emojiBtn = screen.getByRole('button', { name: 'Emoji' });
    await user.click(emojiBtn);
    expect(window.electronAPI.showEmojiPanel).toHaveBeenCalledOnce();
    expect(document.querySelector('emoji-picker')).not.toBeInTheDocument();
  });

  it('calls showEmojiPanel and does not render emoji-picker on Windows', async () => {
    vi.mocked(window.electronAPI.getPlatform).mockReturnValue('win32');
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <ChatPanel {...defaultProps} />
      </ToastProvider>,
    );
    const emojiBtn = screen.getByRole('button', { name: 'Emoji' });
    await user.click(emojiBtn);
    expect(window.electronAPI.showEmojiPanel).toHaveBeenCalledOnce();
    expect(document.querySelector('emoji-picker')).not.toBeInTheDocument();
  });
});

describe('ChatPanel MECP compose button', () => {
  const defaultProps = {
    messages: [],
    channels: [{ index: 0, name: 'General' }],
    myNodeNum: 1,
    onSend: vi.fn().mockResolvedValue(undefined),
    onReact: vi.fn().mockResolvedValue(undefined),
    onResend: vi.fn(),
    onNodeClick: vi.fn(),
    isConnected: true,
    nodes: new Map(),
    isActive: true,
  };

  beforeEach(() => {
    localStorage.clear();
  });

  it('is hidden when MECP compose is disabled', async () => {
    render(
      <ToastProvider>
        <ChatPanel {...defaultProps} />
      </ToastProvider>,
    );
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Send' })).toBeInTheDocument();
    });
    expect(screen.queryByRole('button', { name: 'Request or report with MECP' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Respond with MECP' })).toBeNull();
  });

  it('renders in the composer action row before Send and opens the compose modal', async () => {
    localStorage.setItem('mesh-client:appSettings', JSON.stringify({ mecpComposeEnabled: true }));
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <ChatPanel {...defaultProps} />
      </ToastProvider>,
    );
    const mecpBtn = screen.getByRole('button', { name: 'Request or report with MECP' });
    const sendBtn = screen.getByRole('button', { name: 'Send' });
    expect(
      mecpBtn.compareDocumentPosition(sendBtn) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(mecpBtn).not.toHaveTextContent('MECP');

    await user.click(mecpBtn);
    expect(
      await screen.findByRole('dialog', { name: 'MECP request or report' }),
    ).toBeInTheDocument();
  });

  it.each(['linux', 'darwin', 'win32'] as const)(
    'opens the blue response workflow separately from requests on %s',
    async (platform) => {
      vi.mocked(window.electronAPI.getPlatform).mockReturnValue(platform);
      localStorage.setItem('mesh-client:appSettings', JSON.stringify({ mecpComposeEnabled: true }));
      const user = userEvent.setup();
      const { container } = render(
        <ToastProvider>
          <ChatPanel {...defaultProps} />
        </ToastProvider>,
      );
      const request = screen.getByRole('button', { name: 'Request or report with MECP' });
      const response = screen.getByRole('button', { name: 'Respond with MECP' });
      expect(request.className).toContain('bg-red-950');
      expect(response.className).toContain('bg-blue-950');
      hydrateAxeThemeColors(container);
      expect(await axe(container)).toHaveNoViolations();
      await user.click(response);
      expect(await screen.findByRole('dialog', { name: 'MECP response' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Response' })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
    },
  );
});

describe('ChatPanel tapback reaction picker', () => {
  const baseMessage = {
    sender_id: 2,
    sender_name: 'Alice',
    payload: 'hello',
    channel: 0,
    timestamp: Date.now() - 1000,
    status: 'acked' as const,
  };

  const defaultProps = {
    messages: [baseMessage],
    channels: [{ index: 0, name: 'General' }],
    myNodeNum: 1,
    onSend: vi.fn().mockResolvedValue(undefined),
    onReact: vi.fn().mockResolvedValue(undefined),
    onResend: vi.fn(),
    onNodeClick: vi.fn(),
    isConnected: true,
    nodes: new Map(),
    isActive: true,
  };

  beforeEach(() => {
    vi.mocked(window.electronAPI.getPlatform).mockReturnValue('linux');
    vi.mocked(window.electronAPI.showEmojiPanel).mockClear().mockResolvedValue(undefined);
  });

  it.each(['meshtastic', 'meshcore'] as const)(
    'shows emoji-picker element on Linux when React button is clicked (%s)',
    async (protocol) => {
      vi.mocked(window.electronAPI.getPlatform).mockReturnValue('linux');
      const user = userEvent.setup();
      render(
        <ToastProvider>
          <ChatPanel {...defaultProps} protocol={protocol} />
        </ToastProvider>,
      );
      const reactBtn = screen.getByTitle('React');
      await user.click(reactBtn);
      await waitFor(() => {
        expect(document.querySelector('emoji-picker')).toBeInTheDocument();
      });
      expect(window.electronAPI.showEmojiPanel).not.toHaveBeenCalled();
    },
  );

  it.each(['meshtastic', 'meshcore'] as const)(
    'calls onReact with full grapheme when Linux emoji-picker fires emoji-click (%s)',
    async (protocol) => {
      const US_FLAG = '\u{1F1FA}\u{1F1F8}';
      const onReact = vi.fn().mockResolvedValue(undefined);
      const user = userEvent.setup();
      render(
        <ToastProvider>
          <ChatPanel
            {...defaultProps}
            protocol={protocol}
            onReact={onReact}
            messages={[{ ...baseMessage, packetId: 42 }]}
          />
        </ToastProvider>,
      );
      await user.click(screen.getByTitle('React'));
      await waitFor(() => {
        expect(document.querySelector('emoji-picker')).toBeInTheDocument();
      });
      const picker = document.querySelector('emoji-picker');
      expect(picker).not.toBeNull();
      picker!.dispatchEvent(
        new CustomEvent('emoji-click', { detail: { emoji: { unicode: US_FLAG } }, bubbles: true }),
      );
      await waitFor(() => {
        expect(onReact).toHaveBeenCalledWith(US_FLAG, 42, 0);
      });
    },
  );

  it.each([
    ['darwin', 'meshtastic'] as const,
    ['darwin', 'meshcore'] as const,
    ['win32', 'meshtastic'] as const,
    ['win32', 'meshcore'] as const,
  ])(
    'calls showEmojiPanel and does not render emoji-picker on %s when React button is clicked (%s)',
    async (platform, protocol) => {
      vi.mocked(window.electronAPI.getPlatform).mockReturnValue(platform);
      const user = userEvent.setup();
      render(
        <ToastProvider>
          <ChatPanel {...defaultProps} protocol={protocol} />
        </ToastProvider>,
      );
      const reactBtn = screen.getByTitle('React');
      await user.click(reactBtn);
      expect(window.electronAPI.showEmojiPanel).toHaveBeenCalledOnce();
      expect(document.querySelector('emoji-picker')).not.toBeInTheDocument();
    },
  );

  // aria-hidden comes off while a reaction is pending, so find the capture input by tabindex.
  function reactionHiddenInput(): HTMLInputElement {
    const inputs = document.querySelectorAll<HTMLInputElement>('input[tabindex="-1"]');
    expect(inputs).toHaveLength(1);
    return inputs[0];
  }

  function composeTextarea(): HTMLTextAreaElement {
    return screen.getByPlaceholderText('Enter message here');
  }

  // Keyboard and assistive-tech activation fire click with no mousedown first.
  describe.each(['darwin', 'win32'] as const)(
    'React pressed from the keyboard on %s',
    (platform) => {
      it.each([
        ['{Enter}', 'meshtastic'],
        ['{Enter}', 'meshcore'],
        ['{Enter}', 'reticulum'],
        ['[Space]', 'meshtastic'],
        ['[Space]', 'meshcore'],
        ['[Space]', 'reticulum'],
      ] as const)(
        'focuses the capture input before the OS panel opens (%s, %s)',
        async (key, protocol) => {
          vi.mocked(window.electronAPI.getPlatform).mockReturnValue(platform);
          let focusedWhenPanelOpened: Element | null = null;
          vi.mocked(window.electronAPI.showEmojiPanel).mockImplementation(() => {
            focusedWhenPanelOpened = document.activeElement;
            return Promise.resolve();
          });
          const onReact = vi.fn().mockResolvedValue(undefined);
          const user = userEvent.setup();
          render(
            <ToastProvider>
              <ChatPanel
                {...defaultProps}
                protocol={protocol}
                onReact={onReact}
                messages={[{ ...baseMessage, packetId: 42 }]}
              />
            </ToastProvider>,
          );
          screen.getByRole('button', { name: 'Add reaction' }).focus();
          await user.keyboard(key);
          expect(window.electronAPI.showEmojiPanel).toHaveBeenCalledOnce();
          const hidden = reactionHiddenInput();
          expect(focusedWhenPanelOpened).toBe(hidden);
          hidden.value = '👍';
          fireEvent.input(hidden);
          await waitFor(() => {
            expect(onReact).toHaveBeenCalledWith('👍', 42, 0);
          });
        },
      );
    },
  );

  it.each(['meshtastic', 'meshcore', 'reticulum'] as const)(
    'opens the inline emoji-picker when React is pressed with Enter on Linux (%s)',
    async (protocol) => {
      vi.mocked(window.electronAPI.getPlatform).mockReturnValue('linux');
      const user = userEvent.setup();
      render(
        <ToastProvider>
          <ChatPanel {...defaultProps} protocol={protocol} />
        </ToastProvider>,
      );
      screen.getByRole('button', { name: 'Add reaction' }).focus();
      await user.keyboard('{Enter}');
      await waitFor(() => {
        expect(document.querySelector('emoji-picker')).toBeInTheDocument();
      });
      expect(window.electronAPI.showEmojiPanel).not.toHaveBeenCalled();
    },
  );

  // A focused aria-hidden element is still exposed by Chromium, unnamed; expose it by name instead.
  it.each(
    (['darwin', 'win32'] as const).flatMap((platform) =>
      (['meshtastic', 'meshcore', 'reticulum'] as const).map((protocol) => ({
        platform,
        protocol,
      })),
    ),
  )(
    'names the capture input only while a reaction is pending ($platform, $protocol)',
    async ({ platform, protocol }) => {
      vi.mocked(window.electronAPI.getPlatform).mockReturnValue(platform);
      let exposedWhenPanelOpened: HTMLElement | null = null;
      vi.mocked(window.electronAPI.showEmojiPanel).mockImplementation(() => {
        exposedWhenPanelOpened = screen.queryByRole('textbox', { name: 'Add reaction' });
        return Promise.resolve();
      });
      const onReact = vi.fn().mockResolvedValue(undefined);
      const user = userEvent.setup();
      render(
        <ToastProvider>
          <ChatPanel
            {...defaultProps}
            protocol={protocol}
            onReact={onReact}
            messages={[{ ...baseMessage, packetId: 42 }]}
          />
        </ToastProvider>,
      );
      expect(screen.queryByRole('textbox', { name: 'Add reaction' })).not.toBeInTheDocument();
      screen.getByRole('button', { name: 'Add reaction' }).focus();
      await user.keyboard('{Enter}');
      expect(exposedWhenPanelOpened).not.toBeNull();
      expect(exposedWhenPanelOpened).toBe(document.activeElement);
      const hidden = reactionHiddenInput();
      hidden.value = '👍';
      fireEvent.input(hidden);
      await waitFor(() => {
        expect(onReact).toHaveBeenCalledWith('👍', 42, 0);
      });
      await waitFor(() => {
        expect(screen.queryByRole('textbox', { name: 'Add reaction' })).not.toBeInTheDocument();
      });
    },
  );

  it.each([
    // MeshCore finds the message by its time, which one in channel 0 can have too.
    { protocol: 'meshcore', channel: -1 },
    { protocol: 'meshtastic', channel: 0 },
    { protocol: 'reticulum', channel: 0 },
  ] as const)(
    'reacts to a direct message with channel $channel ($protocol)',
    async ({ protocol, channel }) => {
      const onReact = vi.fn().mockResolvedValue(undefined);
      const user = userEvent.setup();
      render(
        <ToastProvider>
          <ChatPanel
            {...defaultProps}
            protocol={protocol}
            onReact={onReact}
            initialDmTarget={2}
            messages={[{ ...baseMessage, channel: -1, to: 1, packetId: 42, payload: 'psst' }]}
          />
        </ToastProvider>,
      );
      expect(await screen.findByText('psst')).toBeInTheDocument();
      await user.click(screen.getByTitle('React'));
      await waitFor(() => {
        expect(document.querySelector('emoji-picker')).toBeInTheDocument();
      });
      document
        .querySelector('emoji-picker')!
        .dispatchEvent(new CustomEvent('emoji-click', { detail: { emoji: { unicode: '👍' } } }));
      await waitFor(() => {
        expect(onReact).toHaveBeenCalledWith('👍', 42, channel);
      });
    },
  );

  it('sends a MeshCore emoji reply in the channel of its message after a change of channel', async () => {
    const onReact = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <ChatPanel
          {...defaultProps}
          protocol="meshcore"
          onReact={onReact}
          channels={[
            { index: 0, name: 'General' },
            { index: 1, name: 'Ops' },
          ]}
          messages={[{ ...baseMessage, channel: 1 }]}
        />
      </ToastProvider>,
    );
    await user.click(screen.getByRole('button', { name: /Ops/ }));
    await user.click(screen.getByTitle('Reply'));
    await user.click(screen.getByRole('button', { name: /General/ }));
    await user.type(document.querySelector('textarea')!, '👍{Enter}');
    await waitFor(() => {
      expect(onReact).toHaveBeenCalledWith('👍', baseMessage.timestamp, 1);
    });
  });

  it.each(
    (['linux', 'darwin', 'win32'] as const).flatMap((platform) =>
      (['meshtastic', 'meshcore', 'reticulum'] as const).map((protocol) => ({
        platform,
        protocol,
      })),
    ),
  )(
    'keeps the DM open when Escape dismisses the reaction picker ($platform, $protocol)',
    async ({ platform, protocol }) => {
      vi.mocked(window.electronAPI.getPlatform).mockReturnValue(platform);
      const onReact = vi.fn().mockResolvedValue(undefined);
      const user = userEvent.setup();
      render(
        <ToastProvider>
          <ChatPanel
            {...defaultProps}
            protocol={protocol}
            onReact={onReact}
            initialDmTarget={2}
            messages={[{ ...baseMessage, to: 1, packetId: 42, payload: 'direct hello' }]}
          />
        </ToastProvider>,
      );
      expect(await screen.findByText('direct hello')).toBeInTheDocument();
      screen.getByRole('button', { name: 'Add reaction' }).focus();
      await user.keyboard('{Enter}');
      await user.keyboard('{Escape}');
      expect(document.querySelector('emoji-picker')).not.toBeInTheDocument();
      // The DM composer has its own placeholder, so find it as the only textarea.
      expect(document.activeElement).toBe(document.querySelector('textarea'));
      expect(screen.getByText('direct hello')).toBeInTheDocument();
      await user.keyboard('{Escape}');
      await waitFor(() => {
        expect(screen.queryByText('direct hello')).not.toBeInTheDocument();
      });
      expect(onReact).not.toHaveBeenCalled();
    },
  );

  it.each(['linux', 'darwin', 'win32'] as const)(
    'clears replyTo when React is clicked (%s)',
    async (platform) => {
      vi.mocked(window.electronAPI.getPlatform).mockReturnValue(platform);
      const user = userEvent.setup();
      render(
        <ToastProvider>
          <ChatPanel {...defaultProps} />
        </ToastProvider>,
      );
      await user.click(screen.getByTitle('Reply'));
      expect(screen.getByText(/Replying to/)).toBeInTheDocument();
      await user.click(screen.getByTitle('React'));
      expect(screen.queryByText(/Replying to/)).not.toBeInTheDocument();
    },
  );

  it.each(['darwin', 'win32'] as const)(
    'calls onReact when native panel inserts emoji into hidden input (%s)',
    async (platform) => {
      vi.mocked(window.electronAPI.getPlatform).mockReturnValue(platform);
      const onReact = vi.fn().mockResolvedValue(undefined);
      const user = userEvent.setup();
      render(
        <ToastProvider>
          <ChatPanel
            {...defaultProps}
            onReact={onReact}
            messages={[{ ...baseMessage, packetId: 42 }]}
          />
        </ToastProvider>,
      );
      await user.click(screen.getByTitle('React'));
      const hidden = reactionHiddenInput();
      hidden.value = '👍';
      fireEvent.input(hidden);
      await waitFor(() => {
        expect(onReact).toHaveBeenCalledWith('👍', 42, 0);
      });
      expect(onReact).toHaveBeenCalledTimes(1);
    },
  );

  it.each(['darwin', 'win32'] as const)(
    'refocuses composer after native emoji reaction (%s)',
    async (platform) => {
      vi.mocked(window.electronAPI.getPlatform).mockReturnValue(platform);
      const onReact = vi.fn().mockResolvedValue(undefined);
      const user = userEvent.setup();
      render(
        <ToastProvider>
          <ChatPanel
            {...defaultProps}
            onReact={onReact}
            messages={[{ ...baseMessage, packetId: 42 }]}
          />
        </ToastProvider>,
      );
      await user.click(screen.getByTitle('React'));
      const hidden = reactionHiddenInput();
      hidden.value = '👍';
      fireEvent.input(hidden);
      await waitFor(() => {
        expect(onReact).toHaveBeenCalledWith('👍', 42, 0);
      });
      await waitFor(() => {
        expect(composeTextarea()).toBe(document.activeElement);
      });
    },
  );

  it.each([
    ['darwin', 'meshtastic'] as const,
    ['darwin', 'meshcore'] as const,
    ['win32', 'meshtastic'] as const,
    ['win32', 'meshcore'] as const,
  ])(
    'swallows a duplicate native emoji insertion without leaking into the composer (%s, %s)',
    async (platform, protocol) => {
      // Chromium can deliver the OS emoji-picker insertion twice (see crbug 40794925).
      vi.mocked(window.electronAPI.getPlatform).mockReturnValue(platform);
      const onReact = vi.fn().mockResolvedValue(undefined);
      const user = userEvent.setup();
      render(
        <ToastProvider>
          <ChatPanel
            {...defaultProps}
            protocol={protocol}
            onReact={onReact}
            messages={[{ ...baseMessage, packetId: 42 }]}
          />
        </ToastProvider>,
      );
      await user.click(screen.getByTitle('React'));
      const hidden = reactionHiddenInput();
      hidden.value = '👍';
      fireEvent.input(hidden);
      // Duplicate delivery for the same pick, still focused on the capture input.
      hidden.value = '👍';
      fireEvent.input(hidden);
      await waitFor(() => {
        expect(onReact).toHaveBeenCalledTimes(1);
      });
      await waitFor(() => {
        expect(composeTextarea()).toHaveValue('');
        expect(composeTextarea()).toBe(document.activeElement);
      });
    },
  );

  it.each(['darwin', 'win32'] as const)(
    'does not send plain keystrokes as reactions after emoji reaction (%s)',
    async (platform) => {
      vi.mocked(window.electronAPI.getPlatform).mockReturnValue(platform);
      const onReact = vi.fn().mockResolvedValue(undefined);
      const user = userEvent.setup();
      render(
        <ToastProvider>
          <ChatPanel
            {...defaultProps}
            onReact={onReact}
            messages={[{ ...baseMessage, packetId: 42 }]}
          />
        </ToastProvider>,
      );
      await user.click(screen.getByTitle('React'));
      const hidden = reactionHiddenInput();
      hidden.value = '👍';
      fireEvent.input(hidden);
      await waitFor(() => {
        expect(onReact).toHaveBeenCalledWith('👍', 42, 0);
      });
      hidden.value = 'j';
      fireEvent.input(hidden);
      await waitFor(() => {
        expect(onReact).toHaveBeenCalledTimes(1);
      });
    },
  );

  it.each(['darwin', 'win32'] as const)(
    'redirects printable keys from hidden input to composer while capture is pending (%s)',
    async (platform) => {
      vi.mocked(window.electronAPI.getPlatform).mockReturnValue(platform);
      const onReact = vi.fn().mockResolvedValue(undefined);
      const user = userEvent.setup();
      render(
        <ToastProvider>
          <ChatPanel
            {...defaultProps}
            onReact={onReact}
            messages={[{ ...baseMessage, packetId: 42 }]}
          />
        </ToastProvider>,
      );
      await user.click(screen.getByTitle('React'));
      const hidden = reactionHiddenInput();
      fireEvent.keyDown(hidden, { key: 'g' });
      await waitFor(() => {
        expect(onReact).not.toHaveBeenCalled();
        expect(composeTextarea()).toHaveValue('g');
        expect(composeTextarea()).toBe(document.activeElement);
      });
    },
  );

  it.each(['darwin', 'win32'] as const)(
    'clears capture on window focus and refocuses composer (%s)',
    async (platform) => {
      vi.mocked(window.electronAPI.getPlatform).mockReturnValue(platform);
      const onReact = vi.fn().mockResolvedValue(undefined);
      const user = userEvent.setup();
      render(
        <ToastProvider>
          <ChatPanel
            {...defaultProps}
            onReact={onReact}
            messages={[{ ...baseMessage, packetId: 42 }]}
          />
        </ToastProvider>,
      );
      await user.click(screen.getByTitle('React'));
      fireEvent.focus(window);
      const hidden = reactionHiddenInput();
      hidden.value = 'a';
      fireEvent.input(hidden);
      await waitFor(() => {
        expect(onReact).not.toHaveBeenCalled();
        expect(composeTextarea()).toBe(document.activeElement);
      });
    },
  );

  it('does not send keystrokes as reactions after dismissing native panel without selection', async () => {
    vi.mocked(window.electronAPI.getPlatform).mockReturnValue('win32');
    const onReact = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <ChatPanel
          {...defaultProps}
          onReact={onReact}
          messages={[{ ...baseMessage, packetId: 42 }]}
        />
      </ToastProvider>,
    );
    await user.click(screen.getByTitle('React'));
    const hidden = reactionHiddenInput();
    fireEvent.blur(hidden);
    hidden.value = 'a';
    fireEvent.input(hidden);
    await waitFor(() => {
      expect(onReact).not.toHaveBeenCalled();
    });
  });

  it('does not send a second Linux emoji-click after reaction without re-opening React', async () => {
    vi.mocked(window.electronAPI.getPlatform).mockReturnValue('linux');
    const US_FLAG = '\u{1F1FA}\u{1F1F8}';
    const onReact = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <ChatPanel
          {...defaultProps}
          onReact={onReact}
          messages={[{ ...baseMessage, packetId: 42 }]}
        />
      </ToastProvider>,
    );
    await user.click(screen.getByTitle('React'));
    await waitFor(() => {
      expect(document.querySelector('emoji-picker')).toBeInTheDocument();
    });
    const picker = document.querySelector('emoji-picker');
    expect(picker).not.toBeNull();
    picker!.dispatchEvent(
      new CustomEvent('emoji-click', { detail: { emoji: { unicode: US_FLAG } }, bubbles: true }),
    );
    await waitFor(() => {
      expect(onReact).toHaveBeenCalledWith(US_FLAG, 42, 0);
    });
    picker!.dispatchEvent(
      new CustomEvent('emoji-click', { detail: { emoji: { unicode: '👍' } }, bubbles: true }),
    );
    await waitFor(() => {
      expect(onReact).toHaveBeenCalledTimes(1);
    });
  });

  it('clears Linux capture on window focus while inline picker is open', async () => {
    vi.mocked(window.electronAPI.getPlatform).mockReturnValue('linux');
    const onReact = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <ChatPanel
          {...defaultProps}
          onReact={onReact}
          messages={[{ ...baseMessage, packetId: 42 }]}
        />
      </ToastProvider>,
    );
    await user.click(screen.getByTitle('React'));
    await waitFor(() => {
      expect(document.querySelector('emoji-picker')).toBeInTheDocument();
    });
    fireEvent.focus(window);
    const picker = document.querySelector('emoji-picker');
    expect(picker).not.toBeNull();
    picker!.dispatchEvent(
      new CustomEvent('emoji-click', { detail: { emoji: { unicode: '👍' } }, bubbles: true }),
    );
    await waitFor(() => {
      expect(onReact).not.toHaveBeenCalled();
      expect(composeTextarea()).toBe(document.activeElement);
    });
  });

  it.each(['linux', 'darwin', 'win32'] as const)(
    'disables React on Meshtastic MQTT-origin messages with unsupported reason (%s)',
    async (platform) => {
      vi.mocked(window.electronAPI.getPlatform).mockReturnValue(platform);
      const onReact = vi.fn().mockResolvedValue(undefined);
      const user = userEvent.setup();
      render(
        <ToastProvider>
          <ChatPanel
            {...defaultProps}
            protocol="meshtastic"
            onReact={onReact}
            messages={[{ ...baseMessage, packetId: 42, receivedVia: 'mqtt' }]}
          />
        </ToastProvider>,
      );
      const unsupported =
        'Reactions to MQTT-only messages are not supported. Send a normal reply instead.';
      const reactBtn = screen.getByRole('button', { name: unsupported });
      expect(reactBtn).toBeDisabled();
      expect(reactBtn).toHaveAttribute('title', unsupported);
      await user.click(reactBtn);
      expect(onReact).not.toHaveBeenCalled();
      expect(document.querySelector('emoji-picker')).not.toBeInTheDocument();
      expect(window.electronAPI.showEmojiPanel).not.toHaveBeenCalled();
    },
  );

  it('keeps React enabled for MeshCore MQTT-origin messages', async () => {
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <ChatPanel
          {...defaultProps}
          protocol="meshcore"
          messages={[{ ...baseMessage, packetId: 42, receivedVia: 'mqtt' }]}
        />
      </ToastProvider>,
    );
    const reactBtn = screen.getByTitle('React');
    expect(reactBtn).not.toBeDisabled();
    await user.click(reactBtn);
    await waitFor(() => {
      expect(document.querySelector('emoji-picker')).toBeInTheDocument();
    });
  });

  it('clears reaction action error when Chat becomes inactive', async () => {
    const onReact = vi
      .fn()
      .mockRejectedValue(new Error('chatPanel.sendErrors.mqttOriginReactionUnsupported'));
    const user = userEvent.setup();
    const { rerender } = render(
      <ToastProvider>
        <ChatPanel
          {...defaultProps}
          protocol="meshtastic"
          onReact={onReact}
          messages={[{ ...baseMessage, packetId: 42, receivedVia: 'rf' }]}
          isActive
        />
      </ToastProvider>,
    );
    await user.click(screen.getByTitle('React'));
    await waitFor(() => {
      expect(document.querySelector('emoji-picker')).toBeInTheDocument();
    });
    const picker = document.querySelector('emoji-picker');
    expect(picker).not.toBeNull();
    picker!.dispatchEvent(
      new CustomEvent('emoji-click', { detail: { emoji: { unicode: '👍' } }, bubbles: true }),
    );
    const unsupported =
      'Reactions to MQTT-only messages are not supported. Send a normal reply instead.';
    expect(await screen.findByRole('alert')).toHaveTextContent(unsupported);

    rerender(
      <ToastProvider>
        <ChatPanel
          {...defaultProps}
          protocol="meshtastic"
          onReact={onReact}
          messages={[{ ...baseMessage, packetId: 42, receivedVia: 'rf' }]}
          isActive={false}
        />
      </ToastProvider>,
    );
    await waitFor(() => {
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });
  });
});

describe('ChatPanel MeshCom reactions', () => {
  it('disables React with an explicit unsupported reason', async () => {
    vi.mocked(window.electronAPI.getPlatform).mockReturnValue('darwin');
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <ChatPanel
          protocol="meshcom"
          messages={[
            {
              sender_id: 2,
              sender_name: 'Alice',
              payload: 'hello',
              channel: 0,
              timestamp: Date.now() - 1000,
              status: 'acked',
            },
          ]}
          channels={[{ index: 0, name: 'All' }]}
          myNodeNum={1}
          onSend={vi.fn().mockResolvedValue(undefined)}
          onReact={vi.fn().mockResolvedValue(undefined)}
          onResend={vi.fn()}
          onNodeClick={vi.fn()}
          isConnected
          nodes={new Map()}
          isActive
        />
      </ToastProvider>,
    );
    const reason = 'Reactions are not supported on MeshCom. Send the emoji as a message instead.';
    const react = screen.getByRole('button', { name: reason });
    expect(react).toBeDisabled();
    await user.click(react);
    expect(window.electronAPI.showEmojiPanel).not.toHaveBeenCalled();
  });
});

describe('ChatPanel direct message label', () => {
  it('uses the full MeshCom callsign instead of the truncated short name', () => {
    render(
      <ToastProvider>
        <ChatPanel
          protocol="meshcom"
          messages={[
            {
              sender_id: 7,
              sender_name: 'DO9E',
              payload: 'hello',
              channel: 0,
              timestamp: Date.now() - 1000,
              status: 'acked',
            },
          ]}
          channels={[{ index: 0, name: 'All' }]}
          myNodeNum={1}
          onSend={vi.fn().mockResolvedValue(undefined)}
          onReact={vi.fn().mockResolvedValue(undefined)}
          onResend={vi.fn()}
          onNodeClick={vi.fn()}
          isConnected
          nodes={
            new Map([
              [
                7,
                {
                  node_id: 7,
                  long_name: 'DO9EE-20',
                  short_name: 'DO9E',
                  hw_model: '',
                  snr: 0,
                  battery: 0,
                  last_heard: Date.now(),
                  latitude: null,
                  longitude: null,
                },
              ],
            ])
          }
          isActive
        />
      </ToastProvider>,
    );

    expect(screen.getByTitle('Direct message DO9EE-20')).toBeInTheDocument();
    expect(screen.getByLabelText('Direct message DO9EE-20')).toBeInTheDocument();
  });
});

describe('ChatPanel RF hop label', () => {
  const defaultProps = {
    messages: [] as ChatMessage[],
    channels: [{ index: 0, name: 'General' }],
    myNodeNum: 99,
    onSend: vi.fn().mockResolvedValue(undefined),
    onReact: vi.fn().mockResolvedValue(undefined),
    onResend: vi.fn(),
    onNodeClick: vi.fn(),
    isConnected: true,
    nodes: new Map(),
    isActive: true,
  };

  it('shows rx hops for MeshCore RF incoming messages', async () => {
    render(
      <ToastProvider>
        <ChatPanel
          {...defaultProps}
          protocol="meshcore"
          messages={[
            {
              sender_id: 1,
              sender_name: 'Peer',
              payload: 'hello mesh',
              channel: 0,
              timestamp: Date.now(),
              receivedVia: 'rf',
              rxHops: 3,
            },
          ]}
        />
      </ToastProvider>,
    );
    expect(await screen.findByText('3 hops')).toBeInTheDocument();
  });

  it('shows path-hash size between channel and hop for MeshCore RF incoming messages', async () => {
    render(
      <ToastProvider>
        <ChatPanel
          {...defaultProps}
          protocol="meshcore"
          channels={[
            { index: 0, name: 'General' },
            { index: 1, name: 'Side' },
          ]}
          messages={[
            {
              sender_id: 1,
              sender_name: 'Peer',
              payload: 'hello mesh',
              channel: 0,
              timestamp: Date.now(),
              receivedVia: 'rf',
              rxHops: 3,
              rxPathHashSizeBytes: 2,
            },
          ]}
        />
      </ToastProvider>,
    );
    expect(await screen.findByText('ch0')).toBeInTheDocument();
    expect(screen.getByText('2-byte')).toBeInTheDocument();
    expect(screen.getByText('3 hops')).toBeInTheDocument();
    const headerRow = screen.getByText('ch0').parentElement;
    expect(headerRow?.textContent).toMatch(/ch0.*2-byte/);
    expect(headerRow?.textContent).toMatch(/2-byte.*3 hops/);
  });

  it('omits path-hash size badge when rxPathHashSizeBytes is unset', async () => {
    render(
      <ToastProvider>
        <ChatPanel
          {...defaultProps}
          protocol="meshcore"
          messages={[
            {
              sender_id: 1,
              sender_name: 'Peer',
              payload: 'hello mesh',
              channel: 0,
              timestamp: Date.now(),
              receivedVia: 'rf',
              rxHops: 2,
            },
          ]}
        />
      </ToastProvider>,
    );
    expect(await screen.findByText('2 hops')).toBeInTheDocument();
    expect(screen.queryByText('1-byte')).not.toBeInTheDocument();
    expect(screen.queryByText('2-byte')).not.toBeInTheDocument();
    expect(screen.queryByText('3-byte')).not.toBeInTheDocument();
  });

  it('shows rx hops when messages come from MessageRecord store adapters', async () => {
    const records: MessageRecord[] = [
      {
        id: 'ch:0:1700000010',
        from: 1,
        senderName: 'Peer',
        to: 0xffffffff,
        payload: 'hello from store',
        channelIndex: 0,
        timestamp: Date.now(),
        receivedVia: 'rf',
        rxHops: 3,
      },
    ];
    render(
      <ToastProvider>
        <ChatPanel
          {...defaultProps}
          protocol="meshcore"
          messages={messageRecordsToChatMessages(records)}
        />
      </ToastProvider>,
    );
    expect(await screen.findByText('3 hops')).toBeInTheDocument();
  });

  describe('hop pill route tooltip', () => {
    const incoming: ChatMessage = {
      sender_id: 1,
      sender_name: 'Peer',
      payload: 'hello mesh',
      channel: 0,
      timestamp: Date.now(),
      receivedVia: 'rf',
      rxHops: 2,
      packetId: 4242,
    };
    const repeater = (nodeId: number, name: string, extra: Partial<MeshNode> = {}): MeshNode => ({
      node_id: nodeId,
      long_name: name,
      short_name: '',
      hw_model: 'Repeater',
      snr: 0,
      battery: 0,
      last_heard: 1_000,
      latitude: null,
      longitude: null,
      ...extra,
    });

    it('looks up the MeshCore route on hover and names repeaters from the node list', async () => {
      const getMessageRoute = vi.fn(() => ({
        status: 'floodPath' as const,
        hashes: ['F8F9', 'D4D4'],
      }));
      const nodes = new Map([
        [0x10, repeater(0x10, 'Pikes Peak', { public_key_hex: 'f8f9' + '55'.repeat(30) })],
      ]);
      render(
        <ToastProvider>
          <ChatPanel
            {...defaultProps}
            protocol="meshcore"
            nodes={nodes}
            messages={[incoming]}
            getMessageRoute={getMessageRoute}
          />
        </ToastProvider>,
      );
      const pill = await screen.findByRole('button', { name: '2 hops, route details' });
      expect(getMessageRoute).not.toHaveBeenCalled();
      fireEvent.mouseEnter(pill);
      expect(getMessageRoute).toHaveBeenCalledWith(expect.objectContaining({ packetId: 4242 }));
      expect(screen.getByRole('tooltip').textContent).toBe(
        [
          'Reached you in 2 hops',
          'From Peer',
          '1. Pikes Peak (F8F9)',
          '2. D4D4, unknown repeater',
          'To you',
        ].join('\n'),
      );
    });

    it('shows the Meshtastic last relay', async () => {
      const nodes = new Map([[0x1234563a, repeater(0x1234563a, 'Ridge Router', { hops_away: 0 })]]);
      render(
        <ToastProvider>
          <ChatPanel
            {...defaultProps}
            protocol="meshtastic"
            nodes={nodes}
            messages={[incoming]}
            getMessageRoute={() => ({ status: 'lastRelay', relayByte: 0x3a })}
          />
        </ToastProvider>,
      );
      fireEvent.mouseEnter(await screen.findByRole('button', { name: '2 hops, route details' }));
      expect(screen.getByRole('tooltip').textContent).toBe(
        [
          'Reached you in 2 hops',
          'Last relay: Ridge Router',
          'The radio reports only the last relay, not the full route.',
        ].join('\n'),
      );
    });

    it('says Reticulum records no relays', async () => {
      render(
        <ToastProvider>
          <ChatPanel {...defaultProps} protocol="reticulum" messages={[incoming]} />
        </ToastProvider>,
      );
      fireEvent.mouseEnter(await screen.findByRole('button', { name: '2 hops, route details' }));
      expect(screen.getByRole('tooltip').textContent).toBe(
        'Reached you in 2 hops\nPackets on this network record how many relays they passed, not which ones.',
      );
    });
  });
});

// ─── New feature tests ──────────────────────────────────────────────────────

const baseProps = {
  messages: [] as ChatMessage[],
  channels: [
    { index: 0, name: 'General' },
    { index: 1, name: 'Admin' },
  ],
  myNodeNum: 1,
  onSend: vi.fn().mockResolvedValue(undefined),
  onReact: vi.fn().mockResolvedValue(undefined),
  onResend: vi.fn(),
  onNodeClick: vi.fn(),
  isConnected: true,
  nodes: new Map<number, MeshNode>(),
  isActive: true,
};

function makeMsg(overrides: Partial<ChatMessage>): ChatMessage {
  return {
    sender_id: 2,
    sender_name: 'Alice',
    payload: 'hello',
    channel: 0,
    timestamp: Date.now(),
    ...overrides,
  };
}

describe('ChatPanel — Mesh Beacon badges and per-channel visibility', () => {
  beforeEach(() => {
    useMeshBeaconStore.setState({ fingerprints: {}, hiddenChannels: new Set<string>() });
  });

  it('badges incoming and own-node beacon rows with offer details', async () => {
    render(
      <ToastProvider>
        <ChatPanel
          {...baseProps}
          messages={[
            makeMsg({
              payload: 'incoming beacon',
              meshBeacon: { source: 'port37', offerChannelName: 'Ops' },
            }),
            makeMsg({
              sender_id: 1,
              sender_name: 'Me',
              payload: 'coloradomesh.org',
              meshBeacon: { source: 'own-text', ownBroadcastIntervalSecs: 3600 },
            }),
          ]}
        />
      </ToastProvider>,
    );
    expect(await screen.findByLabelText('Mesh Beacon advertisement')).toBeInTheDocument();
    expect(
      screen.getByLabelText('Mesh Beacon sent by your node (configured every 3600 s)'),
    ).toBeInTheDocument();
    expect(screen.getByText('Offers channel Ops')).toBeInTheDocument();
  });

  it('has no axe violations with a beacon badge and offer summary', async () => {
    const { container } = render(
      <ToastProvider>
        <ChatPanel
          {...baseProps}
          messages={[
            makeMsg({
              payload: 'beacon row',
              meshBeacon: { source: 'port37', offerChannelName: 'Ops', offerRegion: 1 },
            }),
          ]}
        />
      </ToastProvider>,
    );
    await screen.findByText('beacon row');
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('resolves a hidden keyed channel from the retained key map after its rows are filtered out', async () => {
    const user = userEvent.setup();
    const KEY = 'abcdef0123456789';
    useMeshBeaconStore.setState({ fingerprints: {}, hiddenChannels: new Set([KEY]) });
    render(
      <ToastProvider>
        <ChatPanel
          {...baseProps}
          protocol="meshtastic"
          messages={[]}
          channelKeyByIndex={{ 0: KEY }}
        />
      </ToastProvider>,
    );
    const chip = screen.getByRole('button', { name: /General/ });
    fireEvent.contextMenu(chip);
    const toggle = await screen.findByRole('menuitemradio', { name: 'Show mesh beacons' });
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    await user.click(toggle);
    await waitFor(() => {
      expect(useMeshBeaconStore.getState().hiddenChannels.has(KEY)).toBe(false);
    });
  });

  it('toggles Show mesh beacons from the channel menu and hides only that channel’s beacons', async () => {
    const user = userEvent.setup();
    const messages = [
      makeMsg({ payload: 'normal message' }),
      makeMsg({ payload: 'beacon message', meshBeacon: { source: 'port37' } }),
    ];
    render(
      <ToastProvider>
        <ChatPanel {...baseProps} messages={messages} />
      </ToastProvider>,
    );
    await screen.findByText('beacon message');
    const chip = screen.getByRole('button', { name: /General/ });
    fireEvent.contextMenu(chip);
    const toggle = await screen.findByRole('menuitemradio', { name: 'Show mesh beacons' });
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    await user.click(toggle);
    await waitFor(() => {
      expect(screen.queryByText('beacon message')).not.toBeInTheDocument();
    });
    expect(screen.getByText('normal message')).toBeInTheDocument();
    expect(useMeshBeaconStore.getState().hiddenChannels.has('meshtastic:ch:0')).toBe(true);

    fireEvent.contextMenu(chip);
    const toggleAgain = await screen.findByRole('menuitemradio', { name: 'Show mesh beacons' });
    expect(toggleAgain).toHaveAttribute('aria-checked', 'false');
    await user.click(toggleAgain);
    expect(await screen.findByText('beacon message')).toBeInTheDocument();
  });

  it('recalculates the channel unread badge immediately when beacon visibility toggles', async () => {
    const messages = [
      makeMsg({
        payload: 'unread beacon',
        timestamp: Date.now(),
        meshBeacon: { source: 'port37' },
      }),
    ];
    render(
      <ToastProvider>
        <ChatPanel {...baseProps} isActive={false} messages={messages} />
      </ToastProvider>,
    );
    await screen.findByText('unread beacon');
    const chip = screen.getByRole('button', { name: /General/ });
    expect(chip).toHaveAttribute('data-channel-unread', '1');

    act(() => {
      useMeshBeaconStore.getState().setChannelHidden('meshtastic:ch:0', true);
    });
    await waitFor(() => {
      expect(chip).toHaveAttribute('data-channel-unread', '0');
    });

    act(() => {
      useMeshBeaconStore.getState().setChannelHidden('meshtastic:ch:0', false);
    });
    await waitFor(() => {
      expect(chip).toHaveAttribute('data-channel-unread', '1');
    });
  });
});

describe('ChatPanel — copy button', () => {
  it('shows a Copy button on each message and writes payload to clipboard', async () => {
    const user = userEvent.setup();
    const writeText = vi.mocked(window.electronAPI.clipboard.writeText);

    render(
      <ToastProvider>
        <ChatPanel {...baseProps} messages={[makeMsg({ payload: 'copy me' })]} />
      </ToastProvider>,
    );

    const btn = await screen.findByTitle('Copy message');
    await user.click(btn);
    expect(writeText).toHaveBeenCalledWith('copy me');
  });
});

describe('ChatPanel — delete locally button', () => {
  it.each(['meshtastic', 'meshcore', 'reticulum'] as const)(
    'is icon-only with an accessible name and confirms before delete (%s)',
    async (protocol) => {
      const user = userEvent.setup();
      const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
      const isReticulum = protocol === 'reticulum';

      render(
        <ToastProvider>
          <ChatPanel
            {...baseProps}
            protocol={protocol}
            {...(isReticulum ? { dmOnlyChat: true, ownNodeIds: [1], initialDmTarget: 2 } : {})}
            messages={[
              makeMsg({
                payload: 'delete me',
                ...(isReticulum ? { channel: -1, to: 1 } : {}),
              }),
            ]}
          />
        </ToastProvider>,
      );

      const btn = await screen.findByRole('button', { name: 'Delete locally' });
      expect(btn.textContent?.trim()).toBe('');
      expect(btn.querySelector('svg')).toBeTruthy();
      expect(btn.getAttribute('aria-label')).toBe('Delete locally');
      expect(btn.getAttribute('title')).toBe('Delete locally');

      await user.click(btn);
      expect(confirmSpy).toHaveBeenCalled();
      confirmSpy.mockRestore();
    },
  );
});

describe('ChatPanel — always show message actions', () => {
  it('keeps the action bar opacity-100 when alwaysShowMessageActions is set', async () => {
    render(
      <ToastProvider>
        <ChatPanel
          {...baseProps}
          alwaysShowMessageActions
          messages={[makeMsg({ payload: 'visible actions' })]}
        />
      </ToastProvider>,
    );
    const btn = await screen.findByTitle('Copy message');
    const bar = btn.parentElement;
    expect(bar?.className).toContain('opacity-100');
    expect(bar?.className).not.toMatch(/(?:^|\s)opacity-0(?:\s|$)/);
  });

  it('uses hover/focus-within visibility for the action bar by default', async () => {
    render(
      <ToastProvider>
        <ChatPanel {...baseProps} messages={[makeMsg({ payload: 'hover actions' })]} />
      </ToastProvider>,
    );
    const btn = await screen.findByTitle('Copy message');
    const bar = btn.parentElement;
    expect(bar?.className).toMatch(/(?:^|\s)opacity-0(?:\s|$)/);
    expect(bar?.className).toContain('group-focus-within/msg:opacity-100');
    expect(bar?.className).toContain('group-hover/msg:opacity-100');
  });
});

describe('ChatPanel — sender filter', () => {
  it('shows all messages by default, filter banner absent', () => {
    render(
      <ToastProvider>
        <ChatPanel
          {...baseProps}
          messages={[
            makeMsg({ sender_id: 2, sender_name: 'Alice', payload: 'from alice' }),
            makeMsg({ sender_id: 3, sender_name: 'Bob', payload: 'from bob' }),
          ]}
        />
      </ToastProvider>,
    );
    expect(screen.getByText('from alice')).toBeInTheDocument();
    expect(screen.getByText('from bob')).toBeInTheDocument();
    expect(screen.queryByText(/Filtering by/)).not.toBeInTheDocument();
  });

  it('filters to sender when filter button is clicked, shows banner', async () => {
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <ChatPanel
          {...baseProps}
          messages={[
            makeMsg({ sender_id: 2, sender_name: 'Alice', payload: 'from alice' }),
            makeMsg({ sender_id: 3, sender_name: 'Bob', payload: 'from bob' }),
          ]}
          nodes={
            new Map([
              [
                2,
                {
                  node_id: 2,
                  long_name: 'Alice',
                  short_name: 'A',
                  hw_model: '',
                  snr: 0,
                  battery: 0,
                  last_heard: Date.now(),
                  latitude: null,
                  longitude: null,
                },
              ],
            ])
          }
        />
      </ToastProvider>,
    );
    const filterBtns = screen.getAllByLabelText('Filter by sender');
    await user.click(filterBtns[0]);
    expect(screen.queryByText('from bob')).not.toBeInTheDocument();
    expect(screen.getByText('from alice')).toBeInTheDocument();
    expect(screen.getByText(/Filtering by/)).toBeInTheDocument();
  });

  it('clears filter when × is clicked', async () => {
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <ChatPanel
          {...baseProps}
          messages={[
            makeMsg({ sender_id: 2, sender_name: 'Alice', payload: 'from alice' }),
            makeMsg({ sender_id: 3, sender_name: 'Bob', payload: 'from bob' }),
          ]}
          nodes={
            new Map([
              [
                2,
                {
                  node_id: 2,
                  long_name: 'Alice',
                  short_name: 'A',
                  hw_model: '',
                  snr: 0,
                  battery: 0,
                  last_heard: Date.now(),
                  latitude: null,
                  longitude: null,
                },
              ],
            ])
          }
        />
      </ToastProvider>,
    );
    const filterBtns = screen.getAllByLabelText('Filter by sender');
    await user.click(filterBtns[0]);
    await user.click(screen.getByLabelText('Clear filter'));
    expect(screen.getByText('from alice')).toBeInTheDocument();
    expect(screen.getByText('from bob')).toBeInTheDocument();
  });

  it('sender name tooltip describes opening details, not filtering', async () => {
    const user = userEvent.setup();
    const onNodeClick = vi.fn();
    render(
      <ToastProvider>
        <ChatPanel
          {...baseProps}
          onNodeClick={onNodeClick}
          messages={[makeMsg({ sender_id: 3, sender_name: 'Bob', payload: 'from bob' })]}
        />
      </ToastProvider>,
    );
    const nameBtn = screen.getByTitle(/^View details for .*Bob/);
    expect(nameBtn.tagName).toBe('BUTTON');
    expect(screen.queryAllByTitle('Filter by sender')).not.toContain(nameBtn);
    await user.click(nameBtn);
    expect(onNodeClick).toHaveBeenCalledWith(3);
  });
});

describe('ChatPanel — draft persistence', () => {
  it('keeps the draft and does not send while the composer is disabled', async () => {
    const user = userEvent.setup();
    const onSend = vi.fn().mockResolvedValue(undefined);
    const view = render(
      <ToastProvider>
        <ChatPanel {...baseProps} isConnected onSend={onSend} />
      </ToastProvider>,
    );
    const textarea = getComposer();
    await user.type(textarea, 'keep me');
    view.rerender(
      <ToastProvider>
        <ChatPanel {...baseProps} isConnected onSend={onSend} composerDisabled />
      </ToastProvider>,
    );
    expect(textarea).toHaveValue('keep me');
    expect(textarea).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Send' }));
    expect(onSend).not.toHaveBeenCalled();
    view.rerender(
      <ToastProvider>
        <ChatPanel {...baseProps} isConnected onSend={onSend} />
      </ToastProvider>,
    );
    expect(getComposer()).toHaveValue('keep me');
    expect(getComposer()).not.toBeDisabled();
  });

  it.each(['meshtastic', 'meshcore', 'meshcom'] as const)(
    'keeps %s channel send read-only until the live dump arrives, without blocking DMs',
    async (protocol) => {
      const user = userEvent.setup();
      const onSend = vi.fn().mockResolvedValue(undefined);
      const channelView = render(
        <ToastProvider>
          <ChatPanel
            {...baseProps}
            protocol={protocol}
            isConnected
            onSend={onSend}
            channelSendBlockedUntilDump
          />
        </ToastProvider>,
      );
      expect(getComposer()).toBeDisabled();
      expect(
        screen.getByText(/Waiting for this radio’s channel list — channel messages are read-only/),
      ).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Send' }));
      expect(onSend).not.toHaveBeenCalled();
      channelView.unmount();

      const dmOnSend = vi.fn().mockResolvedValue(undefined);
      render(
        <ToastProvider>
          <ChatPanel
            {...baseProps}
            protocol={protocol}
            isConnected
            onSend={dmOnSend}
            channelSendBlockedUntilDump
            initialDmTarget={2}
            nodes={
              new Map([
                [
                  2,
                  {
                    node_id: 2,
                    long_name: 'Bob',
                    short_name: 'Bob',
                    hw_model: '',
                    snr: 0,
                    battery: 0,
                    last_heard: Date.now(),
                    latitude: null,
                    longitude: null,
                  },
                ],
              ])
            }
          />
        </ToastProvider>,
      );
      expect(getComposer()).not.toBeDisabled();
    },
  );

  it('keeps MeshCore weather-view channel send read-only until the live dump arrives', async () => {
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <ChatPanel
          {...baseProps}
          protocol="meshcore"
          isConnected
          channelSendBlockedUntilDump
          messages={[
            makeMsg({
              sender_id: 7,
              sender_name: 'WxBot',
              payload: 'Good morning Visalia: Clear. 60F now. Hi 93/Lo 65',
              packetId: 11,
            }),
          ]}
        />
      </ToastProvider>,
    );
    await user.click(screen.getByRole('button', { name: /Weather view/ }));
    expect(getComposer()).toBeDisabled();
    expect(
      screen.getByText(/Waiting for this radio’s channel list — channel messages are read-only/),
    ).toBeInTheDocument();
    expect(
      screen.getByTitle('Wait for this radio’s channel list before sending on a channel.'),
    ).toBeDisabled();
  });

  it('preserves unsent input when switching channels', async () => {
    const user = userEvent.setup();
    localStorage.clear();
    render(
      <ToastProvider>
        <ChatPanel
          {...baseProps}
          protocol="meshtastic"
          channels={[
            { index: 0, name: 'General' },
            { index: 1, name: 'Admin' },
          ]}
        />
      </ToastProvider>,
    );
    const textarea = getComposer();
    await user.type(textarea, 'unsent draft');
    expect(textarea).toHaveValue('unsent draft');

    // Switch to channel 1 (second channel button)
    const channelButtons = screen.getAllByRole('button', { name: /General|Admin|ch0|ch1/i });
    const adminBtn = channelButtons.find((b) => /Admin|ch1|1/i.test(b.textContent ?? ''));
    if (adminBtn) {
      await user.click(adminBtn);
      expect(textarea).toHaveValue('');
      // Switch back
      const generalBtn = screen
        .getAllByRole('button')
        .find((b) => /General|ch0/i.test(b.textContent ?? ''));
      if (generalBtn) {
        await user.click(generalBtn);
        expect(textarea).toHaveValue('unsent draft');
      }
    }
  });
});

describe('ChatPanel — DM node info header', () => {
  it('shows battery and signal info when DM tab is active', async () => {
    const dmNode: MeshNode = {
      node_id: 2,
      long_name: 'Alice',
      short_name: 'A',
      hw_model: '',
      snr: 5,
      battery: 72,
      last_heard: Date.now() - 120_000,
      latitude: null,
      longitude: null,
    };
    render(
      <ToastProvider>
        <ChatPanel
          {...baseProps}
          protocol="meshtastic"
          nodes={new Map([[2, dmNode]])}
          messages={[makeMsg({ sender_id: 2, sender_name: 'Alice', payload: 'hi', to: 1 })]}
          initialDmTarget={2}
        />
      </ToastProvider>,
    );
    // The DM info bar should be visible once the DM tab auto-opens
    const infoBar = await screen.findByRole('status', { name: 'DM peer info' });
    expect(infoBar).toBeInTheDocument();
    expect(infoBar.textContent).toContain('72%');
    expect(infoBar.textContent).toContain('5');
  });

  it('shows correct last-heard time for meshcore (last_heard in seconds, not ms)', async () => {
    const twoMinutesAgoSec = Math.floor((Date.now() - 120_000) / 1000);
    const dmNode: MeshNode = {
      node_id: 2,
      long_name: 'Bob',
      short_name: 'B',
      hw_model: '',
      snr: 3,
      battery: 50,
      last_heard: twoMinutesAgoSec,
      latitude: null,
      longitude: null,
    };
    render(
      <ToastProvider>
        <ChatPanel
          {...baseProps}
          protocol="meshcore"
          nodes={new Map([[2, dmNode]])}
          messages={[makeMsg({ sender_id: 2, sender_name: 'Bob', payload: 'hey', to: 1 })]}
          initialDmTarget={2}
        />
      </ToastProvider>,
    );
    const infoBar = await screen.findByRole('status', { name: 'DM peer info' });
    // Should show "2m ago", not a wildly inflated day count
    expect(infoBar.textContent).toMatch(/\d+m ago/);
    expect(infoBar.textContent).not.toMatch(/\d{4,}d ago/);
  });
});

describe('ChatPanel — @mention autocomplete', () => {
  const aliceNode: MeshNode = {
    node_id: 2,
    long_name: 'Alice',
    short_name: 'Al',
    hw_model: '',
    snr: 0,
    battery: 0,
    last_heard: Date.now(),
    latitude: null,
    longitude: null,
  };

  it('shows autocomplete dropdown when @ is typed', async () => {
    render(
      <ToastProvider>
        <ChatPanel {...baseProps} protocol="meshtastic" nodes={new Map([[2, aliceNode]])} />
      </ToastProvider>,
    );
    const textarea = getComposer();
    // fireEvent.change gives us reliable selectionStart control
    fireEvent.change(textarea, { target: { value: '@' } });
    // After @ alone, candidates = all nodes; dropdown should appear
    const listbox = await screen.findByRole('listbox', { name: 'Mention suggestions' });
    expect(listbox).toBeInTheDocument();
  });

  it('inserts @[Name] token when dropdown option is clicked', async () => {
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <ChatPanel {...baseProps} protocol="meshtastic" nodes={new Map([[2, aliceNode]])} />
      </ToastProvider>,
    );
    const textarea = getComposer();
    fireEvent.change(textarea, { target: { value: '@Al' } });
    const option = await screen.findByRole('option');
    await user.click(option);
    // Value should contain @[ ... ] mention token (name is short_name for meshtastic)
    expect(textarea.value).toContain('@[');
  });
});

describe('ChatPanel — word filter toolbar', () => {
  it.each(['meshtastic', 'meshcore', 'reticulum'] as const)(
    'toggles word-filter settings from the toolbar icon (%s)',
    async (protocol) => {
      const user = userEvent.setup();
      render(
        <ToastProvider>
          <ChatPanel
            {...baseProps}
            protocol={protocol}
            {...(protocol === 'reticulum'
              ? { dmOnlyChat: true, ownNodeIds: [1], initialDmTarget: 2 }
              : {})}
          />
        </ToastProvider>,
      );
      const toolbarBtn = screen.getByRole('button', { name: 'Word filter' });
      expect(toolbarBtn).toHaveAttribute('aria-pressed', 'false');
      expect(screen.getByTestId('word-filter-settings')).not.toBeVisible();
      await user.click(toolbarBtn);
      expect(toolbarBtn).toHaveAttribute('aria-pressed', 'true');
      expect(screen.getByTestId('word-filter-settings')).toBeVisible();
      await user.click(toolbarBtn);
      expect(toolbarBtn).toHaveAttribute('aria-pressed', 'false');
      expect(screen.getByTestId('word-filter-settings')).not.toBeVisible();
    },
  );
});

describe('ChatPanel — channel security aria-label', () => {
  it('includes open-channel warning on the channel chip accessible name', () => {
    render(
      <ToastProvider>
        <ChatPanel
          {...baseProps}
          protocol="meshtastic"
          channelSecurityByIndex={
            new Map([
              [
                0,
                {
                  psk: new Uint8Array([1]),
                  uplinkEnabled: false,
                  positionPrecision: 0,
                },
              ],
            ])
          }
        />
      </ToastProvider>,
    );
    expect(
      screen.getByRole('button', { name: /Weak or open channel key on General/i }),
    ).toBeInTheDocument();
  });
});

describe('ChatPanel — jump to date', () => {
  it('shows date input when calendar button is clicked', async () => {
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <ChatPanel {...baseProps} />
      </ToastProvider>,
    );
    const calBtn = screen.getByLabelText('Jump to date');
    expect(screen.queryByLabelText('Jump to date', { selector: 'input' })).not.toBeInTheDocument();
    await user.click(calBtn);
    expect(screen.getByLabelText('Jump to date', { selector: 'input' })).toBeInTheDocument();
  });

  it('scrolls to matching day via scrollToIndex, not scrollIntoView', async () => {
    mockScrollToIndex.mockClear();
    const scrollIntoView = vi.fn();
    vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(scrollIntoView);
    const day = new Date(2026, 5, 10, 14, 0, 0);
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <ChatPanel
          {...baseProps}
          messages={[
            {
              sender_id: 2,
              sender_name: 'Alice',
              payload: 'June tenth',
              channel: 0,
              timestamp: day.getTime(),
              status: 'acked',
            },
          ]}
        />
      </ToastProvider>,
    );
    await user.click(screen.getByLabelText('Jump to date'));
    const input = screen.getByLabelText('Jump to date', { selector: 'input' });
    fireEvent.change(input, { target: { value: '2026-06-10' } });
    expect(mockScrollToIndex).toHaveBeenCalledWith(0, { align: 'start', behavior: 'smooth' });
    expect(scrollIntoView).not.toHaveBeenCalled();
  });
});

describe('ChatPanel — export chat', () => {
  it('calls window.electronAPI.chat.exportHistory for the selected channel', async () => {
    const user = userEvent.setup();
    const exportHistoryFn = vi
      .fn()
      .mockResolvedValue({ success: true, path: '/tmp/chat.jsonl', count: 1 });
    (window.electronAPI as any).chat = {
      exportHistory: exportHistoryFn,
      linkPreview: { fetch: vi.fn().mockResolvedValue(null) },
      outbox: {
        list: vi.fn().mockResolvedValue([]),
        add: vi.fn().mockResolvedValue(null),
        updateStatus: vi.fn().mockResolvedValue(undefined),
        remove: vi.fn().mockResolvedValue(undefined),
      },
    };

    render(
      <ToastProvider>
        <ChatPanel
          {...baseProps}
          identityId="mt-id"
          protocol="meshtastic"
          messages={[makeMsg({ payload: 'exported message' })]}
        />
      </ToastProvider>,
    );
    const exportBtn = screen.getByRole('button', { name: 'Export chat' });
    await user.click(exportBtn);
    expect(exportHistoryFn).toHaveBeenCalledWith(
      expect.objectContaining({
        protocol: 'meshtastic',
        identityId: 'mt-id',
        scope: { kind: 'channel', channel: 0 },
      }),
    );
  });

  it('falls back to the loaded window only when full-history export hits its budget', async () => {
    const user = userEvent.setup();
    const exportHistoryFn = vi.fn().mockResolvedValue({ success: false, reason: 'limit' });
    const exportFn = vi.fn().mockResolvedValue({ success: true, path: '/tmp/chat.txt' });
    (window.electronAPI as any).chat = {
      exportHistory: exportHistoryFn,
      export: exportFn,
      linkPreview: { fetch: vi.fn().mockResolvedValue(null) },
      outbox: {
        list: vi.fn().mockResolvedValue([]),
        add: vi.fn().mockResolvedValue(null),
        updateStatus: vi.fn().mockResolvedValue(undefined),
        remove: vi.fn().mockResolvedValue(undefined),
      },
    };

    render(
      <ToastProvider>
        <ChatPanel
          {...baseProps}
          identityId="mt-id"
          protocol="meshtastic"
          messages={[makeMsg({ payload: 'exported message' })]}
        />
      </ToastProvider>,
    );
    await user.click(screen.getByRole('button', { name: 'Export chat' }));
    await waitFor(() => {
      expect(exportFn).toHaveBeenCalled();
    });
  });

  it('surfaces empty-history and write failures without opening a second save dialog', async () => {
    const user = userEvent.setup();
    const exportHistoryFn = vi.fn().mockResolvedValue({ success: false, reason: 'empty' });
    const exportFn = vi.fn().mockResolvedValue({ success: true, path: '/tmp/chat.txt' });
    (window.electronAPI as any).chat = {
      exportHistory: exportHistoryFn,
      export: exportFn,
      linkPreview: { fetch: vi.fn().mockResolvedValue(null) },
      outbox: {
        list: vi.fn().mockResolvedValue([]),
        add: vi.fn().mockResolvedValue(null),
        updateStatus: vi.fn().mockResolvedValue(undefined),
        remove: vi.fn().mockResolvedValue(undefined),
      },
    };

    render(
      <ToastProvider>
        <ChatPanel
          {...baseProps}
          identityId="mt-id"
          protocol="meshtastic"
          messages={[makeMsg({ payload: 'exported message' })]}
        />
      </ToastProvider>,
    );
    await user.click(screen.getByRole('button', { name: 'Export chat' }));
    await waitFor(() => {
      expect(screen.getByText('Export failed')).toBeInTheDocument();
    });
    expect(exportFn).not.toHaveBeenCalled();

    exportHistoryFn.mockRejectedValueOnce(new Error('disk full'));
    await user.click(screen.getByRole('button', { name: 'Export chat' }));
    await waitFor(() => {
      expect(exportHistoryFn).toHaveBeenCalledTimes(2);
    });
    expect(exportFn).not.toHaveBeenCalled();
  });
});

describe('ChatPanel — draft restored on initial mount', () => {
  it('loads a previously saved draft for the initial view on mount', async () => {
    localStorage.clear();
    saveDraft('meshtastic', 'ch:0', 'persisted draft');

    render(
      <ToastProvider>
        <ChatPanel {...baseProps} protocol="meshtastic" />
      </ToastProvider>,
    );

    const textarea = await waitForComposer();
    expect(textarea).toHaveValue('persisted draft');

    localStorage.setItem(draftsStorageKey('meshtastic'), '{}');
  });
});

describe('ChatPanel — channel selection restored across reconnect', () => {
  it('restores the previously selected channel for this node on mount', async () => {
    localStorage.clear();
    saveActiveChannel('meshtastic', 1, 1); // baseProps.myNodeNum is 1; select channel index 1
    saveDraft('meshtastic', 'ch:1', 'admin draft'); // distinguishes which channel is active

    render(
      <ToastProvider>
        <ChatPanel
          {...baseProps}
          protocol="meshtastic"
          channels={[
            { index: 0, name: 'General' },
            { index: 1, name: 'Admin' },
          ]}
        />
      </ToastProvider>,
    );

    const textarea = await waitForComposer();
    expect(textarea).toHaveValue('admin draft');

    localStorage.setItem(draftsStorageKey('meshtastic'), '{}');
  });

  it('falls back to the default channel when the persisted selection belongs to a different node', async () => {
    localStorage.clear();
    saveActiveChannel('meshtastic', 999, 1); // a different node's saved selection
    saveDraft('meshtastic', 'ch:0', 'general draft');

    render(
      <ToastProvider>
        <ChatPanel
          {...baseProps}
          protocol="meshtastic"
          channels={[
            { index: 0, name: 'General' },
            { index: 1, name: 'Admin' },
          ]}
        />
      </ToastProvider>,
    );

    const textarea = await waitForComposer();
    expect(textarea).toHaveValue('general draft');

    localStorage.setItem(draftsStorageKey('meshtastic'), '{}');
  });

  it('restores a saved channel once myNodeNum becomes known after mount, without clobbering it', async () => {
    // ChatPanel mounts once per protocol tab and can do so before the radio finishes
    // connecting (myNodeNum still 0) — the restore must re-run once myNodeNum arrives,
    // and must not immediately overwrite the just-restored value with the pre-restore
    // default (regression: both the restore and the save effect fire on the same
    // myNodeNum-changing commit).
    localStorage.clear();
    saveActiveChannel('meshtastic', 1, 1); // saved from a prior session for node 1
    saveDraft('meshtastic', 'ch:1', 'admin draft');

    const channels = [
      { index: 0, name: 'General' },
      { index: 1, name: 'Admin' },
    ];

    const { rerender } = render(
      <ToastProvider>
        <ChatPanel {...baseProps} protocol="meshtastic" myNodeNum={0} channels={channels} />
      </ToastProvider>,
    );
    await waitForComposer();

    rerender(
      <ToastProvider>
        <ChatPanel {...baseProps} protocol="meshtastic" myNodeNum={1} channels={channels} />
      </ToastProvider>,
    );

    const textarea = await waitForComposer();
    await waitFor(() => {
      expect(textarea).toHaveValue('admin draft');
    });
    // The saved value must survive the restore — not get clobbered back to the default.
    expect(loadActiveChannelInitial('meshtastic', 1)).toBe(1);

    localStorage.setItem(draftsStorageKey('meshtastic'), '{}');
  });

  it("does not leak the previous node's channel into a different node's saved key on a live switch", async () => {
    // Regression (CodeRabbit, PR #858): switching from node A (has a saved
    // selection) to node B (no saved value yet) while ChatPanel stays mounted
    // must not persist A's channel under B's key — even though `channels` can
    // transiently still show A's stale, carried-forward list right after the
    // switch (see useMeshtasticRuntime's lastKnownChannelsRef).
    localStorage.clear();
    saveActiveChannel('meshtastic', 1, 1); // node 1 (A) previously selected Admin (index 1)

    const channels = [
      { index: 0, name: 'General' },
      { index: 1, name: 'Admin' },
    ];

    const { rerender } = render(
      <ToastProvider>
        <ChatPanel {...baseProps} protocol="meshtastic" myNodeNum={1} channels={channels} />
      </ToastProvider>,
    );
    await waitForComposer();

    // Switch to node 2 (B) while the panel stays mounted; channels prop still
    // shows A's list, as it would transiently during a live node switch.
    rerender(
      <ToastProvider>
        <ChatPanel {...baseProps} protocol="meshtastic" myNodeNum={2} channels={channels} />
      </ToastProvider>,
    );
    await waitForComposer();

    await waitFor(() => {
      expect(loadActiveChannelInitial('meshtastic', 2)).not.toBeNull();
    });
    expect(loadActiveChannelInitial('meshtastic', 2)).not.toBe(1); // A's index must not leak
    expect(loadActiveChannelInitial('meshtastic', 1)).toBe(1); // A's own saved value untouched
  });

  it("keeps node B's saved channel pending (not overwritten) while the list still belongs to node A, then restores it once B's real channels arrive", async () => {
    // Regression (CodeRabbit, PR #858 second pass): a saved value for the new
    // node/scope must not be treated as "nothing saved" just because the
    // current (stale, carried-forward) channels list doesn't contain it yet —
    // that previously forced a default selection and then persisted it,
    // clobbering the real saved value the moment it became visible.
    localStorage.clear();
    saveActiveChannel('meshtastic', 2, 2); // node B (2) previously selected channel index 2
    saveDraft('meshtastic', 'ch:2', 'node b draft');

    const staleChannelsFromNodeA = [
      { index: 0, name: 'General' },
      { index: 1, name: 'Admin' },
    ];

    const { rerender } = render(
      <ToastProvider>
        <ChatPanel
          {...baseProps}
          protocol="meshtastic"
          myNodeNum={1}
          channels={staleChannelsFromNodeA}
        />
      </ToastProvider>,
    );
    await waitForComposer();

    // Switch to node B; channels prop still shows A's stale list (no index 2).
    rerender(
      <ToastProvider>
        <ChatPanel
          {...baseProps}
          protocol="meshtastic"
          myNodeNum={2}
          channels={staleChannelsFromNodeA}
        />
      </ToastProvider>,
    );
    await waitForComposer();

    // While pending: must NOT have clobbered node B's saved value with a default.
    expect(loadActiveChannelInitial('meshtastic', 2)).toBe(2);

    // Node B's real channel list arrives.
    const realChannelsFromNodeB = [
      { index: 0, name: 'General' },
      { index: 2, name: 'Ops' },
    ];
    rerender(
      <ToastProvider>
        <ChatPanel
          {...baseProps}
          protocol="meshtastic"
          myNodeNum={2}
          channels={realChannelsFromNodeB}
        />
      </ToastProvider>,
    );

    const textarea = await waitForComposer();
    await waitFor(() => {
      expect(textarea).toHaveValue('node b draft');
    });
    expect(loadActiveChannelInitial('meshtastic', 2)).toBe(2);
  });

  it('stops waiting for a saved channel that no longer exists once the list stabilizes, so a later selection still saves', async () => {
    // Self-caught regression: without a bound on "pending", a saved channel
    // that's genuinely gone from this node's config (removed since the last
    // session) would leave restoration pending forever — and since saving is
    // suppressed while pending, that would silently disable persisting *any*
    // future selection for this node, not just fail to restore the old one.
    localStorage.clear();
    saveActiveChannel('meshtastic', 3, 99); // node 3 previously had channel 99 — no longer present

    const channelsAttempt1 = [
      { index: 0, name: 'General' },
      { index: 1, name: 'Admin' },
    ];
    const { rerender } = render(
      <ToastProvider>
        <ChatPanel {...baseProps} protocol="meshtastic" myNodeNum={3} channels={channelsAttempt1} />
      </ToastProvider>,
    );
    await waitForComposer();

    // Channel list re-renders with the same content (new array reference, same
    // indices) — simulates the list having settled without ever containing 99.
    const channelsAttempt2 = [
      { index: 0, name: 'General' },
      { index: 1, name: 'Admin' },
    ];
    rerender(
      <ToastProvider>
        <ChatPanel {...baseProps} protocol="meshtastic" myNodeNum={3} channels={channelsAttempt2} />
      </ToastProvider>,
    );
    await waitForComposer();

    // A later, deliberate channel pick must still get persisted — proves
    // saving isn't stuck suppressed forever.
    const user = userEvent.setup();
    const adminButton = screen
      .getAllByRole('button')
      .find((b) => /Admin/i.test(b.textContent ?? ''));
    expect(adminButton).toBeTruthy();
    if (adminButton) await user.click(adminButton);

    await waitFor(() => {
      expect(loadActiveChannelInitial('meshtastic', 3)).toBe(1); // Admin's index
    });
  });

  it('lets a manual channel click win over a still-pending restore, instead of being silently overwritten once it resolves', async () => {
    // Self-caught regression: if a restore is still pending (waiting for a
    // saved value to show up in `channels`) when the user manually picks a
    // *different* channel, the restore effect must not later fire and
    // silently override that manual pick once the saved value's channel
    // finally appears in the list.
    localStorage.clear();
    saveActiveChannel('meshtastic', 4, 2); // node 4 previously selected channel index 2

    const staleChannels = [
      { index: 0, name: 'General' },
      { index: 1, name: 'Admin' },
    ];
    // Mount on a different node first, then switch to node 4 while `channels`
    // still shows the stale list — the lazy initializer only runs at true
    // first mount, so this is what actually exercises the pending-restore
    // effect (mounting directly at myNodeNum=4 would resolve immediately via
    // the initializer instead, never engaging "pending" at all).
    const { rerender } = render(
      <ToastProvider>
        <ChatPanel {...baseProps} protocol="meshtastic" myNodeNum={1} channels={staleChannels} />
      </ToastProvider>,
    );
    await waitForComposer();
    rerender(
      <ToastProvider>
        <ChatPanel {...baseProps} protocol="meshtastic" myNodeNum={4} channels={staleChannels} />
      </ToastProvider>,
    );
    await waitForComposer();
    // Still pending: saved value (2) isn't in the current list yet.
    expect(loadActiveChannelInitial('meshtastic', 4)).toBe(2);

    // User manually picks Admin (1) while restoration is still pending.
    const user = userEvent.setup();
    const adminButton = screen
      .getAllByRole('button')
      .find((b) => /Admin/i.test(b.textContent ?? ''));
    expect(adminButton).toBeTruthy();
    if (adminButton) await user.click(adminButton);
    await waitFor(() => {
      expect(loadActiveChannelInitial('meshtastic', 4)).toBe(1);
    });

    // The saved value's channel (2) now shows up in the list — must NOT
    // silently override the user's manual pick.
    const realChannels = [
      { index: 0, name: 'General' },
      { index: 1, name: 'Admin' },
      { index: 2, name: 'Ops' },
    ];
    rerender(
      <ToastProvider>
        <ChatPanel {...baseProps} protocol="meshtastic" myNodeNum={4} channels={realChannels} />
      </ToastProvider>,
    );
    await waitForComposer();

    expect(loadActiveChannelInitial('meshtastic', 4)).toBe(1);
  });

  it('retries the restore once channels arrive, even when myNodeNum was already known at the very first mount', async () => {
    // Self-caught regression: myNodeNum and channels come from separate
    // packets, so channels can easily still be empty on the very first
    // render even though the node is already known. The restore-state ref's
    // initializer must not unconditionally mark that "resolved" — it has to
    // mirror whatever the lazy `channel` initializer actually found, or a
    // saved value that arrives moments later would never get retried.
    localStorage.clear();
    saveActiveChannel('meshtastic', 5, 3);
    saveDraft('meshtastic', 'ch:3', 'ops draft');

    const { rerender } = render(
      <ToastProvider>
        <ChatPanel {...baseProps} protocol="meshtastic" myNodeNum={5} channels={[]} />
      </ToastProvider>,
    );
    await waitForComposer();

    const realChannels = [
      { index: 0, name: 'General' },
      { index: 3, name: 'Ops' },
    ];
    rerender(
      <ToastProvider>
        <ChatPanel {...baseProps} protocol="meshtastic" myNodeNum={5} channels={realChannels} />
      </ToastProvider>,
    );

    const textarea = await waitForComposer();
    await waitFor(() => {
      expect(textarea).toHaveValue('ops draft');
    });
    expect(loadActiveChannelInitial('meshtastic', 5)).toBe(3);
  });

  it("does not leak a different node's leftover channel selection when giving up on a saved channel that no longer exists", async () => {
    // Self-caught regression: giving up on a saved-but-never-found channel
    // for a *different* scope must still reset away from the previous
    // scope's leftover selection — even when that leftover index happens to
    // also be "valid" in the new (now-stable) list, which is exactly what
    // the pre-existing clamp effect can't catch on its own.
    localStorage.clear();
    saveActiveChannel('meshtastic', 1, 1); // node 1 (A): selected Admin (index 1)
    saveActiveChannel('meshtastic', 2, 99); // node 2 (B): saved channel 99 — no longer exists

    const channelsWithAdmin = [
      { index: 0, name: 'General' },
      { index: 1, name: 'Admin' },
    ];
    const { rerender } = render(
      <ToastProvider>
        <ChatPanel
          {...baseProps}
          protocol="meshtastic"
          myNodeNum={1}
          channels={channelsWithAdmin}
        />
      </ToastProvider>,
    );
    await waitForComposer();

    // Switch to node B; its real list happens to also contain index 1
    // (Admin) — A's leftover selection — but never contains 99.
    rerender(
      <ToastProvider>
        <ChatPanel
          {...baseProps}
          protocol="meshtastic"
          myNodeNum={2}
          channels={[
            { index: 0, name: 'General' },
            { index: 1, name: 'Admin' },
          ]}
        />
      </ToastProvider>,
    );
    await waitForComposer();
    expect(loadActiveChannelInitial('meshtastic', 2)).toBe(99); // still pending, untouched

    // List "stabilizes" (same content, new array reference) without ever
    // containing 99 — give up.
    rerender(
      <ToastProvider>
        <ChatPanel
          {...baseProps}
          protocol="meshtastic"
          myNodeNum={2}
          channels={[
            { index: 0, name: 'General' },
            { index: 1, name: 'Admin' },
          ]}
        />
      </ToastProvider>,
    );
    await waitForComposer();

    await waitFor(() => {
      expect(loadActiveChannelInitial('meshtastic', 2)).not.toBe(1); // must not leak A's index
    });
    expect(loadActiveChannelInitial('meshtastic', 2)).toBe(0); // reset to default (General)
    expect(loadActiveChannelInitial('meshtastic', 1)).toBe(1); // A's own saved value untouched
  });
});

describe('ChatPanel — notification sound on new messages', () => {
  const playMock = vi.mocked(chatNotifications.playMessageNotification);
  const sirenMock = vi.mocked(chatNotifications.playMecpSiren);
  const easMock = vi.mocked(chatNotifications.playMecpEasAttention);

  beforeEach(() => {
    playMock.mockClear();
    sirenMock.mockClear();
    easMock.mockClear();
    localStorage.removeItem('mesh-client:notifMuted');
  });

  afterEach(() => {
    localStorage.removeItem('mesh-client:notifMuted');
  });

  it('does not play sound for messages already present at mount (e.g. after protocol switch)', async () => {
    // Message is in channel 1, but the default view starts on channel 0 — this is
    // exactly the case that would trigger the erroneous sound before the fix.
    const existingMsg = makeMsg({ sender_id: 2, channel: 1, isHistory: undefined });

    render(
      <ToastProvider>
        <ChatPanel {...baseProps} messages={[existingMsg]} isActive />
      </ToastProvider>,
    );

    await waitForComposer();
    expect(playMock).not.toHaveBeenCalled();
  });

  it('does not play sound when not on the chat panel (App owns that case)', async () => {
    const { rerender } = render(
      <ToastProvider>
        <ChatPanel {...baseProps} messages={[]} isActive={false} />
      </ToastProvider>,
    );

    await waitForComposer();
    playMock.mockClear();

    const newMsg = makeMsg({ sender_id: 2, channel: 0, isHistory: undefined });
    rerender(
      <ToastProvider>
        <ChatPanel {...baseProps} messages={[newMsg]} isActive={false} />
      </ToastProvider>,
    );

    await waitForComposer();
    expect(playMock).not.toHaveBeenCalled();
  });

  it('plays channel sound when active on a different channel view', async () => {
    const { rerender } = render(
      <ToastProvider>
        <ChatPanel {...baseProps} messages={[]} isActive />
      </ToastProvider>,
    );

    await waitForComposer();
    playMock.mockClear();

    const newMsg = makeMsg({ sender_id: 2, channel: 1, isHistory: undefined });
    rerender(
      <ToastProvider>
        <ChatPanel {...baseProps} messages={[newMsg]} isActive />
      </ToastProvider>,
    );

    await waitForComposer();
    expect(playMock).toHaveBeenCalledOnce();
    expect(playMock).toHaveBeenCalledWith('channel');
  });

  it('plays dm sound for incoming direct messages on another view', async () => {
    const { rerender } = render(
      <ToastProvider>
        <ChatPanel {...baseProps} messages={[]} isActive />
      </ToastProvider>,
    );

    await waitForComposer();
    playMock.mockClear();

    const newMsg = makeMsg({ sender_id: 2, to: 1, channel: 0, isHistory: undefined });
    rerender(
      <ToastProvider>
        <ChatPanel {...baseProps} messages={[newMsg]} isActive />
      </ToastProvider>,
    );

    await waitForComposer();
    expect(playMock).toHaveBeenCalledOnce();
    expect(playMock).toHaveBeenCalledWith('dm');
  });

  it('plays reply sound when a reply targets your message on another view', async () => {
    const user = userEvent.setup();
    const parent = makeMsg({ sender_id: 1, channel: 0, packetId: 100, timestamp: 500 });
    const { rerender } = render(
      <ToastProvider>
        <ChatPanel {...baseProps} messages={[parent]} isActive />
      </ToastProvider>,
    );

    await waitForComposer();
    const channelButtons = screen.getAllByRole('button', { name: /General|Admin|ch0|ch1/i });
    const adminBtn = channelButtons.find((b) => /Admin|ch1|1/i.test(b.textContent ?? ''));
    expect(adminBtn).toBeDefined();
    await user.click(adminBtn!);
    playMock.mockClear();

    const reply = makeMsg({ sender_id: 2, channel: 0, replyId: 100, timestamp: 1000 });
    rerender(
      <ToastProvider>
        <ChatPanel {...baseProps} messages={[parent, reply]} isActive />
      </ToastProvider>,
    );

    await waitForComposer();
    expect(playMock).toHaveBeenCalledOnce();
    expect(playMock).toHaveBeenCalledWith('reply');
  });

  it('does not play sound when notifMuted=1 in localStorage (global setting from AppPanel)', async () => {
    localStorage.setItem('mesh-client:notifMuted', '1');

    const { rerender } = render(
      <ToastProvider>
        <ChatPanel {...baseProps} messages={[]} isActive={false} />
      </ToastProvider>,
    );

    await waitForComposer();
    playMock.mockClear();

    const newMsg = makeMsg({ sender_id: 2, channel: 0, isHistory: undefined });
    rerender(
      <ToastProvider>
        <ChatPanel {...baseProps} messages={[newMsg]} isActive={false} />
      </ToastProvider>,
    );

    await waitForComposer();
    expect(playMock).not.toHaveBeenCalled();
  });

  it('plays MECP siren when focused on the receiving chat for severity 0', async () => {
    const { rerender } = render(
      <ToastProvider>
        <ChatPanel {...baseProps} messages={[]} isActive />
      </ToastProvider>,
    );

    await waitForComposer();
    playMock.mockClear();
    sirenMock.mockClear();

    const mecpMsg = makeMsg({
      sender_id: 2,
      channel: 0,
      payload: 'MECP/0/M01',
      packetId: 9001,
      isHistory: undefined,
    });
    rerender(
      <ToastProvider>
        <ChatPanel {...baseProps} messages={[mecpMsg]} isActive />
      </ToastProvider>,
    );

    await waitForComposer();
    expect(sirenMock).toHaveBeenCalledOnce();
    expect(playMock).not.toHaveBeenCalled();
  });

  it('plays EAS attention tone when focused on the receiving chat for severity 1', async () => {
    const { rerender } = render(
      <ToastProvider>
        <ChatPanel {...baseProps} messages={[]} isActive />
      </ToastProvider>,
    );

    await waitForComposer();
    playMock.mockClear();
    sirenMock.mockClear();
    easMock.mockClear();

    const mecpMsg = makeMsg({
      sender_id: 2,
      channel: 0,
      payload: 'MECP/1/T04',
      packetId: 9003,
      isHistory: undefined,
    });
    rerender(
      <ToastProvider>
        <ChatPanel {...baseProps} messages={[mecpMsg]} isActive />
      </ToastProvider>,
    );

    await waitForComposer();
    expect(easMock).toHaveBeenCalledOnce();
    expect(sirenMock).not.toHaveBeenCalled();
    expect(playMock).not.toHaveBeenCalled();
  });

  it('plays noticeable mecp tone when focused on the receiving chat for severity 3', async () => {
    const { rerender } = render(
      <ToastProvider>
        <ChatPanel {...baseProps} messages={[]} isActive />
      </ToastProvider>,
    );

    await waitForComposer();
    playMock.mockClear();
    sirenMock.mockClear();

    const mecpMsg = makeMsg({
      sender_id: 2,
      channel: 0,
      payload: 'MECP/3/L01',
      packetId: 9002,
      isHistory: undefined,
    });
    rerender(
      <ToastProvider>
        <ChatPanel {...baseProps} messages={[mecpMsg]} isActive />
      </ToastProvider>,
    );

    await waitForComposer();
    expect(playMock).toHaveBeenCalledWith('mecp');
    expect(sirenMock).not.toHaveBeenCalled();
  });
});

describe('ChatPanel reticulum dm-only chat', () => {
  const reticulumProps = {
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
    protocol: 'reticulum' as const,
    dmOnlyChat: true,
  };

  it.each(
    (['linux', 'darwin', 'win32'] as const).flatMap((platform) =>
      [false, true].flatMap((hasHistory) =>
        [false, true].map((readyMuted) => ({ platform, hasHistory, readyMuted })),
      ),
    ),
  )(
    'retains a closed DM mute through delayed discovery and failed writes on $platform (history: $hasHistory, ready peer muted: $readyMuted)',
    async ({ platform, hasHistory, readyMuted }) => {
      vi.mocked(window.electronAPI.getPlatform).mockReturnValue(platform);
      const telephony = 'ab'.repeat(16);
      const lxmf = 'cd'.repeat(16);
      const telephonyId = reticulumHashToNodeId(telephony);
      const lxmfId = reticulumHashToNodeId(lxmf);
      const identity = 'ef'.repeat(16);
      const readyOld = '34'.repeat(16);
      const readyNew = '56'.repeat(16);
      const readyOldId = reticulumHashToNodeId(readyOld);
      const readyNewId = reticulumHashToNodeId(readyNew);
      const dismissed = (id: number, readyId = readyNewId) =>
        JSON.stringify({ ...(hasHistory ? { [id]: 1 } : {}), [readyId]: 2 });
      const expectedMutes = (id: number) =>
        new Set([`dm:${id}`, ...(readyMuted ? [`dm:${readyNewId}`] : [])]);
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
      activity.set(readyOld, [
        {
          destination_hash: readyOld,
          aspect: LXST_TELEPHONY_ASPECT,
          identity_hash: '78'.repeat(16),
          last_seen: 1,
        },
      ]);
      activity.set(readyNew, [
        {
          destination_hash: readyNew,
          aspect: LXMF_DELIVERY_ASPECT,
          identity_hash: '78'.repeat(16),
          last_seen: 2,
        },
      ]);
      const readActivity = vi
        .spyOn(window.electronAPI.db, 'getReticulumIdentityActivity')
        .mockImplementation((hash) => Promise.resolve(activity.get(hash) ?? []));
      clearReticulumHashRegistry();
      registerReticulumDestinationHash(telephonyId, telephony);
      registerReticulumDestinationHash(readyOldId, readyOld);
      registerReticulumDestinationHash(readyNewId, readyNew);
      useReticulumIdentityStore.getState().setIdentity(null);
      localStorage.setItem(
        'mesh-client:dismissedDmTabs:reticulum',
        dismissed(telephonyId, readyOldId),
      );
      localStorage.setItem(
        'mesh-client:drafts:reticulum',
        JSON.stringify({ [`dm:${readyOldId}`]: 'ready peer draft' }),
      );
      localStorage.setItem(
        'mesh-client:starred:reticulum',
        JSON.stringify([
          {
            starId: 'ready-star',
            timestamp: 1,
            payload: 'ready peer star',
            sender_name: 'Ready',
            sender_id: readyOldId,
            viewKey: `dm:${readyOldId}`,
            channel: 0,
            to: null,
            starredAt: 1,
          },
        ]),
      );
      localStorage.setItem(
        'mesh-client:mutedViews:reticulum',
        JSON.stringify([`dm:${telephonyId}`, ...(readyMuted ? [`dm:${readyOldId}`] : [])]),
      );
      useReticulumIdentityActivityStore.setState({ byDestination: new Map() });
      const view = render(
        <ToastProvider>
          <ChatPanel {...reticulumProps} />
        </ToastProvider>,
      );
      try {
        await screen.findByRole('textbox', { name: 'Destination address' });
        act(() => {
          useReticulumIdentityActivityStore.setState({ byDestination: activity });
        });
        expect(localStorage.getItem('mesh-client:dismissedDmTabs:reticulum')).toBe(
          dismissed(telephonyId, readyMuted ? readyOldId : readyNewId),
        );
        expect(screen.queryByText(i18n.t('notificationPolicy.saveFailed'))).not.toBeInTheDocument();
        act(() => {
          useReticulumIdentityStore.getState().setIdentity({
            configured: true,
            identity_hash: '1'.repeat(32),
            lxmf_hash: '2'.repeat(32),
          });
        });
        expect(localStorage.getItem('mesh-client:dismissedDmTabs:reticulum')).toBe(
          dismissed(telephonyId),
        );
        expect(JSON.parse(localStorage.getItem('mesh-client:drafts:reticulum') ?? '{}')).toEqual({
          [`dm:${readyNewId}`]: 'ready peer draft',
        });
        expect(
          (
            JSON.parse(localStorage.getItem('mesh-client:starred:reticulum') ?? '[]') as {
              viewKey: string;
            }[]
          ).map((s) => s.viewKey),
        ).toEqual([`dm:${readyNewId}`]);
        const originalWrite = localStorage.setItem;
        const write = vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
          if (key === 'mesh-client:conversationMutes:v1') throw new Error('quota');
          originalWrite.call(localStorage, key, value);
        });
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        act(() => {
          registerReticulumDestinationHash(lxmfId, lxmf);
          useReticulumPeerStore.setState((state) => ({ peersRevision: state.peersRevision + 1 }));
        });
        expect(localStorage.getItem('mesh-client:dismissedDmTabs:reticulum')).toBe(
          dismissed(telephonyId),
        );
        expect(loadMutedViews('reticulum')).toEqual(expectedMutes(telephonyId));
        expect(screen.getByText(i18n.t('notificationPolicy.saveFailed'))).toBeInTheDocument();
        write.mockRestore();
        warn.mockRestore();
        act(() => {
          useReticulumPeerStore.setState((state) => ({ peersRevision: state.peersRevision + 1 }));
        });
        await waitFor(() => {
          expect(localStorage.getItem('mesh-client:dismissedDmTabs:reticulum')).toBe(
            dismissed(lxmfId),
          );
        });
        expect(loadMutedViews('reticulum')).toEqual(expectedMutes(lxmfId));
        fireEvent.change(screen.getByRole('textbox', { name: 'Destination address' }), {
          target: { value: lxmf },
        });
        fireEvent.click(screen.getByRole('button', { name: /^Open$/ }));
        await waitForComposer();
        expect(
          screen.getAllByRole('button', { name: 'Unmute this conversation' }).at(-1),
        ).toHaveAttribute('aria-pressed', 'true');
        expect(localStorage.getItem('mesh-client:conversationMutes:v1')).toContain(`dm:${lxmf}`);
      } finally {
        view.unmount();
        readActivity.mockRestore();
        clearReticulumHashRegistry();
        useReticulumIdentityStore.getState().setIdentity(null);
        useReticulumIdentityActivityStore.setState({ byDestination: new Map() });
      }
    },
  );

  it('opens DM via initialDmTarget instead of listing all contacts', async () => {
    const user = userEvent.setup();
    const peerId = 0xabc123;
    const onSend = vi.fn().mockResolvedValue(undefined);
    const nodes = new Map<number, MeshNode>([
      [
        peerId,
        {
          node_id: peerId,
          reticulum_destination_hash: 'deadbeef',
          long_name: 'Peer One',
          short_name: 'P1',
          hw_model: 'Reticulum',
          snr: 0,
          battery: 0,
          last_heard: Date.now(),
          latitude: null,
          longitude: null,
          favorited: false,
          source: 'rf',
        },
      ],
    ]);
    render(
      <ToastProvider>
        <ChatPanel {...reticulumProps} nodes={nodes} onSend={onSend} initialDmTarget={peerId} />
      </ToastProvider>,
    );
    expect(screen.getByRole('button', { name: 'Peer One' })).toBeInTheDocument();
    const input = await waitForComposer();
    await user.type(input, 'hello');
    await user.keyboard('{Enter}');
    await waitFor(() => {
      expect(onSend).toHaveBeenCalledWith('hello', 0, peerId, undefined);
    });
  });

  it('restores last-focused DM instead of the peer with the most history', async () => {
    const lastFocusedId = 0x201;
    const busierPeerId = 0x202;
    localStorage.setItem(
      'mesh-client:openDmTabs:reticulum',
      JSON.stringify([lastFocusedId, busierPeerId]),
    );
    localStorage.setItem('mesh-client:activeDm:reticulum', String(lastFocusedId));
    const nodes = new Map<number, MeshNode>([
      [
        lastFocusedId,
        {
          node_id: lastFocusedId,
          reticulum_destination_hash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
          long_name: 'Last Focused',
          short_name: 'LF',
          hw_model: 'Reticulum',
          snr: 0,
          battery: 0,
          last_heard: Date.now(),
          latitude: null,
          longitude: null,
          favorited: false,
          source: 'rf',
        },
      ],
      [
        busierPeerId,
        {
          node_id: busierPeerId,
          reticulum_destination_hash: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
          long_name: 'Busier Peer',
          short_name: 'BP',
          hw_model: 'Reticulum',
          snr: 0,
          battery: 0,
          last_heard: Date.now(),
          latitude: null,
          longitude: null,
          favorited: false,
          source: 'rf',
        },
      ],
    ]);
    const messages: ChatMessage[] = [
      {
        sender_id: lastFocusedId,
        sender_name: 'Last Focused',
        payload: 'one message',
        channel: 0,
        to: 1,
        reticulum_sender_hash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        timestamp: Date.now() - 1000,
        status: 'acked',
      },
      {
        sender_id: busierPeerId,
        sender_name: 'Busier Peer',
        payload: 'many one',
        channel: 0,
        to: 1,
        reticulum_sender_hash: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
        timestamp: Date.now() - 500,
        status: 'acked',
      },
      {
        sender_id: busierPeerId,
        sender_name: 'Busier Peer',
        payload: 'many two',
        channel: 0,
        to: 1,
        reticulum_sender_hash: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
        timestamp: Date.now() - 400,
        status: 'acked',
      },
      {
        sender_id: busierPeerId,
        sender_name: 'Busier Peer',
        payload: 'many three',
        channel: 0,
        to: 1,
        reticulum_sender_hash: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
        timestamp: Date.now() - 300,
        status: 'acked',
      },
    ];
    render(
      <ToastProvider>
        <ChatPanel {...reticulumProps} messages={messages} nodes={nodes} ownNodeIds={[1]} />
      </ToastProvider>,
    );
    await waitFor(() => {
      expect(screen.getByText('one message')).toBeInTheDocument();
    });
    expect(screen.queryByText('many one')).not.toBeInTheDocument();
    const lastFocusedBtn = screen.getByRole('button', {
      name: /^Last Focused(?: 1)?$/,
      pressed: true,
    });
    expect(lastFocusedBtn).toHaveAttribute('aria-pressed', 'true');
    expect(localStorage.getItem('mesh-client:activeDm:reticulum')).toBe(String(lastFocusedId));
  });

  it('wraps Reticulum DM pills in the channel row and preserves drafts, mute and close actions', async () => {
    const user = userEvent.setup();
    const peerIds = [0x101, 0x102, 0x103, 0x104, 0x105, 0x106];
    useReticulumIdentityStore
      .getState()
      .setIdentity({ configured: true, identity_hash: 'a'.repeat(32), lxmf_hash: 'b'.repeat(32) });
    for (const nodeId of peerIds)
      registerReticulumDestinationHash(
        nodeId,
        nodeId.toString(16).padStart(12, '0') + 'ab'.repeat(10),
      );
    localStorage.setItem('mesh-client:openDmTabs:reticulum', JSON.stringify(peerIds));
    const nodes = new Map<number, MeshNode>(
      peerIds.map((nodeId, index) => [
        nodeId,
        {
          node_id: nodeId,
          reticulum_destination_hash: nodeId.toString(16).padStart(12, '0') + 'ab'.repeat(10),
          long_name: `Peer ${index}`,
          short_name: `P${index}`,
          hw_model: 'Reticulum',
          snr: 0,
          battery: 0,
          last_heard: Date.now(),
          latitude: null,
          longitude: null,
          favorited: false,
          source: 'rf',
        },
      ]),
    );
    const { container } = render(
      <ToastProvider>
        <ChatPanel {...reticulumProps} nodes={nodes} />
      </ToastProvider>,
    );

    expect(screen.queryByRole('group', { name: 'Channels' })).not.toBeInTheDocument();

    const dmsList = screen.getByRole('region', { name: 'DMs' });
    expect(screen.queryByRole('button', { name: /All direct messages/ })).not.toBeInTheDocument();
    expect(dmsList.querySelectorAll('img')).toHaveLength(peerIds.length);

    const headerRow = dmsList.closest('.grid');
    expect(headerRow?.className).toMatch(/grid-cols-\[minmax\(0,1fr\)_auto\]/);

    const exportBtn = screen.getByRole('button', { name: 'Export chat' });
    const starredBtn = screen.getByRole('button', { name: 'Starred messages' });
    expect(dmsList.contains(exportBtn)).toBe(false);
    expect(dmsList.contains(starredBtn)).toBe(false);
    expect(headerRow?.contains(exportBtn)).toBe(true);
    expect(headerRow?.contains(starredBtn)).toBe(true);

    expect(screen.getByRole('button', { name: 'Peer 0' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Peer 5' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Peer 0' }));
    const composer = await waitForComposer();
    await user.type(composer, 'draft for first peer');
    await user.click(screen.getByRole('button', { name: 'Peer 5' }));
    expect(composer).toHaveValue('');
    await user.type(composer, 'draft for last peer');
    await user.click(screen.getByRole('button', { name: 'Peer 0' }));
    expect(composer).toHaveValue('draft for first peer');

    const lastPill = screen.getByRole('button', { name: 'Peer 5' }).parentElement!;
    await user.click(within(lastPill).getByRole('button', { name: 'Mute this conversation' }));
    expect(
      within(lastPill).getByRole('button', { name: 'Unmute this conversation' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Peer 0' })).toHaveAttribute('aria-pressed', 'true');
    expect(composer).toHaveValue('draft for first peer');
    await user.click(within(lastPill).getByRole('button', { name: 'Close DM tab' }));
    expect(screen.queryByRole('button', { name: 'Peer 5' })).not.toBeInTheDocument();
    expect(composer).toHaveValue('draft for first peer');

    hydrateAxeThemeColors(container);
    expect(await axe(dmsList)).toHaveNoViolations();
  });

  it('does not list node-map contacts without message history', () => {
    const peerId = 0xabc123;
    const nodes = new Map<number, MeshNode>([
      [
        peerId,
        {
          node_id: peerId,
          reticulum_destination_hash: 'deadbeef',
          long_name: 'Peer One',
          short_name: 'P1',
          hw_model: 'Reticulum',
          snr: 0,
          battery: 0,
          last_heard: Date.now(),
          latitude: null,
          longitude: null,
          favorited: false,
          source: 'rf',
        },
      ],
    ]);
    render(
      <ToastProvider>
        <ChatPanel {...reticulumProps} nodes={nodes} />
      </ToastProvider>,
    );
    expect(screen.queryByRole('button', { name: 'Peer One' })).not.toBeInTheDocument();
  });

  it('shows DM tab from message history and auto-focuses conversation', async () => {
    const peerId = parseInt('8fd7a9361aca', 16) >>> 0;
    const messages: ChatMessage[] = [
      {
        sender_id: peerId,
        sender_name: 'History Peer',
        payload: 'prior hello',
        channel: 0,
        to: 0,
        reticulum_sender_hash: '8fd7a9361aca00000000000000000000',
        timestamp: Date.now(),
        status: 'acked',
      },
    ];
    render(
      <ToastProvider>
        <ChatPanel {...reticulumProps} messages={messages} ownNodeIds={[1]} />
      </ToastProvider>,
    );
    expect(screen.getByText('prior hello')).toBeInTheDocument();
    const input = await waitForComposer();
    expect(input).not.toBeDisabled();
  }, 15_000);

  it('does not autofocus a self DM when inbound history has to=self', async () => {
    const peerHash = '8fd7a9361aca00000000000000000000';
    const peerId = parseInt(peerHash.slice(0, 12), 16) >>> 0;
    const selfHash = '368f994c056de0d8882855eb0d627497';
    const selfId = parseInt(selfHash.slice(0, 12), 16) >>> 0;
    localStorage.setItem(`mesh-client:openDmTabs:reticulum`, JSON.stringify([selfId]));
    const messages: ChatMessage[] = [
      {
        sender_id: peerId,
        sender_name: 'Other Peer',
        payload: 'hello from peer',
        channel: 0,
        to: selfId,
        reticulum_sender_hash: peerHash,
        timestamp: Date.now(),
        status: 'acked',
      },
    ];
    const selfNode: MeshNode = {
      node_id: selfId,
      reticulum_destination_hash: selfHash,
      long_name: 'Myself',
      short_name: 'ME',
      hw_model: 'Reticulum',
      snr: 0,
      battery: 0,
      last_heard: Date.now(),
      latitude: null,
      longitude: null,
      favorited: false,
      source: 'rf',
    };
    const peerNode: MeshNode = {
      node_id: peerId,
      reticulum_destination_hash: peerHash,
      long_name: 'Other Peer',
      short_name: 'OP',
      hw_model: 'Reticulum',
      snr: 0,
      battery: 0,
      last_heard: Date.now(),
      latitude: null,
      longitude: null,
      favorited: false,
      source: 'rf',
    };
    render(
      <ToastProvider>
        <ChatPanel
          {...reticulumProps}
          messages={messages}
          ownNodeIds={[selfId]}
          nodes={
            new Map([
              [selfId, selfNode],
              [peerId, peerNode],
            ])
          }
        />
      </ToastProvider>,
    );
    await waitFor(() => {
      expect(screen.getByText('hello from peer')).toBeInTheDocument();
    });
    expect(screen.queryByRole('button', { name: 'Myself' })).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Other Peer' }).length).toBeGreaterThanOrEqual(1);
    const openTabs = JSON.parse(
      localStorage.getItem('mesh-client:openDmTabs:reticulum') ?? '[]',
    ) as number[];
    expect(openTabs).not.toContain(selfId);
  });

  it('does not flash an inferred self DM while own identity is still unknown', async () => {
    const peerHash = '81bc0c0c5937ee0b750dbed29e744997';
    const peerId = parseInt(peerHash.slice(0, 12), 16) >>> 0;
    const selfHash = '8fd7a9361aca12360c7985bc934bdd20';
    const selfId = parseInt(selfHash.slice(0, 12), 16) >>> 0;
    const selfHexLabel = `!${(selfId >>> 0).toString(16).padStart(8, '0')}`;
    const messages: ChatMessage[] = [
      {
        sender_id: selfId,
        sender_name: 'NV0N',
        payload: 'outbound to peer',
        channel: 0,
        to: peerId,
        reticulum_sender_hash: selfHash,
        timestamp: Date.now() - 1000,
        status: 'acked',
      },
      {
        sender_id: peerId,
        sender_name: 'w0rmt',
        payload: 'inbound from peer',
        channel: 0,
        to: selfId,
        reticulum_sender_hash: peerHash,
        timestamp: Date.now(),
        status: 'acked',
      },
    ];
    const peerNode: MeshNode = {
      node_id: peerId,
      reticulum_destination_hash: peerHash,
      long_name: 'w0rmt',
      short_name: 'w0rm',
      hw_model: 'Reticulum',
      snr: 0,
      battery: 0,
      last_heard: Date.now(),
      latitude: null,
      longitude: null,
      favorited: false,
      source: 'rf',
    };
    const { rerender } = render(
      <ToastProvider>
        <ChatPanel
          {...reticulumProps}
          myNodeNum={0}
          ownNodeIds={[]}
          messages={messages}
          nodes={new Map([[peerId, peerNode]])}
        />
      </ToastProvider>,
    );
    expect(screen.queryByRole('button', { name: selfHexLabel })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'w0rmt' })).not.toBeInTheDocument();
    expect(screen.queryByText('outbound to peer')).not.toBeInTheDocument();
    expect(screen.queryByText('inbound from peer')).not.toBeInTheDocument();

    rerender(
      <ToastProvider>
        <ChatPanel
          {...reticulumProps}
          myNodeNum={selfId}
          ownNodeIds={[selfId]}
          messages={messages}
          nodes={new Map([[peerId, peerNode]])}
        />
      </ToastProvider>,
    );
    await waitFor(() => {
      expect(screen.getByText('inbound from peer')).toBeInTheDocument();
    });
    expect(screen.queryByRole('button', { name: selfHexLabel })).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'w0rmt' }).length).toBeGreaterThanOrEqual(1);
  });

  it('keeps explicitly opened DM tabs while own identity is still unknown', async () => {
    const peerHash = '81bc0c0c5937ee0b750dbed29e744997';
    const peerId = parseInt(peerHash.slice(0, 12), 16) >>> 0;
    localStorage.setItem('mesh-client:openDmTabs:reticulum', JSON.stringify([peerId]));
    const peerNode: MeshNode = {
      node_id: peerId,
      reticulum_destination_hash: peerHash,
      long_name: 'w0rmt',
      short_name: 'w0rm',
      hw_model: 'Reticulum',
      snr: 0,
      battery: 0,
      last_heard: Date.now(),
      latitude: null,
      longitude: null,
      favorited: false,
      source: 'rf',
    };
    render(
      <ToastProvider>
        <ChatPanel
          {...reticulumProps}
          myNodeNum={0}
          ownNodeIds={[]}
          nodes={new Map([[peerId, peerNode]])}
        />
      </ToastProvider>,
    );
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'w0rmt' })).toBeInTheDocument();
    });
  });

  it('prompts to select a DM when no contacts are known', async () => {
    render(
      <ToastProvider>
        <ChatPanel {...reticulumProps} />
      </ToastProvider>,
    );
    expect(
      screen.getByText(
        'No conversations yet — enter an address or open a contact from the Nodes tab.',
      ),
    ).toBeInTheDocument();
    const input = await waitForComposer();
    expect(input).toBeDisabled();
    expect(
      screen.getByPlaceholderText('Select a contact above to start a DM…'),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'Reticulum chat is direct message only. Pick a contact above, enter an address, or open one from the Nodes tab.',
      ),
    ).toBeInTheDocument();
  });

  it('opens DM tab when a valid destination hash is entered', async () => {
    const user = userEvent.setup();
    const hash = '368f994c056de0d8882855eb0d627497';
    const peerId = parseInt(hash.slice(0, 12), 16) >>> 0;
    const onSend = vi.fn().mockResolvedValue(undefined);
    render(
      <ToastProvider>
        <ChatPanel {...reticulumProps} onSend={onSend} />
      </ToastProvider>,
    );
    const addressInput = screen.getByLabelText('Destination address');
    await user.type(addressInput, hash);
    await user.click(screen.getByRole('button', { name: 'Open' }));
    const composer = await waitForComposer();
    expect(composer).not.toBeDisabled();
    await user.type(composer, 'hello');
    await user.keyboard('{Enter}');
    await waitFor(() => {
      expect(onSend).toHaveBeenCalledWith('hello', 0, peerId, undefined);
    });
  });

  it('shows validation error for invalid destination hash', async () => {
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <ChatPanel {...reticulumProps} />
      </ToastProvider>,
    );
    const addressInput = screen.getByLabelText('Destination address');
    await user.type(addressInput, 'not-a-valid-hash');
    await user.click(screen.getByRole('button', { name: 'Open' }));
    expect(
      screen.getByText('Enter a valid 32-character destination hash or lxmf:// address.'),
    ).toBeInTheDocument();
    const composer = await waitForComposer();
    expect(composer).toBeDisabled();
  });

  it('hides message history when no DM tab is selected', () => {
    const peerId = parseInt('8fd7a9361aca', 16) >>> 0;
    const messages: ChatMessage[] = [
      {
        sender_id: peerId,
        sender_name: 'History Peer',
        payload: 'prior hello',
        channel: 0,
        to: 0,
        reticulum_sender_hash: '8fd7a9361aca00000000000000000000',
        timestamp: Date.now(),
        status: 'acked',
      },
    ];
    localStorage.setItem(`mesh-client:dismissedDmTabs:reticulum`, JSON.stringify({ [peerId]: 1 }));
    render(
      <ToastProvider>
        <ChatPanel {...reticulumProps} messages={messages} ownNodeIds={[1]} />
      </ToastProvider>,
    );
    expect(screen.queryByText('prior hello')).not.toBeInTheDocument();
    expect(
      screen.getByText(
        'Reticulum chat is direct message only. Pick a contact above, enter an address, or open one from the Nodes tab.',
      ),
    ).toBeInTheDocument();
  });

  it('keeps closed DM tabs dismissed after remount', () => {
    const peerId = parseInt('8fd7a9361aca', 16) >>> 0;
    const messages: ChatMessage[] = [
      {
        sender_id: peerId,
        sender_name: 'History Peer',
        payload: 'prior hello',
        channel: 0,
        to: 0,
        reticulum_sender_hash: '8fd7a9361aca00000000000000000000',
        timestamp: Date.now(),
        status: 'acked',
      },
    ];
    localStorage.setItem(`mesh-client:openDmTabs:reticulum`, JSON.stringify([]));
    localStorage.setItem(`mesh-client:dismissedDmTabs:reticulum`, JSON.stringify({ [peerId]: 1 }));
    render(
      <ToastProvider>
        <ChatPanel {...reticulumProps} messages={messages} ownNodeIds={[1]} />
      </ToastProvider>,
    );
    expect(screen.queryByRole('button', { name: 'History Peer' })).not.toBeInTheDocument();
    expect(screen.queryByText('prior hello')).not.toBeInTheDocument();
  });

  it('probes path reachability when opening a DM with stack live', async () => {
    const hash = '368f994c056de0d8882855eb0d627497';
    probeReticulumPeerMock.mockResolvedValue({ ok: true, hops: 2 });
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <ChatPanel {...reticulumProps} reticulumStackLive />
      </ToastProvider>,
    );
    const addressInput = screen.getByLabelText('Destination address');
    await user.type(addressInput, hash);
    await user.click(screen.getByRole('button', { name: 'Open' }));
    await waitFor(() => {
      expect(probeReticulumPeerMock).toHaveBeenCalledWith(hash);
    });
    await waitFor(() => {
      expect(
        screen.getByRole('status', { name: 'Destination path is reachable' }),
      ).toBeInTheDocument();
    });
    expect(screen.getByText(/Path reachable/)).toBeInTheDocument();
  });

  it('shows unreachable path indicator when probe fails', async () => {
    const hash = '368f994c056de0d8882855eb0d627497';
    probeReticulumPeerMock.mockResolvedValue({ ok: false, error: 'timeout' });
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <ChatPanel {...reticulumProps} reticulumStackLive />
      </ToastProvider>,
    );
    const addressInput = screen.getByLabelText('Destination address');
    await user.type(addressInput, hash);
    await user.click(screen.getByRole('button', { name: 'Open' }));
    await waitFor(() => {
      expect(
        screen.getByRole('status', { name: 'Destination path is not reachable' }),
      ).toBeInTheDocument();
    });
    expect(screen.getByText('No path')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Request Reticulum path to this destination' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', {
        name: 'Probe Reticulum path reachability for this destination',
      }),
    ).toBeInTheDocument();
  });

  it('requests path and re-probes from DM path actions', async () => {
    const hash = '368f994c056de0d8882855eb0d627497';
    probeReticulumPeerMock
      .mockResolvedValueOnce({ ok: false, error: 'timeout' })
      .mockResolvedValueOnce({ ok: true, hops: 2 });
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <ChatPanel {...reticulumProps} reticulumStackLive />
      </ToastProvider>,
    );
    const addressInput = screen.getByLabelText('Destination address');
    await user.type(addressInput, hash);
    await user.click(screen.getByRole('button', { name: 'Open' }));
    await waitFor(() => {
      expect(screen.getByText('No path')).toBeInTheDocument();
    });
    await user.click(
      screen.getByRole('button', { name: 'Request Reticulum path to this destination' }),
    );
    await waitFor(() => {
      expect(requestReticulumPeerPathMock).toHaveBeenCalledWith(hash);
    });
    await waitFor(() => {
      expect(
        screen.getByRole('status', { name: 'Destination path is reachable' }),
      ).toBeInTheDocument();
    });
    expect(refreshReticulumPeersFromSidecarMock).toHaveBeenCalled();
  });

  it('probes and toasts from DM Probe action', async () => {
    const hash = '368f994c056de0d8882855eb0d627497';
    probeReticulumPeerMock
      .mockResolvedValueOnce({ ok: false, error: 'timeout' })
      .mockResolvedValueOnce({ ok: true, hops: 2 });
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <ChatPanel {...reticulumProps} reticulumStackLive />
      </ToastProvider>,
    );
    const addressInput = screen.getByLabelText('Destination address');
    await user.type(addressInput, hash);
    await user.click(screen.getByRole('button', { name: 'Open' }));
    await waitFor(() => {
      expect(screen.getByText('No path')).toBeInTheDocument();
    });
    await user.click(
      screen.getByRole('button', {
        name: 'Probe Reticulum path reachability for this destination',
      }),
    );
    await waitFor(() => {
      expect(probeReticulumPeerMock).toHaveBeenCalledTimes(2);
    });
    expect(probeReticulumPeerMock).toHaveBeenLastCalledWith(hash);
    await waitFor(() => {
      expect(screen.getByText(/Probe OK/)).toBeInTheDocument();
    });
    await waitFor(() => {
      expect(
        screen.getByRole('status', { name: 'Destination path is reachable' }),
      ).toBeInTheDocument();
    });
    expect(refreshReticulumPeersFromSidecarMock).toHaveBeenCalled();
  });

  it('manual Probe failure toasts and settles unreachable without refreshing peers', async () => {
    const hash = '368f994c056de0d8882855eb0d627497';
    probeReticulumPeerMock
      .mockResolvedValueOnce({ ok: true, hops: 1 })
      .mockResolvedValueOnce({ ok: false, error: 'timeout' });
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <ChatPanel {...reticulumProps} reticulumStackLive />
      </ToastProvider>,
    );
    const addressInput = screen.getByLabelText('Destination address');
    await user.type(addressInput, hash);
    await user.click(screen.getByRole('button', { name: 'Open' }));
    await waitFor(() => {
      expect(
        screen.getByRole('status', { name: 'Destination path is reachable' }),
      ).toBeInTheDocument();
    });
    refreshReticulumPeersFromSidecarMock.mockClear();
    await user.click(
      screen.getByRole('button', {
        name: 'Probe Reticulum path reachability for this destination',
      }),
    );
    await waitFor(() => {
      expect(screen.getByText(/Probe failed/)).toBeInTheDocument();
    });
    await waitFor(() => {
      expect(screen.getByText('No path')).toBeInTheDocument();
    });
    expect(refreshReticulumPeersFromSidecarMock).not.toHaveBeenCalled();
  });

  it('manual Probe when sidecar is down shows start-stack toast and does not call /probe', async () => {
    const hash = '368f994c056de0d8882855eb0d627497';
    probeReticulumPeerMock.mockResolvedValueOnce({ ok: true, hops: 1 });
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <ChatPanel {...reticulumProps} reticulumStackLive />
      </ToastProvider>,
    );
    const addressInput = screen.getByLabelText('Destination address');
    await user.type(addressInput, hash);
    await user.click(screen.getByRole('button', { name: 'Open' }));
    await waitFor(() => {
      expect(
        screen.getByRole('button', {
          name: 'Probe Reticulum path reachability for this destination',
        }),
      ).toBeInTheDocument();
    });
    const probeCallsAfterAuto = probeReticulumPeerMock.mock.calls.length;
    isReticulumSidecarRunningMock.mockResolvedValue(false);
    await user.click(
      screen.getByRole('button', {
        name: 'Probe Reticulum path reachability for this destination',
      }),
    );
    await waitFor(() => {
      expect(screen.getByText(/Start the stack/i)).toBeInTheDocument();
    });
    expect(probeReticulumPeerMock).toHaveBeenCalledTimes(probeCallsAfterAuto);
  });

  it('disables path/probe actions while a manual Probe is in flight', async () => {
    const hash = '368f994c056de0d8882855eb0d627497';
    let resolveManual!: (value: { ok: boolean; hops?: number }) => void;
    const manual = new Promise<{ ok: boolean; hops?: number }>((resolve) => {
      resolveManual = resolve;
    });
    probeReticulumPeerMock.mockResolvedValueOnce({ ok: true, hops: 1 }).mockReturnValueOnce(manual);
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <ChatPanel {...reticulumProps} reticulumStackLive />
      </ToastProvider>,
    );
    const addressInput = screen.getByLabelText('Destination address');
    await user.type(addressInput, hash);
    await user.click(screen.getByRole('button', { name: 'Open' }));
    const probeBtnName = 'Probe Reticulum path reachability for this destination';
    const pathBtnName = 'Request Reticulum path to this destination';
    await waitFor(() => {
      expect(screen.getByRole('button', { name: probeBtnName })).toBeEnabled();
    });
    await user.click(screen.getByRole('button', { name: probeBtnName }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: probeBtnName })).toBeDisabled();
      expect(screen.getByRole('button', { name: pathBtnName })).toBeDisabled();
    });
    resolveManual({ ok: true, hops: 2 });
    await waitFor(() => {
      expect(screen.getByRole('button', { name: probeBtnName })).toBeEnabled();
    });
  }, 15_000);

  it('does not probe when reticulum stack is not live', async () => {
    const hash = '368f994c056de0d8882855eb0d627497';
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <ChatPanel {...reticulumProps} reticulumStackLive={false} />
      </ToastProvider>,
    );
    const addressInput = screen.getByLabelText('Destination address');
    await user.type(addressInput, hash);
    await user.click(screen.getByRole('button', { name: 'Open' }));
    await waitForComposer();
    expect(probeReticulumPeerMock).not.toHaveBeenCalled();
    expect(screen.queryByText('No path')).not.toBeInTheDocument();
    expect(screen.queryByText(/Path reachable/)).not.toBeInTheDocument();
  });

  it('opens peer detail via onPeerClick when sender name is clicked', async () => {
    const user = userEvent.setup();
    const peerHash = '8fd7a9361aca00000000000000000000';
    const peerId = parseInt(peerHash.slice(0, 12), 16) >>> 0;
    const onNodeClick = vi.fn();
    const onPeerClick = vi.fn();
    const messages: ChatMessage[] = [
      {
        sender_id: peerId,
        sender_name: '98046ee20235',
        payload: 'hello peer detail',
        channel: 0,
        to: 0,
        reticulum_sender_hash: peerHash,
        timestamp: Date.now(),
        status: 'acked',
      },
    ];
    render(
      <ToastProvider>
        <ChatPanel
          {...reticulumProps}
          messages={messages}
          ownNodeIds={[1]}
          onNodeClick={onNodeClick}
          onPeerClick={onPeerClick}
        />
      </ToastProvider>,
    );
    await user.click(screen.getByRole('button', { name: '98046ee20235' }));
    expect(onPeerClick).toHaveBeenCalledExactlyOnceWith(peerHash);
    expect(onNodeClick).not.toHaveBeenCalled();
  });

  it('shows LXMFace on DM tab and sender row when destination hash is known', () => {
    const peerHash = 'a7b3c9d1e5f20681943ab2de77fc8e01';
    const peerId = parseInt(peerHash.slice(0, 12), 16) >>> 0;
    const nodes = new Map<number, MeshNode>([
      [
        peerId,
        {
          node_id: peerId,
          reticulum_destination_hash: peerHash,
          long_name: 'Face Peer',
          short_name: 'FP',
          hw_model: 'Reticulum',
          snr: 0,
          battery: 0,
          last_heard: Date.now(),
          latitude: null,
          longitude: null,
          favorited: false,
          source: 'rf',
        },
      ],
    ]);
    const messages: ChatMessage[] = [
      {
        sender_id: peerId,
        sender_name: 'Face Peer',
        payload: 'with face',
        channel: 0,
        to: 1,
        reticulum_sender_hash: peerHash,
        timestamp: Date.now(),
        status: 'acked',
      },
    ];
    const { container } = render(
      <ToastProvider>
        <ChatPanel
          {...reticulumProps}
          nodes={nodes}
          messages={messages}
          ownNodeIds={[1]}
          initialDmTarget={peerId}
          onPeerClick={vi.fn()}
        />
      </ToastProvider>,
    );
    const faceImgs = container.querySelectorAll('img[src^="data:image/svg+xml"]');
    expect(faceImgs.length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByRole('button', { name: 'Face Peer' }).length).toBeGreaterThanOrEqual(1);
    expect(
      screen.getByRole('button', { name: /Open peer details for Face Peer/i }),
    ).toBeInTheDocument();
  });

  it('opens peer detail from DM header Peer details control', async () => {
    const user = userEvent.setup();
    const peerHash = 'a7b3c9d1e5f20681943ab2de77fc8e01';
    const peerId = parseInt(peerHash.slice(0, 12), 16) >>> 0;
    const onPeerClick = vi.fn();
    const nodes = new Map<number, MeshNode>([
      [
        peerId,
        {
          node_id: peerId,
          reticulum_destination_hash: peerHash,
          long_name: 'Detail Peer',
          short_name: 'DP',
          hw_model: 'Reticulum',
          snr: 0,
          battery: 0,
          last_heard: Date.now(),
          latitude: null,
          longitude: null,
          favorited: false,
          source: 'rf',
        },
      ],
    ]);
    render(
      <ToastProvider>
        <ChatPanel
          {...reticulumProps}
          nodes={nodes}
          initialDmTarget={peerId}
          onPeerClick={onPeerClick}
        />
      </ToastProvider>,
    );
    await user.click(screen.getByRole('button', { name: /Open peer details for Detail Peer/i }));
    expect(onPeerClick).toHaveBeenCalledExactlyOnceWith(peerHash);
  });

  it('orders DM header as status → last heard → peer details → Probe → Path → Call → Send file', async () => {
    const hash = '368f994c056de0d8882855eb0d627497';
    const peerId = parseInt(hash.slice(0, 12), 16) >>> 0;
    probeReticulumPeerMock.mockResolvedValue({ ok: true, hops: 2 });
    const onPeerClick = vi.fn();
    const nodes = new Map<number, MeshNode>([
      [
        peerId,
        {
          node_id: peerId,
          reticulum_destination_hash: hash,
          long_name: 'Order Peer',
          short_name: 'OP',
          hw_model: 'Reticulum',
          snr: 0,
          battery: 0,
          last_heard: Date.now(),
          hops_away: 2,
          latitude: null,
          longitude: null,
          favorited: false,
          source: 'rf',
        },
      ],
    ]);
    const precedes = (a: Element, b: Element) =>
      Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

    render(
      <ToastProvider>
        <ChatPanel
          {...reticulumProps}
          nodes={nodes}
          initialDmTarget={peerId}
          reticulumStackLive
          onPeerClick={onPeerClick}
          hasLxstVoice
          hasRncpTransfer
        />
      </ToastProvider>,
    );

    const pathStatus = await screen.findByRole('status', {
      name: 'Destination path is reachable',
    });
    const peerInfo = screen.getByRole('status', { name: 'DM peer info' });
    const peerDetails = screen.getByRole('button', {
      name: /Open peer details for Order Peer/i,
    });
    const probe = screen.getByRole('button', {
      name: 'Probe Reticulum path reachability for this destination',
    });
    const path = screen.getByRole('button', {
      name: 'Request Reticulum path to this destination',
    });
    const call = screen.getByRole('button', { name: /start lxst voice call/i });
    const sendFile = screen.getByRole('button', { name: /Send file to Order Peer via rncp/i });

    expect(precedes(pathStatus, peerInfo)).toBe(true);
    expect(precedes(peerInfo, peerDetails)).toBe(true);
    expect(precedes(peerDetails, probe)).toBe(true);
    expect(precedes(probe, path)).toBe(true);
    expect(precedes(path, call)).toBe(true);
    expect(precedes(call, sendFile)).toBe(true);

    expect(peerDetails.className).toContain('bg-sidebar-active-bg');
    expect(peerDetails.className).toContain('border-secondary-dark');
    expect(peerDetails.className).not.toContain('border-cyan-500/35');
    expect(peerDetails.className).not.toContain('rounded-full');
    expect(call.className).toContain('bg-sidebar-active-bg');
    expect(call.className).toContain('border-secondary-dark');
    expect(call.className).not.toContain('border-cyan-500/35');
    expect(call.querySelector('svg.text-cyan-400')).toBeTruthy();
    expect(call.className).not.toContain('ml-2');
    expect(
      screen.queryByText(/LXST voice needs a peer running LXST telephony/i),
    ).not.toBeInTheDocument();
  });

  it('prefers custom Lucide appearance over LXMFace on DM tab', () => {
    const peerHash = 'ffffffffffffffffffffffffffffffff';
    const peerId = parseInt(peerHash.slice(0, 12), 16) >>> 0;
    useReticulumPeerStore.setState({
      peerAppearanceByHash: new Map([[peerHash, { icon_name: 'star', icon_color: 'cyan' }]]),
    });
    const nodes = new Map<number, MeshNode>([
      [
        peerId,
        {
          node_id: peerId,
          reticulum_destination_hash: peerHash,
          long_name: 'Star Peer',
          short_name: 'SP',
          hw_model: 'Reticulum',
          snr: 0,
          battery: 0,
          last_heard: Date.now(),
          latitude: null,
          longitude: null,
          favorited: false,
          source: 'rf',
        },
      ],
    ]);
    const { container } = render(
      <ToastProvider>
        <ChatPanel {...reticulumProps} nodes={nodes} initialDmTarget={peerId} />
      </ToastProvider>,
    );
    const tabBtn = screen.getByRole('button', { name: 'Star Peer' });
    expect(tabBtn.querySelector('img')).toBeNull();
    expect(tabBtn.querySelector('svg')).toBeTruthy();
    expect(container.querySelector('img[src^="data:image/svg+xml"]')).toBeNull();
  });

  it('does not call onNodeClick or onPeerClick when Reticulum sender hash cannot be resolved', async () => {
    const user = userEvent.setup();
    const peerId = 0xabcdef01;
    const onNodeClick = vi.fn();
    const onPeerClick = vi.fn();
    const messages: ChatMessage[] = [
      {
        sender_id: peerId,
        sender_name: 'Unknown Peer',
        payload: 'no hash here',
        channel: 0,
        to: peerId,
        timestamp: Date.now(),
        status: 'acked',
      },
    ];
    render(
      <ToastProvider>
        <ChatPanel
          {...reticulumProps}
          messages={messages}
          ownNodeIds={[1]}
          initialDmTarget={peerId}
          onNodeClick={onNodeClick}
          onPeerClick={onPeerClick}
        />
      </ToastProvider>,
    );
    await user.click(screen.getByRole('button', { name: 'Unknown Peer' }));
    expect(onPeerClick).not.toHaveBeenCalled();
    expect(onNodeClick).not.toHaveBeenCalled();
  });
});

describe('ChatPanel — Option B bubbles and toolbar', () => {
  it('draws own messages with the outgoing tokens and others with the incoming tokens', async () => {
    const now = Date.now();
    render(
      <ToastProvider>
        <ChatPanel
          {...baseProps}
          messages={[
            makeMsg({ sender_id: 2, payload: 'from alice', timestamp: now }),
            makeMsg({ sender_id: 1, sender_name: 'Me', payload: 'from me', timestamp: now + 1 }),
          ]}
        />
      </ToastProvider>,
    );
    const incoming = (await screen.findByText('from alice')).closest('.rounded-xl');
    const outgoing = screen.getByText('from me').closest('.rounded-xl');
    expect(incoming?.className).toContain('bg-chat-incoming-bg');
    expect(incoming?.className).toContain('rounded-tl-sm');
    expect(outgoing?.className).toContain('bg-chat-outgoing-bg');
    expect(outgoing?.className).toContain('border-chat-outgoing-border');
    expect(outgoing?.className).toContain('rounded-tr-sm');
    for (const bubble of [incoming, outgoing]) {
      expect(bubble?.className).not.toMatch(/purple|blue-/);
    }
  });

  it('draws a MeshCom from:0 optimistic row on the outgoing side', async () => {
    render(
      <ToastProvider>
        <ChatPanel
          {...baseProps}
          protocol="meshcom"
          messages={[
            makeMsg({ sender_id: 0, sender_name: '', payload: 'from me', timestamp: Date.now() }),
          ]}
        />
      </ToastProvider>,
    );
    const outgoing = (await screen.findByText('from me')).closest('.rounded-xl');
    expect(outgoing?.className).toContain('bg-chat-outgoing-bg');
    expect(outgoing?.className).toContain('rounded-tr-sm');
  });

  it('adds extra space where the sender changes', async () => {
    const now = Date.now();
    render(
      <ToastProvider>
        <ChatPanel
          {...baseProps}
          messages={[
            makeMsg({ sender_id: 2, payload: 'alice one', timestamp: now }),
            makeMsg({ sender_id: 2, payload: 'alice two', timestamp: now + 1 }),
            makeMsg({ sender_id: 3, payload: 'bob one', timestamp: now + 2 }),
            makeMsg({ sender_id: 1, sender_name: 'Me', payload: 'from me', timestamp: now + 3 }),
          ]}
        />
      </ToastProvider>,
    );
    const row = (text: string) => screen.getByText(text).closest('[data-index]');
    await screen.findByText('bob one');
    expect(row('alice one')?.className).toContain('pb-1');
    expect(row('alice two')?.className).toContain('pb-3');
    expect(row('bob one')?.className).toContain('pb-3');
  });

  it('shows sender initials beside incoming messages only, once per run in compact mode', async () => {
    const now = Date.now();
    const { container } = render(
      <ToastProvider>
        <ChatPanel
          {...baseProps}
          compactMode
          messages={[
            makeMsg({ sender_id: 2, sender_name: 'Trail Dave', payload: 'first', timestamp: now }),
            makeMsg({
              sender_id: 2,
              sender_name: 'Trail Dave',
              payload: 'second',
              timestamp: now + 1_000,
            }),
            makeMsg({ sender_id: 1, sender_name: 'Me', payload: 'mine', timestamp: now + 2_000 }),
          ]}
        />
      </ToastProvider>,
    );
    await screen.findByText('second');
    const avatars = Array.from(container.querySelectorAll('[data-chat-avatar]'));
    expect(avatars.map((el) => el.getAttribute('data-chat-avatar'))).toEqual(['sender', 'spacer']);
    expect(avatars[0]).toHaveTextContent('TD');
    expect(avatars[0]).toHaveAttribute('aria-hidden', 'true');
    const own = screen.getByText('mine').closest('[data-chat-message-key]');
    expect(own?.querySelector('[data-chat-avatar]')).toBeNull();
  });

  it('shows the leading emoji of a sender name in the avatar instead of initials', async () => {
    const { container } = render(
      <ToastProvider>
        <ChatPanel
          {...baseProps}
          messages={[makeMsg({ sender_id: 2, sender_name: '🐻MEGABEAR β', payload: 'hi' })]}
        />
      </ToastProvider>,
    );
    await screen.findByText('hi');
    const avatar = container.querySelector('[data-chat-avatar="sender"]');
    expect(avatar).toHaveTextContent('🐻');
    expect(avatar).not.toHaveTextContent('MB');
  });

  it('lets incoming and own bubbles use 80% of a wide window, with no rem cap', async () => {
    const now = Date.now();
    render(
      <ToastProvider>
        <ChatPanel
          {...baseProps}
          messages={[
            makeMsg({ sender_id: 2, sender_name: 'Ridge Fox', payload: 'in', timestamp: now }),
            makeMsg({ sender_id: 1, sender_name: 'Me', payload: 'out', timestamp: now + 1 }),
          ]}
        />
      </ToastProvider>,
    );
    await screen.findByText('out');
    for (const text of ['in', 'out']) {
      const row = Array.from(
        screen.getByText(text).closest('[data-chat-message-key]')?.querySelectorAll('div') ?? [],
      ).find((el) => el.classList.contains('group/msg'));
      expect(row?.classList.contains('sm:max-w-[80%]')).toBe(true);
      expect(row?.className).not.toMatch(/rem\)/);
    }
  });

  it('has no axe violations with incoming, own and reply bubbles', async () => {
    const now = Date.now();
    const { container } = render(
      <ToastProvider>
        <ChatPanel
          {...baseProps}
          messages={[
            makeMsg({ sender_id: 2, sender_name: 'Ridge Fox', payload: 'hello', timestamp: now }),
            makeMsg({ sender_id: 1, sender_name: 'Me', payload: 'hi back', timestamp: now + 1 }),
          ]}
        />
      </ToastProvider>,
    );
    await screen.findByText('hi back');
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('keeps MECP severity tones ahead of the outgoing tone', async () => {
    const { container } = render(
      <ToastProvider>
        <ChatPanel
          {...baseProps}
          messages={[makeMsg({ sender_id: 1, sender_name: 'Me', payload: 'MECP/0/B01 M01' })]}
        />
      </ToastProvider>,
    );
    await waitFor(() => {
      expect(container.querySelector('.rounded-xl.bg-red-900\\/30')).not.toBeNull();
    });
    expect(container.querySelector('.bg-chat-outgoing-bg')).toBeNull();
  });

  it('groups the conversation tools in one labeled toolbar group', async () => {
    render(
      <ToastProvider>
        <ChatPanel {...baseProps} messages={[makeMsg({ payload: 'hello' })]} />
      </ToastProvider>,
    );
    const group = await screen.findByRole('group', { name: 'Conversation tools' });
    for (const name of ['Jump to date', 'Search messages', 'Starred messages']) {
      expect(within(group).getByRole('button', { name })).toBeInTheDocument();
    }
  });

  it.each(['meshtastic', 'meshcore', 'reticulum'] as const)(
    'keeps DM ordering in the toolbar without a visible heading on %s',
    async (protocol) => {
      const { rerender } = render(
        <ToastProvider>
          <ChatPanel {...baseProps} protocol={protocol} />
        </ToastProvider>,
      );
      const tools = await screen.findByRole('group', { name: 'Conversation tools' });
      const dmTools = within(tools).getByRole('group', { name: 'DMs' });
      expect(within(dmTools).getByRole('button', { name: 'Order chats' })).toBeDisabled();
      expect(screen.queryByText('DMs', { exact: true })).not.toBeInTheDocument();
      localStorage.setItem(`mesh-client:openDmTabs:${protocol}`, '[42,43]');
      rerender(
        <ToastProvider>
          <ChatPanel key="populated" {...baseProps} protocol={protocol} />
        </ToastProvider>,
      );
      const populatedTools = within(
        screen.getByRole('group', { name: 'Conversation tools' }),
      ).getByRole('group', { name: 'DMs' });
      const order = within(populatedTools).getByRole('button', { name: 'Order chats' });
      expect(order).toBeEnabled();
      expect(order).toHaveAttribute('title', 'Order chats: DMs');
      order.focus();
      await userEvent.setup().keyboard('{Enter}');
      expect(await screen.findByRole('dialog', { name: 'Order chats' })).toBeVisible();
      expect(screen.getByRole('dialog').querySelectorAll('li')).toHaveLength(2);
    },
  );

  it.each(['meshtastic', 'meshcore', 'reticulum'] as const)(
    'enables DM Order chats before myNodeNum is known on %s',
    async (protocol) => {
      localStorage.setItem(`mesh-client:openDmTabs:${protocol}`, '[42,43,44]');
      render(
        <ToastProvider>
          <ChatPanel {...baseProps} protocol={protocol} myNodeNum={0} />
        </ToastProvider>,
      );
      const tools = await screen.findByRole('group', { name: 'Conversation tools' });
      const order = within(within(tools).getByRole('group', { name: 'DMs' })).getByRole('button', {
        name: 'Order chats',
      });
      expect(order).toBeEnabled();
      await userEvent.setup().click(order);
      expect(await screen.findByRole('dialog', { name: 'Order chats' })).toBeVisible();
      expect(screen.getByRole('dialog').querySelectorAll('li')).toHaveLength(3);
      expect(
        Object.keys(localStorage).filter((key) => key.includes('chatOrder') && key.includes(':0:')),
      ).toEqual([]);
    },
  );

  it('opens a channel requested from outside (the launcher) and reports it consumed', async () => {
    const consumed = vi.fn();
    render(
      <ToastProvider>
        <ChatPanel {...baseProps} initialChannelTarget={1} onChannelTargetConsumed={consumed} />
      </ToastProvider>,
    );
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Admin' })).toHaveAttribute('aria-pressed', 'true');
    });
    expect(consumed).toHaveBeenCalled();
  });

  it.each(['linux', 'darwin', 'win32'] as const)(
    'exposes every channel and unread count after adding channels on %s',
    async (platform) => {
      vi.mocked(window.electronAPI.getPlatform).mockReturnValue(platform);
      const user = userEvent.setup();
      const channels = Array.from({ length: 24 }, (_, index) => ({
        index,
        name:
          index === 23 ? 'Emergency coordination and regional weather reports' : `Channel ${index}`,
      }));
      const messages = channels.slice(1).map((ch) =>
        makeMsg({
          channel: ch.index,
          timestamp: Date.now() + 1000,
          payload: `Unread ${ch.index}`,
        }),
      );
      const { rerender } = render(
        <ToastProvider>
          <ChatPanel {...baseProps} channels={channels.slice(0, 12)} messages={messages} />
        </ToastProvider>,
      );
      rerender(
        <ToastProvider>
          <ChatPanel {...baseProps} channels={channels} messages={messages} />
        </ToastProvider>,
      );
      const group = screen.getByRole('region', { name: 'Channels' });
      expect(within(group).getAllByRole('button')).toHaveLength(24);
      for (const ch of channels.slice(1)) {
        const chip = within(group).getByRole('button', { name: `${ch.name} 1` });
        expect(chip).toBeVisible();
        expect(chip).toHaveTextContent('1');
        expect(chip).toHaveAttribute('aria-pressed', 'false');
      }
      const last = within(group).getByRole('button', {
        name: `${channels[23].name} 1`,
      });
      last.focus();
      await user.keyboard('{Enter}');
      await waitFor(() => {
        expect(getComposer()).toHaveFocus();
      });
      expect(last).toHaveAttribute('aria-pressed', 'true');
      expect(last).toHaveAccessibleName(channels[23].name);
      expect(within(group).getByRole('button', { name: 'Channel 22 1' })).toBeVisible();
    },
  );

  it('prefixes channel chips with a muted # unless the name already has one', () => {
    render(
      <ToastProvider>
        <ChatPanel
          {...baseProps}
          channels={[
            { index: 0, name: 'General' },
            { index: 1, name: '#weather' },
          ]}
        />
      </ToastProvider>,
    );
    const general = screen.getByRole('button', { name: 'General' });
    const weather = screen.getByRole('button', { name: '#weather' });
    expect(general.querySelector('[aria-hidden="true"]')?.textContent).toBe('#');
    expect(weather.textContent?.startsWith('##')).toBe(false);
  });
});

describe('ChatPanel — screen reader announcements', () => {
  let region: HTMLDivElement;
  let hasFocusSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    region = document.createElement('div');
    region.id = 'app-announcer-polite';
    document.body.appendChild(region);
    hasFocusSpy = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    return () => {
      region.remove();
      hasFocusSpy.mockRestore();
    };
  });

  function renderWith(messages: ChatMessage[]) {
    return (
      <ToastProvider>
        <ChatPanel {...baseProps} messages={messages} />
      </ToastProvider>
    );
  }

  it('announces an inbound message in the open conversation', async () => {
    const initial = [makeMsg({ payload: 'old', timestamp: Date.now() - 5000 })];
    const { rerender } = render(renderWith(initial));
    rerender(renderWith([...initial, makeMsg({ payload: 'fresh news' })]));
    await waitFor(() => {
      expect(region.textContent).toBe('New message from Alice: fresh news');
    });
  });

  it('does not announce own messages or other channels', async () => {
    const initial = [makeMsg({ payload: 'old', timestamp: Date.now() - 5000 })];
    const { rerender } = render(renderWith(initial));
    rerender(
      renderWith([
        ...initial,
        makeMsg({ sender_id: 1, sender_name: 'Me', payload: 'mine' }),
        makeMsg({ channel: 1, payload: 'elsewhere' }),
      ]),
    );
    await new Promise((r) => setTimeout(r, 100));
    expect(region.textContent).toBe('');
  });

  it('does not read hidden Mesh Beacon rows aloud', async () => {
    const initial = [makeMsg({ payload: 'old', timestamp: Date.now() - 5000 })];
    const { rerender } = render(renderWith(initial));
    useMeshBeaconStore.getState().setChannelHidden('meshtastic:ch:0', true);
    try {
      rerender(
        renderWith([
          ...initial,
          makeMsg({
            payload: 'hidden beacon',
            timestamp: Date.now(),
            meshBeacon: { source: 'port37' },
          }),
        ]),
      );
      await new Promise((r) => setTimeout(r, 100));
      expect(region.textContent).toBe('');
    } finally {
      useMeshBeaconStore.getState().setChannelHidden('meshtastic:ch:0', false);
    }
  });

  it('does not read MECP wire codes aloud', async () => {
    const initial = [makeMsg({ payload: 'old', timestamp: Date.now() - 5000 })];
    const { rerender } = render(renderWith(initial));
    rerender(
      renderWith([
        ...initial,
        makeMsg({ payload: 'MECP/0/M01 M07 P05 2pax 48.65,20.13' }),
        makeMsg({ payload: 'fresh news' }),
      ]),
    );
    await waitFor(() => {
      expect(region.textContent).toBe('New message from Alice: fresh news');
    });
  });
});

describe('ChatPanel removing a MeshCore channel (#1077)', () => {
  const secret = new Uint8Array([1, ...new Array<number>(15).fill(0)]);
  const baseProps = () => ({
    messages: [] as ChatMessage[],
    channels: [
      { index: 0, name: 'Public' },
      { index: 3, name: '#test' },
    ],
    meshcoreChannelSources: [
      { index: 0, name: 'Public', secret },
      { index: 3, name: '#test', secret },
    ],
    onSetMeshcoreChannel: vi.fn().mockResolvedValue(undefined),
    onDeleteMeshcoreChannel: vi.fn().mockResolvedValue(undefined),
    protocol: 'meshcore' as const,
    myNodeNum: 1,
    onSend: vi.fn().mockResolvedValue(undefined),
    onReact: vi.fn().mockResolvedValue(undefined),
    onResend: vi.fn(),
    onNodeClick: vi.fn(),
    isConnected: true,
    nodes: new Map<number, MeshNode>(),
    isActive: true,
  });
  const renderPanel = (overrides: Partial<ReturnType<typeof baseProps>> = {}) => {
    const props = { ...baseProps(), ...overrides };
    render(
      <ToastProvider>
        <ChatPanel {...props} />
      </ToastProvider>,
    );
    return props;
  };
  const chip = (name: string) =>
    within(screen.getByLabelText('Channels')).getByRole('button', { name });

  it('removes a channel from its right-click menu after asking', async () => {
    const user = userEvent.setup();
    const props = renderPanel();
    fireEvent.contextMenu(chip('#test'));
    await user.click(screen.getByRole('menuitem', { name: 'Remove channel' }));
    const dialog = screen.getByRole('alertdialog', { name: 'Remove #test?' });
    expect(props.onDeleteMeshcoreChannel).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('button', { name: 'Remove channel' }));
    await waitFor(() => {
      expect(props.onDeleteMeshcoreChannel).toHaveBeenCalledWith(3);
    });
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('opens the same menu from the keyboard with Shift+F10', async () => {
    const user = userEvent.setup();
    renderPanel();
    chip('#test').focus();
    await user.keyboard('{Shift>}{F10}{/Shift}');
    expect(screen.getByRole('menuitem', { name: 'Remove channel' })).toBeInTheDocument();
  });

  it('never offers to remove Public, in slot 0', () => {
    renderPanel();
    fireEvent.contextMenu(chip('Public'));
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('opens Public after removing the channel that was open', async () => {
    const user = userEvent.setup();
    renderPanel();
    await user.click(chip('#test'));
    expect(chip('#test')).toHaveAttribute('aria-pressed', 'true');
    fireEvent.contextMenu(chip('#test'));
    await user.click(screen.getByRole('menuitem', { name: 'Remove channel' }));
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Remove channel' }),
    );
    await waitFor(() => {
      expect(chip('Public')).toHaveAttribute('aria-pressed', 'true');
    });
  });

  it('says so when the radio refuses, instead of looking removed', async () => {
    const user = userEvent.setup();
    renderPanel({ onDeleteMeshcoreChannel: vi.fn().mockRejectedValue(new Error('radio busy')) });
    fireEvent.contextMenu(chip('#test'));
    await user.click(screen.getByRole('menuitem', { name: 'Remove channel' }));
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Remove channel' }),
    );
    expect(await screen.findByText("Couldn't remove #test: radio busy")).toBeInTheDocument();
  });

  it('removes nothing if the slot no longer holds that channel when you confirm', async () => {
    const user = userEvent.setup();
    const props = baseProps();
    const { rerender } = render(
      <ToastProvider>
        <ChatPanel {...props} />
      </ToastProvider>,
    );
    fireEvent.contextMenu(chip('#test'));
    await user.click(screen.getByRole('menuitem', { name: 'Remove channel' }));
    // The radio's list changes while the dialog is open: slot 3 now holds another channel.
    rerender(
      <ToastProvider>
        <ChatPanel
          {...props}
          channels={[
            { index: 0, name: 'Public' },
            { index: 3, name: '#weather' },
          ]}
        />
      </ToastProvider>,
    );
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Remove channel' }),
    );
    expect(props.onDeleteMeshcoreChannel).not.toHaveBeenCalled();
    expect(
      await screen.findByText(
        '#test is no longer in that slot on the radio, so nothing was removed.',
      ),
    ).toBeInTheDocument();
  });

  it('removes nothing if another radio connected while the dialog was open', async () => {
    const user = userEvent.setup();
    const props = baseProps();
    const { rerender } = render(
      <ToastProvider>
        <ChatPanel {...props} />
      </ToastProvider>,
    );
    fireEvent.contextMenu(chip('#test'));
    await user.click(screen.getByRole('menuitem', { name: 'Remove channel' }));
    // A second radio with the same channel in the same slot: the list matches, the radio does not.
    rerender(
      <ToastProvider>
        <ChatPanel {...props} myNodeNum={2} />
      </ToastProvider>,
    );
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Remove channel' }),
    );
    expect(props.onDeleteMeshcoreChannel).not.toHaveBeenCalled();
    expect(
      await screen.findByText(
        'The connected radio changed while this was open, so #test was not removed.',
      ),
    ).toBeInTheDocument();
  });

  it("clears a channel's saved messages from its menu after asking, Public included (#1098)", async () => {
    const user = userEvent.setup();
    const onClearChannelMessages = vi.fn().mockResolvedValue(undefined);
    renderPanel({ onClearChannelMessages } as Partial<ReturnType<typeof baseProps>>);
    fireEvent.contextMenu(chip('Public'));
    // Public offers Clear messages but never Remove.
    expect(screen.queryByRole('menuitem', { name: 'Remove channel' })).toBeNull();
    await user.click(screen.getByRole('menuitem', { name: 'Clear messages' }));
    const dialog = screen.getByRole('alertdialog', { name: 'Clear messages in Public?' });
    expect(onClearChannelMessages).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('button', { name: 'Clear messages' }));
    await waitFor(() => {
      expect(onClearChannelMessages).toHaveBeenCalledWith(0, 1, undefined);
    });
  });

  it('clears nothing if the channel secret changed while the dialog was open', async () => {
    const user = userEvent.setup();
    const props = baseProps();
    const onClearChannelMessages = vi.fn().mockResolvedValue(undefined);
    setLiveChannelKeys('meshcore', { radioNodeId: 1, keyByIndex: { 3: 'abcdef0123456789' } });
    try {
      render(
        <ToastProvider>
          <ChatPanel {...props} onClearChannelMessages={onClearChannelMessages} />
        </ToastProvider>,
      );
      fireEvent.contextMenu(chip('#test'));
      await user.click(screen.getByRole('menuitem', { name: 'Clear messages' }));
      setLiveChannelKeys('meshcore', { radioNodeId: 1, keyByIndex: { 3: '0123456789abcdef' } });
      await user.click(
        within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Clear messages' }),
      );
      expect(onClearChannelMessages).not.toHaveBeenCalled();
      expect(
        await screen.findByText(
          '#test is no longer in that slot on the radio, so nothing was cleared.',
        ),
      ).toBeInTheDocument();
    } finally {
      resetLiveChannelKeyStoreForTests();
    }
  });

  it('passes the channel key captured when the dialog opened', async () => {
    const user = userEvent.setup();
    const onClearChannelMessages = vi.fn().mockResolvedValue(undefined);
    setLiveChannelKeys('meshcore', { radioNodeId: 1, keyByIndex: { 3: 'abcdef0123456789' } });
    try {
      renderPanel({ onClearChannelMessages } as Partial<ReturnType<typeof baseProps>>);
      fireEvent.contextMenu(chip('#test'));
      await user.click(screen.getByRole('menuitem', { name: 'Clear messages' }));
      await user.click(
        within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Clear messages' }),
      );
      await waitFor(() => {
        expect(onClearChannelMessages).toHaveBeenCalledWith(3, 1, 'abcdef0123456789');
      });
    } finally {
      resetLiveChannelKeyStoreForTests();
    }
  });

  it('clears nothing if the slot name changed while the dialog was open', async () => {
    const user = userEvent.setup();
    const props = baseProps();
    const onClearChannelMessages = vi.fn().mockResolvedValue(undefined);
    const { rerender } = render(
      <ToastProvider>
        <ChatPanel {...props} onClearChannelMessages={onClearChannelMessages} />
      </ToastProvider>,
    );
    fireEvent.contextMenu(chip('#test'));
    await user.click(screen.getByRole('menuitem', { name: 'Clear messages' }));
    rerender(
      <ToastProvider>
        <ChatPanel
          {...props}
          onClearChannelMessages={onClearChannelMessages}
          channels={[
            { index: 0, name: 'Public' },
            { index: 3, name: '#weather' },
          ]}
        />
      </ToastProvider>,
    );
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Clear messages' }),
    );
    expect(onClearChannelMessages).not.toHaveBeenCalled();
    expect(
      await screen.findByText(
        '#test is no longer in that slot on the radio, so nothing was cleared.',
      ),
    ).toBeInTheDocument();
  });

  it('clears nothing if another radio connected while the dialog was open', async () => {
    const user = userEvent.setup();
    const props = baseProps();
    const onClearChannelMessages = vi.fn().mockResolvedValue(undefined);
    const { rerender } = render(
      <ToastProvider>
        <ChatPanel {...props} onClearChannelMessages={onClearChannelMessages} />
      </ToastProvider>,
    );
    fireEvent.contextMenu(chip('#test'));
    await user.click(screen.getByRole('menuitem', { name: 'Clear messages' }));
    rerender(
      <ToastProvider>
        <ChatPanel {...props} onClearChannelMessages={onClearChannelMessages} myNodeNum={2} />
      </ToastProvider>,
    );
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Clear messages' }),
    );
    expect(onClearChannelMessages).not.toHaveBeenCalled();
    expect(
      await screen.findByText(
        'The connected radio changed while this was open, so messages in #test were not cleared.',
      ),
    ).toBeInTheDocument();
  });

  it('clears nothing if another radio connected while the channel menu was open', async () => {
    const user = userEvent.setup();
    const props = baseProps();
    const onClearChannelMessages = vi.fn().mockResolvedValue(undefined);
    const { rerender } = render(
      <ToastProvider>
        <ChatPanel {...props} onClearChannelMessages={onClearChannelMessages} />
      </ToastProvider>,
    );
    fireEvent.contextMenu(chip('#test'));
    // The menu stays open across the switch. The new radio still has #test in the same slot.
    rerender(
      <ToastProvider>
        <ChatPanel {...props} onClearChannelMessages={onClearChannelMessages} myNodeNum={2} />
      </ToastProvider>,
    );
    await user.click(screen.getByRole('menuitem', { name: 'Clear messages' }));
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Clear messages' }),
    );
    expect(onClearChannelMessages).not.toHaveBeenCalled();
    expect(
      await screen.findByText(
        'The connected radio changed while this was open, so messages in #test were not cleared.',
      ),
    ).toBeInTheDocument();
  });

  it('says so when clearing messages fails', async () => {
    const user = userEvent.setup();
    renderPanel({
      onClearChannelMessages: vi.fn().mockRejectedValue(new Error('database locked')),
    } as Partial<ReturnType<typeof baseProps>>);
    fireEvent.contextMenu(chip('#test'));
    await user.click(screen.getByRole('menuitem', { name: 'Clear messages' }));
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Clear messages' }),
    );
    expect(await screen.findByText("Couldn't clear #test: database locked")).toBeInTheDocument();
  });

  it('keeps Remove unavailable until the radio is connected', () => {
    renderPanel({ meshcoreChannelManagementDisabled: true } as Partial<
      ReturnType<typeof baseProps>
    >);
    fireEvent.contextMenu(chip('#test'));
    const item = screen.getByRole('menuitem', { name: /Remove channel/ });
    expect(item).toBeDisabled();
    expect(item).toHaveTextContent('Available once the radio is connected');
  });

  it('removes a channel from the x in the + dialog, and offers none for Public', async () => {
    const user = userEvent.setup();
    const props = renderPanel();
    await user.click(screen.getByRole('button', { name: '+ Add Channel' }));
    expect(screen.queryByRole('button', { name: 'Remove Public' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Remove #test' }));
    await user.click(
      within(screen.getByRole('alertdialog', { name: 'Remove #test?' })).getByRole('button', {
        name: 'Remove channel',
      }),
    );
    await waitFor(() => {
      expect(props.onDeleteMeshcoreChannel).toHaveBeenCalledWith(3);
    });
  });

  describe('while a DM is open', () => {
    const alice: MeshNode = {
      node_id: 2,
      long_name: 'Alice',
      short_name: '',
      hw_model: '',
      snr: 0,
      battery: 0,
      last_heard: Date.now(),
      latitude: null,
      longitude: null,
    };
    const dmFromAlice: ChatMessage = {
      sender_id: 2,
      sender_name: 'Alice',
      payload: 'Private hello',
      channel: -1,
      timestamp: Date.now(),
      status: 'acked',
      to: 1,
    };
    // The channel row is drawn at reduced opacity in DM view. Opacity makes it a stacking
    // context, so a dialog inside it is faded and the message list paints over it.
    const openDmAndGetFadedRow = async (user: ReturnType<typeof userEvent.setup>) => {
      renderPanel({
        messages: [dmFromAlice],
        nodes: new Map([[2, alice]]),
        onClearChannelMessages: vi.fn().mockResolvedValue(undefined),
      } as Partial<ReturnType<typeof baseProps>>);
      await user.click(screen.getByRole('button', { name: /^Alice/ }));
      await screen.findByText('Private hello');
      const row = screen.getByTestId('chat-conversation-row').parentElement;
      expect(row).toHaveClass('opacity-60');
      return row;
    };

    it('opens the + dialog and its remove confirm outside the faded channel row', async () => {
      const user = userEvent.setup();
      const row = await openDmAndGetFadedRow(user);
      await user.click(screen.getByRole('button', { name: '+ Add Channel' }));
      expect(row?.contains(screen.getByRole('dialog', { name: 'Add Channel' }))).toBe(false);
      await user.click(screen.getByRole('button', { name: 'Remove #test' }));
      expect(row?.contains(screen.getByRole('alertdialog', { name: 'Remove #test?' }))).toBe(false);
    });

    it('clears the active DM conversation after confirmation from the toolbar', async () => {
      const user = userEvent.setup();
      const onClearDmMessages = vi.fn().mockResolvedValue(undefined);
      renderPanel({
        messages: [dmFromAlice],
        nodes: new Map([[2, alice]]),
        onClearDmMessages,
      } as Partial<ReturnType<typeof baseProps>>);

      // Not shown while viewing a group channel.
      expect(screen.queryByRole('button', { name: 'Clear messages' })).toBeNull();

      await user.click(screen.getByRole('button', { name: /^Alice/ }));
      await screen.findByText('Private hello');

      const row = screen.getByTestId('chat-conversation-row').parentElement;
      const clearBtn = screen.getByRole('button', { name: 'Clear messages' });
      await user.click(clearBtn);
      const dialog = screen.getByRole('alertdialog', { name: 'Clear messages with Alice?' });
      expect(row?.contains(dialog)).toBe(false);
      expect(onClearDmMessages).not.toHaveBeenCalled();

      await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
      expect(screen.queryByRole('alertdialog', { name: 'Clear messages with Alice?' })).toBeNull();

      await user.click(clearBtn);
      await user.click(
        within(screen.getByRole('alertdialog', { name: 'Clear messages with Alice?' })).getByRole(
          'button',
          { name: 'Clear messages' },
        ),
      );
      await waitFor(() => {
        expect(onClearDmMessages).toHaveBeenCalledWith(2);
      });
    });

    it('drops a retained search-result focus row after clearing the DM', async () => {
      const user = userEvent.setup();
      let rerenderFn: ((ui: React.ReactElement) => void) | null = null;
      const focusedDm: ChatMessage = {
        ...dmFromAlice,
        id: 9001,
        packetId: 9001,
        payload: 'Older search hit',
        timestamp: dmFromAlice.timestamp - 60_000,
      };
      const base = {
        ...baseProps(),
        messages: [dmFromAlice],
        nodes: new Map([[2, alice]]),
        initialDmTarget: 2,
        initialMessageFocus: {
          protocol: 'meshcore' as const,
          timestamp: focusedDm.timestamp,
          packetId: 9001,
          dbId: 9001,
          focusRow: focusedDm,
        },
        onClearDmMessages: vi.fn().mockImplementation(() => {
          rerenderFn?.(
            <ToastProvider>
              <ChatPanel
                {...base}
                messages={[]}
                initialDmTarget={null}
                initialMessageFocus={null}
              />
            </ToastProvider>,
          );
          return Promise.resolve();
        }),
      };
      const rendered = render(
        <ToastProvider>
          <ChatPanel {...base} />
        </ToastProvider>,
      );
      rerenderFn = rendered.rerender;

      await screen.findByText('Older search hit');
      await user.click(screen.getByRole('button', { name: 'Clear messages' }));
      await user.click(
        within(screen.getByRole('alertdialog', { name: 'Clear messages with Alice?' })).getByRole(
          'button',
          { name: 'Clear messages' },
        ),
      );
      await waitFor(() => {
        expect(screen.queryByText('Older search hit')).toBeNull();
      });
    });

    it('opens the clear messages confirm outside the faded channel row', async () => {
      const user = userEvent.setup();
      const row = await openDmAndGetFadedRow(user);
      fireEvent.contextMenu(chip('#test'));
      await user.click(screen.getByRole('menuitem', { name: 'Clear messages' }));
      expect(
        row?.contains(screen.getByRole('alertdialog', { name: 'Clear messages in #test?' })),
      ).toBe(false);
    });

    it('closes the remove confirm on Escape and stays in the DM', async () => {
      const user = userEvent.setup();
      const row = await openDmAndGetFadedRow(user);
      await user.click(screen.getByRole('button', { name: '+ Add Channel' }));
      await user.click(screen.getByRole('button', { name: 'Remove #test' }));
      await user.keyboard('{Escape}');
      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(row).toHaveClass('opacity-60');
      expect(screen.getByText('Private hello')).toBeInTheDocument();
    });

    it('closes the + dialog on Escape and stays in the DM', async () => {
      const user = userEvent.setup();
      const row = await openDmAndGetFadedRow(user);
      await user.click(screen.getByRole('button', { name: '+ Add Channel' }));
      await user.keyboard('{Escape}');
      expect(screen.queryByRole('dialog', { name: 'Add Channel' })).toBeNull();
      expect(row).toHaveClass('opacity-60');
    });
  });
});

describe('ChatPanel — weather view', () => {
  const weatherPost = makeMsg({
    sender_id: 7,
    sender_name: 'WxBot',
    payload: 'Good morning Visalia: Clear. 60F now. Hi 93/Lo 65',
  });
  const chatPost = makeMsg({ sender_id: 2, payload: 'anyone on tonight?' });

  beforeEach(() => {
    localStorage.clear();
    const s = useWeatherFilterStore.getState();
    s.setHideInChannels(false);
    s.setPattern('');
    for (const id of s.configs.meshtastic.markedSenders) s.setSenderMarked('meshtastic', id, false);
  });

  it('shows only weather posts in the weather view, with a count', async () => {
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <ChatPanel {...baseProps} messages={[weatherPost, chatPost]} />
      </ToastProvider>,
    );
    expect(await screen.findByText('anyone on tonight?')).toBeInTheDocument();
    expect(screen.getByTestId('weather-count-chip').textContent).toBe('1');

    await user.click(
      screen.getByRole('button', { name: 'Weather view (weather posts in this channel: 1)' }),
    );
    expect(screen.getByText(/60F now/)).toBeInTheDocument();
    expect(screen.queryByText('anyone on tonight?')).toBeNull();
    expect(screen.getByTestId('weather-filter-settings')).toBeInTheDocument();
  });

  it('hides weather posts from the channel when hiding is on', async () => {
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <ChatPanel {...baseProps} messages={[weatherPost, chatPost]} />
      </ToastProvider>,
    );
    expect(await screen.findByText(/60F now/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Weather view/ }));
    await user.click(screen.getByRole('checkbox', { name: 'Hide weather posts in channels' }));
    expect(useWeatherFilterStore.getState().hideInChannels).toBe(true);
    await user.click(screen.getByRole('button', { name: /Weather view/ }));
    expect(screen.queryByText(/60F now/)).toBeNull();
    expect(screen.getByText('anyone on tonight?')).toBeInTheDocument();
  });

  it('catches every post from a sender marked as a weather sender', async () => {
    const user = userEvent.setup();
    const plain = makeMsg({ sender_id: 9, sender_name: 'Station', payload: 'Morning report' });
    render(
      <ToastProvider>
        <ChatPanel {...baseProps} messages={[plain]} />
      </ToastProvider>,
    );
    expect(await screen.findByText('Morning report')).toBeInTheDocument();
    expect(screen.queryByTestId('weather-count-chip')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Mark as weather sender' }));
    expect(useWeatherFilterStore.getState().configs.meshtastic.markedSenders.has(9)).toBe(true);
    expect(screen.getByTestId('weather-count-chip').textContent).toBe('1');
  });

  it('shows an inline error for an invalid pattern', async () => {
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <ChatPanel {...baseProps} messages={[chatPost]} />
      </ToastProvider>,
    );
    await user.click(await screen.findByRole('button', { name: /Weather view/ }));
    const input = screen.getByRole('textbox', { name: 'Extra weather post pattern' });
    fireEvent.change(input, { target: { value: '([' } });
    expect(screen.getByRole('alert').textContent).toMatch(/Invalid pattern/);
    fireEvent.blur(input);
    expect(useWeatherFilterStore.getState().patternInvalid).toBe(true);
  });

  it('reading the weather view does not mark earlier ordinary channel posts read', async () => {
    const user = userEvent.setup();
    const ts = 1_781_469_336_193;
    localStorage.setItem(lastReadStorageKey('meshtastic'), JSON.stringify({ 'ch:0': ts - 5000 }));
    const messages = [
      makeMsg({ ...chatPost, timestamp: ts - 2000 }),
      makeMsg({ ...weatherPost, timestamp: ts - 1000 }),
    ];
    const { rerender } = render(
      <ToastProvider>
        <ChatPanel {...baseProps} messages={messages} isActive={false} />
      </ToastProvider>,
    );
    await user.click(await screen.findByRole('button', { name: /Weather view/ }));
    rerender(
      <ToastProvider>
        <ChatPanel {...baseProps} messages={messages} isActive={true} />
      </ToastProvider>,
    );

    await waitFor(() => {
      const stored = JSON.parse(
        localStorage.getItem(lastReadStorageKey('meshtastic')) ?? '{}',
      ) as Record<string, number>;
      expect(stored['wx:0']).toBe(ts - 1000);
    });
    const stored = JSON.parse(
      localStorage.getItem(lastReadStorageKey('meshtastic')) ?? '{}',
    ) as Record<string, number>;
    expect(stored['ch:0']).toBe(ts - 5000);
    expect(computeChannelUnreadCounts(messages, stored, new Set([1]), 'meshtastic').get(0)).toBe(2);
  });

  it('keeps the selected channel ordinary unread badge visible in the weather view', async () => {
    const user = userEvent.setup();
    const ts = 1_781_469_336_193;
    localStorage.setItem(lastReadStorageKey('meshtastic'), JSON.stringify({ 'ch:0': ts - 5000 }));
    const messages = [
      makeMsg({ ...chatPost, timestamp: ts - 2000 }),
      makeMsg({ ...weatherPost, timestamp: ts - 1000 }),
    ];
    useWeatherFilterStore.getState().setHideInChannels(true);
    render(
      <ToastProvider>
        <ChatPanel {...baseProps} messages={messages} isActive={false} />
      </ToastProvider>,
    );
    const generalTab = () =>
      screen
        .getAllByRole('button', { pressed: true })
        .find((b) => b.getAttribute('data-strip-active') === 'true');
    expect(generalTab()?.getAttribute('aria-label')).toBe(channelButtonLabel('General', 1));

    await user.click(screen.getByRole('button', { name: /Weather view/ }));
    expect(generalTab()?.getAttribute('aria-label')).toBe(channelButtonLabel('General', 1));
  });

  it.each(['linux', 'darwin', 'win32'] as const)(
    'keeps all channel choices and ordinary unread counts when switching weather channels on %s',
    async (platform) => {
      vi.mocked(window.electronAPI.getPlatform).mockReturnValue(platform);
      const user = userEvent.setup();
      const channels = Array.from({ length: 40 }, (_, index) => ({
        index,
        name: `Regional ${index}`,
      }));
      render(
        <ToastProvider>
          <ChatPanel
            {...baseProps}
            channels={channels}
            messages={[weatherPost, makeMsg({ ...chatPost, channel: 39 })]}
            isActive={false}
          />
        </ToastProvider>,
      );
      await user.click(screen.getByRole('button', { name: /Weather view/ }));
      const group = screen.getByRole('region', { name: 'Channels' });
      expect(within(group).getAllByRole('button')).toHaveLength(40);
      const last = within(group).getByRole('button', {
        name: channelButtonLabel('Regional 39', 1),
      });
      last.focus();
      await user.keyboard('{Enter}');
      await waitFor(() => {
        expect(getComposer()).toHaveFocus();
      });
      expect(last).toHaveAttribute('aria-pressed', 'true');
      expect(last).toHaveAccessibleName(channelButtonLabel('Regional 39', 1));
      expect(screen.getByTestId('weather-filter-settings')).toBeInTheDocument();
      expect(screen.queryByText('anyone on tonight?')).not.toBeInTheDocument();
    },
  );

  it('announces only posts the current view shows', async () => {
    const region = document.createElement('div');
    region.id = 'app-announcer-polite';
    document.body.appendChild(region);
    const hasFocusSpy = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    try {
      useWeatherFilterStore.getState().setHideInChannels(true);
      const initial = [makeMsg({ ...chatPost, timestamp: Date.now() - 5000 })];
      const view = (messages: ChatMessage[]) => (
        <ToastProvider>
          <ChatPanel {...baseProps} messages={messages} />
        </ToastProvider>
      );
      const { rerender } = render(view(initial));
      const withWeather = [...initial, makeMsg({ ...weatherPost, timestamp: Date.now() })];
      rerender(view(withWeather));
      await new Promise((r) => setTimeout(r, 100));
      expect(region.textContent).toBe('');

      const user = userEvent.setup();
      await user.click(screen.getByRole('button', { name: /Weather view/ }));
      rerender(view([...withWeather, makeMsg({ payload: 'ordinary chatter' })]));
      await new Promise((r) => setTimeout(r, 100));
      expect(region.textContent).toBe('');
    } finally {
      region.remove();
      hasFocusSpy.mockRestore();
    }
  });

  it('leaves hidden weather posts out of other channels unread badges', async () => {
    useWeatherFilterStore.getState().setHideInChannels(true);
    const adminWeather = makeMsg({ ...weatherPost, channel: 1 });
    render(
      <ToastProvider>
        <ChatPanel {...baseProps} messages={[adminWeather]} />
      </ToastProvider>,
    );
    const admin = await screen.findByRole('button', { name: /^Admin/ });
    expect(admin.getAttribute('aria-label')).toBe('Admin');
  });
});

describe('ChatPanel — starred view', () => {
  function readLastRead(): Record<string, number> {
    return JSON.parse(localStorage.getItem(lastReadStorageKey('meshtastic')) ?? '{}') as Record<
      string,
      number
    >;
  }

  async function flushReadMarkFrames(): Promise<void> {
    await act(async () => {
      await new Promise<void>((resolve) => {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            resolve();
          });
        });
      });
    });
  }

  it('does not mark the group channel read or aim send at it when leaving a DM for Starred', async () => {
    const user = userEvent.setup();
    const ts = 1_781_469_336_193;
    localStorage.setItem(lastReadStorageKey('meshtastic'), JSON.stringify({ 'ch:0': ts - 5000 }));
    localStorage.setItem('mesh-client:appSettings', JSON.stringify({ mecpComposeEnabled: true }));
    const onSend = vi.fn().mockResolvedValue(undefined);
    const nodes = new Map<number, MeshNode>([
      [
        2,
        {
          node_id: 2,
          long_name: 'Alice',
          short_name: 'Alice',
          hw_model: '',
          snr: 0,
          battery: 0,
          last_heard: ts,
          latitude: null,
          longitude: null,
        },
      ],
    ]);
    const channelMecp = makeMsg({
      sender_id: 3,
      sender_name: 'Bob',
      payload: 'MECP/0/M01',
      timestamp: ts - 1000,
    });
    const dm = makeMsg({
      sender_id: 2,
      sender_name: 'Alice',
      payload: 'ping',
      timestamp: ts - 500,
      to: 1,
    });
    const messages = [channelMecp, dm];
    const panel = (msgs: ChatMessage[], isActive: boolean) => (
      <ToastProvider>
        <ChatPanel
          {...baseProps}
          messages={msgs}
          nodes={nodes}
          onSend={onSend}
          isActive={isActive}
        />
      </ToastProvider>
    );
    const { rerender } = render(panel(messages, false));

    const dmPlaceholder = i18n.t('chatPanel.composePlaceholderDm', { name: 'Alice' });
    const channelPlaceholder = i18n.t('chatPanel.composePlaceholderDefault');
    const channelWithShield = 'General 1, Unread MAYDAY MECP report';
    await user.click(await screen.findByRole('button', { name: 'Alice 1' }));
    expect(await screen.findByPlaceholderText(dmPlaceholder)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Request or report with MECP' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: channelWithShield })).toBeInTheDocument();

    rerender(panel(messages, true));
    await user.click(screen.getByRole('button', { name: 'Starred messages' }));

    expect(screen.queryByPlaceholderText(dmPlaceholder)).toBeNull();
    expect(screen.queryByPlaceholderText(channelPlaceholder)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Request or report with MECP' })).toBeNull();
    expect(screen.getByText(i18n.t('chatPanel.noStarredMessages'))).toBeInTheDocument();
    expect(onSend).not.toHaveBeenCalled();

    await flushReadMarkFrames();

    const stored = readLastRead();
    expect(stored['ch:0']).toBe(ts - 5000);
    expect(stored['star:0']).toBeUndefined();
    expect(computeChannelUnreadCounts(messages, stored, new Set([1]), 'meshtastic').get(0)).toBe(1);
    expect(screen.getByRole('button', { name: channelWithShield })).toBeInTheDocument();

    const withInbound = [
      ...messages,
      makeMsg({
        sender_id: 3,
        sender_name: 'Bob',
        payload: 'another channel post',
        timestamp: ts + 1000,
      }),
    ];
    rerender(panel(withInbound, true));
    await flushReadMarkFrames();

    const afterInbound = readLastRead();
    expect(afterInbound['ch:0']).toBe(ts - 5000);
    expect(afterInbound['star:0']).toBeUndefined();
    expect(
      computeChannelUnreadCounts(withInbound, afterInbound, new Set([1]), 'meshtastic').get(0),
    ).toBe(2);
    expect(
      screen.getByRole('button', { name: 'General 2, Unread MAYDAY MECP report' }),
    ).toBeInTheDocument();
    expect(onSend).not.toHaveBeenCalled();
  });
});

describe('Chat translation actions', () => {
  it.each([true, false])('translates retained messages with connection=%s', async (connected) => {
    const api = resetTranslation();
    render(
      <ToastProvider>
        <ChatPanel
          messages={[
            {
              id: 7012,
              sender_id: 2,
              sender_name: 'Alice',
              payload: 'Bonjour à tous, comment allez-vous ?',
              channel: 0,
              timestamp: Date.now(),
            },
          ]}
          channels={[{ index: 0, name: 'General' }]}
          myNodeNum={1}
          nodes={new Map()}
          isConnected={connected}
          isActive
          onSend={vi.fn()}
          onReact={vi.fn()}
          onResend={vi.fn()}
          onNodeClick={vi.fn()}
        />
      </ToastProvider>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Translate message' }));
    expect(await screen.findByText('Hello everyone')).toBeInTheDocument();
    expect(api.translate).toHaveBeenCalledWith(
      expect.objectContaining({ provider: 'offline', mode: 'manual' }),
    );
  });
});

describe('Signal report quick replies', () => {
  const message: ChatMessage = {
    sender_id: 2,
    sender_name: 'Peer',
    payload: 'Test transmission',
    channel: 0,
    timestamp: 1_800_000_000_000,
    packetId: 12345,
    receivedVia: 'rf',
    rxSnr: 12,
    rxRssi: -4,
    rxHops: 6,
  };

  function renderSignalPanel(overrides: Partial<ChatPanelProps> = {}) {
    const props = {
      messages: [message],
      channels: [{ index: 0, name: 'General' }],
      myNodeNum: 99,
      nodes: new Map(),
      isConnected: true,
      isActive: true,
      protocol: 'meshcore' as const,
      onSend: vi.fn().mockResolvedValue(undefined),
      onReact: vi.fn(),
      onResend: vi.fn(),
      onNodeClick: vi.fn(),
      ...overrides,
    };
    return {
      props,
      ...render(
        <ToastProvider>
          <ChatPanel {...props} />
        </ToastProvider>,
      ),
    };
  }

  it.each(['linux', 'darwin', 'win32'] as const)(
    'sends one reply immediately while preserving the draft on %s',
    async (platform) => {
      vi.mocked(window.electronAPI.getPlatform).mockReturnValue(platform);
      const getReceptionStats = vi
        .fn()
        .mockReturnValue({ snr: 12, rssi: -4, hops: 6, path: ['0600', 'C5EC'] });
      const { props, container } = renderSignalPanel({ getReceptionStats });
      const composer = await waitForComposer();
      fireEvent.change(composer, { target: { value: 'Unfinished draft' } });
      fireEvent.click(await screen.findByRole('button', { name: 'Reply to message' }));
      expect(getReceptionStats).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: 'Send signal report' }));
      await waitFor(() => {
        expect(props.onSend).toHaveBeenCalledExactlyOnceWith(
          'ack: SNR 12.0 dB, RSSI -4 dBm, 6 hops via 0600, C5EC',
          0,
          undefined,
          12345,
        );
      });
      expect(composer).toHaveValue('Unfinished draft');
      expect(screen.getByRole('button', { name: /Cancel reply/i })).toBeInTheDocument();
      hydrateAxeThemeColors(container);
      expect(await axe(container)).toHaveNoViolations();
    },
  );

  it('keeps the action disabled while the send is pending', async () => {
    let resolve!: () => void;
    const onSend = vi.fn(
      () =>
        new Promise<undefined>((done) => {
          resolve = () => {
            done(undefined);
          };
        }),
    );
    renderSignalPanel({ onSend });
    const button = await screen.findByRole('button', { name: 'Send signal report' });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(button).toBeDisabled();
    await act(async () => {
      resolve();
      await Promise.resolve();
    });
    expect(button).toBeEnabled();
  });

  it('sends a MeshCore DM with to unset to the sender and not public channel 0', async () => {
    const { props } = renderSignalPanel({
      messages: [{ ...message, channel: -1, to: undefined }],
      initialDmTarget: 2,
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Send signal report' }));
    await waitFor(() => {
      expect(props.onSend).toHaveBeenCalledExactlyOnceWith(
        'ack: SNR 12.0 dB, RSSI -4 dBm, 6 hops',
        0,
        2,
        12345,
      );
    });
    expect(props.onSend).not.toHaveBeenCalledWith(
      expect.anything(),
      0,
      undefined,
      expect.anything(),
    );
  });

  it('refuses to send a signal report when a DM peer cannot be resolved', async () => {
    const { props } = renderSignalPanel({
      messages: [{ ...message, channel: -1, to: undefined, sender_id: 0 }],
      initialDmTarget: 0,
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Send signal report' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      i18n.t('chatPanel.signalReportUnavailable'),
    );
    expect(props.onSend).not.toHaveBeenCalled();
  });

  it('sends DM reports back to the sender and restores the saved flood scope on failure', async () => {
    saveFloodScopeOverride('meshcore', 'dm:2', '#test');
    const applyScope = vi.fn().mockResolvedValue(undefined);
    const onSend = vi.fn().mockRejectedValue(new Error('Not connected'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      renderSignalPanel({
        messages: [{ ...message, channel: -1, to: 99 }],
        initialDmTarget: 2,
        onSend,
        applyMeshcoreFloodScopeHashtag: applyScope,
        meshcoreFloodScopeHashtag: '#home',
      });
      const composer = await waitForComposer();
      fireEvent.change(composer, { target: { value: 'Keep this draft' } });
      fireEvent.click(await screen.findByRole('button', { name: 'Send signal report' }));
      await waitFor(() => {
        expect(onSend).toHaveBeenCalledWith('ack: SNR 12.0 dB, RSSI -4 dBm, 6 hops', 0, 2, 12345);
      });
      await waitFor(() => {
        expect(applyScope).toHaveBeenLastCalledWith('#home');
      });
      expect(applyScope).toHaveBeenNthCalledWith(1, '#test');
      expect(composer).toHaveValue('Keep this draft');
      expect(
        await screen.findByText(i18n.t('chatPanel.sendErrors.notConnected')),
      ).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Send signal report' })).toBeEnabled();
    } finally {
      warn.mockRestore();
    }
  });

  it('sends only a receipt when RF provenance is known without numeric measurements', async () => {
    const { props } = renderSignalPanel({
      messages: [{ ...message, rxSnr: undefined, rxRssi: undefined, rxHops: undefined }],
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Send signal report' }));
    await waitFor(() => {
      expect(props.onSend).toHaveBeenCalledWith('ack: received via RF', 0, undefined, 12345);
    });
  });

  it('keeps stored signal measurements when a capture only has a valid hop count', async () => {
    const { props } = renderSignalPanel({
      getReceptionStats: () => ({ snr: NaN, rssi: undefined, hops: 0, path: [] }),
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Send signal report' }));
    await waitFor(() => {
      expect(props.onSend).toHaveBeenCalledWith(
        'ack: SNR 12.0 dB, RSSI -4 dBm, 0 hops',
        0,
        undefined,
        12345,
      );
    });
  });

  it('uses Meshtastic reply ids and preserves zero-hop measurements', async () => {
    const { props } = renderSignalPanel({
      protocol: 'meshtastic',
      messages: [{ ...message, rxHops: 0, rxSnr: 0 }],
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Send signal report' }));
    await waitFor(() => {
      expect(props.onSend).toHaveBeenCalledWith(
        'ack: SNR 0.0 dB, RSSI -4 dBm, 0 hops',
        0,
        undefined,
        12345,
      );
    });
  });

  it.each([
    { messages: [{ ...message, sender_id: 99 }] },
    { messages: [{ ...message, receivedVia: 'mqtt' as const }] },
    { isConnected: false },
    { isMqttOnly: true },
    { protocol: 'reticulum' as const, messages: [{ ...message, receivedVia: 'tcp' as const }] },
    {
      protocol: 'reticulum' as const,
      messages: [{ ...message, reticulum_message_hash: 'ab'.repeat(32) }],
    },
  ])('hides the RF action when unavailable: %j', async (overrides) => {
    renderSignalPanel(overrides);
    await waitForComposer();
    expect(screen.queryByRole('button', { name: 'Send signal report' })).not.toBeInTheDocument();
  });

  it.each(['linux', 'darwin', 'win32'] as const)(
    'replies to a Reticulum RF chat by LXMF hash while preserving the draft on %s',
    async (platform) => {
      vi.mocked(window.electronAPI.getPlatform).mockReturnValue(platform);
      const parentHash = 'ab'.repeat(32);
      const senderHash = 'cd'.repeat(16);
      const normalizedPeer = reticulumHashToNodeId(senderHash);
      clearReticulumHashRegistry();
      registerReticulumDestinationHash(message.sender_id, senderHash);
      try {
        const { props } = renderSignalPanel({
          protocol: 'reticulum',
          dmOnlyChat: true,
          lxmfReplyHashReplies: true,
          initialDmTarget: 2,
          messages: [
            {
              ...message,
              to: 99,
              reticulum_sender_hash: senderHash,
              reticulum_message_hash: parentHash,
              rxRadioTransport: 'rf',
              rxSnr: undefined,
              rxRssi: undefined,
              rxHops: undefined,
            },
          ],
        });
        const composer = await waitForComposer();
        fireEvent.change(composer, { target: { value: 'Reticulum draft' } });
        fireEvent.click(await screen.findByRole('button', { name: 'Send signal report' }));
        await waitFor(() => {
          expect(props.onSend).toHaveBeenCalledWith(
            'ack: received via RF',
            0,
            normalizedPeer,
            parentHash,
          );
        });
        expect(normalizedPeer).not.toBe(message.sender_id);
        expect(composer).toHaveValue('Reticulum draft');
      } finally {
        clearReticulumHashRegistry();
      }
    },
  );

  it('sends a Reticulum signal report to the normalized LXMF peer', async () => {
    const identity = '0f79468863d76b3ba574baa92606ffcb';
    const lxmf = 'e3359f1314aff4fb6261400a8202149b';
    const telephony = 'ab1d53d6923d6983dfb4451e3869b878';
    const telephonyId = reticulumHashToNodeId(telephony) >>> 0;
    const lxmfId = reticulumHashToNodeId(lxmf) >>> 0;
    clearReticulumHashRegistry();
    registerReticulumDestinationHash(telephonyId, telephony);
    registerReticulumDestinationHash(lxmfId, lxmf);
    useReticulumIdentityActivityStore.setState({
      byDestination: new Map([
        [
          telephony,
          [
            {
              destination_hash: telephony,
              aspect: LXST_TELEPHONY_ASPECT,
              identity_hash: identity,
              last_seen: 200,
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
              last_seen: 150,
            },
          ],
        ],
      ]),
    });
    const parentHash = 'ab'.repeat(32);
    const view = renderSignalPanel({
      protocol: 'reticulum',
      dmOnlyChat: true,
      lxmfReplyHashReplies: true,
      initialDmTarget: telephonyId,
      messages: [
        {
          ...message,
          sender_id: telephonyId,
          to: 99,
          reticulum_sender_hash: telephony,
          reticulum_message_hash: parentHash,
          rxRadioTransport: 'rf',
          rxSnr: undefined,
          rxRssi: undefined,
          rxHops: undefined,
        },
      ],
    });
    try {
      fireEvent.click(await screen.findByRole('button', { name: 'Send signal report' }));
      await waitFor(() => {
        expect(view.props.onSend).toHaveBeenCalledWith(
          'ack: received via RF',
          0,
          lxmfId,
          parentHash,
        );
      });
      expect(lxmfId).not.toBe(telephonyId);
    } finally {
      view.unmount();
      clearReticulumHashRegistry();
      useReticulumIdentityActivityStore.setState({ byDestination: new Map() });
    }
  });
});

describe('ChatPanel receive order', () => {
  const defaultProps = {
    messages: [],
    channels: [{ index: 0, name: 'General' }],
    myNodeNum: 0,
    onSend: vi.fn().mockResolvedValue(undefined),
    onReact: vi.fn().mockResolvedValue(undefined),
    onResend: vi.fn(),
    onNodeClick: vi.fn(),
    isConnected: true,
    nodes: new Map(),
    isActive: true,
  };

  it('dates rows by arrival and shows the sender date on a message that arrived on another day', async () => {
    const arrived = new Date();
    arrived.setHours(10, 0, 0, 0);
    const arrivedMs = arrived.getTime();
    const sentTwoDaysEarlier = arrivedMs - 2 * 86_400_000;
    const senderDate = formatIsoDate(sentTwoDaysEarlier);
    render(
      <ToastProvider>
        <ChatPanel
          {...defaultProps}
          messages={[
            {
              sender_id: 1,
              sender_name: 'A',
              payload: 'first in',
              channel: 0,
              timestamp: arrivedMs,
              receivedAt: arrivedMs,
              status: 'acked',
            },
            {
              sender_id: 2,
              sender_name: 'B',
              payload: 'late clock',
              channel: 0,
              timestamp: sentTwoDaysEarlier,
              receivedAt: arrivedMs + 60_000,
              status: 'acked',
            },
          ]}
        />
      </ToastProvider>,
    );
    await screen.findByText('late clock');
    // One day separator for the day both arrived, none for the sender's day.
    expect(screen.getAllByText('Today')).toHaveLength(1);
    expect(screen.queryByText(senderDate)).not.toBeInTheDocument();
    // The late bubble still shows the sender's time, with the sender's date in front of it.
    expect(screen.getByText((content) => content.startsWith(`${senderDate} `))).toBeInTheDocument();
  });

  it('lets a bubble header wrap so a dated time cannot squeeze out the sender name', async () => {
    const arrived = new Date();
    arrived.setHours(10, 0, 0, 0);
    const arrivedMs = arrived.getTime();
    const sentTwoDaysEarlier = arrivedMs - 2 * 86_400_000;
    render(
      <ToastProvider>
        <ChatPanel
          {...defaultProps}
          messages={[
            {
              sender_id: 2,
              sender_name: 'Pat',
              payload: 'late clock',
              channel: 0,
              timestamp: sentTwoDaysEarlier,
              receivedAt: arrivedMs,
              status: 'acked',
            },
          ]}
        />
      </ToastProvider>,
    );
    await screen.findByText('late clock');

    const timeLabel = screen.getByText((content) =>
      content.startsWith(`${formatIsoDate(sentTwoDaysEarlier)} `),
    );
    // Narrow bubbles (tablet, phone) have no room for the dated time beside the name on one line.
    expect(timeLabel.parentElement).toHaveClass('flex-wrap');
    // On a phone the dated time is wider than the bubble by itself, so it may break after the date.
    expect(timeLabel).not.toHaveClass('whitespace-nowrap');
  });
});
