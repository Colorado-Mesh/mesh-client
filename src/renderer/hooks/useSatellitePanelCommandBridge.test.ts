import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { mockConsoleWarn } from '@/renderer/lib/vitestConsoleMock';
import type { SatellitePanelCommandEvent } from '@/shared/satellitePanel';

import {
  type SatellitePanelCommandHandlers,
  useSatellitePanelCommandBridge,
} from './useSatellitePanelCommandBridge';

vi.mock('@/renderer/lib/identityByProtocol', () => ({
  getIdentityIdForProtocol: vi.fn(() => 'mc-1'),
}));

const api = window.electronAPI.satellitePanel;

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

function roomsCommand(
  type: string,
  payload: Record<string, unknown>,
  requestId: string,
): SatellitePanelCommandEvent {
  return { slot: 'rooms', command: { type, payload: { ...payload, requestId } } };
}

beforeEach(() => {
  vi.clearAllMocks();
  Object.defineProperty(api, 'available', { configurable: true, value: true });
});

describe('useSatellitePanelCommandBridge rooms commands', () => {
  it('awaits the radio call before acknowledging loginRoom', async () => {
    let resolveLogin: (() => void) | undefined;
    const loginRoom = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveLogin = resolve;
        }),
    );
    const emit = mountBridge(baseHandlers({ loginRoom }));

    emit(
      roomsCommand(
        'loginRoom',
        { nodeId: 42, password: 'pw', identityId: 'mc-1' },
        'request-login-1',
      ),
    );
    await waitFor(() => {
      expect(loginRoom).toHaveBeenCalled();
    });
    expect(api.ackCommand).not.toHaveBeenCalled();

    resolveLogin?.();
    await waitFor(() => {
      expect(api.ackCommand).toHaveBeenCalledWith({ requestId: 'request-login-1', ok: true });
    });
  });

  it('returns a failed ack when loginRoom rejects', async () => {
    const warn = mockConsoleWarn();
    try {
      const loginRoom = vi.fn().mockRejectedValue(new Error('denied'));
      const emit = mountBridge(baseHandlers({ loginRoom }));
      emit(
        roomsCommand(
          'loginRoom',
          { nodeId: 42, password: 'pw', identityId: 'mc-1' },
          'request-login-2',
        ),
      );
      await waitFor(() => {
        expect(api.ackCommand).toHaveBeenCalledWith({
          requestId: 'request-login-2',
          ok: false,
          error: 'denied',
        });
      });
    } finally {
      warn.restore();
    }
  });

  it('fails invalid payloads instead of reporting success', async () => {
    const warn = mockConsoleWarn();
    try {
      const leaveRoom = vi.fn().mockResolvedValue(undefined);
      const postRoom = vi.fn().mockResolvedValue(undefined);
      const openMeshcoreDm = vi.fn();
      const emit = mountBridge(baseHandlers({ leaveRoom, postRoom, openMeshcoreDm }));

      emit(roomsCommand('leaveRoom', { nodeId: 42, identityId: 'wrong' }, 'request-leave-1'));
      emit(
        roomsCommand('postRoom', { nodeId: 42, text: '   ', identityId: 'mc-1' }, 'request-post-1'),
      );
      emit(roomsCommand('openMeshcoreDm', { nodeId: 0, identityId: 'mc-1' }, 'request-dm-1'));

      await waitFor(() => {
        expect(api.ackCommand).toHaveBeenCalledTimes(3);
      });
      expect(api.ackCommand).toHaveBeenCalledWith({
        requestId: 'request-leave-1',
        ok: false,
        error: 'invalid',
      });
      expect(api.ackCommand).toHaveBeenCalledWith({
        requestId: 'request-post-1',
        ok: false,
        error: 'invalid',
      });
      expect(api.ackCommand).toHaveBeenCalledWith({
        requestId: 'request-dm-1',
        ok: false,
        error: 'invalid',
      });
      expect(leaveRoom).not.toHaveBeenCalled();
      expect(postRoom).not.toHaveBeenCalled();
      expect(openMeshcoreDm).not.toHaveBeenCalled();
    } finally {
      warn.restore();
    }
  });

  it('stores pop-out room selection through the selectRoom handler', async () => {
    const selectRoom = vi.fn();
    const emit = mountBridge(baseHandlers({ selectRoom }));
    emit(roomsCommand('selectRoom', { roomId: 99, identityId: 'mc-1' }, 'request-select-1'));
    emit(roomsCommand('selectRoom', { roomId: null, identityId: 'mc-1' }, 'request-select-2'));
    await waitFor(() => {
      expect(api.ackCommand).toHaveBeenCalledTimes(2);
    });
    expect(selectRoom).toHaveBeenNthCalledWith(1, 99);
    expect(selectRoom).toHaveBeenNthCalledWith(2, null);
  });
});
