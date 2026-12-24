import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import i18n from '@/renderer/lib/i18n';
import type { RrcHubRoomRow } from '@/shared/rrcHub-types';

import { RrcHubModerationSection } from './RrcHubModerationSection';

const room: RrcHubRoomRow = {
  name: 'lobby',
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
};

const rrcHubMock = {
  listPeople: vi.fn(),
  listBans: vi.fn(),
  listAudit: vi.fn(),
  clearAudit: vi.fn(),
  moderate: vi.fn(),
};

describe('RrcHubModerationSection', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('en');
    for (const mock of Object.values(rrcHubMock)) mock.mockReset();
    rrcHubMock.listPeople.mockResolvedValue({
      ok: true,
      people: [
        {
          identity_hash: 'aa'.repeat(16),
          nickname: 'Alice',
          nicknames: ['Alice'],
          rooms: ['lobby'],
          server_operator: false,
          session_count: 1,
          roles: [],
        },
      ],
    });
    rrcHubMock.listBans.mockResolvedValue({ ok: true, bans: [] });
    rrcHubMock.listAudit.mockResolvedValue({
      ok: true,
      entries: [
        {
          id: 1,
          timestamp_ms: 1_700_000_000_000,
          actor: 'local-admin',
          action: 'hub_ban_add',
          target_hash: 'bb'.repeat(16),
          room: null,
          reason: 'spam',
          expires_at_ms: null,
        },
      ],
    });
    rrcHubMock.clearAudit.mockResolvedValue({ ok: true, entries: [] });
    rrcHubMock.moderate.mockResolvedValue({ ok: true, bans: [] });
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: { reticulum: { rrcHub: rrcHubMock } },
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('orders its moderation cards alphabetically', async () => {
    const { container } = render(<RrcHubModerationSection running rooms={[room]} />);
    const titles = Array.from(container.querySelectorAll('section h3')).map((h) => h.textContent);
    expect(titles).toEqual(['Active bans', 'Connected people', 'Moderation log']);
    await waitFor(() => {
      expect(rrcHubMock.listAudit).toHaveBeenCalledTimes(1);
    });
  });

  it('finds a person and applies a moderation action', async () => {
    render(<RrcHubModerationSection running rooms={[room]} />);
    expect(await screen.findByText('Alice')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Manage Alice' }));
    fireEvent.click(screen.getByRole('button', { name: 'Make server operator' }));
    await waitFor(() => {
      expect(rrcHubMock.moderate).toHaveBeenCalledWith({
        action: 'hub_op_add',
        identity_hash: 'aa'.repeat(16),
        room: null,
        duration_seconds: null,
        reason: null,
      });
    });
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search connected people' }), {
      target: { value: 'aa' },
    });
    await waitFor(() => {
      expect(rrcHubMock.listPeople).toHaveBeenCalledWith('aa');
    });
  });

  it('deletes the audit log after confirmation', async () => {
    render(<RrcHubModerationSection running rooms={[room]} />);
    expect(await screen.findByText('hub_ban_add')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Delete audit log' }));
    expect(screen.getByText('Delete the moderation audit log?')).toBeVisible();
    const buttons = screen.getAllByRole('button', { name: 'Delete audit log' });
    fireEvent.click(buttons[buttons.length - 1]);
    await waitFor(() => {
      expect(rrcHubMock.clearAudit).toHaveBeenCalledTimes(1);
    });
    expect(await screen.findByText('No moderation actions recorded.')).toBeVisible();
  });

  it('does not let a slower ban refresh overwrite a newer ban list', async () => {
    let resolveStale: ((value: { ok: boolean; bans: unknown[] }) => void) | undefined;
    rrcHubMock.listBans
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveStale = resolve;
          }),
      )
      .mockResolvedValue({
        ok: true,
        bans: [
          {
            identity_hash: 'cc'.repeat(16),
            room: null,
            reason: 'fresh',
            created_at_ms: 1,
            expires_at_ms: null,
            created_by: 'local-admin',
          },
        ],
      });
    render(<RrcHubModerationSection running rooms={[room]} />);
    await waitFor(() => {
      expect(rrcHubMock.listBans).toHaveBeenCalledTimes(1);
    });
    fireEvent.click(screen.getByRole('button', { name: 'Refresh RRC hub status' }));
    expect(await screen.findByText('fresh')).toBeVisible();
    await act(async () => {
      resolveStale?.({
        ok: true,
        bans: [
          {
            identity_hash: 'dd'.repeat(16),
            room: null,
            reason: 'stale',
            created_at_ms: 1,
            expires_at_ms: null,
            created_by: 'local-admin',
          },
        ],
      });
      await Promise.resolve();
    });
    expect(screen.getByText('fresh')).toBeVisible();
    expect(screen.queryByText('stale')).toBeNull();
  });
});
