import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { RrcHubRoomRow, RrcHubStatus } from '@/shared/rrcHub-types';

import { useRrcHubHostStore } from './rrcHubHostStore';

const status: RrcHubStatus = {
  enabled: true,
  running: true,
  destination_hash: 'aabbccddeeff00112233445566778899',
  identity_hash: '11223344556677889900aabbccddeeff',
  hub_name: 'Test Hub',
  started_at_ms: null,
  last_error: null,
  config: {
    enabled: true,
    hub_name: 'Test Hub',
    greeting: null,
    announce_on_start: true,
    announce_period_s: 0,
    trusted_identities: [],
    banned_identities: [],
    room_registry_prune_after_s: 0,
    room_registry_prune_interval_s: 0,
    room_invite_timeout_s: 900,
    include_joined_member_list: false,
    max_nick_bytes: 32,
    max_rooms_per_session: 32,
    max_room_name_bytes: 64,
    max_msg_body_bytes: 350,
    rate_limit_msgs_per_minute: 240,
    ping_interval_s: 0,
    ping_timeout_s: 0,
    enable_resource_transfer: true,
    max_resource_bytes: 262144,
    max_pending_resource_expectations: 8,
    resource_expectation_ttl_s: 30,
  },
  stats: {
    bytes_in: 0,
    bytes_out: 0,
    pkts_in: 0,
    pkts_bad: 0,
    rate_limited: 0,
    errors_sent: 0,
    joins: 0,
    parts: 0,
    msgs_forwarded: 0,
    notices_forwarded: 0,
    actions_forwarded: 0,
    pings_in: 0,
    pongs_in: 0,
    pings_out: 0,
    pongs_out: 0,
    announces: 0,
    resources_sent: 0,
    resources_received: 0,
    resources_rejected: 0,
    resource_bytes_sent: 0,
    resource_bytes_received: 0,
  },
  clients: { total: 0, identified: 0, welcomed: 0 },
  rooms: { total: 0, memberships: 0, active: [] },
};

const roomRow = (name: string): RrcHubRoomRow => ({
  name,
  founder: null,
  topic: null,
  moderated: false,
  invite_only: false,
  topic_ops_only: false,
  no_outside_msgs: false,
  private: false,
  key: null,
  operators: [],
  voiced: [],
  bans: [],
  invited: {},
  last_used_ts: null,
});

describe('rrcHubHostStore', () => {
  beforeEach(() => {
    useRrcHubHostStore.setState({ status: null, rooms: [], loading: false, error: null });
    vi.mocked(window.electronAPI.reticulum.rrcHub.getStatus).mockReset();
    vi.mocked(window.electronAPI.reticulum.rrcHub.listRooms).mockReset();
  });

  it('surfaces room-load errors while preserving existing rooms, then clears on success', async () => {
    const store = useRrcHubHostStore.getState();
    useRrcHubHostStore.setState({ rooms: [roomRow('kept')] });
    vi.mocked(window.electronAPI.reticulum.rrcHub.getStatus).mockResolvedValue({
      ok: true,
      hub: status,
    });
    vi.mocked(window.electronAPI.reticulum.rrcHub.listRooms).mockResolvedValue({
      ok: false,
      error: 'sidecar failed',
    });
    await store.refresh();
    expect(useRrcHubHostStore.getState().error).toBe('rrcHub.errors.roomsFailed');
    expect(useRrcHubHostStore.getState().rooms.map((room) => room.name)).toEqual(['kept']);

    vi.mocked(window.electronAPI.reticulum.rrcHub.listRooms).mockResolvedValue({
      ok: true,
      rooms: [roomRow('fresh')],
    });
    await store.refresh();
    expect(useRrcHubHostStore.getState().error).toBeNull();
    expect(useRrcHubHostStore.getState().rooms.map((room) => room.name)).toEqual(['fresh']);
  });

  it('does not commit a stale refresh overwritten by applyRooms', async () => {
    const store = useRrcHubHostStore.getState();
    vi.mocked(window.electronAPI.reticulum.rrcHub.getStatus).mockResolvedValue({
      ok: true,
      hub: status,
    });
    let resolveOldRooms!: (value: { ok: true; rooms: RrcHubRoomRow[] }) => void;
    const oldRooms = new Promise<{ ok: true; rooms: RrcHubRoomRow[] }>((resolve) => {
      resolveOldRooms = resolve;
    });
    vi.mocked(window.electronAPI.reticulum.rrcHub.listRooms)
      .mockReturnValueOnce(oldRooms)
      .mockResolvedValue({ ok: true, rooms: [roomRow('newer')] });

    const refreshPromise = store.refresh();
    await vi.waitFor(() => {
      expect(window.electronAPI.reticulum.rrcHub.listRooms).toHaveBeenCalledTimes(1);
    });
    store.applyRooms([roomRow('newest')]);
    resolveOldRooms({ ok: true, rooms: [roomRow('stale')] });
    await refreshPromise;

    expect(useRrcHubHostStore.getState().rooms.map((room) => room.name)).toEqual(['newer']);
  });
});
