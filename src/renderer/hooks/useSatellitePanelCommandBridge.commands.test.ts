import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { mockConsoleWarn } from '@/renderer/lib/vitestConsoleMock';
import type { SatellitePanelCommandEvent } from '@/shared/satellitePanel';

const mocks = vi.hoisted(() => {
  const sessionState = {
    sessionsByHub: new Map<string, { status: string }>(),
    nickname: 'nick',
    rooms: new Map<string, { name: string }>(),
    hubDestHash: null as string | null,
    setFocusedHub: vi.fn(),
    applyStatus: vi.fn(),
    setError: vi.fn(),
    clearHubSession: vi.fn(),
    setDisconnectIntent: vi.fn(),
    setActiveRoom: vi.fn(),
  };
  return {
    sessionState,
    sendChatOnIdentity: vi.fn(() => 'sent'),
    getIdentityIdForProtocol: vi.fn((protocol: string) =>
      protocol === 'reticulum' ? 'ret-1' : 'mc-1',
    ),
    fetchReticulumRmapDiscovered: vi.fn(),
    isReticulumSidecarRunning: vi.fn(),
    discoveryClear: vi.fn(),
    discoverySet: vi.fn(),
    rrcSendBounded: vi.fn(),
    setRrcHubDisconnectSuppressed: vi.fn(),
    clearRrcHubAutoJoinBackoff: vi.fn(),
    rrcRoomsMatch: vi.fn((a: string, b: string) => a.toLowerCase() === b.toLowerCase()),
    rrcWhoCommandToken: vi.fn((room: string) => (room === 'bad' ? '' : `${room}-token`)),
    refreshFromSidecar: vi.fn(),
    rrcApplyNicknameChange: vi.fn(),
    loadMutedViews: vi.fn(),
    notifyMutedViewsChanged: vi.fn(),
    saveConversationMutes: vi.fn(),
    rrcMuteViewKey: vi.fn((hub: string, room: string) => `${hub}:${room}`),
    isRrcRoomMuted: vi.fn(),
    loadPage: vi.fn(),
    fetchNomadFile: vi.fn(),
    downloadNomadFileFromBase64: vi.fn(),
    satelliteActions: {
      navigateHistory: vi.fn(),
      clearCaches: vi.fn(),
      submitUrl: vi.fn(),
      toggleFavorite: vi.fn(),
      openNode: vi.fn(),
      toggleIdentify: vi.fn(),
    },
    getNomadSatelliteActions: vi.fn(),
  };
});

vi.mock('@/renderer/lib/identityByProtocol', () => ({
  getIdentityIdForProtocol: mocks.getIdentityIdForProtocol,
}));
vi.mock('@/renderer/lib/sendChatOnIdentity', () => ({
  sendChatOnIdentity: mocks.sendChatOnIdentity,
}));
vi.mock('@/renderer/lib/reticulum/reticulumSidecarReads', () => ({
  fetchReticulumRmapDiscovered: mocks.fetchReticulumRmapDiscovered,
  isReticulumSidecarRunning: mocks.isReticulumSidecarRunning,
}));
vi.mock('@/renderer/stores/reticulumDiscoveryMapStore', () => ({
  useReticulumDiscoveryMapStore: {
    getState: () => ({ clear: mocks.discoveryClear, setDiscovered: mocks.discoverySet }),
  },
}));
vi.mock('@/renderer/lib/rrc/rrcSendBounded', () => ({
  rrcSendBounded: mocks.rrcSendBounded,
}));
vi.mock('@/renderer/stores/rrcSessionStore', () => ({
  useRrcSessionStore: { getState: () => mocks.sessionState },
}));
vi.mock('@/renderer/lib/rrcHubDisconnectSuppress', () => ({
  setRrcHubDisconnectSuppressed: mocks.setRrcHubDisconnectSuppressed,
}));
vi.mock('@/renderer/lib/rrcHubAutoJoinBackoff', () => ({
  clearRrcHubAutoJoinBackoff: mocks.clearRrcHubAutoJoinBackoff,
}));
vi.mock('@/renderer/lib/rrcRoomName', () => ({
  rrcRoomsMatch: mocks.rrcRoomsMatch,
  rrcWhoCommandToken: mocks.rrcWhoCommandToken,
}));
vi.mock('@/renderer/stores/rrcHubStore', () => ({
  useRrcHubStore: { getState: () => ({ refreshFromSidecar: mocks.refreshFromSidecar }) },
}));
vi.mock('@/renderer/lib/rrc/rrcApplyNickname', () => ({
  rrcApplyNicknameChange: mocks.rrcApplyNicknameChange,
}));
vi.mock('@/renderer/lib/chatPanelProtocolStorage', () => ({
  loadMutedViews: mocks.loadMutedViews,
  notifyMutedViewsChanged: mocks.notifyMutedViewsChanged,
}));
vi.mock('@/renderer/lib/conversationMuteStorage', () => ({
  saveConversationMutes: mocks.saveConversationMutes,
}));
vi.mock('@/renderer/lib/rrcMention', () => ({
  rrcMuteViewKey: mocks.rrcMuteViewKey,
  isRrcRoomMuted: mocks.isRrcRoomMuted,
}));
vi.mock('@/renderer/stores/nomadPageViewerStore', () => ({
  useNomadPageViewerStore: { getState: () => ({ loadPage: mocks.loadPage }) },
}));
vi.mock('@/renderer/stores/nomadNetworkStore', () => ({
  useNomadNetworkStore: { getState: () => ({ fetchNomadFile: mocks.fetchNomadFile }) },
}));
vi.mock('@/renderer/lib/nomad/nomadFileDownload', () => ({
  downloadNomadFileFromBase64: mocks.downloadNomadFileFromBase64,
}));
vi.mock('@/renderer/lib/satellite/nomadSatelliteActions', () => ({
  getNomadSatelliteActions: mocks.getNomadSatelliteActions,
}));

import {
  type SatellitePanelCommandHandlers,
  useSatellitePanelCommandBridge,
} from './useSatellitePanelCommandBridge';

const api = window.electronAPI.satellitePanel;
const rrcApi = window.electronAPI.reticulum.rrc as unknown as {
  connect: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
  join: ReturnType<typeof vi.fn>;
  part: ReturnType<typeof vi.fn>;
  send: ReturnType<typeof vi.fn>;
};

function baseHandlers(
  overrides: Partial<SatellitePanelCommandHandlers> = {},
): SatellitePanelCommandHandlers {
  return {
    selectMapNode: vi.fn(),
    selectPeer: vi.fn(),
    loginRoom: vi.fn().mockResolvedValue(undefined),
    cancelRoomLogin: vi.fn(),
    leaveRoom: vi.fn().mockResolvedValue(undefined),
    postRoom: vi.fn().mockResolvedValue(undefined),
    sendReaction: vi.fn().mockResolvedValue(undefined),
    resendChat: vi.fn(),
    openDm: vi.fn(),
    openMeshcoreDm: vi.fn(),
    ...overrides,
  };
}

function mountBridge(
  handlers: SatellitePanelCommandHandlers,
): (event: SatellitePanelCommandEvent) => void {
  let emit: ((event: SatellitePanelCommandEvent) => void) | undefined;
  vi.mocked(api.onCommand).mockImplementation((callback) => {
    emit = callback;
    return () => {};
  });
  renderHook(() => {
    useSatellitePanelCommandBridge(handlers);
  });
  if (!emit) throw new Error('onCommand not registered');
  return emit;
}

function command(
  slot: SatellitePanelCommandEvent['slot'],
  type: string,
  payload: Record<string, unknown>,
  requestId: string,
): SatellitePanelCommandEvent {
  return { slot, command: { type, payload: { ...payload, requestId: `request-${requestId}` } } };
}

async function expectAck(requestId: string, ack: Record<string, unknown>) {
  await waitFor(() => {
    expect(api.ackCommand).toHaveBeenCalledWith({ requestId: `request-${requestId}`, ...ack });
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  Object.defineProperty(api, 'available', { configurable: true, value: true });
  mocks.rrcApplyNicknameChange.mockResolvedValue({ ok: true });
  mocks.loadMutedViews.mockReturnValue(new Set<string>());
  mocks.isRrcRoomMuted.mockReturnValue(false);
  mocks.saveConversationMutes.mockReturnValue(true);
  mocks.isReticulumSidecarRunning.mockResolvedValue(true);
  mocks.fetchReticulumRmapDiscovered.mockResolvedValue([]);
  mocks.fetchNomadFile.mockResolvedValue({ ok: true, content_base64: 'ZmlsZQ==' });
  mocks.getNomadSatelliteActions.mockReturnValue(mocks.satelliteActions);
  mocks.sessionState.sessionsByHub = new Map();
  mocks.sessionState.rooms = new Map();
  mocks.sessionState.hubDestHash = null;
  Object.assign(rrcApi, {
    connect: vi.fn().mockResolvedValue({ ok: true }),
    disconnect: vi.fn().mockResolvedValue({ ok: true }),
    join: vi.fn().mockResolvedValue({ ok: true }),
    part: vi.fn().mockResolvedValue({ ok: true }),
    send: vi.fn().mockResolvedValue({ ok: true }),
  });
});

describe('map, chat, and navigation commands', () => {
  it('routes map selections and safe no-op/invalid cases', async () => {
    const handlers = baseHandlers();
    const emit = mountBridge(handlers);
    emit(command('mapOverview:meshtastic', 'selectNode', { nodeId: 42 }, 'req-1'));
    emit(command('mapOverview:meshtastic', 'selectNode', { nodeId: 0 }, 'req-2'));
    emit(command('reticulumMap', 'selectPeer', { peerHash: 'peer' }, 'req-3'));
    emit(command('reticulumMap', 'selectPeer', {}, 'req-4'));
    emit(command('chat:meshtastic', 'resendChat', { id: 5, storeId: 's' }, 'req-5'));
    emit(command('rooms', 'openGlobalSearch', {}, 'req-6'));
    emit(command('rrc', 'openRepeaterOps', { nodeId: 7, identityId: 'mc-1' }, 'req-7'));
    emit(command('rrc', 'openRoomServers', { identityId: 'mc-1' }, 'req-8'));
    emit(command('rrc', 'openRmapSettings', {}, 'req-9'));
    emit(
      command(
        'rrc',
        'rrcClearHistory',
        { hubDestHash: 'hub', room: 'room', identityId: 'ret-1' },
        'req-10',
      ),
    );
    await expectAck('req-1', { ok: true });
    expect(handlers.selectMapNode).toHaveBeenCalledWith('meshtastic', 42);
    expect(handlers.selectPeer).toHaveBeenCalledWith('peer');
    expect(handlers.resendChat).toHaveBeenCalledWith('meshtastic', { id: 5, storeId: 's' });
    await waitFor(() => {
      expect(api.ackCommand).toHaveBeenCalledTimes(10);
    });
  });

  it('handles RRC send, leave, connect, disconnect, join, select, list, who, nickname, and mute', async () => {
    const emit = mountBridge(baseHandlers());
    emit(
      command(
        'rrc',
        'rrcSend',
        { hubDestHash: 'hub', text: 'hello', room: 'room', identityId: 'ret-1' },
        'req-send',
      ),
    );
    await expectAck('req-send', { ok: true });
    await waitFor(() => {
      expect(mocks.rrcSendBounded).toHaveBeenCalledWith({
        hub_dest_hash: 'hub',
        room: 'room',
        body: 'hello',
        type: 'msg',
      });
    });

    emit(
      command(
        'rrc',
        'rrcSend',
        { hubDestHash: 'hub', text: '', identityId: 'ret-1' },
        'req-send-bad',
      ),
    );
    emit(
      command(
        'rrc',
        'rrcLeave',
        { hubDestHash: 'hub', room: 'room', identityId: 'ret-1' },
        'req-leave',
      ),
    );
    await expectAck('req-leave', { ok: true });
    await waitFor(() => {
      expect(rrcApi.part).toHaveBeenCalledWith({ hub_dest_hash: 'hub', room: 'room' });
    });

    emit(command('rrc', 'rrcConnect', { hubDestHash: 'hub', identityId: 'ret-1' }, 'req-connect'));
    await expectAck('req-connect', { ok: true });
    await waitFor(() => {
      expect(rrcApi.connect).toHaveBeenCalledWith({ dest_hash: 'hub', nickname: 'nick' });
    });
    expect(mocks.setRrcHubDisconnectSuppressed).toHaveBeenCalledWith('hub', false);
    expect(mocks.clearRrcHubAutoJoinBackoff).toHaveBeenCalledWith('hub');
    expect(mocks.sessionState.applyStatus).toHaveBeenCalledWith('connecting', 'hub', null);

    // An existing active session should only focus the hub.
    mocks.sessionState.sessionsByHub = new Map([['hub', { status: 'active' }]]);
    emit(
      command('rrc', 'rrcConnect', { hubDestHash: 'hub', identityId: 'ret-1' }, 'req-connect-2'),
    );
    await expectAck('req-connect-2', { ok: true });
    expect(mocks.sessionState.setFocusedHub).toHaveBeenLastCalledWith('hub');

    // Failed connect reports an error and clears a stuck connecting session.
    mocks.sessionState.sessionsByHub = new Map();
    rrcApi.connect.mockImplementationOnce(() => {
      mocks.sessionState.sessionsByHub = new Map([['hub', { status: 'connecting' }]]);
      return { ok: false };
    });
    emit(
      command('rrc', 'rrcConnect', { hubDestHash: 'hub', identityId: 'ret-1' }, 'req-connect-3'),
    );
    await expectAck('req-connect-3', { ok: true });
    await waitFor(() => {
      expect(mocks.sessionState.clearHubSession).toHaveBeenCalledWith('hub');
    });
    expect(mocks.sessionState.setError).toHaveBeenCalledWith('connect failed', 'hub');

    emit(
      command(
        'rrc',
        'rrcDisconnect',
        { hubDestHash: 'hub', identityId: 'ret-1' },
        'req-disconnect',
      ),
    );
    await expectAck('req-disconnect', { ok: true });
    await waitFor(() => {
      expect(rrcApi.disconnect).toHaveBeenCalledWith({ dest_hash: 'hub' });
    });
    expect(mocks.sessionState.setDisconnectIntent).toHaveBeenCalledWith(true, 'hub');
    expect(mocks.setRrcHubDisconnectSuppressed).toHaveBeenCalledWith('hub', true);

    rrcApi.disconnect.mockResolvedValueOnce({ ok: false });
    emit(
      command(
        'rrc',
        'rrcDisconnect',
        { hubDestHash: 'hub', identityId: 'ret-1' },
        'req-disconnect-bad',
      ),
    );
    await expectAck('req-disconnect-bad', { ok: true });
    await waitFor(() => {
      expect(mocks.sessionState.setDisconnectIntent).toHaveBeenLastCalledWith(false, 'hub');
    });

    emit(
      command(
        'rrc',
        'rrcJoin',
        { hubDestHash: 'hub', room: 'Room', key: ' k ', identityId: 'ret-1' },
        'req-join',
      ),
    );
    await expectAck('req-join', { ok: true });
    await waitFor(() => {
      expect(rrcApi.join).toHaveBeenCalledWith({ hub_dest_hash: 'hub', room: 'Room', key: 'k' });
    });
    expect(mocks.sessionState.setActiveRoom).toHaveBeenCalledWith('Room', 'hub');

    mocks.sessionState.rooms = new Map([['Existing', { name: 'Existing' }]]);
    emit(
      command(
        'rrc',
        'rrcJoin',
        { hubDestHash: 'hub', room: 'existing', identityId: 'ret-1' },
        'req-join-existing',
      ),
    );
    await expectAck('req-join-existing', { ok: true });
    await waitFor(() => {
      expect(mocks.sessionState.setActiveRoom).toHaveBeenLastCalledWith('Existing', 'hub');
    });

    rrcApi.join.mockResolvedValueOnce({ ok: false });
    emit(
      command(
        'rrc',
        'rrcJoin',
        { hubDestHash: 'hub', room: 'Other', identityId: 'ret-1' },
        'req-join-fail',
      ),
    );
    await expectAck('req-join-fail', { ok: true });
    await waitFor(() => {
      expect(mocks.sessionState.setError).toHaveBeenCalledWith('join failed', 'hub');
    });

    emit(
      command(
        'rrc',
        'rrcSelectRoom',
        { hubDestHash: 'hub', room: 'existing', identityId: 'ret-1' },
        'req-select',
      ),
    );
    await expectAck('req-select', { ok: true });
    await waitFor(() => {
      expect(mocks.sessionState.setActiveRoom).toHaveBeenLastCalledWith('Existing', 'hub');
    });

    mocks.sessionState.rooms = new Map();
    emit(
      command(
        'rrc',
        'rrcSelectRoom',
        { hubDestHash: 'hub', room: 'New', identityId: 'ret-1', join: true },
        'req-select-join',
      ),
    );
    await expectAck('req-select-join', { ok: true });
    await waitFor(() => {
      expect(rrcApi.join).toHaveBeenCalledWith({
        hub_dest_hash: 'hub',
        room: 'New',
        key: undefined,
      });
    });

    emit(command('rrc', 'rrcRefreshHubs', { identityId: 'ret-1' }, 'req-refresh'));
    await expectAck('req-refresh', { ok: true });
    await waitFor(() => {
      expect(mocks.refreshFromSidecar).toHaveBeenCalled();
    });

    emit(command('rrc', 'rrcListRooms', { hubDestHash: 'hub', identityId: 'ret-1' }, 'req-list'));
    await expectAck('req-list', { ok: true });
    await waitFor(() => {
      expect(rrcApi.send).toHaveBeenCalledWith({
        hub_dest_hash: 'hub',
        body: '/list',
        type: 'msg',
      });
    });

    emit(
      command(
        'rrc',
        'rrcWho',
        { hubDestHash: 'hub', room: 'Room', identityId: 'ret-1' },
        'req-who',
      ),
    );
    await expectAck('req-who', { ok: true });
    await waitFor(() => {
      expect(rrcApi.send).toHaveBeenCalledWith({
        hub_dest_hash: 'hub',
        room: 'Room',
        body: '/who Room-token',
        type: 'msg',
      });
    });

    emit(
      command(
        'rrc',
        'rrcSetNickname',
        { nickname: 'New', hubDestHash: 'hub', identityId: 'ret-1' },
        'req-nick',
      ),
    );
    await expectAck('req-nick', { ok: true });
    await waitFor(() => {
      expect(mocks.rrcApplyNicknameChange).toHaveBeenCalledWith('New', { hubDestHash: 'hub' });
    });

    mocks.rrcApplyNicknameChange.mockResolvedValueOnce({
      ok: false,
      kind: 'hub',
      message: 'bad nick',
    });
    emit(
      command(
        'rrc',
        'rrcSetNickname',
        { nickname: 'Bad', hubDestHash: 'hub', identityId: 'ret-1' },
        'req-nick-bad',
      ),
    );
    await expectAck('req-nick-bad', { ok: true });
    await waitFor(() => {
      expect(mocks.sessionState.setError).toHaveBeenCalledWith('bad nick', 'hub');
    });

    emit(
      command(
        'rrc',
        'rrcMute',
        { hubDestHash: 'hub', room: 'Room', identityId: 'ret-1' },
        'req-mute',
      ),
    );
    await expectAck('req-mute', { ok: true });
    await waitFor(() => {
      expect(mocks.saveConversationMutes).toHaveBeenCalled();
    });

    mocks.isRrcRoomMuted.mockReturnValue(true);
    mocks.loadMutedViews.mockReturnValue(new Set(['hub:Room']));
    emit(
      command(
        'rrc',
        'rrcMute',
        { hubDestHash: 'hub', room: 'Room', identityId: 'ret-1' },
        'req-unmute',
      ),
    );
    await expectAck('req-unmute', { ok: true });
  });

  it('handles Nomad navigation, download, history, URL, favorite, node and identify actions', async () => {
    const emit = mountBridge(baseHandlers());
    emit(
      command(
        'nomad',
        'nomadNavigate',
        { hash: 'hash', path: '/p', requestData: { a: 'b' }, identityId: 'ret-1' },
        'req-nav',
      ),
    );
    await expectAck('req-nav', { ok: true });
    await waitFor(() => {
      expect(mocks.loadPage).toHaveBeenCalledWith('hash', '/p', { requestData: { a: 'b' } });
    });

    mocks.fetchNomadFile.mockResolvedValueOnce({ ok: true, content_base64: 'ZmlsZQ==' });
    emit(
      command(
        'nomad',
        'nomadDownload',
        { hash: 'hash', path: '/dir/file.txt', identityId: 'ret-1' },
        'req-download',
      ),
    );
    await expectAck('req-download', { ok: true });
    await waitFor(() => {
      expect(mocks.downloadNomadFileFromBase64).toHaveBeenCalledWith('file.txt', 'ZmlsZQ==');
    });

    for (const [type, payload] of [
      ['nomadBack', { delta: 1 }],
      ['nomadHistory', { delta: -1 }],
      ['nomadClearCaches', {}],
      ['nomadSubmitUrl', { url: 'nomad://next' }],
      ['nomadToggleFavorite', {}],
      ['nomadOpenNode', { hash: 'node' }],
      ['nomadToggleIdentify', {}],
    ] as const) {
      emit(command('nomad', type, { ...payload, identityId: 'ret-1' }, `req-${type}`));
      await expectAck(`req-${type}`, { ok: true });
    }
    await waitFor(() => {
      expect(mocks.satelliteActions.toggleIdentify).toHaveBeenCalled();
    });
    expect(mocks.satelliteActions.navigateHistory).toHaveBeenCalledWith(1);
    expect(mocks.satelliteActions.navigateHistory).toHaveBeenCalledWith(-1);
    expect(mocks.satelliteActions.clearCaches).toHaveBeenCalled();
    expect(mocks.satelliteActions.submitUrl).toHaveBeenCalledWith('nomad://next');
    expect(mocks.satelliteActions.toggleFavorite).toHaveBeenCalled();
    expect(mocks.satelliteActions.openNode).toHaveBeenCalledWith('node');

    emit(
      command('nomad', 'nomadOpenDm', { destinationHash: 'dest', identityId: 'ret-1' }, 'req-dm'),
    );
    await expectAck('req-dm', { ok: true });
  });

  it('handles reaction and refresh map success, failure, and invalid paths', async () => {
    const warn = mockConsoleWarn();
    try {
      const handlers = baseHandlers({
        sendReaction: vi
          .fn()
          .mockResolvedValueOnce(undefined)
          .mockRejectedValueOnce(new Error('nope')),
      });
      const emit = mountBridge(handlers);

      emit(command('reticulumMap', 'refreshReticulumMap', {}, 'req-map'));
      await expectAck('req-map', { ok: true });
      await waitFor(() => {
        expect(mocks.discoverySet).toHaveBeenCalled();
      });

      mocks.isReticulumSidecarRunning.mockResolvedValueOnce(false);
      emit(command('reticulumMap', 'refreshReticulumMap', {}, 'req-map-off'));
      await expectAck('req-map-off', { ok: true });
      await waitFor(() => {
        expect(mocks.discoveryClear).toHaveBeenCalled();
      });

      mocks.isReticulumSidecarRunning.mockRejectedValueOnce(new Error('map fail'));
      emit(command('reticulumMap', 'refreshReticulumMap', {}, 'req-map-fail'));
      await expectAck('req-map-fail', { ok: true });

      emit(
        command(
          'chat:meshtastic',
          'reactChat',
          { glyph: 'x', replyId: 1, channel: 0, identityId: 'mc-1' },
          'req-react-ok',
        ),
      );
      await expectAck('req-react-ok', { ok: true });
      emit(
        command(
          'chat:meshtastic',
          'reactChat',
          { glyph: 'x', replyId: 1, channel: 0, identityId: 'mc-1' },
          'req-react-bad',
        ),
      );
      await expectAck('req-react-bad', { ok: false, error: 'reaction' });
      emit(
        command(
          'chat:meshtastic',
          'reactChat',
          { glyph: '', replyId: 1, channel: 0, identityId: 'mc-1' },
          'req-react-invalid',
        ),
      );
      await expectAck('req-react-invalid', { ok: false, error: 'invalid' });

      emit(
        command(
          'chat:meshtastic',
          'sendChat',
          { text: 'hi', channel: 0, identityId: 'missing' },
          'req-chat-bad',
        ),
      );
      await expectAck('req-chat-bad', { ok: false, error: 'identity' });
      emit(
        command(
          'rooms',
          'sendChat',
          { text: 'hi', channel: 0, identityId: 'mc-1' },
          'req-chat-wrong-slot',
        ),
      );
      await expectAck('req-chat-wrong-slot', { ok: false, error: 'invalid' });
      emit(command('chat:meshtastic', 'unknownCommand', {}, 'req-unknown'));
      await expectAck('req-unknown', { ok: true });
    } finally {
      warn.restore();
    }
  });
});
