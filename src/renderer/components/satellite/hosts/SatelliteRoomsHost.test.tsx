import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { meshcoreClearAllRoomSessions } from '@/renderer/lib/meshcoreRoomSession';
import { buildRoomsSnapshot } from '@/renderer/lib/satellite/satelliteSnapshots';

import { SatelliteRoomsHost } from './SatelliteRoomsHost';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('@/renderer/components/RoomsPanel', async () => {
  const session = await import('@/renderer/lib/meshcoreRoomSession');
  return {
    default: function RoomsSessionProbe(props: { initialRoomTarget?: number }) {
      const roomId = props.initialRoomTarget;
      const open = roomId != null && session.meshcoreIsRoomLoggedIn(roomId);
      return <div>{open ? 'session-open' : 'login-card'}</div>;
    },
  };
});

describe('SatelliteRoomsHost room session', () => {
  afterEach(() => {
    meshcoreClearAllRoomSessions();
  });

  it('shows the open room as logged in when the snapshot carries that session', () => {
    const snapshot = buildRoomsSnapshot({
      myNodeNum: 1,
      isConnected: true,
      selectedRoomId: 42,
      sessions: [{ nodeId: 42, role: 'readwrite' }],
      nodes: new Map(),
      messages: [],
    });
    const { rerender } = render(
      <SatelliteRoomsHost
        snapshot={snapshot}
        command={() => {}}
        commandWithAck={() => Promise.resolve({ ok: true })}
        windowActions={null}
      />,
    );
    expect(screen.getByText('session-open')).toBeInTheDocument();

    rerender(
      <SatelliteRoomsHost
        snapshot={buildRoomsSnapshot({
          myNodeNum: 1,
          isConnected: true,
          selectedRoomId: 42,
          sessions: [],
          nodes: new Map(),
          messages: [],
        })}
        command={() => {}}
        commandWithAck={() => Promise.resolve({ ok: true })}
        windowActions={null}
      />,
    );
    expect(screen.getByText('login-card')).toBeInTheDocument();
  });
});
