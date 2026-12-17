/**
 * @vitest-environment jsdom
 */
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

const translate = (key: string) => key;
const translation = { t: translate };
vi.mock('react-i18next', () => ({
  useTranslation: () => translation,
}));

import { hydrateAxeThemeColors } from '@/renderer/lib/a11yTestHelpers';
import { useRrcHubHostStore } from '@/renderer/stores/rrcHubHostStore';
import type { RrcHubConfig, RrcHubRoomRow, RrcHubStatus } from '@/shared/rrcHub-types';

import RrcHubPanel from './RrcHubPanel';

const config: RrcHubConfig = {
  enabled: true,
  hub_name: 'Test Hub',
  greeting: 'Welcome',
  announce_on_start: true,
  announce_period_s: 0,
  trusted_identities: [],
  banned_identities: [],
  room_registry_prune_after_s: 2592000,
  room_registry_prune_interval_s: 3600,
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
};

const status: RrcHubStatus = {
  enabled: true,
  running: true,
  destination_hash: 'aabbccddeeff00112233445566778899',
  identity_hash: '11223344556677889900aabbccddeeff',
  hub_name: 'Test Hub',
  started_at_ms: Date.now() - 5000,
  last_error: null,
  config,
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
  clients: { total: 1, identified: 1, welcomed: 1 },
  rooms: { total: 1, memberships: 1, active: [] },
};

const room: RrcHubRoomRow = {
  name: 'lobby',
  founder: null,
  topic: 'General chat',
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
};

const rrcHubMock = {
  getStatus: vi.fn(),
  updateConfig: vi.fn(),
  setEnabled: vi.fn(),
  announceNow: vi.fn(),
  regenerateIdentity: vi.fn(),
  listRooms: vi.fn(),
  upsertRoom: vi.fn(),
  deleteRoom: vi.fn(),
  listPeople: vi.fn(),
  listBans: vi.fn(),
  listAudit: vi.fn(),
  clearAudit: vi.fn(),
  moderate: vi.fn(),
};

describe('RrcHubPanel', () => {
  beforeEach(() => {
    useRrcHubHostStore.setState({ status: null, rooms: [], loading: false, error: null });
    for (const mock of Object.values(rrcHubMock)) mock.mockReset();
    rrcHubMock.getStatus.mockResolvedValue({ ok: true, hub: status });
    rrcHubMock.listRooms.mockResolvedValue({ ok: true, rooms: [room] });
    rrcHubMock.updateConfig.mockImplementation((next: RrcHubConfig) =>
      Promise.resolve({ ok: true, hub: { ...status, config: next } }),
    );
    rrcHubMock.setEnabled.mockImplementation((enabled: boolean) =>
      Promise.resolve({ ok: true, hub: { ...status, enabled, running: enabled } }),
    );
    rrcHubMock.announceNow.mockResolvedValue({ ok: true, hub: status });
    rrcHubMock.regenerateIdentity.mockResolvedValue({ ok: true, hub: status });
    rrcHubMock.upsertRoom.mockResolvedValue({ ok: true, rooms: [room] });
    rrcHubMock.deleteRoom.mockResolvedValue({ ok: true, rooms: [] });
    rrcHubMock.listPeople.mockResolvedValue({ ok: true, people: [] });
    rrcHubMock.listBans.mockResolvedValue({ ok: true, bans: [] });
    rrcHubMock.listAudit.mockResolvedValue({ ok: true, entries: [] });
    rrcHubMock.clearAudit.mockResolvedValue({ ok: true, entries: [] });
    rrcHubMock.moderate.mockResolvedValue({ ok: true, bans: [] });
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: {
        reticulum: { rrcHub: rrcHubMock },
      },
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('loads hub status, identity hashes, and registered rooms', async () => {
    render(<RrcHubPanel isActive />);
    await waitFor(() => {
      expect(screen.getByDisplayValue('Test Hub')).toBeInTheDocument();
    });
    expect(screen.getAllByText('aabbccddeeff00112233445566778899').length).toBeGreaterThan(0);
    expect(screen.getByText('lobby')).toBeInTheDocument();
    expect(screen.getByText('rrcHub.status.running')).toBeInTheDocument();
  });

  it('shows hosting enabled in the switch even when the sidecar is stopped', async () => {
    rrcHubMock.getStatus.mockResolvedValue({
      ok: true,
      hub: { ...status, running: false, enabled: true },
    });
    render(<RrcHubPanel isActive />);
    await waitFor(() => {
      expect(screen.getByDisplayValue('Test Hub')).toBeInTheDocument();
    });
    expect(screen.getByRole('switch', { name: 'rrcHub.hosting.enable' })).toBeChecked();
  });

  it('preserves newer room moderation state when saving an edited field', async () => {
    const user = userEvent.setup();
    const latestRoom: RrcHubRoomRow = {
      ...room,
      bans: ['abababababababababababababababab'],
      moderated: true,
    };
    rrcHubMock.listRooms
      .mockResolvedValueOnce({ ok: true, rooms: [room] })
      .mockResolvedValue({ ok: true, rooms: [latestRoom] });
    render(<RrcHubPanel isActive />);
    await waitFor(() => {
      expect(screen.getByText('lobby')).toBeInTheDocument();
    });
    await user.click(screen.getByRole('button', { name: 'rrcHub.rooms.editAria' }));
    const topicInput = screen.getByLabelText('rrcHub.roomDialog.topic');
    await user.clear(topicInput);
    await user.type(topicInput, 'Updated topic');
    await user.click(screen.getByRole('button', { name: 'rrcHub.roomDialog.save' }));
    await waitFor(() => {
      expect(rrcHubMock.upsertRoom).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'lobby',
          topic: 'Updated topic',
          moderated: true,
          bans: ['abababababababababababababababab'],
        }),
      );
    });
  });

  it('toggles hosting, saves config, announces, and resets identity', async () => {
    const user = userEvent.setup();
    render(<RrcHubPanel isActive />);
    await waitFor(() => {
      expect(screen.getByDisplayValue('Test Hub')).toBeInTheDocument();
    });

    const hostSwitch = screen.getByRole('switch', { name: 'rrcHub.hosting.enable' });
    await user.click(hostSwitch);
    await waitFor(() => {
      expect(rrcHubMock.setEnabled).toHaveBeenCalledWith(false);
    });

    const nameInput = screen.getByDisplayValue('Test Hub');
    await user.clear(nameInput);
    await user.type(nameInput, 'Renamed Hub');
    await user.click(screen.getByRole('button', { name: 'rrcHub.saveConfig' }));
    await waitFor(() => {
      expect(rrcHubMock.updateConfig).toHaveBeenCalledWith(
        expect.objectContaining({ hub_name: 'Renamed Hub' }),
      );
    });

    await user.click(screen.getByRole('button', { name: 'rrcHub.hosting.announceNow' }));
    await waitFor(() => {
      expect(rrcHubMock.announceNow).toHaveBeenCalled();
    });

    await user.click(screen.getByRole('button', { name: 'rrcHub.identity.regenerate' }));
    await user.click(screen.getByRole('button', { name: 'rrcHub.identity.regenerateAction' }));
    await waitFor(() => {
      expect(rrcHubMock.regenerateIdentity).toHaveBeenCalled();
    });
  });

  it('edits and deletes registered rooms', async () => {
    const user = userEvent.setup();
    render(<RrcHubPanel isActive />);
    await waitFor(() => {
      expect(screen.getByText('lobby')).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: 'rrcHub.rooms.add' }));
    const nameInput = screen.getByLabelText('rrcHub.roomDialog.name');
    await user.type(nameInput, 'ops');
    await user.click(screen.getByRole('button', { name: 'rrcHub.roomDialog.save' }));
    await waitFor(() => {
      expect(rrcHubMock.upsertRoom).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'ops', create_only: true }),
      );
    });

    await user.click(screen.getByRole('button', { name: 'rrcHub.rooms.deleteAria' }));
    await user.click(screen.getByRole('button', { name: 'rrcHub.rooms.deleteAction' }));
    await waitFor(() => {
      expect(rrcHubMock.deleteRoom).toHaveBeenCalledWith('lobby');
    });
  });

  it('has no axe violations', async () => {
    const { container } = render(<RrcHubPanel isActive />);
    await waitFor(() => {
      expect(screen.getByDisplayValue('Test Hub')).toBeInTheDocument();
    });
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
  });
});
