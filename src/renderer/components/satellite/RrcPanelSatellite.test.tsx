import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const sessionState = {
    status: 'active',
    hubDestHash: 'hub' as string | null,
    hubName: 'Hub',
    activeRoom: 'room' as string | null,
    nickname: 'nick',
    localIdentityHash: 'local',
    capabilities: { direct_notice: true, action: true, resource_envelope: true },
    limits: { max_nick_bytes: 32, max_room_name_bytes: 64, max_msg_body_bytes: 512 },
    rooms: new Map([
      ['room', { name: 'room', topic: 'topic', member_count: 2, members: [] }],
    ]) as Map<
      string,
      {
        name: string;
        topic?: string | null;
        member_count?: number;
        members?: { identity_hash: string; nickname?: string | null }[];
      }
    >,
    listedRooms: [{ name: 'listed', topic: null }],
    unreadByRoom: new Map([['room', 2]]),
    unreadByHub: new Map([['hub', 3]]),
    sessionsByHub: new Map([['hub', { status: 'active', hubName: 'Hub', activeRoom: 'room' }]]),
  };
  return {
    sessionState,
    blocked: new Set<string>(['blocked']),
    hubs: new Map([['hub', { destination_hash: 'hub', display_name: 'Hub', favorited: true }]]),
    messages: [{ id: 'm1' }],
    mutedViews: new Set<string>(['hub:room']),
    filterBlockedRrcMessages: vi.fn((messages: unknown[]) => messages),
    isRrcRoomMuted: vi.fn(() => true),
    builtInput: null as Record<string, unknown> | null,
  };
});

vi.mock('@/renderer/components/RrcPanel', () => ({
  default: ({ windowActions }: { windowActions?: unknown }) => (
    <div>
      RRC panel
      <span data-testid="actions">{String(windowActions)}</span>
    </div>
  ),
}));
vi.mock('@/renderer/hooks/useConversationMutes', () => ({
  useConversationMutes: () => [mocks.mutedViews],
}));
vi.mock('@/renderer/lib/identityByProtocol', () => ({
  getIdentityIdForProtocol: () => 'ret-id',
}));
vi.mock('@/renderer/lib/rrcBlocklist', () => ({
  filterBlockedRrcMessages: mocks.filterBlockedRrcMessages,
}));
vi.mock('@/renderer/lib/rrcMention', () => ({ isRrcRoomMuted: mocks.isRrcRoomMuted }));
vi.mock('@/renderer/lib/satellite/satelliteSnapshots', () => ({
  buildRrcSnapshot: (input: Record<string, unknown>) => {
    mocks.builtInput = input;
    return { kind: 'rrc', room: input.room };
  },
}));
vi.mock('@/renderer/stores/blockStore', () => ({
  useBlockStore: (selector: (state: unknown) => unknown) =>
    selector({ byProtocol: { reticulum: { hashes: mocks.blocked } } }),
}));
vi.mock('@/renderer/stores/rrcHubStore', () => ({
  useRrcHubStore: (selector: (state: unknown) => unknown) => selector({ hubs: mocks.hubs }),
}));
vi.mock('@/renderer/stores/rrcSessionStore', () => ({
  selectRrcActiveRoomMessages: () => mocks.messages,
  useRrcSessionStore: (selector: (state: unknown) => unknown) => selector(mocks.sessionState),
}));
vi.mock('./SatellitePanelSlot', () => ({
  SatellitePanelSlot: ({
    slot,
    snapshot,
    active,
    children,
  }: {
    slot: string;
    snapshot: unknown;
    active?: boolean;
    children: (actions: unknown) => React.ReactNode;
  }) => (
    <div data-testid="slot" data-slot={slot} data-active={String(active)}>
      <span data-testid="snapshot">{JSON.stringify(snapshot)}</span>
      {children('ACTIONS')}
    </div>
  ),
}));

import RrcPanelSatellite from './RrcPanelSatellite';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.sessionState.hubDestHash = 'hub';
  mocks.sessionState.activeRoom = 'room';
  mocks.sessionState.rooms = new Map([
    ['room', { name: 'room', topic: 'topic', member_count: 2, members: [] }],
  ]);
  mocks.sessionState.sessionsByHub = new Map([
    ['hub', { status: 'active', hubName: 'Hub', activeRoom: 'room' }],
  ]);
});

describe('RrcPanelSatellite', () => {
  it('publishes a filtered RRC snapshot and renders the panel with pop-out actions', () => {
    render(<RrcPanelSatellite isActive />);
    expect(screen.getByTestId('slot').getAttribute('data-slot')).toBe('rrc');
    expect(screen.getByTestId('slot').getAttribute('data-active')).toBe('true');
    expect(screen.getByText('RRC panel')).toBeTruthy();
    expect(screen.getByTestId('actions').textContent).toBe('ACTIONS');
    expect(mocks.filterBlockedRrcMessages).toHaveBeenCalledWith(
      mocks.messages,
      'local',
      mocks.blocked,
    );
    expect(mocks.isRrcRoomMuted).toHaveBeenCalled();
    expect(mocks.builtInput).toMatchObject({
      identityId: 'ret-id',
      hubDestHash: 'hub',
      hubName: 'Hub',
      room: 'room',
      muted: true,
      sidecarRunning: true,
      unreadByRoom: { room: 2 },
      unreadByHub: { hub: 3 },
      messages: mocks.messages,
      hubs: [
        {
          destination_hash: 'hub',
          display_name: 'Hub',
          favorited: true,
          source: null,
          hops: null,
          announce_stamped: null,
        },
      ],
      listedRooms: [{ name: 'listed', topic: null }],
      sessions: [{ hub: 'hub', status: 'active', hubName: 'Hub', activeRoom: 'room' }],
    });
  });

  it('marks a missing hub/room as unmuted and handles missing room members', () => {
    mocks.sessionState.hubDestHash = null;
    mocks.sessionState.activeRoom = null;
    mocks.sessionState.rooms = new Map([
      ['room', { name: 'room', members: [{ identity_hash: 'i', nickname: 'n' }] }],
    ]);
    render(<RrcPanelSatellite isActive={false} />);
    expect(mocks.isRrcRoomMuted).not.toHaveBeenCalled();
    expect(mocks.builtInput).toMatchObject({
      hubDestHash: null,
      room: null,
      muted: false,
      rooms: [
        {
          name: 'room',
          topic: null,
          member_count: 1,
          members: [{ identity_hash: 'i', nickname: 'n' }],
        },
      ],
    });
    expect(screen.getByTestId('slot').getAttribute('data-active')).toBe('false');
    fireEvent.click(screen.getByText('RRC panel'));
  });
});
