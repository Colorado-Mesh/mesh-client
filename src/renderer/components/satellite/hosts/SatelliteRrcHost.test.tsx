import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  hydrate: vi.fn(),
  lastProps: null as Record<string, unknown> | null,
  snapshot: null,
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('@/renderer/components/RrcPanel', () => ({
  default: (props: Record<string, unknown>) => {
    mocks.lastProps = props;
    return <div>RRC host panel</div>;
  },
}));
vi.mock('@/renderer/lib/satellite/hydrateRrcSatelliteSnapshot', () => ({
  hydrateRrcSatelliteSnapshot: mocks.hydrate,
}));
vi.mock('@/renderer/lib/satellite/satelliteSnapshots', () => ({
  readRrcSnapshot: (value: unknown) => value,
}));

import { SatelliteRrcHost } from './SatelliteRrcHost';

function snapshot() {
  return {
    kind: 'rrc',
    identityId: 'ret-id',
    hubDestHash: 'hub',
    hubName: 'Hub',
    room: 'room',
    status: 'active',
    nickname: 'nick',
    muted: false,
    localIdentityHash: 'local',
    sidecarRunning: true,
    capabilities: {},
    limits: {},
    hubs: [],
    rooms: [],
    listedRooms: [],
    sessions: [],
    unreadByRoom: {},
    unreadByHub: {},
    messages: [],
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.lastProps = null;
});

describe('SatelliteRrcHost', () => {
  it('shows a waiting state when no snapshot is available', () => {
    render(
      <SatelliteRrcHost
        snapshot={null}
        command={vi.fn()}
        commandWithAck={vi.fn().mockResolvedValue({ ok: true })}
        windowActions={null}
      />,
    );
    expect(screen.getByText('satellitePanel.waiting')).toBeTruthy();
    expect(mocks.hydrate).not.toHaveBeenCalled();
    expect(mocks.lastProps).toBeNull();
  });

  it('hydrates the snapshot and forwards remote session actions and openDm through commands', () => {
    const command = vi.fn();
    const data = snapshot();
    render(
      <SatelliteRrcHost
        snapshot={data}
        command={command}
        commandWithAck={vi.fn().mockResolvedValue({ ok: true })}
        windowActions={<span>actions</span>}
      />,
    );
    expect(screen.getByText('RRC host panel')).toBeTruthy();
    expect(mocks.hydrate).toHaveBeenCalledWith(data);
    expect(mocks.lastProps).toMatchObject({ isActive: true, windowActions: expect.anything() });
    const remote = mocks.lastProps!.remoteSession as {
      connectHub: (hash: string) => void;
      disconnectHub: () => void;
      joinRoom: (name: string, key?: string) => void;
      partRoom: (name?: string) => void;
      selectRoom: (name: string, opts?: { join?: boolean }) => void;
      refreshHubs: () => void;
      listRooms: () => void;
      requestWho: (room: string) => void;
      setNickname: (nick: string) => void;
    };
    remote.connectHub('other-hub');
    remote.disconnectHub();
    remote.joinRoom('new-room');
    remote.joinRoom('keyed-room', 'secret');
    remote.partRoom();
    remote.partRoom('other-room');
    remote.selectRoom('selected');
    remote.selectRoom('selected-join', { join: true });
    remote.refreshHubs();
    remote.listRooms();
    remote.requestWho('who-room');
    remote.setNickname('new-nick');
    (mocks.lastProps!.onOpenDm as (hash: string) => void)('dm-hash');

    expect(command.mock.calls).toEqual([
      ['rrcConnect', { hubDestHash: 'other-hub', identityId: 'ret-id' }],
      ['rrcDisconnect', { hubDestHash: 'hub', identityId: 'ret-id' }],
      ['rrcJoin', { hubDestHash: 'hub', room: 'new-room', key: null, identityId: 'ret-id' }],
      ['rrcJoin', { hubDestHash: 'hub', room: 'keyed-room', key: 'secret', identityId: 'ret-id' }],
      ['rrcLeave', { hubDestHash: 'hub', room: 'room', identityId: 'ret-id' }],
      ['rrcLeave', { hubDestHash: 'hub', room: 'other-room', identityId: 'ret-id' }],
      [
        'rrcSelectRoom',
        { hubDestHash: 'hub', room: 'selected', join: false, identityId: 'ret-id' },
      ],
      [
        'rrcSelectRoom',
        { hubDestHash: 'hub', room: 'selected-join', join: true, identityId: 'ret-id' },
      ],
      ['rrcRefreshHubs', { identityId: 'ret-id' }],
      ['rrcListRooms', { hubDestHash: 'hub', identityId: 'ret-id' }],
      ['rrcWho', { hubDestHash: 'hub', room: 'who-room', identityId: 'ret-id' }],
      ['rrcSetNickname', { nickname: 'new-nick', hubDestHash: 'hub', identityId: 'ret-id' }],
      ['nomadOpenDm', { destinationHash: 'dm-hash', identityId: 'ret-id' }],
    ]);
  });
});
