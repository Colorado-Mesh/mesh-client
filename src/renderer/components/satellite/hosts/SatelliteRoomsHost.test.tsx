import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { meshcoreClearAllRoomSessions } from '@/renderer/lib/meshcoreRoomSession';
import { buildRoomsSnapshot } from '@/renderer/lib/satellite/satelliteSnapshots';

import { SatelliteRoomsHost } from './SatelliteRoomsHost';

const roomsProbe = vi.hoisted(() => {
  const state: { props: Record<string, unknown> } = { props: {} };
  return state;
});

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('@/renderer/components/RoomsPanel', async () => {
  const session = await import('@/renderer/lib/meshcoreRoomSession');
  return {
    default: function RoomsSessionProbe(props: Record<string, unknown>) {
      roomsProbe.props = props;
      const roomId = props.initialRoomTarget as number | undefined;
      const open = roomId != null && session.meshcoreIsRoomLoggedIn(roomId);
      return <div>{open ? 'session-open' : 'login-card'}</div>;
    },
  };
});

function roomsSnapshot(overrides: Partial<Parameters<typeof buildRoomsSnapshot>[0]> = {}) {
  return buildRoomsSnapshot({
    identityId: 'mc-1',
    myNodeNum: 1,
    isConnected: true,
    selectedRoomId: 42,
    sessions: [],
    nodes: new Map(),
    messages: [],
    ...overrides,
  });
}

describe('SatelliteRoomsHost room session', () => {
  afterEach(() => {
    meshcoreClearAllRoomSessions();
    roomsProbe.props = {};
  });

  it('shows the open room as logged in when the snapshot carries that session', () => {
    const { rerender } = render(
      <SatelliteRoomsHost
        snapshot={roomsSnapshot({ sessions: [{ nodeId: 42, role: 'readwrite' }] })}
        command={() => {}}
        commandWithAck={() => Promise.resolve({ ok: true })}
        windowActions={null}
      />,
    );
    expect(screen.getByText('session-open')).toBeInTheDocument();

    rerender(
      <SatelliteRoomsHost
        snapshot={roomsSnapshot({})}
        command={() => {}}
        commandWithAck={() => Promise.resolve({ ok: true })}
        windowActions={null}
      />,
    );
    expect(screen.getByText('login-card')).toBeInTheDocument();
  });

  it('awaits room login, leave, and post commands and rejects on failed acks', async () => {
    const command = vi.fn();
    const commandWithAck = vi
      .fn()
      .mockResolvedValueOnce({ ok: true })
      .mockResolvedValueOnce({ ok: false, error: 'expired' })
      .mockResolvedValueOnce({ ok: false, error: 'rejected' });
    render(
      <SatelliteRoomsHost
        snapshot={roomsSnapshot({})}
        command={command}
        commandWithAck={commandWithAck}
        windowActions={null}
      />,
    );
    const props = roomsProbe.props as {
      onLoginRoom: (nodeId: number, password: string) => Promise<void>;
      onLeaveRoom: (nodeId: number) => Promise<void>;
      onSendRoomPost: (nodeId: number, text: string) => Promise<void>;
    };

    await expect(props.onLoginRoom(42, 'pw')).resolves.toBeUndefined();
    expect(commandWithAck).toHaveBeenCalledWith(
      'loginRoom',
      expect.objectContaining({ nodeId: 42, password: 'pw', identityId: 'mc-1' }),
    );
    await expect(props.onLeaveRoom(42)).rejects.toThrow('expired');
    await expect(props.onSendRoomPost(42, 'hello')).rejects.toThrow('rejected');
    expect(command).not.toHaveBeenCalled();
  });

  it('sends user-driven selection changes once, ignores adopted snapshot values, and does not stub admin CLI', () => {
    const command = vi.fn();
    const { rerender } = render(
      <SatelliteRoomsHost
        snapshot={roomsSnapshot({ selectedRoomId: 42 })}
        command={command}
        commandWithAck={() => Promise.resolve({ ok: true })}
        windowActions={null}
      />,
    );
    const props = roomsProbe.props as {
      onSelectedRoomIdChange: (roomId: number | null) => void;
      onSendRoomAdminCli?: unknown;
    };

    expect(props.onSendRoomAdminCli).toBeUndefined();
    expect(props.onSelectedRoomIdChange).toBeTypeOf('function');
    const onChange = props.onSelectedRoomIdChange;
    onChange(42);
    expect(command).not.toHaveBeenCalled();

    rerender(
      <SatelliteRoomsHost
        snapshot={roomsSnapshot({ selectedRoomId: 99 })}
        command={command}
        commandWithAck={() => Promise.resolve({ ok: true })}
        windowActions={null}
      />,
    );
    expect(roomsProbe.props.onSelectedRoomIdChange).toBe(onChange);
    // Adopting the snapshot's new room must not echo a command back before it is applied.
    onChange(99);
    expect(command).not.toHaveBeenCalled();

    onChange(100);
    expect(command).toHaveBeenCalledTimes(1);
    expect(command).toHaveBeenCalledWith('selectRoom', { roomId: 100, identityId: 'mc-1' });

    rerender(
      <SatelliteRoomsHost
        snapshot={roomsSnapshot({ selectedRoomId: 100 })}
        command={command}
        commandWithAck={() => Promise.resolve({ ok: true })}
        windowActions={null}
      />,
    );
    onChange(100);
    expect(command).toHaveBeenCalledTimes(1);
  });

  it('dispatches both changes when selection flips back before a snapshot arrives', () => {
    const command = vi.fn();
    render(
      <SatelliteRoomsHost
        snapshot={roomsSnapshot({ selectedRoomId: 42 })}
        command={command}
        commandWithAck={() => Promise.resolve({ ok: true })}
        windowActions={null}
      />,
    );
    const onChange = roomsProbe.props.onSelectedRoomIdChange as (roomId: number | null) => void;

    onChange(99);
    onChange(42);

    expect(command.mock.calls).toEqual([
      ['selectRoom', { roomId: 99, identityId: 'mc-1' }],
      ['selectRoom', { roomId: 42, identityId: 'mc-1' }],
    ]);
  });
});
