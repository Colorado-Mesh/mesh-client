import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ComponentProps } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

import { hydrateAxeThemeColors } from '@/renderer/lib/a11yTestHelpers';
import { mergeAppSetting } from '@/renderer/lib/appSettingsStorage';
import {
  loadPersistedRoomsLastRead,
  loadStarred,
  mergeRoomLastReadWatermark,
  savePersistedRoomsLastRead,
  saveStarred,
  type StarredMessage,
} from '@/renderer/lib/chatPanelProtocolStorage';
import { latestChatReadMs } from '@/renderer/lib/chatReceiveOrder';
import { CHAT_SCROLL_END_THRESHOLD } from '@/renderer/lib/chatScrollUtils';
import { serializeMeshcoreUserMessage } from '@/renderer/lib/meshcore/meshcoreMessageI18n';
import { buildMeshcoreRoomIncomingMessage } from '@/renderer/lib/meshcoreChannelText';
import {
  clearAllMeshcoreRoomAutoLoginFailures,
  getMeshcoreRoomAutoLoginFailure,
  setMeshcoreRoomAutoLoginFailure,
} from '@/renderer/lib/meshcoreRoomAutoLoginFailure';
import {
  getMeshcoreRoomCredential,
  setMeshcoreRoomCredential,
} from '@/renderer/lib/meshcoreRoomCredentialStorage';
import {
  meshcoreApplyRoomSession,
  meshcoreClearAllRoomSessions,
  meshcoreClearRoomSession,
} from '@/renderer/lib/meshcoreRoomSession';
import { computeRoomUnreadCounts } from '@/renderer/lib/meshcoreRoomsUnread';
import {
  getMeshcoreRoomSyncConfig,
  listMeshcoreRoomAutoLoginOnConnectNodeIds,
  meshcoreRoomSyncSettingForNode,
  setMeshcoreRoomSyncConfig,
} from '@/renderer/lib/meshcoreRoomSyncStorage';
import { resetTranslation } from '@/renderer/lib/translation/translationTestFixtures';
import type { ChatMessage, MeshNode } from '@/renderer/lib/types';
import { buildUnifiedInboxItems } from '@/renderer/lib/unifiedInbox';
import { starInboxItems } from '@/renderer/lib/unifiedInboxActions';
import { mockConsoleWarn } from '@/renderer/lib/vitestConsoleMock';
import { disposeAiSummaries, useAiSummaryStore } from '@/renderer/stores/aiSummaryStore';
import { useWeatherFilterStore } from '@/renderer/stores/weatherFilterStore';
import { useWordFilterStore } from '@/renderer/stores/wordFilterStore';
import { formatIsoDate, formatIsoDateTime } from '@/shared/formatIsoDate';

import * as chatScrollUtils from '../lib/chatScrollUtils';
import RoomsPanel from './RoomsPanel';
import { ToastProvider } from './Toast';

const mockScrollToEnd = vi.fn();
const mockScrollToIndex = vi.fn();
let mockIsAtEnd = false;
let lastRoomsVirtualizerOptions: Record<string, unknown> | undefined;

vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: (opts: Record<string, unknown> & { count: number }) => {
    lastRoomsVirtualizerOptions = opts;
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
      scrollDirection: 'forward' as const,
      shouldAdjustScrollPositionOnItemSizeChange: undefined as
        ((item: { index: number }) => boolean) | undefined,
    };
    return instance;
  },
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    i18n: { language: 'en' },
    t: (key: string, opts?: Record<string, unknown>) => {
      if (key === 'meshcore.errors.roomLogin.noRoute') {
        return 'No route to this room server. Trace the node from the map or wait for path adverts, then try again.';
      }
      if (key === 'meshcore.errors.roomLogin.pathSyncFailedDetail') {
        const detail = typeof opts?.detail === 'string' ? opts.detail : '';
        return `Could not program the route on your radio before login. Reconnect the device and try again.${detail}`;
      }
      if (key === 'meshcore.errors.roomLogin.timedOut') {
        return 'Room login timed out. The room may be out of range or not responding.';
      }
      if (key === 'roomsPanel.autoLoginFailed' && typeof opts?.error === 'string') {
        return `Auto-login failed: ${opts.error}`;
      }
      return key;
    },
  }),
}));

function makeRoom(nodeId: number, longName: string): MeshNode {
  return {
    node_id: nodeId,
    long_name: longName,
    short_name: '',
    hw_model: 'Room',
    // Favorited ⇒ joined so Chat Rooms list includes fixture rooms by default.
    favorited: true,
    battery: 0,
    snr: 0,
    rssi: 0,
    last_heard: Date.now() / 1000,
    latitude: null,
    longitude: null,
  };
}

function renderRoomsPanel(
  nodes: Map<number, MeshNode>,
  props: Partial<ComponentProps<typeof RoomsPanel>> = {},
  options: { toasts?: boolean } = {},
) {
  const onLoginRoom = props.onLoginRoom ?? vi.fn().mockResolvedValue(undefined);
  const onCancelRoomLogin = props.onCancelRoomLogin ?? vi.fn();
  const onLeaveRoom = props.onLeaveRoom ?? vi.fn().mockResolvedValue(undefined);
  const panel = (
    <RoomsPanel
      nodes={nodes}
      messages={[]}
      myNodeNum={1}
      isConnected
      onLoginRoom={onLoginRoom}
      onCancelRoomLogin={onCancelRoomLogin}
      onLeaveRoom={onLeaveRoom}
      onSendRoomPost={vi.fn()}
      onSendRoomAdminCli={vi.fn()}
      {...props}
    />
  );
  render(options.toasts ? <ToastProvider>{panel}</ToastProvider> : panel);
  return { onLoginRoom, onCancelRoomLogin, onLeaveRoom };
}

/** The text of every toast currently shown (needs `renderRoomsPanel(..., { toasts: true })`). */
function resetRoomStreamFilters(): void {
  useWordFilterStore.setState({
    enabled: false,
    words: [],
    disabledConversations: new Set(),
  });
  useWeatherFilterStore.setState({ hideInChannels: false });
}

function shownToasts(): string[] {
  const stack = document.querySelector('[data-toast-stack]');
  return stack ? [...stack.querySelectorAll('span')].map((s) => s.textContent ?? '') : [];
}

describe('RoomsPanel', () => {
  beforeEach(() => {
    disposeAiSummaries();
    useAiSummaryStore.setState({ status: null });
    mockIsAtEnd = false;
    localStorage.clear();
    meshcoreClearAllRoomSessions();
    clearAllMeshcoreRoomAutoLoginFailures();
    resetRoomStreamFilters();
  });

  it('auto-selects a logged-in room on mount, preferring the first starred', async () => {
    // Favorites sort ahead of plain rooms; among favorites, name order picks Alpha Starred.
    const plain = { ...makeRoom(0x1101, 'Plain Logged In'), favorited: false };
    const alphaStarred = makeRoom(0x1102, 'Alpha Starred');
    const betaStarred = makeRoom(0x1103, 'Beta Starred');
    meshcoreApplyRoomSession(plain.node_id, {
      guestPassword: '',
      adminPassword: '',
      role: 'readwrite',
    });
    meshcoreApplyRoomSession(alphaStarred.node_id, {
      guestPassword: '',
      adminPassword: '',
      role: 'readwrite',
    });
    meshcoreApplyRoomSession(betaStarred.node_id, {
      guestPassword: '',
      adminPassword: '',
      role: 'readonly',
    });
    renderRoomsPanel(
      new Map([
        [plain.node_id, plain],
        [alphaStarred.node_id, alphaStarred],
        [betaStarred.node_id, betaStarred],
      ]),
    );

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Alpha Starred' })).toBeInTheDocument();
    });
    expect(screen.queryByText('roomsPanel.selectRoom')).not.toBeInTheDocument();
  });

  it('auto-selects the first logged-in room when none are starred', async () => {
    const first = { ...makeRoom(0x1110, 'Alpha Room'), favorited: false };
    const second = { ...makeRoom(0x1111, 'Beta Room'), favorited: false };
    meshcoreApplyRoomSession(first.node_id, {
      guestPassword: '',
      adminPassword: '',
      role: 'readwrite',
    });
    meshcoreApplyRoomSession(second.node_id, {
      guestPassword: '',
      adminPassword: '',
      role: 'readwrite',
    });
    renderRoomsPanel(
      new Map([
        [first.node_id, first],
        [second.node_id, second],
      ]),
    );

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Alpha Room' })).toBeInTheDocument();
    });
  });

  it('keeps the select-a-room prompt when no room is logged in', () => {
    const room = { ...makeRoom(0x1112, 'Saved Only'), favorited: true };
    renderRoomsPanel(new Map([[room.node_id, room]]));
    expect(screen.getByText('roomsPanel.selectRoom')).toBeInTheDocument();
  });

  it('does not summarize room history after its unread divider clears', async () => {
    const dist = vi.spyOn(chatScrollUtils, 'getDistFromChatBottom').mockReturnValue(0);
    const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    try {
      const ts = Date.now() - 1000;
      const room = makeRoom(0x1001, 'Test Room');
      savePersistedRoomsLastRead({ [room.node_id]: ts - 1000 });
      useAiSummaryStore.getState().setStatus({
        ...(await window.electronAPI.ai.getStatus()),
        enabled: true,
        engine: 'local',
        model: 'test',
        baseUrl: 'http://127.0.0.1:1234',
      });
      vi.mocked(window.electronAPI.ai.getHistory).mockResolvedValue([
        { at: ts, sender: 'Alice', body: 'Already read' },
      ]);
      vi.mocked(window.electronAPI.ai.summarize).mockClear();
      meshcoreApplyRoomSession(room.node_id, {
        guestPassword: '',
        adminPassword: '',
        role: 'readwrite',
      });
      renderRoomsPanel(new Map([[room.node_id, room]]), {
        initialRoomTarget: room.node_id,
        isActive: true,
        messages: [
          buildMeshcoreRoomIncomingMessage({
            roomServerId: room.node_id,
            authorId: 2,
            authorName: 'Alice',
            rawText: 'Already read',
            timestamp: ts,
            receivedVia: 'rf',
          }),
        ],
      });
      await waitFor(() => {
        const stored = JSON.parse(
          localStorage.getItem('mesh-client:roomsLastRead:meshcore') ?? '{}',
        ) as Record<string, number>;
        expect(stored[room.node_id]).toBe(ts);
      });
      fireEvent.click(screen.getByRole('button', { name: 'aiSummary.catchUp' }));
      await waitFor(() => {
        expect(screen.getByRole('region', { name: 'aiSummary.catchUp' })).toHaveTextContent(
          'aiSummary.error.noMessages',
        );
      });
      // Rooms read marks are arrival times, so their history is asked for by arrival.
      expect(window.electronAPI.ai.getHistory).toHaveBeenLastCalledWith(
        expect.objectContaining({ surface: 'room', byArrival: true }),
      );
      expect(window.electronAPI.ai.summarize).not.toHaveBeenCalled();
    } finally {
      dist.mockRestore();
      focus.mockRestore();
    }
  });

  it('shows login overlay for selected room when not logged in', () => {
    const room = makeRoom(0x1001, 'Test Room');
    const nodes = new Map<number, MeshNode>([[room.node_id, room]]);

    renderRoomsPanel(nodes, { initialRoomTarget: room.node_id });

    expect(screen.getByText('roomsPanel.loginTitle')).toBeInTheDocument();
    expect(screen.getByText('roomsPanel.rememberPassword')).toBeInTheDocument();
  });

  it('disables composer when session is read-only and shows upgrade form', async () => {
    meshcoreClearAllRoomSessions();
    const room = makeRoom(0x1002, 'Readonly Room');
    const nodes = new Map<number, MeshNode>([[room.node_id, room]]);

    meshcoreApplyRoomSession(room.node_id, {
      guestPassword: '',
      adminPassword: '',
      role: 'readonly',
    });

    renderRoomsPanel(nodes, { initialRoomTarget: room.node_id });
    await act(async () => {});

    expect(screen.getByText('roomsPanel.readOnlyHint')).toBeInTheDocument();
    expect(screen.getByLabelText('roomsPanel.guestPasswordLabel')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'roomsPanel.upgradeAccess' })).toBeInTheDocument();
    // jsdom's default viewport matches the side-overlay query, so Room details start closed.
    if (!screen.queryByRole('switch', { name: 'roomsPanel.autoSync' })) {
      fireEvent.click(screen.getByRole('button', { name: 'roomsPanel.details' }));
    }
    expect(screen.getByRole('switch', { name: 'roomsPanel.autoSync' })).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('calls onLoginRoom when read-only user upgrades with guest password', async () => {
    meshcoreClearAllRoomSessions();
    const room = makeRoom(0x100b, 'Upgrade Room');
    const nodes = new Map<number, MeshNode>([[room.node_id, room]]);
    meshcoreApplyRoomSession(room.node_id, {
      guestPassword: '',
      adminPassword: '',
      role: 'readonly',
    });
    const onLoginRoom = vi.fn().mockResolvedValue(undefined);
    renderRoomsPanel(nodes, { initialRoomTarget: room.node_id, onLoginRoom });

    fireEvent.change(screen.getByLabelText('roomsPanel.guestPasswordLabel'), {
      target: { value: 'hello' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'roomsPanel.upgradeAccess' }));

    await waitFor(() => {
      expect(onLoginRoom).toHaveBeenCalledWith(
        room.node_id,
        'hello',
        expect.objectContaining({ guestPassword: 'hello', forceRelogin: true }),
      );
    });
  });

  it('opens Repeater ops for a read-only session without showing Rooms CLI/ACL', () => {
    const room = makeRoom(0x100c, 'Admin Elevate Room');
    const nodes = new Map<number, MeshNode>([[room.node_id, room]]);
    meshcoreApplyRoomSession(room.node_id, {
      guestPassword: '',
      adminPassword: '',
      role: 'readonly',
    });
    const onOpenRepeaterOps = vi.fn();
    renderRoomsPanel(nodes, { initialRoomTarget: room.node_id, onOpenRepeaterOps });

    fireEvent.click(screen.getByRole('button', { name: 'conversationToolbar.moreActions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'roomsPanel.manageRoom' }));

    expect(onOpenRepeaterOps).toHaveBeenCalledWith(room.node_id);
    expect(screen.queryByPlaceholderText('roomsPanel.cliPlaceholder')).not.toBeInTheDocument();
    expect(screen.queryByText('roomsPanel.aclPubkeyLabel')).not.toBeInTheDocument();
  });

  it('shows login form for room B while room A login is in progress', () => {
    meshcoreClearAllRoomSessions();
    const roomA = makeRoom(0x1001, 'Room A');
    const roomB = makeRoom(0x1002, 'Room B');
    const nodes = new Map<number, MeshNode>([
      [roomA.node_id, roomA],
      [roomB.node_id, roomB],
    ]);
    const onLoginRoom = vi.fn(
      () =>
        new Promise<void>(() => {
          /* hang */
        }),
    );

    renderRoomsPanel(nodes, { initialRoomTarget: roomA.node_id, onLoginRoom });
    fireEvent.click(screen.getByText('roomsPanel.loginButton'));
    expect(screen.getByText('roomsPanel.loggingIn')).toBeInTheDocument();

    fireEvent.click(screen.getByText('Room B'));
    expect(screen.getByText('roomsPanel.loginTitle')).toBeInTheDocument();
    expect(screen.queryByText('roomsPanel.loggingIn')).not.toBeInTheDocument();
  });

  it('queues room B login while room A login is in progress', () => {
    meshcoreClearAllRoomSessions();
    const roomA = makeRoom(0x1001, 'Room A');
    const roomB = makeRoom(0x1002, 'Room B');
    const nodes = new Map<number, MeshNode>([
      [roomA.node_id, roomA],
      [roomB.node_id, roomB],
    ]);
    const onLoginRoom = vi.fn(
      () =>
        new Promise<void>(() => {
          /* hang */
        }),
    );

    renderRoomsPanel(nodes, { initialRoomTarget: roomA.node_id, onLoginRoom });
    fireEvent.click(screen.getByText('roomsPanel.loginButton'));
    fireEvent.click(screen.getByText('Room B'));
    fireEvent.click(screen.getByText('roomsPanel.loginButton'));

    expect(onLoginRoom).toHaveBeenCalledTimes(2);
    expect(
      screen.getAllByLabelText('roomsPanel.loggingInMarkerAria').length,
    ).toBeGreaterThanOrEqual(1);
  });

  it('cancel login calls onCancelRoomLogin and restores the login form', async () => {
    meshcoreClearAllRoomSessions();
    const room = makeRoom(0x1003, 'Cancel Room');
    const nodes = new Map<number, MeshNode>([[room.node_id, room]]);
    const onLoginRoom = vi.fn(
      () =>
        new Promise<void>(() => {
          /* hang */
        }),
    );
    const onCancelRoomLogin = vi.fn();

    renderRoomsPanel(nodes, {
      initialRoomTarget: room.node_id,
      onLoginRoom,
      onCancelRoomLogin,
    });
    fireEvent.click(screen.getByText('roomsPanel.loginButton'));
    await waitFor(() => {
      expect(screen.getByText('roomsPanel.loggingIn')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByLabelText('roomsPanel.cancelLogin'));
    expect(onCancelRoomLogin).toHaveBeenCalledWith(room.node_id);
    await waitFor(() => {
      expect(screen.getByText('roomsPanel.loginTitle')).toBeInTheDocument();
    });
  });

  it('cancels the locally pending room even after selecting another room', () => {
    meshcoreClearAllRoomSessions();
    const roomA = makeRoom(0x1007, 'Pending Room A');
    const roomB = makeRoom(0x1008, 'Selected Room B');
    const nodes = new Map<number, MeshNode>([
      [roomA.node_id, roomA],
      [roomB.node_id, roomB],
    ]);
    const onLoginRoom = vi.fn(
      () =>
        new Promise<void>(() => {
          /* hang */
        }),
    );
    const onCancelRoomLogin = vi.fn();
    renderRoomsPanel(nodes, {
      initialRoomTarget: roomA.node_id,
      onLoginRoom,
      onCancelRoomLogin,
    });
    fireEvent.click(screen.getByText('roomsPanel.loginButton'));
    fireEvent.click(screen.getByText('Selected Room B'));
    fireEvent.click(screen.getByRole('button', { name: 'roomsPanel.cancelLogin' }));

    expect(onCancelRoomLogin).toHaveBeenCalledTimes(1);
    expect(onCancelRoomLogin).toHaveBeenCalledWith(roomA.node_id);
    expect(onCancelRoomLogin).not.toHaveBeenCalledWith(roomB.node_id);
  });

  it('cancels every locally pending room before clearing loading state', () => {
    meshcoreClearAllRoomSessions();
    const roomA = makeRoom(0x1009, 'Multi Room A');
    const roomB = makeRoom(0x100a, 'Multi Room B');
    const nodes = new Map<number, MeshNode>([
      [roomA.node_id, roomA],
      [roomB.node_id, roomB],
    ]);
    const onLoginRoom = vi.fn(
      () =>
        new Promise<void>(() => {
          /* hang */
        }),
    );
    const onCancelRoomLogin = vi.fn();
    renderRoomsPanel(nodes, {
      initialRoomTarget: roomA.node_id,
      onLoginRoom,
      onCancelRoomLogin,
    });
    fireEvent.click(screen.getByText('roomsPanel.loginButton'));
    fireEvent.click(screen.getByText('Multi Room B'));
    fireEvent.click(screen.getByText('roomsPanel.loginButton'));
    fireEvent.click(screen.getByRole('button', { name: 'roomsPanel.cancelLogin' }));

    expect(onCancelRoomLogin).toHaveBeenCalledTimes(2);
    expect(onCancelRoomLogin).toHaveBeenCalledWith(roomA.node_id);
    expect(onCancelRoomLogin).toHaveBeenCalledWith(roomB.node_id);
  });

  it('translates meshcore roomLogin.noRoute instead of showing the raw key', async () => {
    meshcoreClearAllRoomSessions();
    const room = makeRoom(0x1005, 'No Route Room');
    const nodes = new Map<number, MeshNode>([[room.node_id, room]]);
    const onLoginRoom = vi.fn().mockRejectedValue(new Error('meshcore.errors.roomLogin.noRoute'));
    renderRoomsPanel(nodes, { initialRoomTarget: room.node_id, onLoginRoom });
    fireEvent.click(screen.getByText('roomsPanel.loginButton'));
    await waitFor(() => {
      expect(
        screen.getByText(
          'No route to this room server. Trace the node from the map or wait for path adverts, then try again.',
        ),
      ).toBeInTheDocument();
    });
    expect(screen.queryByText('meshcore.errors.roomLogin.noRoute')).not.toBeInTheDocument();
  });

  it('translates serialized pathSyncFailedDetail including radio error detail', async () => {
    meshcoreClearAllRoomSessions();
    const room = makeRoom(0x1006, 'Path Sync Room');
    const nodes = new Map<number, MeshNode>([[room.node_id, room]]);
    const onLoginRoom = vi.fn().mockRejectedValue(
      new Error(
        serializeMeshcoreUserMessage({
          key: 'meshcore.errors.roomLogin.pathSyncFailedDetail',
          params: { detail: ' (timeout)' },
        }),
      ),
    );
    renderRoomsPanel(nodes, { initialRoomTarget: room.node_id, onLoginRoom });
    fireEvent.click(screen.getByText('roomsPanel.loginButton'));
    await waitFor(() => {
      expect(
        screen.getByText(
          'Could not program the route on your radio before login. Reconnect the device and try again. (timeout)',
        ),
      ).toBeInTheDocument();
    });
  });

  it('allows Login with empty guest password and sends blank', async () => {
    meshcoreClearAllRoomSessions();
    const room = makeRoom(0x1004, 'Empty Guest Room');
    const nodes = new Map<number, MeshNode>([[room.node_id, room]]);
    const onLoginRoom = vi.fn().mockResolvedValue(undefined);
    renderRoomsPanel(nodes, { initialRoomTarget: room.node_id, onLoginRoom });
    expect(screen.getByLabelText('roomsPanel.guestPasswordLabel')).toHaveValue('');
    expect(screen.getByText('roomsPanel.emptyGuestLoginHint')).toBeInTheDocument();
    expect(screen.getByText('roomsPanel.loginButton')).not.toBeDisabled();
    fireEvent.click(screen.getByText('roomsPanel.loginButton'));
    await waitFor(() => {
      expect(onLoginRoom).toHaveBeenCalledWith(
        room.node_id,
        '',
        expect.objectContaining({ guestPassword: '' }),
      );
    });
  });

  it('disables Upgrade access when guest password field is empty', () => {
    meshcoreClearAllRoomSessions();
    const room = makeRoom(0x100d, 'Upgrade Empty Room');
    const nodes = new Map<number, MeshNode>([[room.node_id, room]]);
    meshcoreApplyRoomSession(room.node_id, {
      guestPassword: '',
      adminPassword: '',
      role: 'readonly',
    });
    renderRoomsPanel(nodes, { initialRoomTarget: room.node_id });
    expect(screen.getByRole('button', { name: 'roomsPanel.upgradeAccess' })).toBeDisabled();
    expect(screen.getByText('roomsPanel.emptyGuestLoginHint')).toBeInTheDocument();
  });

  it('shows inbound room posts from messages prop when logged in', () => {
    meshcoreClearAllRoomSessions();
    const room = makeRoom(0x1005, 'Live Room');
    const nodes = new Map<number, MeshNode>([[room.node_id, room]]);
    meshcoreApplyRoomSession(room.node_id, {
      guestPassword: '',
      adminPassword: '',
      role: 'readonly',
    });
    const messages: ChatMessage[] = [
      buildMeshcoreRoomIncomingMessage({
        rawText: 'From Android',
        roomServerId: room.node_id,
        authorId: 0x200,
        authorName: 'Alice',
        timestamp: 5000,
        receivedVia: 'rf',
      }),
    ];
    renderRoomsPanel(nodes, {
      initialRoomTarget: room.node_id,
      messages,
      myNodeNum: 0x100,
      isActive: true,
    });
    expect(screen.getByText('From Android')).toBeInTheDocument();
  });

  it('shows unread count on unselected room row', () => {
    meshcoreClearAllRoomSessions();
    const roomA = makeRoom(0x1005, 'Room A');
    const roomB = makeRoom(0x1006, 'Room B');
    const nodes = new Map<number, MeshNode>([
      [roomA.node_id, roomA],
      [roomB.node_id, roomB],
    ]);
    meshcoreApplyRoomSession(roomB.node_id, {
      guestPassword: '',
      adminPassword: '',
      role: 'readonly',
    });
    const messages: ChatMessage[] = [
      buildMeshcoreRoomIncomingMessage({
        rawText: 'New post',
        roomServerId: roomA.node_id,
        authorId: 0x200,
        authorName: 'Alice',
        timestamp: 5000,
        receivedVia: 'rf',
      }),
    ];
    expect(computeRoomUnreadCounts(messages, {}, new Set([0x100])).get(roomA.node_id)).toBe(1);
    renderRoomsPanel(nodes, {
      initialRoomTarget: roomB.node_id,
      messages,
      myNodeNum: 0x100,
    });
    const roomAButton = screen.getByRole('button', { name: /Room A/i });
    expect(roomAButton).toHaveAttribute('data-unread', '1');
  });

  it('clears compose input after successful post', async () => {
    meshcoreClearAllRoomSessions();
    const room = makeRoom(0x1007, 'Post Room');
    const nodes = new Map<number, MeshNode>([[room.node_id, room]]);
    meshcoreApplyRoomSession(room.node_id, {
      guestPassword: 'hello',
      adminPassword: '',
      role: 'readwrite',
    });
    const onSendRoomPost = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(
      <RoomsPanel
        nodes={nodes}
        messages={[]}
        myNodeNum={1}
        isConnected
        initialRoomTarget={room.node_id}
        onLoginRoom={vi.fn().mockResolvedValue(undefined)}
        onCancelRoomLogin={vi.fn()}
        onLeaveRoom={vi.fn().mockResolvedValue(undefined)}
        onSendRoomPost={onSendRoomPost}
        onSendRoomAdminCli={vi.fn()}
      />,
    );
    const textarea = screen.getByRole('textbox');
    await user.type(textarea, 'hello');
    await user.click(screen.getByRole('button', { name: 'roomsPanel.postButton' }));
    await waitFor(() => {
      expect(onSendRoomPost).toHaveBeenCalledWith(room.node_id, 'hello');
    });
    expect(textarea).toHaveValue('');
  });

  it('shows inline error when post fails and keeps draft', async () => {
    meshcoreClearAllRoomSessions();
    const room = makeRoom(0x1008, 'Fail Room');
    const nodes = new Map<number, MeshNode>([[room.node_id, room]]);
    meshcoreApplyRoomSession(room.node_id, {
      guestPassword: 'hello',
      adminPassword: '',
      role: 'readwrite',
    });
    const onSendRoomPost = vi.fn().mockRejectedValue(new Error('timeout'));
    const user = userEvent.setup();
    render(
      <RoomsPanel
        nodes={nodes}
        messages={[]}
        myNodeNum={1}
        isConnected
        initialRoomTarget={room.node_id}
        onLoginRoom={vi.fn().mockResolvedValue(undefined)}
        onCancelRoomLogin={vi.fn()}
        onLeaveRoom={vi.fn().mockResolvedValue(undefined)}
        onSendRoomPost={onSendRoomPost}
        onSendRoomAdminCli={vi.fn()}
      />,
    );
    const textarea = screen.getByRole('textbox');
    await user.type(textarea, 'retry me');
    await user.click(screen.getByRole('button', { name: 'roomsPanel.postButton' }));
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('timeout');
    });
    expect(textarea).toHaveValue('retry me');
  });

  it('Refresh ACL in Members calls get acl', async () => {
    meshcoreClearAllRoomSessions();
    const room = makeRoom(0x1010, 'ACL Room');
    const nodes = new Map<number, MeshNode>([[room.node_id, room]]);
    meshcoreApplyRoomSession(room.node_id, {
      guestPassword: '',
      adminPassword: 'password',
      role: 'admin',
    });
    const onSendRoomAdminCli = vi.fn().mockResolvedValue('aabbccdd 3\n');
    renderRoomsPanel(nodes, { initialRoomTarget: room.node_id, onSendRoomAdminCli });
    await act(async () => {});
    // jsdom's default viewport matches the side-overlay query, so Room details start closed.
    if (!screen.queryByText(/roomsPanel.membersHeading/)) {
      fireEvent.click(screen.getByRole('button', { name: 'roomsPanel.details' }));
    }
    fireEvent.click(screen.getByText(/roomsPanel.membersHeading/));
    fireEvent.click(screen.getByLabelText('roomsPanel.membersRefreshAcl'));
    await waitFor(() => {
      expect(onSendRoomAdminCli).toHaveBeenCalledWith(room.node_id, 'get acl');
    });
  });

  it('jumps to Repeaters & Rooms ops from Manage without opening CLI drawer', () => {
    meshcoreClearAllRoomSessions();
    const room = makeRoom(0x1009, 'Admin Room');
    const nodes = new Map<number, MeshNode>([[room.node_id, room]]);
    meshcoreApplyRoomSession(room.node_id, {
      guestPassword: '',
      adminPassword: 'password',
      role: 'admin',
    });
    const onOpenRepeaterOps = vi.fn();
    render(
      <RoomsPanel
        nodes={nodes}
        messages={[]}
        myNodeNum={1}
        isConnected
        initialRoomTarget={room.node_id}
        onLoginRoom={vi.fn().mockResolvedValue(undefined)}
        onCancelRoomLogin={vi.fn()}
        onLeaveRoom={vi.fn().mockResolvedValue(undefined)}
        onSendRoomPost={vi.fn()}
        onSendRoomAdminCli={vi.fn()}
        onOpenRepeaterOps={onOpenRepeaterOps}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'conversationToolbar.moreActions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'roomsPanel.manageRoom' }));
    expect(onOpenRepeaterOps).toHaveBeenCalledWith(room.node_id);
    expect(screen.queryByText('roomsPanel.manageHeading')).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText('roomsPanel.cliPlaceholder')).not.toBeInTheDocument();
  });

  it('shows delivery status badge on own room posts', () => {
    meshcoreClearAllRoomSessions();
    const room = makeRoom(0x100a, 'Status Room');
    const nodes = new Map<number, MeshNode>([[room.node_id, room]]);
    meshcoreApplyRoomSession(room.node_id, {
      guestPassword: '',
      adminPassword: '',
      role: 'readonly',
    });
    const messages: ChatMessage[] = [
      {
        ...buildMeshcoreRoomIncomingMessage({
          rawText: 'My post',
          roomServerId: room.node_id,
          authorId: 0x100,
          authorName: 'Me',
          timestamp: 6000,
          receivedVia: 'rf',
        }),
        status: 'acked',
      },
    ];
    renderRoomsPanel(nodes, {
      initialRoomTarget: room.node_id,
      messages,
      myNodeNum: 0x100,
      connectionType: 'ble',
    });
    expect(screen.getByText(/messageStatusBadge\.transportBt/)).toBeInTheDocument();
  });

  it('links to Network Room servers from the joined list chrome', () => {
    const room = makeRoom(0x10ab, 'Joined Room');
    const nodes = new Map<number, MeshNode>([[room.node_id, room]]);
    const onOpenRoomServers = vi.fn();
    renderRoomsPanel(nodes, {
      initialRoomTarget: room.node_id,
      onOpenRoomServers,
    });
    expect(screen.getByText('roomsPanel.joinedListHint')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'roomsPanel.browseRoomServersAria' }));
    expect(onOpenRoomServers).toHaveBeenCalledTimes(1);
  });

  it('removes a room from Chat Rooms and clears last-read', async () => {
    meshcoreClearAllRoomSessions();
    const room = { ...makeRoom(0x10aa, 'Dismiss Room'), favorited: false };
    const nodes = new Map<number, MeshNode>([[room.node_id, room]]);
    savePersistedRoomsLastRead({ [room.node_id]: 5_000 });
    const onToggleFavorite = vi.fn();

    renderRoomsPanel(nodes, {
      initialRoomTarget: room.node_id,
      onToggleFavorite,
    });

    expect(screen.getAllByText('Dismiss Room').length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: 'roomsPanel.moreActions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'roomsPanel.removeFromRooms' }));
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', {
        name: 'roomsPanel.removeFromRooms',
      }),
    );

    await waitFor(() => {
      expect(screen.queryByText('Dismiss Room')).not.toBeInTheDocument();
    });
    expect(loadPersistedRoomsLastRead()[room.node_id]).toBeUndefined();
    expect(screen.getByText('roomsPanel.noJoinedRoomsYet')).toBeInTheDocument();
  });

  it('shows leave in progress while onLeaveRoom is pending', async () => {
    meshcoreClearAllRoomSessions();
    const room = makeRoom(0x100b, 'Leave Room');
    const nodes = new Map<number, MeshNode>([[room.node_id, room]]);
    meshcoreApplyRoomSession(room.node_id, {
      guestPassword: 'hello',
      adminPassword: '',
      role: 'readwrite',
    });
    let resolveLeave!: () => void;
    const onLeaveRoom = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveLeave = resolve;
        }),
    );

    renderRoomsPanel(nodes, {
      initialRoomTarget: room.node_id,
      onLeaveRoom,
    });

    fireEvent.click(screen.getByLabelText('roomsPanel.leaveRoom'));
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', {
        name: 'roomsPanel.leaveRoom',
      }),
    );
    expect(screen.getByText('roomsPanel.leaveRoomInProgress')).toBeInTheDocument();
    expect(screen.getByLabelText('roomsPanel.leavingRoom')).toBeDisabled();

    resolveLeave();
    await waitFor(() => {
      expect(onLeaveRoom).toHaveBeenCalledWith(room.node_id);
    });
  });

  it('shows login overlay after leave completes and session is cleared', async () => {
    meshcoreClearAllRoomSessions();
    const room = makeRoom(0x100c, 'Left Room');
    const nodes = new Map<number, MeshNode>([[room.node_id, room]]);
    meshcoreApplyRoomSession(room.node_id, {
      guestPassword: 'hello',
      adminPassword: '',
      role: 'readwrite',
    });
    const onLeaveRoom = vi.fn((nodeId: number) => {
      meshcoreClearRoomSession(nodeId);
      return Promise.resolve();
    });

    renderRoomsPanel(nodes, {
      initialRoomTarget: room.node_id,
      onLeaveRoom,
    });

    fireEvent.click(screen.getByLabelText('roomsPanel.leaveRoom'));
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', {
        name: 'roomsPanel.leaveRoom',
      }),
    );
    await waitFor(() => {
      expect(screen.getByText('roomsPanel.loginTitle')).toBeInTheDocument();
    });
  });

  it('does not leave when leave confirmation is cancelled', () => {
    meshcoreClearAllRoomSessions();
    const room = makeRoom(0x100e, 'Stay Room');
    const nodes = new Map<number, MeshNode>([[room.node_id, room]]);
    meshcoreApplyRoomSession(room.node_id, {
      guestPassword: 'hello',
      adminPassword: '',
      role: 'readwrite',
    });
    const onLeaveRoom = vi.fn().mockResolvedValue(undefined);

    renderRoomsPanel(nodes, {
      initialRoomTarget: room.node_id,
      onLeaveRoom,
    });

    fireEvent.click(screen.getByLabelText('roomsPanel.leaveRoom'));
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'common.cancel' }),
    );
    expect(onLeaveRoom).not.toHaveBeenCalled();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('dismisses leave confirmation when the selected room changes', async () => {
    meshcoreClearAllRoomSessions();
    const roomA = makeRoom(0x1010, 'Room A');
    const roomB = makeRoom(0x1011, 'Room B');
    const nodes = new Map<number, MeshNode>([
      [roomA.node_id, roomA],
      [roomB.node_id, roomB],
    ]);
    meshcoreApplyRoomSession(roomA.node_id, {
      guestPassword: 'hello',
      adminPassword: '',
      role: 'readwrite',
    });
    meshcoreApplyRoomSession(roomB.node_id, {
      guestPassword: 'hello',
      adminPassword: '',
      role: 'readwrite',
    });
    const onLeaveRoom = vi.fn().mockResolvedValue(undefined);

    renderRoomsPanel(nodes, {
      initialRoomTarget: roomA.node_id,
      onLeaveRoom,
      isActive: true,
    });

    fireEvent.click(screen.getByLabelText('roomsPanel.leaveRoom'));
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Room B/i }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(onLeaveRoom).not.toHaveBeenCalled();
  });

  it('dismisses leave confirmation when the panel becomes inactive', () => {
    meshcoreClearAllRoomSessions();
    const room = makeRoom(0x1012, 'Inactive Room');
    const nodes = new Map<number, MeshNode>([[room.node_id, room]]);
    meshcoreApplyRoomSession(room.node_id, {
      guestPassword: 'hello',
      adminPassword: '',
      role: 'readwrite',
    });
    const onLeaveRoom = vi.fn().mockResolvedValue(undefined);
    const props = {
      nodes,
      messages: [] as ComponentProps<typeof RoomsPanel>['messages'],
      myNodeNum: 1,
      isConnected: true,
      isActive: true,
      initialRoomTarget: room.node_id,
      onLoginRoom: vi.fn().mockResolvedValue(undefined),
      onCancelRoomLogin: vi.fn(),
      onLeaveRoom,
      onSendRoomPost: vi.fn(),
      onSendRoomAdminCli: vi.fn(),
    };
    const view = render(<RoomsPanel {...props} />);

    fireEvent.click(screen.getByLabelText('roomsPanel.leaveRoom'));
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    view.rerender(<RoomsPanel {...props} isActive={false} />);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(onLeaveRoom).not.toHaveBeenCalled();
  });

  it('links Rooms Docs to the MeshCore rooms section', () => {
    meshcoreClearAllRoomSessions();
    const room = makeRoom(0x100f, 'Docs Room');
    renderRoomsPanel(new Map([[room.node_id, room]]));
    expect(screen.getByRole('link', { name: 'common.docsLink' })).toHaveAttribute(
      'href',
      'https://colorado-mesh.github.io/mesh-client/meshcore/#rooms-bbs',
    );
  });

  it('shows leave error and keeps composer when onLeaveRoom fails', async () => {
    meshcoreClearAllRoomSessions();
    const room = makeRoom(0x100d, 'Stuck Room');
    const nodes = new Map<number, MeshNode>([[room.node_id, room]]);
    meshcoreApplyRoomSession(room.node_id, {
      guestPassword: 'hello',
      adminPassword: '',
      role: 'readwrite',
    });
    const onLeaveRoom = vi.fn().mockRejectedValue(new Error('Room logout timed out'));

    renderRoomsPanel(nodes, {
      initialRoomTarget: room.node_id,
      onLeaveRoom,
    });

    fireEvent.click(screen.getByLabelText('roomsPanel.leaveRoom'));
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', {
        name: 'roomsPanel.leaveRoom',
      }),
    );
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Room logout timed out');
    });
    expect(screen.getByRole('textbox')).toBeInTheDocument();
  });

  it('shows message poster control when poster has a public key', () => {
    meshcoreClearAllRoomSessions();
    const roomId = 0x2001;
    const posterId = 0xabcd1234;
    const room = makeRoom(roomId, 'Chat Room');
    const poster: MeshNode = {
      node_id: posterId,
      long_name: 'Poster',
      short_name: '',
      hw_model: 'Companion',
      battery: 0,
      snr: 0,
      rssi: 0,
      last_heard: Date.now() / 1000,
      latitude: null,
      longitude: null,
      public_key_hex: 'aa'.repeat(32),
    };
    const nodes = new Map<number, MeshNode>([
      [room.node_id, room],
      [poster.node_id, poster],
    ]);
    meshcoreApplyRoomSession(roomId, {
      guestPassword: 'hello',
      adminPassword: '',
      role: 'readwrite',
    });
    const msg = buildMeshcoreRoomIncomingMessage({
      rawText: 'Hello',
      roomServerId: roomId,
      authorId: posterId,
      authorName: 'Poster',
      timestamp: Date.now(),
      receivedVia: 'rf',
    });
    const onMessageNode = vi.fn();

    renderRoomsPanel(nodes, {
      initialRoomTarget: roomId,
      messages: [msg],
      onMessageNode,
    });

    const dmButtons = screen.getAllByLabelText('nodeDetailModal.messageButton');
    const lastDmButton = dmButtons.at(-1);
    if (lastDmButton == null) throw new Error('expected DM button on room post');
    fireEvent.click(lastDmButton);
    expect(onMessageNode).toHaveBeenCalledWith(posterId);
  });

  it('keeps a star saved elsewhere while Rooms was open when Rooms stars a post', async () => {
    meshcoreClearAllRoomSessions();
    const roomId = 0x2004;
    const room = makeRoom(roomId, 'Shared Star Room');
    const nodes = new Map<number, MeshNode>([[room.node_id, room]]);
    meshcoreApplyRoomSession(roomId, {
      guestPassword: 'hello',
      adminPassword: '',
      role: 'readwrite',
    });
    const post = buildMeshcoreRoomIncomingMessage({
      rawText: 'Room keeper',
      roomServerId: roomId,
      authorId: 0x11,
      authorName: 'Author',
      timestamp: 1_700_000_000_000,
      receivedVia: 'rf',
    });
    renderRoomsPanel(nodes, { initialRoomTarget: roomId, messages: [post] });

    // The inbox (or the Chat panel) stars a DM while this panel is mounted.
    const dm: ChatMessage = {
      id: 42,
      sender_id: 0x33,
      sender_name: 'Bob',
      payload: 'DM keeper',
      channel: 0,
      to: 9,
      timestamp: 1_700_000_100_000,
    };
    act(() => {
      starInboxItems(
        buildUnifiedInboxItems({
          enabledProtocols: ['meshcore'],
          messagesByProtocol: { meshtastic: [], meshcore: [dm], reticulum: [], meshcom: [] },
        }),
      );
    });
    expect(loadStarred('meshcore').map((s) => s.payload)).toEqual(['DM keeper']);

    await userEvent.click(screen.getByLabelText('chatPanel.starMessage'));
    expect(
      loadStarred('meshcore')
        .map((s) => s.payload)
        .sort(),
    ).toEqual(['DM keeper', 'Room keeper']);
  });

  it('persists starred room posts under meshcore storage', async () => {
    meshcoreClearAllRoomSessions();
    const roomId = 0x2002;
    const room = makeRoom(roomId, 'Star Room');
    const nodes = new Map<number, MeshNode>([[room.node_id, room]]);
    meshcoreApplyRoomSession(roomId, {
      guestPassword: 'hello',
      adminPassword: '',
      role: 'readwrite',
    });
    const msg = buildMeshcoreRoomIncomingMessage({
      rawText: 'Bookmark me',
      roomServerId: roomId,
      authorId: 0x11,
      authorName: 'Author',
      timestamp: 1_700_000_000_000,
      receivedVia: 'rf',
    });

    renderRoomsPanel(nodes, { initialRoomTarget: roomId, messages: [msg] });

    await userEvent.click(screen.getByLabelText('chatPanel.starMessage'));
    const raw = localStorage.getItem('mesh-client:starred:meshcore');
    expect(raw).toBeTruthy();
    expect(raw).toContain('Bookmark me');
  });

  describe('two posts by one author in the same second', () => {
    const roomId = 0x2010;
    function setUpPair(): ChatMessage[] {
      meshcoreClearAllRoomSessions();
      meshcoreApplyRoomSession(roomId, {
        guestPassword: 'hello',
        adminPassword: '',
        role: 'readwrite',
      });
      return ['first in second', 'second in second'].map((rawText, i) =>
        buildMeshcoreRoomIncomingMessage({
          rawText,
          roomServerId: roomId,
          authorId: 0x11,
          authorName: 'Author',
          timestamp: 1_700_000_000_000 + i * 200,
          receivedVia: 'rf',
        }),
      );
    }
    const nodes = () => new Map<number, MeshNode>([[roomId, makeRoom(roomId, 'Pair Room')]]);

    it('stars only the post that was starred', async () => {
      const messages = setUpPair();
      renderRoomsPanel(nodes(), { initialRoomTarget: roomId, messages });

      await userEvent.click(screen.getAllByLabelText('chatPanel.starMessage')[1]);

      expect({
        starred: screen.getAllByLabelText('chatPanel.unstarMessage').length,
        unstarred: screen.getAllByLabelText('chatPanel.starMessage').length,
        saved: loadStarred('meshcore').map((s) => s.payload),
      }).toEqual({ starred: 1, unstarred: 1, saved: ['second in second'] });
    });

    it('jumps to the starred post of the two', async () => {
      const messages = setUpPair();
      renderRoomsPanel(nodes(), { initialRoomTarget: roomId, messages, isActive: true });
      await userEvent.click(screen.getAllByLabelText('chatPanel.starMessage')[1]);
      await userEvent.click(screen.getByLabelText('chatPanel.starredMessages'));
      mockScrollToIndex.mockClear();

      await userEvent.click(screen.getByLabelText('chatPanel.goToMessage'));

      expect(mockScrollToIndex).toHaveBeenCalledWith(1, { align: 'center', behavior: 'smooth' });
    });

    it('shows and jumps to a star saved before star ids carried the text', async () => {
      const messages = setUpPair();
      const second = messages[1];
      saveStarred('meshcore', [
        {
          starId: `room:${roomId}:${Math.floor(second.timestamp / 1000)}:${second.sender_id}`,
          timestamp: second.timestamp,
          payload: second.payload,
          sender_name: second.sender_name,
          sender_id: second.sender_id,
          viewKey: `room:${roomId}`,
          channel: second.channel,
          to: second.to ?? null,
          starredAt: Date.now(),
        },
      ]);
      renderRoomsPanel(nodes(), { initialRoomTarget: roomId, messages, isActive: true });
      const starredOnPosts = screen.getAllByLabelText('chatPanel.unstarMessage').length;
      await userEvent.click(screen.getByLabelText('chatPanel.starredMessages'));
      mockScrollToIndex.mockClear();

      await userEvent.click(screen.getByLabelText('chatPanel.goToMessage'));

      expect({ starredOnPosts, jump: mockScrollToIndex.mock.calls[0] }).toEqual({
        starredOnPosts: 1,
        jump: [1, { align: 'center', behavior: 'smooth' }],
      });
    });
  });

  it('keeps room post actions visible when alwaysShowMessageActions is set', () => {
    meshcoreClearAllRoomSessions();
    const roomId = 0x2003;
    const room = makeRoom(roomId, 'Always Actions Room');
    const nodes = new Map<number, MeshNode>([[room.node_id, room]]);
    meshcoreApplyRoomSession(roomId, {
      guestPassword: 'hello',
      adminPassword: '',
      role: 'readwrite',
    });
    const msg = buildMeshcoreRoomIncomingMessage({
      rawText: 'Always visible',
      roomServerId: roomId,
      authorId: 0x11,
      authorName: 'Author',
      timestamp: 1_700_000_000_000,
      receivedVia: 'rf',
    });

    renderRoomsPanel(nodes, {
      initialRoomTarget: roomId,
      messages: [msg],
      alwaysShowMessageActions: true,
    });

    const star = screen.getByLabelText('chatPanel.starMessage');
    const row = star.parentElement;
    expect(row?.className).toContain('opacity-100');
    expect(row?.className).not.toMatch(/(?:^|\s)opacity-0(?:\s|$)/);
  });

  it('uses hover/focus-within visibility for room post actions by default', () => {
    meshcoreClearAllRoomSessions();
    const roomId = 0x2004;
    const room = makeRoom(roomId, 'Hover Actions Room');
    const nodes = new Map<number, MeshNode>([[room.node_id, room]]);
    meshcoreApplyRoomSession(roomId, {
      guestPassword: 'hello',
      adminPassword: '',
      role: 'readwrite',
    });
    const msg = buildMeshcoreRoomIncomingMessage({
      rawText: 'Hover me',
      roomServerId: roomId,
      authorId: 0x11,
      authorName: 'Author',
      timestamp: 1_700_000_000_000,
      receivedVia: 'rf',
    });

    renderRoomsPanel(nodes, { initialRoomTarget: roomId, messages: [msg] });

    const star = screen.getByLabelText('chatPanel.starMessage');
    const row = star.parentElement;
    expect(row?.className).toMatch(/(?:^|\s)opacity-0(?:\s|$)/);
    expect(row?.className).toContain('group-focus-within/msg:opacity-100');
    expect(row?.className).toContain('group-hover/msg:opacity-100');
  });

  it('shows saved passwords section collapsed by default when credentials exist', async () => {
    const room = makeRoom(0x1020, 'Saved List Room');
    const nodes = new Map<number, MeshNode>([[room.node_id, room]]);
    await setMeshcoreRoomCredential(room.node_id, { guestPassword: 'hello' });

    renderRoomsPanel(nodes);

    expect(screen.getByText('roomsPanel.savedPasswordsCount')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'roomsPanel.forgetSavedPasswordAria' }),
    ).not.toBeInTheDocument();
    await userEvent.click(screen.getByText('roomsPanel.savedPasswordsCount'));
    expect(
      screen.getAllByRole('button', { name: 'roomsPanel.forgetSavedPasswordAria' }).length,
    ).toBeGreaterThan(0);
  });

  it('forget saved password clears credential from storage', async () => {
    const room = makeRoom(0x1021, 'Forget Room');
    const nodes = new Map<number, MeshNode>([[room.node_id, room]]);
    await setMeshcoreRoomCredential(room.node_id, { guestPassword: 'hello' });
    mergeAppSetting(
      `meshcoreRoomSync:${String(room.node_id >>> 0)}`,
      JSON.stringify({ enabled: true, intervalMinutes: 60, autoLoginOnConnect: true }),
      'RoomsPanel.test forget sync',
    );

    renderRoomsPanel(nodes, { initialRoomTarget: room.node_id });

    await userEvent.click(
      screen.getAllByRole('button', { name: 'roomsPanel.forgetSavedPasswordAria' })[0],
    );
    await userEvent.click(screen.getByRole('button', { name: 'roomsPanel.forgetSavedPassword' }));

    await waitFor(() => {
      expect(getMeshcoreRoomCredential(room.node_id)).toBeUndefined();
    });
    expect(getMeshcoreRoomSyncConfig(room.node_id).enabled).toBe(false);
    expect(getMeshcoreRoomSyncConfig(room.node_id).autoLoginOnConnect).toBe(false);
    expect(screen.queryByText('roomsPanel.savedPasswordsCount')).not.toBeInTheDocument();
  });

  it('login overlay shows stop auto-login when saved credential has auto-login enabled', async () => {
    const room = makeRoom(0x1022, 'Stop Auto Room');
    const nodes = new Map<number, MeshNode>([[room.node_id, room]]);
    await setMeshcoreRoomCredential(room.node_id, { guestPassword: 'hello' });

    renderRoomsPanel(nodes, { initialRoomTarget: room.node_id });

    await waitFor(() => {
      expect(screen.getByText('roomsPanel.loginTitle')).toBeInTheDocument();
    });
    expect(screen.getByText('roomsPanel.statusPasswordSaved')).toBeInTheDocument();
    expect(
      screen.getAllByRole('button', { name: 'roomsPanel.stopAutoLoginAria' }).length,
    ).toBeGreaterThan(0);
  });

  it('login overlay does not offer auto-login for an admin-only credential', async () => {
    const room = makeRoom(0x10221, 'Admin Only Login Card');
    const nodes = new Map<number, MeshNode>([[room.node_id, room]]);
    await setMeshcoreRoomCredential(room.node_id, { adminPassword: 'ops' });

    renderRoomsPanel(nodes, { initialRoomTarget: room.node_id });

    await waitFor(() => {
      expect(screen.getByText('roomsPanel.loginTitle')).toBeInTheDocument();
    });
    expect(screen.getByText('roomsPanel.statusPasswordSaved')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'roomsPanel.enableAutoLoginAria' }),
    ).not.toBeInTheDocument();
  });

  it('login overlay can re-enable auto-login for a blank guest password', async () => {
    const room = makeRoom(0x10222, 'Blank Guest Login Card');
    const nodes = new Map<number, MeshNode>([[room.node_id, room]]);
    await setMeshcoreRoomCredential(room.node_id, { guestPassword: '' });
    mergeAppSetting(
      meshcoreRoomSyncSettingForNode(room.node_id),
      JSON.stringify({ enabled: false, intervalMinutes: 60, autoLoginOnConnect: false }),
      'RoomsPanel.test blank guest enable auto',
    );

    renderRoomsPanel(nodes, { initialRoomTarget: room.node_id });
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'roomsPanel.enableAutoLoginAria' })).toBeEnabled();
    });
  });

  it('login overlay can re-enable auto-login when saved credential has it turned off', async () => {
    const room = makeRoom(0x1023, 'Enable Auto Room');
    const nodes = new Map<number, MeshNode>([[room.node_id, room]]);
    await setMeshcoreRoomCredential(room.node_id, { guestPassword: 'hello' });
    mergeAppSetting(
      meshcoreRoomSyncSettingForNode(room.node_id),
      JSON.stringify({ enabled: false, intervalMinutes: 60, autoLoginOnConnect: false }),
      'RoomsPanel.test enable auto sync',
    );

    renderRoomsPanel(nodes, { initialRoomTarget: room.node_id });

    await waitFor(() => {
      expect(screen.getByText('roomsPanel.loginTitle')).toBeInTheDocument();
    });
    expect(
      screen.queryByRole('button', { name: 'roomsPanel.stopAutoLoginAria' }),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'roomsPanel.enableAutoLoginAria' }));

    await waitFor(() => {
      expect(getMeshcoreRoomSyncConfig(room.node_id).autoLoginOnConnect).toBe(true);
    });
    expect(
      screen.getAllByRole('button', { name: 'roomsPanel.stopAutoLoginAria' }).length,
    ).toBeGreaterThan(0);
  });

  it('login overlay keeps auto-login off when enabling it fails to persist', async () => {
    const room = makeRoom(0x1024, 'Enable Auto Fail Room');
    const nodes = new Map<number, MeshNode>([[room.node_id, room]]);
    await setMeshcoreRoomCredential(room.node_id, { guestPassword: 'hello' });
    mergeAppSetting(
      meshcoreRoomSyncSettingForNode(room.node_id),
      JSON.stringify({ enabled: false, intervalMinutes: 60, autoLoginOnConnect: false }),
      'RoomsPanel.test enable auto fail sync',
    );
    const setSpy = vi
      .spyOn(window.electronAPI.appSettings, 'set')
      .mockRejectedValue(new Error('disk full'));
    const warn = mockConsoleWarn();
    try {
      renderRoomsPanel(nodes, { initialRoomTarget: room.node_id });
      await waitFor(() => {
        expect(screen.getByText('roomsPanel.loginTitle')).toBeInTheDocument();
      });
      fireEvent.click(screen.getByRole('button', { name: 'roomsPanel.enableAutoLoginAria' }));

      await waitFor(() => {
        expect(warn.spy).toHaveBeenCalledWith(
          expect.stringContaining('[RoomsPanel] save auto-login failed'),
        );
      });
      expect(getMeshcoreRoomSyncConfig(room.node_id).autoLoginOnConnect).toBe(false);
      expect(
        screen.getByRole('button', { name: 'roomsPanel.enableAutoLoginAria' }),
      ).toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: 'roomsPanel.stopAutoLoginAria' }),
      ).not.toBeInTheDocument();
    } finally {
      warn.restore();
      setSpy.mockRestore();
    }
  });

  it('loads saved sync controls for a room opened directly as the initial target', async () => {
    meshcoreClearAllRoomSessions();
    const room = makeRoom(0x1027, 'Initial Sync Room');
    const nodes = new Map<number, MeshNode>([[room.node_id, room]]);
    await setMeshcoreRoomCredential(room.node_id, { guestPassword: 'hello' });
    mergeAppSetting(
      meshcoreRoomSyncSettingForNode(room.node_id),
      JSON.stringify({ enabled: true, intervalMinutes: 240, autoLoginOnConnect: true }),
      'RoomsPanel.test initial sync config',
    );
    renderRoomsPanel(nodes, { initialRoomTarget: room.node_id });
    await act(async () => {});
    if (!screen.queryByRole('switch', { name: 'roomsPanel.autoLoginOnConnect' })) {
      fireEvent.click(screen.getByRole('button', { name: 'roomsPanel.details' }));
    }
    expect(screen.getByRole('switch', { name: 'roomsPanel.autoLoginOnConnect' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    expect(screen.getByRole('switch', { name: 'roomsPanel.autoSync' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    expect(screen.getByRole('combobox')).toHaveValue('240');
  });

  it('a failed auto-login save for one room does not reset the newly selected room switch', async () => {
    meshcoreClearAllRoomSessions();
    const roomA = makeRoom(0x1025, 'Switch Room A');
    const roomB = makeRoom(0x1026, 'Switch Room B');
    const nodes = new Map<number, MeshNode>([
      [roomA.node_id, roomA],
      [roomB.node_id, roomB],
    ]);
    for (const [room, autoLoginOnConnect] of [
      [roomA, false],
      [roomB, true],
    ] as const) {
      await setMeshcoreRoomCredential(room.node_id, { guestPassword: 'hello' });
      mergeAppSetting(
        meshcoreRoomSyncSettingForNode(room.node_id),
        JSON.stringify({ enabled: false, intervalMinutes: 60, autoLoginOnConnect }),
        'RoomsPanel.test switch race sync',
      );
      meshcoreApplyRoomSession(room.node_id, {
        guestPassword: 'hello',
        adminPassword: '',
        role: 'readwrite',
      });
    }
    let rejectSave: (e: Error) => void = () => {};
    // Hold only room A's auto-login write: other settings writes (deferred credential
    // bookkeeping from the setup above) may land before it.
    const syncKeyA = meshcoreRoomSyncSettingForNode(roomA.node_id);
    const originalSet = window.electronAPI.appSettings.set;
    const setSpy = vi
      .spyOn(window.electronAPI.appSettings, 'set')
      .mockImplementation((key: string, value: string) =>
        key === syncKeyA
          ? new Promise<{ changes: number }>((_resolve, reject) => {
              rejectSave = reject;
            })
          : originalSet(key, value),
      );
    const warn = mockConsoleWarn();
    try {
      renderRoomsPanel(nodes, { initialRoomTarget: roomA.node_id });
      // The initial room target is selected in a microtask; let it run so it cannot undo the
      // click on room B below.
      await act(async () => {});
      if (!screen.queryByRole('switch', { name: 'roomsPanel.autoLoginOnConnect' })) {
        fireEvent.click(screen.getByRole('button', { name: 'roomsPanel.details' }));
      }
      const switchA = screen.getByRole('switch', { name: 'roomsPanel.autoLoginOnConnect' });
      expect(switchA).toHaveAttribute('aria-checked', 'false');
      fireEvent.click(switchA);

      fireEvent.click(screen.getByRole('button', { name: /Switch Room B/i }));
      await waitFor(() => {
        expect(screen.getByRole('heading', { name: 'Switch Room B' })).toBeInTheDocument();
      });
      expect(screen.getByRole('switch', { name: 'roomsPanel.autoLoginOnConnect' })).toHaveAttribute(
        'aria-checked',
        'true',
      );

      rejectSave(new Error('disk full'));
      await waitFor(() => {
        expect(warn.spy).toHaveBeenCalledWith(
          expect.stringContaining('[RoomsPanel] save auto-login failed'),
        );
      });
      expect(screen.getByRole('heading', { name: 'Switch Room B' })).toBeInTheDocument();
      expect(screen.getByRole('switch', { name: 'roomsPanel.autoLoginOnConnect' })).toHaveAttribute(
        'aria-checked',
        'true',
      );
      expect(getMeshcoreRoomSyncConfig(roomA.node_id).autoLoginOnConnect).toBe(false);
    } finally {
      warn.restore();
      setSpy.mockRestore();
    }
  });

  it('does not auto-login on room select when saved credentials exist', async () => {
    const room = makeRoom(0x100e, 'Saved Creds Room');
    const nodes = new Map<number, MeshNode>([[room.node_id, room]]);
    await setMeshcoreRoomCredential(room.node_id, { guestPassword: 'hello' });

    renderRoomsPanel(nodes, {
      initialRoomTarget: room.node_id,
    });

    await waitFor(() => {
      expect(screen.getByText('roomsPanel.loginTitle')).toBeInTheDocument();
    });
  });

  it('offers saved-password login for a room with a stored credential', async () => {
    const room = makeRoom(0x1051, 'Saved Login Room');
    const nodes = new Map<number, MeshNode>([[room.node_id, room]]);
    await setMeshcoreRoomCredential(room.node_id, { guestPassword: 'hello' });
    const onLoginRoomWithSaved = vi.fn().mockResolvedValue(undefined);

    renderRoomsPanel(nodes, {
      initialRoomTarget: room.node_id,
      onLoginRoomWithSaved,
    });

    const button = await screen.findByRole('button', {
      name: 'roomsPanel.loginWithSavedPassword',
    });
    await userEvent.click(button);

    await waitFor(() => {
      expect(onLoginRoomWithSaved).toHaveBeenCalledWith(room.node_id);
    });
  });

  it('hides saved-password login when no credential is stored', () => {
    const room = makeRoom(0x1052, 'Unsaved Login Room');
    renderRoomsPanel(new Map<number, MeshNode>([[room.node_id, room]]), {
      initialRoomTarget: room.node_id,
      onLoginRoomWithSaved: vi.fn(),
    });

    expect(
      screen.queryByRole('button', { name: 'roomsPanel.loginWithSavedPassword' }),
    ).not.toBeInTheDocument();
  });

  it('shows red ring on room marker when auto-login failed', () => {
    const room = makeRoom(0x100f, 'Failed Auto Room');
    const nodes = new Map<number, MeshNode>([[room.node_id, room]]);
    setMeshcoreRoomAutoLoginFailure(room.node_id, 'timeout');

    renderRoomsPanel(nodes);

    const marker = screen.getByLabelText('roomsPanel.autoLoginFailedAria');
    expect(marker.className).toContain('ring-red-500');
  });

  it('translates serialized auto-login failure in the sidebar marker', () => {
    const room = makeRoom(0x1010, 'Serialized Auto Fail Room');
    const nodes = new Map<number, MeshNode>([[room.node_id, room]]);
    const serialized = serializeMeshcoreUserMessage({
      key: 'meshcore.errors.roomLogin.timedOut',
    });
    setMeshcoreRoomAutoLoginFailure(room.node_id, serialized);

    renderRoomsPanel(nodes);

    expect(screen.getByLabelText('roomsPanel.autoLoginFailedAria')).toBeInTheDocument();
    expect(
      screen.getByTitle(
        'Auto-login failed: Room login timed out. The room may be out of range or not responding.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(serialized)).not.toBeInTheDocument();
  });

  it('clears auto-login failure when re-enabling auto-login on connect', async () => {
    const room = makeRoom(0x1023, 'Re-enable Auto Room');
    const nodes = new Map<number, MeshNode>([[room.node_id, room]]);
    await setMeshcoreRoomCredential(room.node_id, { guestPassword: 'hello' });
    mergeAppSetting(
      `meshcoreRoomSync:${String(room.node_id >>> 0)}`,
      JSON.stringify({ enabled: false, intervalMinutes: 60, autoLoginOnConnect: false }),
      'RoomsPanel.test re-enable sync',
    );
    setMeshcoreRoomAutoLoginFailure(room.node_id, 'wrong password');
    meshcoreApplyRoomSession(room.node_id, {
      guestPassword: 'hello',
      adminPassword: '',
      role: 'readwrite',
    });

    renderRoomsPanel(nodes, { initialRoomTarget: room.node_id });

    const toggle = screen.getByRole('switch', { name: 'roomsPanel.autoLoginOnConnect' });
    expect(toggle).not.toBeChecked();
    await userEvent.click(toggle);

    await waitFor(() => {
      expect(getMeshcoreRoomSyncConfig(room.node_id).autoLoginOnConnect).toBe(true);
    });
    expect(getMeshcoreRoomAutoLoginFailure(room.node_id)).toBeUndefined();
    expect(screen.queryByLabelText('roomsPanel.autoLoginFailedAria')).not.toBeInTheDocument();
  });

  it('saves the session password when auto-login is turned on without a saved one', async () => {
    // Connect-time auto-login only runs for rooms with a saved password, so a switch that is on
    // without one never logs in.
    const room = makeRoom(0x1024, 'Unsaved Auto Room');
    const nodes = new Map<number, MeshNode>([[room.node_id, room]]);
    mergeAppSetting(
      `meshcoreRoomSync:${String(room.node_id >>> 0)}`,
      JSON.stringify({ enabled: false, intervalMinutes: 60, autoLoginOnConnect: false }),
      'RoomsPanel.test unsaved auto-login',
    );
    meshcoreApplyRoomSession(room.node_id, {
      guestPassword: 'hello',
      adminPassword: '',
      role: 'readwrite',
    });
    expect(getMeshcoreRoomCredential(room.node_id)).toBeUndefined();

    renderRoomsPanel(nodes, { initialRoomTarget: room.node_id });

    await userEvent.click(screen.getByRole('switch', { name: 'roomsPanel.autoLoginOnConnect' }));

    await waitFor(() => {
      expect(getMeshcoreRoomCredential(room.node_id)).toEqual({ guestPassword: 'hello' });
    });
    expect(getMeshcoreRoomSyncConfig(room.node_id).autoLoginOnConnect).toBe(true);
    expect(listMeshcoreRoomAutoLoginOnConnectNodeIds()).toContain(room.node_id >>> 0);
  });

  it('keeps the Room details switches on the stored values when they change elsewhere', async () => {
    // A login with Remember password turns auto-login on in the runtime, outside this panel.
    const room = makeRoom(0x1029, 'Remembered Room');
    const nodes = new Map<number, MeshNode>([[room.node_id, room]]);
    await setMeshcoreRoomCredential(room.node_id, { guestPassword: 'hello' });
    mergeAppSetting(
      meshcoreRoomSyncSettingForNode(room.node_id),
      JSON.stringify({ enabled: false, intervalMinutes: 60, autoLoginOnConnect: false }),
      'RoomsPanel.test external sync change',
    );
    meshcoreApplyRoomSession(room.node_id, {
      guestPassword: 'hello',
      adminPassword: '',
      role: 'readwrite',
    });

    renderRoomsPanel(nodes, { initialRoomTarget: room.node_id });
    await act(async () => {});
    if (!screen.queryByRole('switch', { name: 'roomsPanel.autoLoginOnConnect' })) {
      fireEvent.click(screen.getByRole('button', { name: 'roomsPanel.details' }));
    }
    expect(screen.getByRole('switch', { name: 'roomsPanel.autoLoginOnConnect' })).toHaveAttribute(
      'aria-checked',
      'false',
    );

    await act(async () => {
      await setMeshcoreRoomSyncConfig(room.node_id, {
        enabled: true,
        intervalMinutes: 120,
        autoLoginOnConnect: true,
      });
    });

    expect(screen.getByRole('switch', { name: 'roomsPanel.autoLoginOnConnect' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    expect(screen.getByRole('switch', { name: 'roomsPanel.autoSync' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
  });

  it('keeps an unsaved Auto-sync edit when auto-login changes', async () => {
    const room = makeRoom(0x102a, 'Pending Sync Room');
    const nodes = new Map<number, MeshNode>([[room.node_id, room]]);
    await setMeshcoreRoomCredential(room.node_id, { guestPassword: 'hello' });
    mergeAppSetting(
      meshcoreRoomSyncSettingForNode(room.node_id),
      JSON.stringify({ enabled: false, intervalMinutes: 60, autoLoginOnConnect: false }),
      'RoomsPanel.test pending sync edit',
    );
    meshcoreApplyRoomSession(room.node_id, {
      guestPassword: 'hello',
      adminPassword: '',
      role: 'readwrite',
    });

    renderRoomsPanel(nodes, { initialRoomTarget: room.node_id });
    await act(async () => {});
    if (!screen.queryByRole('switch', { name: 'roomsPanel.autoLoginOnConnect' })) {
      fireEvent.click(screen.getByRole('button', { name: 'roomsPanel.details' }));
    }
    await userEvent.click(screen.getByRole('switch', { name: 'roomsPanel.autoSync' }));
    expect(screen.getByRole('button', { name: 'roomsPanel.saveSyncConfig' })).toBeInTheDocument();

    await userEvent.click(screen.getByRole('switch', { name: 'roomsPanel.autoLoginOnConnect' }));
    await waitFor(() => {
      expect(getMeshcoreRoomSyncConfig(room.node_id).autoLoginOnConnect).toBe(true);
    });
    expect(screen.getByRole('switch', { name: 'roomsPanel.autoSync' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    expect(getMeshcoreRoomSyncConfig(room.node_id).enabled).toBe(false);

    await userEvent.click(screen.getByRole('button', { name: 'roomsPanel.saveSyncConfig' }));
    await waitFor(() => {
      expect(getMeshcoreRoomSyncConfig(room.node_id).enabled).toBe(true);
    });
    expect(getMeshcoreRoomSyncConfig(room.node_id).autoLoginOnConnect).toBe(true);
  });

  it('leaves auto-login off when the room has no session or saved password left', async () => {
    const room = makeRoom(0x102b, 'Stale Switch Room');
    const nodes = new Map<number, MeshNode>([[room.node_id, room]]);
    mergeAppSetting(
      meshcoreRoomSyncSettingForNode(room.node_id),
      JSON.stringify({ enabled: false, intervalMinutes: 60, autoLoginOnConnect: false }),
      'RoomsPanel.test stale switch',
    );
    meshcoreApplyRoomSession(room.node_id, {
      guestPassword: 'hello',
      adminPassword: '',
      role: 'readwrite',
    });

    renderRoomsPanel(nodes, { initialRoomTarget: room.node_id }, { toasts: true });
    await act(async () => {});
    if (!screen.queryByRole('switch', { name: 'roomsPanel.autoLoginOnConnect' })) {
      fireEvent.click(screen.getByRole('button', { name: 'roomsPanel.details' }));
    }
    const toggle = screen.getByRole('switch', { name: 'roomsPanel.autoLoginOnConnect' });
    expect(toggle).toBeEnabled();

    // The session ends while the enabled switch is still on screen.
    meshcoreClearRoomSession(room.node_id);
    fireEvent.click(toggle);

    await waitFor(() => {
      expect(shownToasts()).toContain('roomsPanel.autoLoginRequiresSavedPassword');
    });
    expect(getMeshcoreRoomSyncConfig(room.node_id).autoLoginOnConnect).toBe(false);
    expect(getMeshcoreRoomCredential(room.node_id)).toBeUndefined();
    expect(screen.getByRole('switch', { name: 'roomsPanel.autoLoginOnConnect' })).toHaveAttribute(
      'aria-checked',
      'false',
    );
  });

  it('does not enable auto-login from an admin-only credential', async () => {
    const room = makeRoom(0x102c1, 'Admin Only Room');
    const nodes = new Map<number, MeshNode>([[room.node_id, room]]);
    await setMeshcoreRoomCredential(room.node_id, { adminPassword: 'ops' });
    mergeAppSetting(
      meshcoreRoomSyncSettingForNode(room.node_id),
      JSON.stringify({ enabled: false, intervalMinutes: 60, autoLoginOnConnect: false }),
      'RoomsPanel.test admin-only auto-login',
    );

    renderRoomsPanel(nodes, { initialRoomTarget: room.node_id }, { toasts: true });
    await act(async () => {});
    if (!screen.queryByRole('switch', { name: 'roomsPanel.autoLoginOnConnect' })) {
      fireEvent.click(screen.getByRole('button', { name: 'roomsPanel.details' }));
    }
    const toggle = screen.getByRole('switch', { name: 'roomsPanel.autoLoginOnConnect' });
    expect(toggle).toBeDisabled();
    expect(getMeshcoreRoomSyncConfig(room.node_id).autoLoginOnConnect).toBe(false);
    expect(getMeshcoreRoomCredential(room.node_id)).toEqual({ adminPassword: 'ops' });
  });

  it('leaves auto-login available for an intentional blank guest password', async () => {
    const room = makeRoom(0x102c3, 'Blank Guest Room');
    const nodes = new Map<number, MeshNode>([[room.node_id, room]]);
    await setMeshcoreRoomCredential(room.node_id, { guestPassword: '' });
    mergeAppSetting(
      meshcoreRoomSyncSettingForNode(room.node_id),
      JSON.stringify({ enabled: false, intervalMinutes: 60, autoLoginOnConnect: false }),
      'RoomsPanel.test blank guest auto-login',
    );

    renderRoomsPanel(nodes, { initialRoomTarget: room.node_id });
    await act(async () => {});
    if (!screen.queryByRole('switch', { name: 'roomsPanel.autoLoginOnConnect' })) {
      fireEvent.click(screen.getByRole('button', { name: 'roomsPanel.details' }));
    }
    expect(screen.getByRole('switch', { name: 'roomsPanel.autoLoginOnConnect' })).toBeEnabled();
  });

  it('saves the session guest password when auto-login is enabled on an admin-only record', async () => {
    const room = makeRoom(0x102c2, 'Admin Plus Session Room');
    const nodes = new Map<number, MeshNode>([[room.node_id, room]]);
    const roomKeyHex = 'ab'.repeat(32);
    await setMeshcoreRoomCredential(room.node_id, {
      adminPassword: 'ops',
      publicKeyHex: roomKeyHex,
    });
    mergeAppSetting(
      meshcoreRoomSyncSettingForNode(room.node_id),
      JSON.stringify({ enabled: false, intervalMinutes: 60, autoLoginOnConnect: false }),
      'RoomsPanel.test admin-only session guest',
    );
    meshcoreApplyRoomSession(room.node_id, {
      guestPassword: 'hello',
      adminPassword: '',
      role: 'readwrite',
      publicKeyHex: roomKeyHex,
    });

    renderRoomsPanel(nodes, { initialRoomTarget: room.node_id });
    await act(async () => {});
    if (!screen.queryByRole('switch', { name: 'roomsPanel.autoLoginOnConnect' })) {
      fireEvent.click(screen.getByRole('button', { name: 'roomsPanel.details' }));
    }
    await userEvent.click(screen.getByRole('switch', { name: 'roomsPanel.autoLoginOnConnect' }));

    await waitFor(() => {
      expect(getMeshcoreRoomSyncConfig(room.node_id).autoLoginOnConnect).toBe(true);
    });
    expect(getMeshcoreRoomCredential(room.node_id)).toEqual({
      guestPassword: 'hello',
      adminPassword: 'ops',
      publicKeyHex: roomKeyHex,
    });
  });

  it('keeps the Auto-sync edit and says so when saving sync settings fails', async () => {
    const room = makeRoom(0x102c, 'Full Disk Room');
    const nodes = new Map<number, MeshNode>([[room.node_id, room]]);
    await setMeshcoreRoomCredential(room.node_id, { guestPassword: 'hello' });
    const syncKey = meshcoreRoomSyncSettingForNode(room.node_id);
    mergeAppSetting(
      syncKey,
      JSON.stringify({ enabled: false, intervalMinutes: 60, autoLoginOnConnect: false }),
      'RoomsPanel.test sync save failure',
    );
    meshcoreApplyRoomSession(room.node_id, {
      guestPassword: 'hello',
      adminPassword: '',
      role: 'readwrite',
    });
    const originalSet = window.electronAPI.appSettings.set;
    const setSpy = vi
      .spyOn(window.electronAPI.appSettings, 'set')
      .mockImplementation((key: string, value: string) =>
        key === syncKey ? Promise.reject(new Error('disk full')) : originalSet(key, value),
      );
    const warn = mockConsoleWarn();
    try {
      renderRoomsPanel(nodes, { initialRoomTarget: room.node_id }, { toasts: true });
      await act(async () => {});
      if (!screen.queryByRole('switch', { name: 'roomsPanel.autoSync' })) {
        fireEvent.click(screen.getByRole('button', { name: 'roomsPanel.details' }));
      }
      await userEvent.click(screen.getByRole('switch', { name: 'roomsPanel.autoSync' }));
      await userEvent.click(screen.getByRole('button', { name: 'roomsPanel.saveSyncConfig' }));

      await waitFor(() => {
        expect(shownToasts()).toContain('roomsPanel.syncSaveFailed');
      });
      expect(warn.spy).toHaveBeenCalledWith(
        expect.stringContaining('[RoomsPanel] save sync settings failed'),
      );
      expect(screen.getByRole('button', { name: 'roomsPanel.saveSyncConfig' })).toBeInTheDocument();
      expect(screen.getByRole('switch', { name: 'roomsPanel.autoSync' })).toHaveAttribute(
        'aria-checked',
        'true',
      );
      expect(getMeshcoreRoomSyncConfig(room.node_id).enabled).toBe(false);
    } finally {
      warn.restore();
      setSpy.mockRestore();
    }
  });

  it('opens Room details before login so auto-login can be set there', async () => {
    meshcoreClearAllRoomSessions();
    const plain = makeRoom(0x1027, 'Plain Room');
    const keyed = makeRoom(0x1028, 'Keyed Room');
    const nodes = new Map<number, MeshNode>([
      [plain.node_id, plain],
      [keyed.node_id, keyed],
    ]);
    await setMeshcoreRoomCredential(keyed.node_id, { guestPassword: 'hello' });
    mergeAppSetting(
      meshcoreRoomSyncSettingForNode(keyed.node_id),
      JSON.stringify({ enabled: false, intervalMinutes: 60, autoLoginOnConnect: false }),
      'RoomsPanel.test details before login',
    );

    renderRoomsPanel(nodes, { initialRoomTarget: plain.node_id });
    await act(async () => {});
    expect(screen.getByRole('heading', { name: 'roomsPanel.loginTitle' })).toBeInTheDocument();
    if (!screen.queryByRole('switch', { name: 'roomsPanel.autoLoginOnConnect' })) {
      fireEvent.click(screen.getByRole('button', { name: 'roomsPanel.details' }));
    }
    expect(screen.getByRole('switch', { name: 'roomsPanel.autoLoginOnConnect' })).toBeDisabled();
    expect(screen.getByText('roomsPanel.autoLoginRequiresSavedPassword')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Keyed Room/ }));
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Keyed Room' })).toBeInTheDocument();
    });
    const keyedSwitch = screen.getByRole('switch', { name: 'roomsPanel.autoLoginOnConnect' });
    expect(keyedSwitch).toBeEnabled();
    await userEvent.click(keyedSwitch);

    await waitFor(() => {
      expect(getMeshcoreRoomSyncConfig(keyed.node_id).autoLoginOnConnect).toBe(true);
    });
    expect(listMeshcoreRoomAutoLoginOnConnectNodeIds()).toContain(keyed.node_id >>> 0);
  });

  it('clears auto-login failure marker after successful manual login', async () => {
    const room = makeRoom(0x1010, 'Recover Room');
    const nodes = new Map<number, MeshNode>([[room.node_id, room]]);
    setMeshcoreRoomAutoLoginFailure(room.node_id, 'timeout');
    const onLoginRoom = vi.fn().mockImplementation(() => {
      meshcoreApplyRoomSession(room.node_id, {
        guestPassword: 'hello',
        adminPassword: '',
        role: 'readwrite',
      });
    });

    renderRoomsPanel(nodes, { initialRoomTarget: room.node_id, onLoginRoom });

    await userEvent.click(screen.getByRole('button', { name: 'roomsPanel.loginButton' }));
    await waitFor(() => {
      expect(onLoginRoom).toHaveBeenCalled();
    });
    expect(screen.queryByLabelText('roomsPanel.autoLoginFailedAria')).not.toBeInTheDocument();
  });

  it('locks post stream scroll inside a fixed-height flex column', () => {
    meshcoreClearAllRoomSessions();
    const room = makeRoom(0x1011, 'Scroll Room');
    const nodes = new Map<number, MeshNode>([[room.node_id, room]]);
    meshcoreApplyRoomSession(room.node_id, {
      guestPassword: 'hello',
      adminPassword: '',
      role: 'readwrite',
    });

    render(
      <div className="flex flex-col" style={{ height: '600px' }}>
        <RoomsPanel
          nodes={nodes}
          messages={[]}
          myNodeNum={1}
          isConnected
          isActive
          initialRoomTarget={room.node_id}
          onLoginRoom={vi.fn().mockResolvedValue(undefined)}
          onCancelRoomLogin={vi.fn()}
          onLeaveRoom={vi.fn().mockResolvedValue(undefined)}
          onSendRoomPost={vi.fn()}
          onSendRoomAdminCli={vi.fn()}
        />
      </div>,
    );

    const stream = screen.getByTestId('rooms-post-stream');
    expect(stream).toHaveClass('overflow-y-auto', 'overscroll-contain', '[overflow-anchor:none]');
    expect(stream.parentElement).toHaveClass('min-h-0', 'flex-1');
    expect(screen.getByTestId('rooms-composer-footer')).toHaveClass('shrink-0');
  });

  it.each(
    (['linux', 'darwin', 'win32'] as const).flatMap((platform) =>
      [2, 3, 8, 60, 150].map((distance) => ({ platform, distance })),
    ),
  )(
    'follows room posts only within the bottom tolerance ($distance px from latest on $platform)',
    async ({ platform, distance }) => {
      vi.mocked(window.electronAPI.getPlatform).mockReturnValue(platform);
      mockIsAtEnd = true;
      const room = makeRoom(0x1017, 'Reading Room');
      meshcoreApplyRoomSession(room.node_id, {
        guestPassword: 'hello',
        adminPassword: '',
        role: 'readwrite',
      });
      const post = (timestamp: number) =>
        buildMeshcoreRoomIncomingMessage({
          rawText: `post ${timestamp}`,
          roomServerId: room.node_id,
          authorId: 0x200,
          authorName: 'Alice',
          timestamp,
          receivedVia: 'rf',
        });
      const props = {
        nodes: new Map([[room.node_id, room]]),
        myNodeNum: 1,
        isConnected: true,
        initialRoomTarget: room.node_id,
        onLoginRoom: vi.fn(),
        onCancelRoomLogin: vi.fn(),
        onLeaveRoom: vi.fn(),
        onSendRoomPost: vi.fn(),
        onSendRoomAdminCli: vi.fn(),
        isActive: true,
      };
      const { rerender } = render(<RoomsPanel {...props} messages={[post(2000)]} />);
      const stream = screen.getByTestId('rooms-post-stream');
      Object.defineProperties(stream, {
        scrollHeight: { value: 2000, configurable: true },
        clientHeight: { value: 400, configurable: true },
        scrollTop: { value: 1600 - distance, writable: true, configurable: true },
      });
      fireEvent.scroll(stream);
      mockScrollToEnd.mockClear();
      rerender(<RoomsPanel {...props} messages={[post(2000), post(3000)]} />);
      await waitFor(() => {
        expect(screen.getByText('post 3000')).toBeInTheDocument();
      });
      if (distance <= 2) {
        expect(mockScrollToEnd).toHaveBeenCalled();
      } else {
        expect(mockScrollToEnd).not.toHaveBeenCalled();
        expect(stream.scrollTop).toBe(1600 - distance);
      }
    },
  );

  it('restores stream scrollTop on tab re-entry instead of leaving it at the value set while hidden', () => {
    meshcoreClearAllRoomSessions();
    const room = makeRoom(0x1017, 'Scroll Restore Room');
    const nodes = new Map<number, MeshNode>([[room.node_id, room]]);
    meshcoreApplyRoomSession(room.node_id, {
      guestPassword: 'hello',
      adminPassword: '',
      role: 'readwrite',
    });
    const commonProps = {
      nodes,
      messages: [],
      myNodeNum: 1,
      isConnected: true,
      initialRoomTarget: room.node_id,
      onLoginRoom: vi.fn().mockResolvedValue(undefined),
      onCancelRoomLogin: vi.fn(),
      onLeaveRoom: vi.fn().mockResolvedValue(undefined),
      onSendRoomPost: vi.fn(),
      onSendRoomAdminCli: vi.fn(),
    };

    const { rerender } = render(<RoomsPanel {...commonProps} isActive />);

    const stream = screen.getByTestId('rooms-post-stream');
    Object.defineProperty(stream, 'scrollTop', {
      value: 500,
      writable: true,
      configurable: true,
    });
    // isAtEnd is mocked false, so this marks the user as reading history (not
    // pinned) before leaving — otherwise the pinned-snapshot branch would
    // scrollToEnd() on return instead of restoring the raw scrollTop.
    fireEvent.scroll(stream);

    rerender(<RoomsPanel {...commonProps} isActive={false} />);

    // Simulate the scroll position drifting while the tab is hidden (e.g. a stale
    // virtualizer recalculation against the collapsed 0x0 `display: none` container).
    (stream as HTMLDivElement).scrollTop = 0;

    rerender(<RoomsPanel {...commonProps} isActive />);

    expect((stream as HTMLDivElement).scrollTop).toBe(500);
  });

  it('scrolls to end on tab re-entry when pinned and posts grew while away', () => {
    meshcoreClearAllRoomSessions();
    const room = makeRoom(0x1018, 'Pinned Restore Room');
    const nodes = new Map<number, MeshNode>([[room.node_id, room]]);
    meshcoreApplyRoomSession(room.node_id, {
      guestPassword: 'hello',
      adminPassword: '',
      role: 'readwrite',
    });
    const commonProps = {
      nodes,
      messages: [],
      myNodeNum: 1,
      isConnected: true,
      initialRoomTarget: room.node_id,
      onLoginRoom: vi.fn().mockResolvedValue(undefined),
      onCancelRoomLogin: vi.fn(),
      onLeaveRoom: vi.fn().mockResolvedValue(undefined),
      onSendRoomPost: vi.fn(),
      onSendRoomAdminCli: vi.fn(),
    };

    const { rerender } = render(<RoomsPanel {...commonProps} isActive />);

    const stream = screen.getByTestId('rooms-post-stream');
    Object.defineProperty(stream, 'scrollTop', {
      value: 400,
      writable: true,
      configurable: true,
    });
    // Stays pinned (no scroll event fired — isPinnedToBottomRef defaults true).
    rerender(<RoomsPanel {...commonProps} isActive={false} />);

    mockScrollToEnd.mockClear();
    mockScrollToEnd.mockImplementation(() => {
      (stream as HTMLDivElement).scrollTop = 900;
    });

    rerender(<RoomsPanel {...commonProps} isActive />);

    // The pinned snapshot must win outright — a stale raw-scrollTop restore
    // running after scrollToEnd() would clobber it back to the pre-thaw value.
    expect(mockScrollToEnd).toHaveBeenCalled();
    expect((stream as HTMLDivElement).scrollTop).toBe(900);
  });

  it('does not re-fire the unread-divider scroll on a bare tab return (only the raw restore should run)', () => {
    meshcoreClearAllRoomSessions();
    const room = makeRoom(0x1019, 'Divider Restore Room');
    const nodes = new Map<number, MeshNode>([[room.node_id, room]]);
    meshcoreApplyRoomSession(room.node_id, {
      guestPassword: 'hello',
      adminPassword: '',
      role: 'readwrite',
    });
    savePersistedRoomsLastRead(mergeRoomLastReadWatermark({}, room.node_id, 1000));
    const messages: ChatMessage[] = [
      buildMeshcoreRoomIncomingMessage({
        rawText: 'Older post',
        roomServerId: room.node_id,
        authorId: 0x200,
        authorName: 'Alice',
        timestamp: 2000,
        receivedVia: 'rf',
      }),
      buildMeshcoreRoomIncomingMessage({
        rawText: 'Unread post',
        roomServerId: room.node_id,
        authorId: 0x201,
        authorName: 'Bob',
        timestamp: 5000,
        receivedVia: 'rf',
      }),
    ];
    const commonProps = {
      nodes,
      messages,
      myNodeNum: 1,
      isConnected: true,
      initialRoomTarget: room.node_id,
      onLoginRoom: vi.fn().mockResolvedValue(undefined),
      onCancelRoomLogin: vi.fn(),
      onLeaveRoom: vi.fn().mockResolvedValue(undefined),
      onSendRoomPost: vi.fn(),
      onSendRoomAdminCli: vi.fn(),
    };
    // Keeps distFromBottom large so applyNearBottomReadState doesn't clear the
    // divider via setUnreadDividerTimestamp(0) before the test exercises it.
    const distSpy = vi.spyOn(chatScrollUtils, 'getDistFromChatBottom').mockReturnValue(300);

    try {
      const { rerender } = render(<RoomsPanel {...commonProps} isActive />);

      const stream = screen.getByTestId('rooms-post-stream');
      Object.defineProperty(stream, 'scrollTop', {
        value: 250,
        writable: true,
        configurable: true,
      });
      fireEvent.scroll(stream);

      mockScrollToIndex.mockClear();

      rerender(<RoomsPanel {...commonProps} isActive={false} />);
      rerender(<RoomsPanel {...commonProps} isActive />);

      expect(mockScrollToIndex).not.toHaveBeenCalled();
      expect((stream as HTMLDivElement).scrollTop).toBe(250);
    } finally {
      distSpy.mockRestore();
    }
  });

  it('lets an explicit Go to message jump win over the room-switch unread/end scroll', async () => {
    meshcoreClearAllRoomSessions();
    const roomA = makeRoom(0x1021, 'Origin Room');
    const roomB = makeRoom(0x1022, 'Target Room');
    const nodes = new Map<number, MeshNode>([
      [roomA.node_id, roomA],
      [roomB.node_id, roomB],
    ]);
    meshcoreApplyRoomSession(roomA.node_id, {
      guestPassword: 'hello',
      adminPassword: '',
      role: 'readwrite',
    });
    meshcoreApplyRoomSession(roomB.node_id, {
      guestPassword: 'hello',
      adminPassword: '',
      role: 'readwrite',
    });

    const targetMsg = buildMeshcoreRoomIncomingMessage({
      rawText: 'Find me',
      roomServerId: roomB.node_id,
      authorId: 0x200,
      authorName: 'Alice',
      timestamp: 5000,
      receivedVia: 'rf',
    });
    const starId = `room:${roomB.node_id}:${Math.floor(targetMsg.timestamp / 1000)}:${targetMsg.sender_id}`;
    const starred: StarredMessage[] = [
      {
        starId,
        timestamp: targetMsg.timestamp,
        payload: targetMsg.payload,
        sender_name: targetMsg.sender_name,
        sender_id: targetMsg.sender_id,
        viewKey: `room:${roomB.node_id}`,
        channel: targetMsg.channel,
        to: targetMsg.to ?? null,
        starredAt: Date.now(),
      },
    ];
    saveStarred('meshcore', starred);

    renderRoomsPanel(nodes, {
      initialRoomTarget: roomA.node_id,
      messages: [targetMsg],
      isActive: true,
    });

    await userEvent.click(screen.getByLabelText('chatPanel.starredMessages'));
    mockScrollToEnd.mockClear();
    mockScrollToIndex.mockClear();

    await userEvent.click(screen.getByLabelText('chatPanel.goToMessage'));

    // The room switch (roomA -> roomB) has no unread divider, so without the
    // scrollToRowKey guard it would also call scrollToEnd() here — clobbering
    // the explicit jump-to-message the user actually asked for.
    expect(mockScrollToEnd).not.toHaveBeenCalled();
    expect(mockScrollToIndex).toHaveBeenCalledWith(0, { align: 'center', behavior: 'smooth' });
  });

  it('shows new messages divider when selecting a room with unread posts', async () => {
    meshcoreClearAllRoomSessions();
    const roomA = makeRoom(0x1012, 'Unread Room');
    const roomB = makeRoom(0x1013, 'Current Room');
    const nodes = new Map<number, MeshNode>([
      [roomA.node_id, roomA],
      [roomB.node_id, roomB],
    ]);
    meshcoreApplyRoomSession(roomA.node_id, {
      guestPassword: 'hello',
      adminPassword: '',
      role: 'readwrite',
    });
    meshcoreApplyRoomSession(roomB.node_id, {
      guestPassword: 'hello',
      adminPassword: '',
      role: 'readwrite',
    });
    savePersistedRoomsLastRead(mergeRoomLastReadWatermark({}, roomA.node_id, 1000));
    const messages: ChatMessage[] = [
      buildMeshcoreRoomIncomingMessage({
        rawText: 'Unread post',
        roomServerId: roomA.node_id,
        authorId: 0x200,
        authorName: 'Alice',
        timestamp: 5000,
        receivedVia: 'rf',
      }),
    ];
    const distSpy = vi.spyOn(chatScrollUtils, 'getDistFromChatBottom').mockReturnValue(300);

    try {
      renderRoomsPanel(nodes, {
        initialRoomTarget: roomB.node_id,
        messages,
        isActive: true,
      });

      await userEvent.click(screen.getByRole('button', { name: /Unread Room/i }));
      expect(await screen.findByText('roomsPanel.newMessagesDivider')).toBeInTheDocument();
    } finally {
      distSpy.mockRestore();
    }
  });

  it('jump-to-unread button scrolls toward the unread divider', async () => {
    meshcoreClearAllRoomSessions();
    const room = makeRoom(0x1014, 'Jump Room');
    const nodes = new Map<number, MeshNode>([[room.node_id, room]]);
    meshcoreApplyRoomSession(room.node_id, {
      guestPassword: 'hello',
      adminPassword: '',
      role: 'readwrite',
    });
    savePersistedRoomsLastRead(mergeRoomLastReadWatermark({}, room.node_id, 1000));
    const messages: ChatMessage[] = [
      buildMeshcoreRoomIncomingMessage({
        rawText: 'Older post',
        roomServerId: room.node_id,
        authorId: 0x200,
        authorName: 'Alice',
        timestamp: 2000,
        receivedVia: 'rf',
      }),
      buildMeshcoreRoomIncomingMessage({
        rawText: 'Unread post',
        roomServerId: room.node_id,
        authorId: 0x201,
        authorName: 'Bob',
        timestamp: 5000,
        receivedVia: 'rf',
      }),
    ];
    const distSpy = vi.spyOn(chatScrollUtils, 'getDistFromChatBottom').mockReturnValue(300);
    const scrollIntoView = vi.fn();
    vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(scrollIntoView);
    mockScrollToIndex.mockClear();

    renderRoomsPanel(nodes, {
      initialRoomTarget: room.node_id,
      messages,
      isActive: true,
    });

    const jumpButton = await screen.findByRole('button', { name: 'roomsPanel.jumpToUnread' });
    await userEvent.click(jumpButton);

    expect(mockScrollToIndex).toHaveBeenLastCalledWith(0, {
      align: 'start',
      behavior: 'smooth',
    });
    expect(scrollIntoView).not.toHaveBeenCalled();
    distSpy.mockRestore();
    vi.restoreAllMocks();
  });

  it('configures TanStack Virtual with rooms scroll contract', () => {
    meshcoreClearAllRoomSessions();
    const room = makeRoom(0x1015, 'Virtual Room');
    const nodes = new Map<number, MeshNode>([[room.node_id, room]]);
    meshcoreApplyRoomSession(room.node_id, {
      guestPassword: 'hello',
      adminPassword: '',
      role: 'readwrite',
    });
    renderRoomsPanel(nodes, {
      initialRoomTarget: room.node_id,
      messages: [
        buildMeshcoreRoomIncomingMessage({
          rawText: 'hello',
          roomServerId: room.node_id,
          authorId: 0x200,
          authorName: 'Alice',
          timestamp: 2000,
          receivedVia: 'rf',
        }),
      ],
      isActive: true,
    });
    expect(lastRoomsVirtualizerOptions?.anchorTo).toBe('end');
    expect(lastRoomsVirtualizerOptions?.followOnAppend).toBe(true);
    expect(lastRoomsVirtualizerOptions?.scrollEndThreshold).toBe(CHAT_SCROLL_END_THRESHOLD);
    expect(lastRoomsVirtualizerOptions?.measureElement).toBeTypeOf('function');
  });

  it('filters room posts in search and clears when search is closed', async () => {
    meshcoreClearAllRoomSessions();
    const user = userEvent.setup();
    const room = makeRoom(0x1030, 'Search Room');
    const nodes = new Map<number, MeshNode>([[room.node_id, room]]);
    meshcoreApplyRoomSession(room.node_id, {
      guestPassword: 'hello',
      adminPassword: '',
      role: 'readwrite',
    });
    const messages: ChatMessage[] = [
      buildMeshcoreRoomIncomingMessage({
        rawText: 'alpha post',
        roomServerId: room.node_id,
        authorId: 0x200,
        authorName: 'Alice',
        timestamp: 2000,
        receivedVia: 'rf',
      }),
      buildMeshcoreRoomIncomingMessage({
        rawText: 'beta post',
        roomServerId: room.node_id,
        authorId: 0x201,
        authorName: 'Bob',
        timestamp: 3000,
        receivedVia: 'rf',
      }),
    ];
    renderRoomsPanel(nodes, {
      initialRoomTarget: room.node_id,
      messages,
      isActive: true,
    });
    await waitFor(() => {
      expect(screen.getByText('alpha post')).toBeInTheDocument();
    });
    await user.click(screen.getByLabelText('chatPanel.searchMessages'));
    await user.clear(screen.getByLabelText('chatPanel.searchMessagesPlaceholder'));
    await user.type(screen.getByLabelText('chatPanel.searchMessagesPlaceholder'), 'alpha');
    await waitFor(() => {
      expect(lastRoomsVirtualizerOptions?.count).toBe(1);
    });
    // Search highlight wraps matches in <mark>, so assert the highlighted token.
    expect(screen.getByText('alpha')).toBeInTheDocument();
    expect(screen.queryByText('beta post')).not.toBeInTheDocument();
    await user.click(screen.getByLabelText('chatPanel.searchMessages'));
    expect(screen.queryByLabelText('chatPanel.searchMessagesPlaceholder')).not.toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByText('beta post')).toBeInTheDocument();
    });
    expect(lastRoomsVirtualizerOptions?.count).toBe(2);
  });

  it('does not count an admin-only credential as a Log in all target', async () => {
    const adminOnly = makeRoom(0x10311, 'Admin Only List');
    const guest = makeRoom(0x10312, 'Guest List');
    const nodes = new Map<number, MeshNode>([
      [adminOnly.node_id, adminOnly],
      [guest.node_id, guest],
    ]);
    await setMeshcoreRoomCredential(adminOnly.node_id, { adminPassword: 'ops' });
    const onLoginAllSaved = vi.fn().mockResolvedValue(undefined);

    renderRoomsPanel(nodes, { onLoginAllSaved });
    const loginAll = screen.getByRole('button', { name: 'roomsPanel.loginAllSavedAria' });
    expect(loginAll).toBeDisabled();

    cleanup();
    await setMeshcoreRoomCredential(guest.node_id, { guestPassword: 'hello' });
    renderRoomsPanel(nodes, { onLoginAllSaved });
    const enabled = screen.getByRole('button', { name: 'roomsPanel.loginAllSavedAria' });
    expect(enabled).toBeEnabled();
    await userEvent.click(enabled);
    await waitFor(() => {
      expect(onLoginAllSaved).toHaveBeenCalledWith([guest.node_id]);
    });
  });

  it('hides the room list, persists the preference, and shows it again from the header', async () => {
    meshcoreClearAllRoomSessions();
    localStorage.removeItem('mesh-client:roomsListCollapsed');
    const user = userEvent.setup();
    const room = makeRoom(0x1031, 'Collapse Room');
    const nodes = new Map<number, MeshNode>([[room.node_id, room]]);
    renderRoomsPanel(nodes, { initialRoomTarget: room.node_id, onLoginAllSaved: vi.fn() });
    expect(screen.getByRole('complementary', { name: 'roomsPanel.title' })).toBeInTheDocument();
    await user.click(screen.getByLabelText('roomsPanel.collapseRoomList'));
    expect(localStorage.getItem('mesh-client:roomsListCollapsed')).toBe('true');
    expect(
      screen.queryByRole('complementary', { name: 'roomsPanel.title' }),
    ).not.toBeInTheDocument();
    expect(screen.queryByLabelText('roomsPanel.loginAllSavedAria')).not.toBeInTheDocument();
    // The open room keeps its header; the list comes back from there.
    expect(screen.getByRole('heading', { name: 'Collapse Room' })).toBeInTheDocument();
    await user.click(screen.getByLabelText('roomsPanel.expandRoomList'));
    expect(localStorage.getItem('mesh-client:roomsListCollapsed')).toBe('false');
    expect(screen.getByRole('complementary', { name: 'roomsPanel.title' })).toBeInTheDocument();
  });

  it('holds room unread while visible but unfocused, then advances watermark on refocus', async () => {
    meshcoreClearAllRoomSessions();
    const room = makeRoom(0x1040, 'Focus Room');
    const nodes = new Map<number, MeshNode>([[room.node_id, room]]);
    meshcoreApplyRoomSession(room.node_id, {
      guestPassword: 'hello',
      adminPassword: '',
      role: 'readwrite',
    });
    const firstTs = 1000;
    const secondTs = 5000;
    savePersistedRoomsLastRead(mergeRoomLastReadWatermark({}, room.node_id, firstTs));
    const readStored = () =>
      JSON.parse(localStorage.getItem('mesh-client:roomsLastRead:meshcore') ?? '{}') as Record<
        string,
        number
      >;
    const firstMsg = buildMeshcoreRoomIncomingMessage({
      rawText: 'first',
      roomServerId: room.node_id,
      authorId: 0x200,
      authorName: 'Alice',
      timestamp: firstTs,
      receivedVia: 'rf',
    });
    const distSpy = vi.spyOn(chatScrollUtils, 'getDistFromChatBottom').mockReturnValue(0);
    const hasFocusSpy = vi.spyOn(document, 'hasFocus').mockReturnValue(true);

    try {
      const { rerender } = render(
        <RoomsPanel
          nodes={nodes}
          messages={[firstMsg]}
          myNodeNum={1}
          isConnected
          isActive
          initialRoomTarget={room.node_id}
          onLoginRoom={vi.fn().mockResolvedValue(undefined)}
          onCancelRoomLogin={vi.fn()}
          onLeaveRoom={vi.fn().mockResolvedValue(undefined)}
          onSendRoomPost={vi.fn()}
          onSendRoomAdminCli={vi.fn()}
        />,
      );

      await waitFor(() => {
        expect(screen.getByText('first')).toBeInTheDocument();
      });

      hasFocusSpy.mockReturnValue(false);
      fireEvent(window, new Event('blur'));

      const secondMsg = buildMeshcoreRoomIncomingMessage({
        rawText: 'second',
        roomServerId: room.node_id,
        authorId: 0x201,
        authorName: 'Bob',
        timestamp: secondTs,
        receivedVia: 'rf',
      });
      rerender(
        <RoomsPanel
          nodes={nodes}
          messages={[firstMsg, secondMsg]}
          myNodeNum={1}
          isConnected
          isActive
          initialRoomTarget={room.node_id}
          onLoginRoom={vi.fn().mockResolvedValue(undefined)}
          onCancelRoomLogin={vi.fn()}
          onLeaveRoom={vi.fn().mockResolvedValue(undefined)}
          onSendRoomPost={vi.fn()}
          onSendRoomAdminCli={vi.fn()}
        />,
      );

      await waitFor(() => {
        expect(screen.getByText('second')).toBeInTheDocument();
      });
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(readStored()[String(room.node_id)]).toBe(firstTs);

      hasFocusSpy.mockReturnValue(true);
      fireEvent(window, new Event('focus'));

      await waitFor(() => {
        expect(readStored()[String(room.node_id)]).toBe(secondTs);
      });
    } finally {
      distSpy.mockRestore();
      hasFocusSpy.mockRestore();
    }
  });

  function loginReadWrite(nodeId: number) {
    meshcoreApplyRoomSession(nodeId, {
      guestPassword: 'hello',
      adminPassword: '',
      role: 'readwrite',
    });
  }

  it('hides room posts that match the word filter until they are revealed', () => {
    useWordFilterStore.setState({
      enabled: true,
      words: ['spam'],
      disabledConversations: new Set(),
    });
    const room = makeRoom(0x10c0, 'Filter Room');
    loginReadWrite(room.node_id);
    renderRoomsPanel(new Map([[room.node_id, room]]), {
      initialRoomTarget: room.node_id,
      messages: [
        buildMeshcoreRoomIncomingMessage({
          rawText: 'hello room',
          roomServerId: room.node_id,
          authorId: 2,
          authorName: 'Ada',
          timestamp: Date.now() - 20_000,
          receivedVia: 'rf',
        }),
        buildMeshcoreRoomIncomingMessage({
          rawText: 'this is spam',
          roomServerId: room.node_id,
          authorId: 3,
          authorName: 'Bea',
          timestamp: Date.now() - 10_000,
          receivedVia: 'rf',
        }),
      ],
    });

    expect(screen.getByText('hello room')).toBeInTheDocument();
    expect(screen.queryByText('this is spam')).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'globalMessageSearch.openFromChat' }),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'wordFilter.toolbar' }));
    const wordFilterSettings = screen.getByTestId('word-filter-settings');
    expect(wordFilterSettings).toBeInTheDocument();
    expect(wordFilterSettings.closest('details')).toHaveProperty('open', true);
    fireEvent.click(screen.getByRole('button', { name: 'wordFilter.showFiltered' }));
    expect(screen.getByText('this is spam')).toBeInTheDocument();
  });

  it('hides weather posts in the room stream and lists them in the weather view', () => {
    useWeatherFilterStore.setState({ hideInChannels: true });
    const room = makeRoom(0x10c2, 'Weather Room');
    loginReadWrite(room.node_id);
    const weatherText = 'Clear. 60F now. Hi 93/Lo 65';
    renderRoomsPanel(new Map([[room.node_id, room]]), {
      initialRoomTarget: room.node_id,
      messages: [
        buildMeshcoreRoomIncomingMessage({
          rawText: 'hello room',
          roomServerId: room.node_id,
          authorId: 2,
          authorName: 'Ada',
          timestamp: Date.now() - 20_000,
          receivedVia: 'rf',
        }),
        buildMeshcoreRoomIncomingMessage({
          rawText: weatherText,
          roomServerId: room.node_id,
          authorId: 4,
          authorName: 'Wx',
          timestamp: Date.now() - 10_000,
          receivedVia: 'rf',
        }),
      ],
    });

    expect(screen.getByText('hello room')).toBeInTheDocument();
    expect(screen.queryByText(weatherText)).not.toBeInTheDocument();
    expect(screen.getByTestId('weather-count-chip')).toHaveTextContent('1');
    fireEvent.click(screen.getByRole('button', { name: 'weatherFilter.viewAria' }));
    expect(screen.getByText(weatherText)).toBeInTheDocument();
    expect(screen.queryByText('hello room')).not.toBeInTheDocument();
    expect(screen.getByTestId('weather-filter-settings')).toBeInTheDocument();
  });

  it('lowers the room read watermark so the newest inbound post is unread', async () => {
    const room = makeRoom(0x10c3, 'Unread Room');
    const myNodeNum = 0x100;
    const inboundTs = Date.now() - 120_000;
    const ownTs = inboundTs + 30_000;
    const inbound = buildMeshcoreRoomIncomingMessage({
      rawText: 'inbound post',
      roomServerId: room.node_id,
      authorId: 0x200,
      authorName: 'Other',
      timestamp: inboundTs,
      receivedVia: 'rf',
    });
    const own = buildMeshcoreRoomIncomingMessage({
      rawText: 'my post',
      roomServerId: room.node_id,
      authorId: myNodeNum,
      authorName: 'Me',
      timestamp: ownTs,
      receivedVia: 'rf',
    });
    savePersistedRoomsLastRead({ [room.node_id]: ownTs + 10_000 });
    loginReadWrite(room.node_id);
    renderRoomsPanel(new Map([[room.node_id, room]]), {
      initialRoomTarget: room.node_id,
      messages: [inbound, own],
      myNodeNum,
    });

    fireEvent.click(screen.getByRole('button', { name: 'chatPanel.markUnread' }));
    const expected = latestChatReadMs([inbound]) - 1;
    await waitFor(() => {
      expect(loadPersistedRoomsLastRead()[room.node_id]).toBe(expected);
    });
    expect(expected).toBeLessThan(latestChatReadMs([own]));
  });

  it('opens global message search from the room toolbar when a callback is provided', () => {
    const room = makeRoom(0x10c4, 'Search Room');
    loginReadWrite(room.node_id);
    const onOpenGlobalMessageSearch = vi.fn();
    renderRoomsPanel(new Map([[room.node_id, room]]), {
      initialRoomTarget: room.node_id,
      onOpenGlobalMessageSearch,
    });
    fireEvent.click(screen.getByRole('button', { name: 'globalMessageSearch.openFromChat' }));
    expect(onOpenGlobalMessageSearch).toHaveBeenCalledTimes(1);
  });

  it('pins a room to the top of the list and hides archived rooms until show archived is on', () => {
    const alpha = makeRoom(0x10d1, 'Alpha Room');
    const bravo = makeRoom(0x10d2, 'Bravo Room');
    loginReadWrite(alpha.node_id);
    loginReadWrite(bravo.node_id);
    renderRoomsPanel(
      new Map<number, MeshNode>([
        [alpha.node_id, alpha],
        [bravo.node_id, bravo],
      ]),
      { initialRoomTarget: bravo.node_id },
    );

    const list = () => screen.getByRole('list', { name: 'roomsPanel.title' });
    const names = () =>
      within(list())
        .getAllByRole('button')
        .map((button) => button.textContent ?? '');

    fireEvent.click(screen.getByRole('button', { name: 'chatPanel.pinConversation' }));
    expect(names()[0]).toContain('Bravo Room');
    expect(names()[1]).toContain('Alpha Room');
    expect(within(list()).getByTestId('conversation-pinned-indicator')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'chatPanel.archiveConversation' }));
    fireEvent.click(within(list()).getByRole('button', { name: /Alpha Room/ }));
    expect(within(list()).queryByRole('button', { name: /Bravo Room/ })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'chatPanel.showArchivedConversations' }));
    expect(within(list()).getByRole('button', { name: /Bravo Room/ })).toBeInTheDocument();
    expect(within(list()).getByTestId('conversation-archived-indicator')).toBeInTheDocument();
  });
});

describe('RoomsPanel layout', () => {
  const originalMatchMedia = Object.getOwnPropertyDescriptor(window, 'matchMedia');

  function stubMatchMedia(matching: string[]) {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: (query: string) => ({
        media: query,
        matches: matching.includes(query),
        addEventListener: () => {},
        removeEventListener: () => {},
      }),
    });
  }

  beforeEach(() => {
    localStorage.clear();
    meshcoreClearAllRoomSessions();
    clearAllMeshcoreRoomAutoLoginFailures();
    resetRoomStreamFilters();
  });

  afterEach(() => {
    if (originalMatchMedia) Object.defineProperty(window, 'matchMedia', originalMatchMedia);
    else Reflect.deleteProperty(window, 'matchMedia');
  });

  it('docks room details with sync settings and members, and remembers hiding them', async () => {
    const room = makeRoom(0x1040, 'Details Room');
    const nodes = new Map<number, MeshNode>([[room.node_id, room]]);
    meshcoreApplyRoomSession(room.node_id, {
      guestPassword: 'hello',
      adminPassword: '',
      role: 'readwrite',
    });
    renderRoomsPanel(nodes, { initialRoomTarget: room.node_id });

    const details = screen.getByRole('complementary', { name: 'roomsPanel.details' });
    expect(details).toHaveTextContent('roomsPanel.loginAndSyncHeading');
    expect(details).toHaveTextContent('roomsPanel.membersHeading');
    expect(screen.getByRole('switch', { name: 'roomsPanel.autoSync' })).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'roomsPanel.hideDetails' }));
    expect(
      screen.queryByRole('complementary', { name: 'roomsPanel.details' }),
    ).not.toBeInTheDocument();
    expect(localStorage.getItem('mesh-client:rooms:detailsCollapsed')).toBe('true');
    expect(screen.getByRole('button', { name: 'roomsPanel.details' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
  });

  it('shows one pane at a time on phones: list, then the room with a back button', async () => {
    stubMatchMedia(['(max-width: 767px)', '(max-width: 1279px)']);
    const roomA = makeRoom(0x1041, 'Phone Room A');
    const roomB = makeRoom(0x1042, 'Phone Room B');
    const nodes = new Map<number, MeshNode>([
      [roomA.node_id, roomA],
      [roomB.node_id, roomB],
    ]);
    renderRoomsPanel(nodes);

    expect(screen.getByRole('complementary', { name: 'roomsPanel.title' })).toBeInTheDocument();
    expect(screen.queryByText('roomsPanel.selectRoom')).not.toBeInTheDocument();
    // No hide-list control on phones: the list is a full pane.
    expect(screen.queryByLabelText('roomsPanel.collapseRoomList')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /Phone Room B/ }));
    expect(
      screen.queryByRole('complementary', { name: 'roomsPanel.title' }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Phone Room B' })).toBeInTheDocument();
    expect(screen.getByText('roomsPanel.loginTitle')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'roomsPanel.backToList' }));
    expect(screen.getByRole('complementary', { name: 'roomsPanel.title' })).toBeInTheDocument();
  });

  it('does not clear search on Escape while the rooms tab is inactive', async () => {
    const room = makeRoom(0x1042, 'Kept Alive');
    const nodes = new Map<number, MeshNode>([[room.node_id, room]]);
    meshcoreApplyRoomSession(room.node_id, {
      guestPassword: 'hello',
      adminPassword: '',
      role: 'readwrite',
    });
    renderRoomsPanel(nodes, { initialRoomTarget: room.node_id, isActive: false });
    await userEvent.click(screen.getByRole('button', { name: 'chatPanel.searchMessages' }));
    const search = screen.getByRole('textbox', { name: 'chatPanel.searchMessagesPlaceholder' });
    await userEvent.type(search, 'hello');
    await userEvent.keyboard('{Escape}');
    expect(search).toHaveValue('hello');
  });

  it('opens room details as a sheet below 1280px and closes it with Escape', async () => {
    stubMatchMedia(['(max-width: 1279px)']);
    const room = makeRoom(0x1043, 'Sheet Room');
    const nodes = new Map<number, MeshNode>([[room.node_id, room]]);
    meshcoreApplyRoomSession(room.node_id, {
      guestPassword: 'hello',
      adminPassword: '',
      role: 'readwrite',
    });
    renderRoomsPanel(nodes, { initialRoomTarget: room.node_id });

    expect(screen.queryByRole('dialog', { name: 'roomsPanel.details' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'roomsPanel.details' }));
    expect(screen.getByRole('dialog', { name: 'roomsPanel.details' })).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: 'roomsPanel.details' })).not.toBeInTheDocument();
    // Closing the sheet is not a saved preference.
    expect(localStorage.getItem('mesh-client:rooms:detailsCollapsed')).toBeNull();
  });

  it('has no axe violations with a room open, details docked and a saved password', async () => {
    hydrateAxeThemeColors(document.documentElement);
    const room = makeRoom(0x1044, 'Axe Room');
    const other = makeRoom(0x1045, 'Other Room');
    const nodes = new Map<number, MeshNode>([
      [room.node_id, room],
      [other.node_id, other],
    ]);
    await setMeshcoreRoomCredential(other.node_id, { guestPassword: 'hello' });
    meshcoreApplyRoomSession(room.node_id, {
      guestPassword: 'hello',
      adminPassword: 'admin',
      role: 'admin',
    });
    const { container } = render(
      <RoomsPanel
        nodes={nodes}
        messages={[]}
        myNodeNum={1}
        isConnected
        initialRoomTarget={room.node_id}
        onLoginRoom={vi.fn().mockResolvedValue(undefined)}
        onLoginAllSaved={vi.fn().mockResolvedValue(undefined)}
        onCancelRoomLogin={vi.fn()}
        onLeaveRoom={vi.fn().mockResolvedValue(undefined)}
        onSendRoomPost={vi.fn()}
        onSendRoomAdminCli={vi.fn()}
        onToggleFavorite={vi.fn()}
      />,
    );
    await userEvent.click(screen.getByText('roomsPanel.savedPasswordsCount'));
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe('Room translation actions', () => {
  it.each([true, false])('translates retained posts with connection=%s', async (connected) => {
    const api = resetTranslation();
    const roomId = 0x7012;
    const room = makeRoom(roomId, 'Translation Room');
    meshcoreApplyRoomSession(roomId, {
      guestPassword: 'hello',
      adminPassword: '',
      role: 'readwrite',
    });
    const msg = buildMeshcoreRoomIncomingMessage({
      rawText: 'Bonjour à tous, comment allez-vous ?',
      roomServerId: roomId,
      authorId: 2,
      authorName: 'Alice',
      timestamp: Date.now(),
      receivedVia: 'rf',
    });
    renderRoomsPanel(new Map([[roomId, room]]), {
      initialRoomTarget: roomId,
      messages: [msg],
      isConnected: connected,
    });
    fireEvent.click(await screen.findByRole('button', { name: 'chatTranslation.translate' }));
    expect(await screen.findByText('Hello everyone')).toBeInTheDocument();
    expect(api.translate).toHaveBeenCalledWith(expect.objectContaining({ provider: 'offline' }));
  });
});

describe('RoomsPanel receive order', () => {
  beforeEach(() => {
    localStorage.clear();
    meshcoreClearAllRoomSessions();
    resetRoomStreamFilters();
  });

  it('lists posts in the order they arrived, under the day they arrived', async () => {
    const room = makeRoom(0x1101, 'Order Room');
    meshcoreApplyRoomSession(room.node_id, {
      guestPassword: '',
      adminPassword: '',
      role: 'readwrite',
    });
    const arrived = new Date();
    arrived.setHours(10, 0, 0, 0);
    const arrivedMs = arrived.getTime();
    // A room server whose clock runs two days behind.
    const serverTime = arrivedMs - 2 * 86_400_000;
    const post = (authorId: number, authorName: string, rawText: string, timestamp: number) =>
      buildMeshcoreRoomIncomingMessage({
        roomServerId: room.node_id,
        authorId,
        authorName,
        rawText,
        timestamp,
        receivedVia: 'rf',
      });
    renderRoomsPanel(new Map([[room.node_id, room]]), {
      initialRoomTarget: room.node_id,
      isActive: true,
      messages: [
        { ...post(3, 'Bob', 'second in', serverTime), receivedAt: arrivedMs + 60_000 },
        { ...post(2, 'Alice', 'first in', arrivedMs), receivedAt: arrivedMs },
      ],
    });

    const first = await screen.findByText('first in');
    const second = screen.getByText('second in');
    expect(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // One separator for the day both arrived, none for the server's day; the post still shows
    // the server's date and time.
    expect(screen.getAllByText('chatPanel.dayToday')).toHaveLength(1);
    expect(screen.queryByText(formatIsoDate(serverTime))).not.toBeInTheDocument();
    expect(screen.getAllByText(formatIsoDateTime(serverTime)).length).toBeGreaterThan(0);
  });

  describe('read marks and times', () => {
    const HOUR = 3_600_000;
    const readStored = () =>
      JSON.parse(localStorage.getItem('mesh-client:roomsLastRead:meshcore') ?? '{}') as Record<
        string,
        number
      >;
    const joinRoom = (nodeId: number, name: string) => {
      const room = makeRoom(nodeId, name);
      meshcoreApplyRoomSession(room.node_id, {
        guestPassword: 'hello',
        adminPassword: '',
        role: 'readwrite',
      });
      return room;
    };
    const roomPost = (
      room: MeshNode,
      rawText: string,
      authorId: number,
      authorName: string,
      timestamp: number,
      receivedAt: number,
    ): ChatMessage => ({
      ...buildMeshcoreRoomIncomingMessage({
        rawText,
        roomServerId: room.node_id,
        authorId,
        authorName,
        timestamp,
        receivedVia: 'rf',
      }),
      receivedAt,
    });

    beforeEach(() => {
      mockIsAtEnd = false;
      disposeAiSummaries();
      useAiSummaryStore.setState({ status: null });
    });

    it('puts the unread divider above a slow-clock post that arrived after the read mark', async () => {
      const now = Date.now();
      const unreadRoom = joinRoom(0x1102, 'Unread Room');
      const currentRoom = joinRoom(0x1103, 'Current Room');
      savePersistedRoomsLastRead(mergeRoomLastReadWatermark({}, unreadRoom.node_id, now - 5000));
      const distSpy = vi.spyOn(chatScrollUtils, 'getDistFromChatBottom').mockReturnValue(300);
      try {
        renderRoomsPanel(
          new Map([
            [unreadRoom.node_id, unreadRoom],
            [currentRoom.node_id, currentRoom],
          ]),
          {
            initialRoomTarget: currentRoom.node_id,
            isActive: true,
            messages: [
              roomPost(unreadRoom, 'Read post', 0x200, 'Alice', now - 6000, now - 6000),
              roomPost(unreadRoom, 'Slow clock post', 0x201, 'Bob', now - 3 * HOUR, now - 1000),
            ],
          },
        );

        await userEvent.click(screen.getByRole('button', { name: /Unread Room/i }));
        const divider = await screen.findByText('roomsPanel.newMessagesDivider');
        expect(
          screen.getByText('Read post').compareDocumentPosition(divider) &
            Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy();
        expect(
          divider.compareDocumentPosition(screen.getByText('Slow clock post')) &
            Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy();
      } finally {
        distSpy.mockRestore();
      }
    });

    it('stores the newest arrival as the room read mark', async () => {
      const now = Date.now();
      const room = joinRoom(0x1104, 'Read Room');
      savePersistedRoomsLastRead(mergeRoomLastReadWatermark({}, room.node_id, now - 5000));
      const distSpy = vi.spyOn(chatScrollUtils, 'getDistFromChatBottom').mockReturnValue(0);
      const hasFocusSpy = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
      try {
        renderRoomsPanel(new Map([[room.node_id, room]]), {
          initialRoomTarget: room.node_id,
          isActive: true,
          messages: [
            roomPost(room, 'Read post', 0x200, 'Alice', now - 6000, now - 6000),
            roomPost(room, 'Slow clock post', 0x201, 'Bob', now - 3 * HOUR, now),
          ],
        });

        await waitFor(() => {
          expect(readStored()[String(room.node_id)]).toBe(now);
        });
      } finally {
        distSpy.mockRestore();
        hasFocusSpy.mockRestore();
      }
    });

    it('stores the receipt of the last chunk of a multipart post as the read mark', async () => {
      const now = Date.now();
      const room = joinRoom(0x1107, 'Chunk Room');
      savePersistedRoomsLastRead(mergeRoomLastReadWatermark({}, room.node_id, now - 5000));
      const distSpy = vi.spyOn(chatScrollUtils, 'getDistFromChatBottom').mockReturnValue(0);
      const hasFocusSpy = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
      try {
        renderRoomsPanel(new Map([[room.node_id, room]]), {
          initialRoomTarget: room.node_id,
          isActive: true,
          messages: [
            roomPost(room, '[1/2] hello ', 0x200, 'Alice', now - 3000, now - 3000),
            roomPost(room, '[2/2] world', 0x200, 'Alice', now - 2000, now - 1000),
          ],
        });

        await screen.findByText('hello world');
        await waitFor(() => {
          expect(readStored()[String(room.node_id)]).toBe(now - 1000);
        });
      } finally {
        distSpy.mockRestore();
        hasFocusSpy.mockRestore();
      }
    });

    // The room server stamps other people's posts in the order it stores them, but our own post
    // carries this computer's clock and can arrive between two chunks of someone else's post.
    it('assembles a multipart post when an own post arrived between its chunks', async () => {
      const now = Date.now();
      const room = joinRoom(0x1108, 'Interleave Room');
      renderRoomsPanel(new Map([[room.node_id, room]]), {
        initialRoomTarget: room.node_id,
        isActive: true,
        messages: [
          roomPost(room, '[1/2] hello ', 0x200, 'Alice', now - 20_000, now - 10_000),
          {
            ...roomPost(room, 'my reply', 1, 'Me', now - 5000, now - 9000),
            status: 'acked',
          },
          roomPost(room, '[2/2] world', 0x200, 'Alice', now - 19_000, now - 8000),
        ],
      });

      const assembled = await screen.findByText('hello world');
      const reply = screen.getByText('my reply');
      // The assembled post sorts at its last chunk's arrival, after the reply.
      expect(
        reply.compareDocumentPosition(assembled) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    });

    it('catches up on posts that arrived after the read mark, whatever their stamps', async () => {
      const now = Date.now();
      const room = joinRoom(0x1106, 'Catch Up Room');
      savePersistedRoomsLastRead(mergeRoomLastReadWatermark({}, room.node_id, now - 5000));
      useAiSummaryStore.getState().setStatus({
        ...(await window.electronAPI.ai.getStatus()),
        enabled: true,
        engine: 'local',
        model: 'test',
        baseUrl: 'http://127.0.0.1:1234',
      });
      vi.mocked(window.electronAPI.ai.getHistory).mockResolvedValue([]);
      vi.mocked(window.electronAPI.ai.summarize).mockClear();
      const distSpy = vi.spyOn(chatScrollUtils, 'getDistFromChatBottom').mockReturnValue(300);
      try {
        renderRoomsPanel(new Map([[room.node_id, room]]), {
          initialRoomTarget: room.node_id,
          isActive: true,
          messages: [
            roomPost(room, 'Read fast clock post', 0x200, 'Alice', now + 2 * 60_000, now - 6000),
            roomPost(room, 'Unread slow clock post', 0x201, 'Bob', now - 3 * HOUR, now - 1000),
          ],
        });
        fireEvent.click(screen.getByRole('button', { name: 'aiSummary.catchUp' }));
        await waitFor(() => {
          expect(window.electronAPI.ai.summarize).toHaveBeenCalledOnce();
        });
        const request = vi.mocked(window.electronAPI.ai.summarize).mock.calls[0][0];
        expect(request.messages.map((message) => message.body)).toEqual(['Unread slow clock post']);
      } finally {
        distSpy.mockRestore();
      }
    });

    it('shows the newest arrival as the last post and lists posters by latest arrival', async () => {
      const now = Date.now();
      const room = joinRoom(0x1105, 'Header Room');
      const slowStamp = now - 3 * HOUR;
      renderRoomsPanel(new Map([[room.node_id, room]]), {
        initialRoomTarget: room.node_id,
        messages: [
          roomPost(room, 'On time post', 0x200, 'Alice', now - 60_000, now - 60_000),
          roomPost(room, 'Slow clock post', 0x201, 'Bob', slowStamp, now - 1000),
        ],
      });

      expect(
        await screen.findByText(`roomsPanel.lastPost: ${formatIsoDateTime(slowStamp)}`),
      ).toBeInTheDocument();
      const members = screen.getByRole('region', { name: 'roomsPanel.membersHeadingWithCount' });
      const posters = within(members).getAllByRole('listitem');
      expect(posters.map((li) => li.querySelector('span')?.textContent)).toEqual(['Bob', 'Alice']);
      expect(within(posters[0]).getByText(formatIsoDateTime(slowStamp))).toBeInTheDocument();
    });
  });
});
