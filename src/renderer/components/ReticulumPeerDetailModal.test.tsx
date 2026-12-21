import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const addToast = vi.fn();
const refreshReticulumPeersFromSidecarMock = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
const refreshReticulumPeerRouteFromPathsMock = vi.hoisted(() =>
  vi.fn().mockResolvedValue({ ok: false, paths: [] }),
);
const requestReticulumPeerPathMock = vi.hoisted(() => vi.fn());
const probeReticulumPeerMock = vi.hoisted(() => vi.fn());

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, string | number>) => {
      if (opts && 'error' in opts) return `${key}:${String(opts.error)}`;
      if (opts && 'hops' in opts) return `${key}:${String(opts.hops)}`;
      if (opts && 'hash' in opts) {
        const aspect = opts.aspect != null ? String(opts.aspect) : '';
        return `${key}:${aspect}:${String(opts.hash)}`;
      }
      return key;
    },
  }),
}));

vi.mock('./Toast', () => ({
  useToast: () => ({ addToast }),
}));

vi.mock('@/renderer/lib/reticulum/reticulumSidecarReads', () => ({
  requestReticulumPeerPath: (...args: unknown[]) => requestReticulumPeerPathMock(...args),
  probeReticulumPeer: (...args: unknown[]) => probeReticulumPeerMock(...args),
  formatReticulumPeerPathToast: () => ({ message: 'peerDetailModal.pathOk', variant: 'success' }),
  formatReticulumPeerProbeToast: (_t: unknown, result: { hops?: number }) =>
    result.hops != null
      ? { message: `peerDetailModal.probeHops:${result.hops}`, variant: 'success' }
      : { message: 'peerDetailModal.probeOk', variant: 'success' },
}));

vi.mock('@/renderer/lib/reticulum/reticulumPathMedium', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    refreshReticulumPeerRouteFromPaths: (...args: unknown[]) =>
      refreshReticulumPeerRouteFromPathsMock(...args),
  };
});

vi.mock('../stores/reticulumPeerStore', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    refreshReticulumPeersFromSidecar: (...args: unknown[]) =>
      refreshReticulumPeersFromSidecarMock(...args),
  };
});

vi.mock('./QrCodeImage', () => ({
  default: ({ value, ariaLabel }: { value: string; ariaLabel?: string }) => (
    <img alt={ariaLabel} data-testid="peer-qr" data-value={value} />
  ),
}));

import { mockConsoleWarn } from '@/renderer/lib/vitestConsoleMock';
import { formatReticulumIdentityFingerprint } from '@/shared/reticulumIdentityFingerprint';

import { ensureOfflineProtocolIdentities } from '../lib/offlineProtocolIdentities';
import { resolveReticulumChatLxmfDestination } from '../lib/reticulum/resolveReticulumChatLxmfDest';
import { subscribeReticulumDestinationVerificationChanged } from '../lib/reticulum/reticulumDestinationVerificationEvents';
import { resetFriendsStoreForTests, useFriendsStore } from '../stores/friendsStore';
import { useReticulumIdentityActivityStore } from '../stores/reticulumIdentityActivityStore';
import { useReticulumPeerStore } from '../stores/reticulumPeerStore';
import ReticulumPeerDetailModal from './ReticulumPeerDetailModal';

const PEER_HASH = 'abcdef1234567890abcdef1234567890';
const IDENTITY_HASH = '11111111111111111111111111111111';
const VOICE_HASH = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

describe('ReticulumPeerDetailModal — copy hash', () => {
  beforeEach(() => {
    addToast.mockClear();
    refreshReticulumPeerRouteFromPathsMock.mockClear();
    refreshReticulumPeerRouteFromPathsMock.mockResolvedValue({ ok: false, paths: [] });
    requestReticulumPeerPathMock.mockReset();
    probeReticulumPeerMock.mockReset();
    vi.mocked(window.electronAPI.db.getReticulumIdentityActivity).mockResolvedValue([]);
    vi.mocked(window.electronAPI.db.getReticulumIdentityActivityByIdentity).mockResolvedValue([]);
    vi.mocked(window.electronAPI.db.getReticulumDestinations).mockResolvedValue([]);
    vi.mocked(window.electronAPI.db.upsertReticulumDestination).mockResolvedValue(undefined);
    useReticulumIdentityActivityStore.setState({ byDestination: new Map() });
    useReticulumPeerStore.setState({
      peers: new Map([
        [
          PEER_HASH,
          {
            destination_hash: PEER_HASH,
            display_name: 'Test Peer',
            hops: 2,
            last_seen: Date.now() / 1000,
          },
        ],
      ]),
      contacts: new Map(),
      history: new Map(),
      peerAppearanceByHash: new Map(),
      lastRefreshAt: null,
    });
  });

  it('renders as an inline pane without dialog semantics or Escape handling', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(
      <ReticulumPeerDetailModal
        variant="pane"
        peerHash={PEER_HASH}
        onClose={onClose}
        onSendMessage={vi.fn()}
      />,
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(await screen.findByRole('complementary', { name: /Test Peer/ })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(onClose).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'nodeDetailModal.closePane' }));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('offers Add to Friends without a resolved lxmf.delivery aspect', async () => {
    ensureOfflineProtocolIdentities();
    resetFriendsStoreForTests();
    const telephonyRows = [
      {
        destination_hash: PEER_HASH,
        aspect: 'lxst.telephony',
        identity_hash: IDENTITY_HASH,
        last_seen: 100,
      },
    ];
    vi.mocked(window.electronAPI.db.getReticulumIdentityActivity).mockResolvedValue(telephonyRows);
    vi.mocked(window.electronAPI.db.getReticulumIdentityActivityByIdentity).mockResolvedValue(
      telephonyRows,
    );
    useReticulumIdentityActivityStore.setState({ byDestination: new Map() });
    const user = userEvent.setup();
    render(
      <ReticulumPeerDetailModal peerHash={PEER_HASH} onClose={vi.fn()} onSendMessage={vi.fn()} />,
    );

    const add = await screen.findByRole('button', { name: 'friends.addAria' });
    expect(resolveReticulumChatLxmfDestination(PEER_HASH).status).toBe('missing_lxmf');
    await user.click(add);
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'friends.removeAria' })).toBeInTheDocument();
    });
    const [identityId] = Object.keys(useFriendsStore.getState().byIdentity);
    expect(identityId).toBeTruthy();
    expect(useFriendsStore.getState().listFriends(identityId)).toHaveLength(1);
  });

  it('writes destination hash to clipboard via electronAPI', async () => {
    const user = userEvent.setup();
    const writeText = vi.mocked(window.electronAPI.clipboard.writeText);

    render(
      <ReticulumPeerDetailModal peerHash={PEER_HASH} onClose={vi.fn()} onSendMessage={vi.fn()} />,
    );

    await user.click(
      screen.getByRole('button', {
        name: `peerDetailModal.copyAnnouncedHashAria:peerDetailModal.aspect.unknown:${PEER_HASH}`,
      }),
    );
    expect(writeText).toHaveBeenCalledWith(PEER_HASH);
    expect(addToast).toHaveBeenCalledWith('peerDetailModal.hashCopied', 'success');
  });

  it('lists announced destinations with aspect qualifiers for one identity', async () => {
    vi.mocked(window.electronAPI.db.getReticulumIdentityActivity).mockResolvedValue([
      {
        destination_hash: PEER_HASH,
        aspect: 'lxmf.delivery',
        identity_hash: IDENTITY_HASH,
        last_seen: 100,
      },
    ]);
    vi.mocked(window.electronAPI.db.getReticulumIdentityActivityByIdentity).mockResolvedValue([
      {
        destination_hash: PEER_HASH,
        aspect: 'lxmf.delivery',
        identity_hash: IDENTITY_HASH,
        last_seen: 100,
      },
      {
        destination_hash: VOICE_HASH,
        aspect: 'lxst.telephony',
        identity_hash: IDENTITY_HASH,
        last_seen: 200,
      },
    ]);

    render(
      <ReticulumPeerDetailModal peerHash={PEER_HASH} onClose={vi.fn()} onSendMessage={vi.fn()} />,
    );

    expect(await screen.findByText('peerDetailModal.aspect.chat')).toBeInTheDocument();
    expect(await screen.findByText('peerDetailModal.aspect.voice')).toBeInTheDocument();
    expect(screen.getByText('peerDetailModal.openedDestinationBadge')).toBeInTheDocument();
    expect(
      screen.getByRole('button', {
        name: `peerDetailModal.copyAnnouncedHashAria:peerDetailModal.aspect.chat:${PEER_HASH}`,
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', {
        name: `peerDetailModal.copyAnnouncedHashAria:peerDetailModal.aspect.voice:${VOICE_HASH}`,
      }),
    ).toBeInTheDocument();
  });

  it('shows lxma contact QR when peer public_key is known', async () => {
    const user = userEvent.setup();
    const pub = 'ab'.repeat(64);
    useReticulumPeerStore.setState({
      peers: new Map([
        [
          PEER_HASH,
          {
            destination_hash: PEER_HASH,
            display_name: 'Test Peer',
            hops: 2,
            last_seen: Date.now() / 1000,
            public_key: pub,
          },
        ],
      ]),
      contacts: new Map(),
      history: new Map(),
      peerAppearanceByHash: new Map(),
      lastRefreshAt: null,
    });
    render(
      <ReticulumPeerDetailModal peerHash={PEER_HASH} onClose={vi.fn()} onSendMessage={vi.fn()} />,
    );
    await user.click(screen.getByRole('button', { name: 'peerDetailModal.shareContactQrAria' }));
    const img = await screen.findByTestId('peer-qr');
    expect(img.getAttribute('data-value') ?? '').toMatch(/^lxma:\/\//);
  });

  it('falls back to lxm://contact QR when public_key is absent', async () => {
    const user = userEvent.setup();
    render(
      <ReticulumPeerDetailModal peerHash={PEER_HASH} onClose={vi.fn()} onSendMessage={vi.fn()} />,
    );
    await user.click(screen.getByRole('button', { name: 'peerDetailModal.shareContactQrAria' }));
    const img = await screen.findByTestId('peer-qr');
    expect(img.getAttribute('data-value') ?? '').toMatch(/^lxm:\/\/contact\//);
  });

  it('Save as contact upserts last_heard and refreshes peers', async () => {
    const user = userEvent.setup();
    const upsert = vi.mocked(window.electronAPI.db.upsertReticulumDestination);
    const refreshSpy = refreshReticulumPeersFromSidecarMock;

    render(
      <ReticulumPeerDetailModal peerHash={PEER_HASH} onClose={vi.fn()} onSendMessage={vi.fn()} />,
    );

    await user.click(screen.getByRole('button', { name: 'peerDetailModal.saveContact' }));
    await waitFor(() => {
      expect(upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          destination_hash: PEER_HASH,
          display_name: 'Test Peer',
          last_heard: expect.any(Number),
          is_contact: true,
        }),
      );
    });
    expect(refreshSpy).toHaveBeenCalled();
  });

  it('formats the identity hash as the fingerprint when it is known', async () => {
    vi.mocked(window.electronAPI.db.getReticulumIdentityActivity).mockResolvedValue([
      {
        destination_hash: PEER_HASH,
        aspect: 'lxmf.delivery',
        identity_hash: IDENTITY_HASH,
        last_seen: 100,
      },
    ]);
    render(
      <ReticulumPeerDetailModal peerHash={PEER_HASH} onClose={vi.fn()} onSendMessage={vi.fn()} />,
    );

    expect(await screen.findByText('peerDetailModal.verifyFingerprint')).toBeInTheDocument();
    expect(screen.getByText(formatReticulumIdentityFingerprint(IDENTITY_HASH))).toBeInTheDocument();
    expect(
      screen.queryByText(formatReticulumIdentityFingerprint(PEER_HASH)),
    ).not.toBeInTheDocument();
    expect(screen.queryByText('peerDetailModal.identityUnknown')).not.toBeInTheDocument();
  });

  it('notifies open destination lists after verification is saved', async () => {
    const user = userEvent.setup();
    vi.mocked(window.electronAPI.db.getReticulumIdentityActivity).mockResolvedValue([
      {
        destination_hash: PEER_HASH,
        aspect: 'lxmf.delivery',
        identity_hash: IDENTITY_HASH,
        last_seen: 100,
      },
    ]);
    const changed = vi.fn();
    const unsubscribe = subscribeReticulumDestinationVerificationChanged(changed);
    try {
      render(
        <ReticulumPeerDetailModal peerHash={PEER_HASH} onClose={vi.fn()} onSendMessage={vi.fn()} />,
      );
      const verifyButton = await screen.findByRole('button', {
        name: 'peerDetailModal.verifyMark',
      });
      await waitFor(() => {
        expect(verifyButton).toBeEnabled();
      });
      await user.click(verifyButton);
      await waitFor(() => {
        expect(window.electronAPI.db.setReticulumDestinationVerified).toHaveBeenCalledWith({
          destination_hash: PEER_HASH,
          verified: true,
          identity_hash: IDENTITY_HASH,
        });
      });
      expect(changed).toHaveBeenCalledTimes(1);
    } finally {
      unsubscribe();
    }
  });

  it('does not mark verified when persistence reports no changes', async () => {
    const user = userEvent.setup();
    vi.mocked(window.electronAPI.db.getReticulumIdentityActivity).mockResolvedValue([
      {
        destination_hash: PEER_HASH,
        aspect: 'lxmf.delivery',
        identity_hash: IDENTITY_HASH,
        last_seen: 100,
      },
    ]);
    vi.mocked(window.electronAPI.db.setReticulumDestinationVerified).mockResolvedValueOnce({
      changes: 0,
    });
    const changed = vi.fn();
    const unsubscribe = subscribeReticulumDestinationVerificationChanged(changed);
    try {
      render(
        <ReticulumPeerDetailModal peerHash={PEER_HASH} onClose={vi.fn()} onSendMessage={vi.fn()} />,
      );
      const verifyButton = await screen.findByRole('button', {
        name: 'peerDetailModal.verifyMark',
      });
      await waitFor(() => {
        expect(verifyButton).toBeEnabled();
      });
      await user.click(verifyButton);
      await waitFor(() => {
        expect(window.electronAPI.db.setReticulumDestinationVerified).toHaveBeenCalled();
      });
      expect(changed).not.toHaveBeenCalled();
      expect(screen.queryByText('peerDetailModal.verifiedBadge')).not.toBeInTheDocument();
    } finally {
      unsubscribe();
    }
  });

  it('logs favorite toggle failure without an unhandled rejection', async () => {
    const user = userEvent.setup();
    vi.mocked(window.electronAPI.db.upsertReticulumDestination).mockRejectedValueOnce(
      new Error('db down'),
    );
    const warn = mockConsoleWarn();
    try {
      render(
        <ReticulumPeerDetailModal peerHash={PEER_HASH} onClose={vi.fn()} onSendMessage={vi.fn()} />,
      );
      await user.click(screen.getByRole('button', { name: 'peerListPanel.toggleFavorite' }));
      await waitFor(() => {
        expect(warn.spy).toHaveBeenCalledWith(
          expect.stringContaining('mcL1659 [ReticulumPeerDetailModal] toggle favorite'),
        );
      });
      expect(useReticulumPeerStore.getState().peers.get(PEER_HASH)?.favorited).not.toBe(true);
    } finally {
      warn.restore();
    }
  });

  it('labels the destination hash as identity unknown instead of a fingerprint', async () => {
    render(
      <ReticulumPeerDetailModal peerHash={PEER_HASH} onClose={vi.fn()} onSendMessage={vi.fn()} />,
    );

    expect(await screen.findByText('peerDetailModal.identityUnknown')).toBeInTheDocument();
    expect(screen.getByText('peerDetailModal.identityUnknownDestination')).toBeInTheDocument();
    expect(screen.queryByText('peerDetailModal.verifyFingerprint')).not.toBeInTheDocument();
    expect(
      screen.queryByText(formatReticulumIdentityFingerprint(PEER_HASH)),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'peerDetailModal.verifyMark' })).toBeDisabled();
  });
});

describe('ReticulumPeerDetailModal — avatar icon', () => {
  beforeEach(() => {
    addToast.mockClear();
    refreshReticulumPeerRouteFromPathsMock.mockClear();
    refreshReticulumPeerRouteFromPathsMock.mockResolvedValue({ ok: false, paths: [] });
    vi.mocked(window.electronAPI.db.getReticulumIdentityActivity).mockResolvedValue([]);
    vi.mocked(window.electronAPI.db.getReticulumIdentityActivityByIdentity).mockResolvedValue([]);
    vi.mocked(window.electronAPI.db.getReticulumDestinations).mockResolvedValue([]);
    vi.mocked(window.electronAPI.db.upsertReticulumDestination).mockResolvedValue(undefined);
    useReticulumIdentityActivityStore.setState({ byDestination: new Map() });
    useReticulumPeerStore.setState({
      peers: new Map([
        [
          PEER_HASH,
          {
            destination_hash: PEER_HASH,
            display_name: 'Test Peer',
            hops: 2,
            last_seen: Date.now() / 1000,
          },
        ],
      ]),
      contacts: new Map(),
      history: new Map(),
      peerAppearanceByHash: new Map(),
      lastRefreshAt: null,
    });
  });

  it('selects People and persists icon_name user', async () => {
    const user = userEvent.setup();
    const upsert = vi.mocked(window.electronAPI.db.upsertReticulumDestination);

    render(
      <ReticulumPeerDetailModal peerHash={PEER_HASH} onClose={vi.fn()} onSendMessage={vi.fn()} />,
    );

    const select = screen.getByLabelText('reticulumProfileIcon.iconNameAria');
    await user.selectOptions(select, 'user');

    await waitFor(() => {
      expect(upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          destination_hash: PEER_HASH,
          icon_name: 'user',
          icon_color: 'green',
        }),
      );
    });
    expect(useReticulumPeerStore.getState().peerAppearanceByHash.get(PEER_HASH)).toEqual({
      icon_name: 'user',
      icon_color: 'green',
    });
    expect(select).toHaveValue('user');
  });

  it('treats wire people icon as unset so LXMFace shows (not People picker)', async () => {
    vi.mocked(window.electronAPI.db.getReticulumDestinations).mockResolvedValue([
      {
        destination_hash: PEER_HASH,
        icon_name: 'people',
        icon_color: 'cyan',
      },
    ]);

    render(
      <ReticulumPeerDetailModal peerHash={PEER_HASH} onClose={vi.fn()} onSendMessage={vi.fn()} />,
    );

    await waitFor(() => {
      expect(screen.getByLabelText('reticulumProfileIcon.iconNameAria')).toHaveValue('circle');
    });
  });

  it('toasts and reverts when upsert fails', async () => {
    const user = userEvent.setup();
    vi.mocked(window.electronAPI.db.upsertReticulumDestination).mockRejectedValue(
      new Error('db down'),
    );

    render(
      <ReticulumPeerDetailModal peerHash={PEER_HASH} onClose={vi.fn()} onSendMessage={vi.fn()} />,
    );

    const select = screen.getByLabelText('reticulumProfileIcon.iconNameAria');
    await user.selectOptions(select, 'user');

    await waitFor(() => {
      expect(addToast).toHaveBeenCalledWith('reticulumProfileIcon.iconSaveFailed', 'error');
    });
    expect(select).toHaveValue('circle');
    expect(useReticulumPeerStore.getState().peerAppearanceByHash.get(PEER_HASH)).toEqual({
      icon_name: 'circle',
      icon_color: 'green',
    });
  });
});

describe('ReticulumPeerDetailModal — Network route hydrate', () => {
  beforeEach(() => {
    addToast.mockClear();
    refreshReticulumPeerRouteFromPathsMock.mockClear();
    refreshReticulumPeerRouteFromPathsMock.mockResolvedValue({ ok: false, paths: [] });
    requestReticulumPeerPathMock.mockReset();
    probeReticulumPeerMock.mockReset();
    vi.mocked(window.electronAPI.db.getReticulumIdentityActivity).mockResolvedValue([]);
    vi.mocked(window.electronAPI.db.getReticulumIdentityActivityByIdentity).mockResolvedValue([]);
    vi.mocked(window.electronAPI.db.getReticulumDestinations).mockResolvedValue([]);
    useReticulumIdentityActivityStore.setState({ byDestination: new Map() });
    useReticulumPeerStore.setState({
      peers: new Map(),
      contacts: new Map([
        [
          PEER_HASH,
          {
            destination_hash: PEER_HASH,
            display_name: 'Contact Peer',
            last_heard: 100,
            is_contact: true,
            hops: null,
            interface: null,
          },
        ],
      ]),
      history: new Map(),
      peerAppearanceByHash: new Map(),
      lastRefreshAt: null,
      peersRevision: 0,
    });
  });

  it('hydrates path slots on open', async () => {
    render(
      <ReticulumPeerDetailModal peerHash={PEER_HASH} onClose={vi.fn()} onSendMessage={vi.fn()} />,
    );
    await waitFor(() => {
      expect(refreshReticulumPeerRouteFromPathsMock).toHaveBeenCalledWith(PEER_HASH);
    });
  });

  it('shows medium and backup paths from hydrated slots', async () => {
    refreshReticulumPeerRouteFromPathsMock.mockImplementation((hash: string) => {
      useReticulumPeerStore.getState().updatePeer(hash, {
        hops: 1,
        interface: 'RNode',
      });
      return Promise.resolve({
        ok: true,
        paths: [
          {
            active: true,
            hops: 1,
            via_hash: null,
            interface: 'RNode',
            interface_id: 1,
            medium: 'rf' as const,
            timestamp: null,
            expires: null,
            expired: false,
          },
          {
            active: false,
            hops: 4,
            via_hash: null,
            interface: 'Ratspeak',
            interface_id: 2,
            medium: 'network' as const,
            timestamp: null,
            expires: null,
            expired: false,
          },
        ],
      });
    });

    render(
      <ReticulumPeerDetailModal peerHash={PEER_HASH} onClose={vi.fn()} onSendMessage={vi.fn()} />,
    );

    await waitFor(() => {
      expect(screen.getByText('peerListPanel.pathsPreferRf')).toBeInTheDocument();
    });
    expect(screen.getByText('peerDetailModal.backupPaths')).toBeInTheDocument();
    expect(screen.getByText(/Ratspeak/)).toBeInTheDocument();
    expect(screen.getByText(/peerListPanel.pathsPreferNetwork/)).toBeInTheDocument();
    expect(screen.queryByText('peerDetailModal.pathHash')).not.toBeInTheDocument();
    expect(screen.queryByText('peerDetailModal.serviceBadge')).not.toBeInTheDocument();
  });

  it('probe applies hops and refreshes path slots', async () => {
    const user = userEvent.setup();
    const seededLastSeen = 9_001;
    useReticulumPeerStore.setState((s) => {
      const contacts = new Map(s.contacts);
      const prev = contacts.get(PEER_HASH);
      if (prev) {
        contacts.set(PEER_HASH, { ...prev, last_seen: seededLastSeen });
      }
      return { contacts };
    });
    probeReticulumPeerMock.mockResolvedValue({ ok: true, hops: 3 });
    const { applyReticulumPeerActivePathSlot } = await import('../stores/reticulumPeerStore');
    refreshReticulumPeerRouteFromPathsMock.mockImplementation((hash: string) => {
      const result = {
        ok: true as const,
        paths: [
          {
            active: true,
            hops: 3,
            via_hash: '11'.repeat(16),
            interface: 'RMAP World',
            interface_id: 1,
            medium: 'network' as const,
            timestamp: null,
            expires: null,
            expired: false,
          },
        ],
      };
      applyReticulumPeerActivePathSlot(hash, result);
      return Promise.resolve(result);
    });

    render(
      <ReticulumPeerDetailModal peerHash={PEER_HASH} onClose={vi.fn()} onSendMessage={vi.fn()} />,
    );

    await user.click(screen.getByRole('button', { name: 'connectionPanel.reticulumPeers.probe' }));

    await waitFor(() => {
      expect(probeReticulumPeerMock).toHaveBeenCalledWith(PEER_HASH);
    });
    await waitFor(() => {
      const peer = useReticulumPeerStore.getState().getPeer(PEER_HASH);
      expect(peer?.hops).toBe(3);
      expect(peer?.interface).toBe('RMAP World');
      expect(peer?.path_hash).toBe('11'.repeat(16));
      expect(peer?.last_seen).toBe(seededLastSeen);
    });
    expect(screen.getByText('3')).toBeInTheDocument();
    expect(screen.getByText('RMAP World')).toBeInTheDocument();
  });

  it('path success refreshes route with settle options', async () => {
    const user = userEvent.setup();
    requestReticulumPeerPathMock.mockResolvedValue({ ok: true });

    render(
      <ReticulumPeerDetailModal peerHash={PEER_HASH} onClose={vi.fn()} onSendMessage={vi.fn()} />,
    );
    refreshReticulumPeerRouteFromPathsMock.mockClear();

    await user.click(screen.getByRole('button', { name: 'connectionPanel.reticulumPeers.path' }));

    await waitFor(() => {
      expect(requestReticulumPeerPathMock).toHaveBeenCalledWith(PEER_HASH);
      expect(refreshReticulumPeerRouteFromPathsMock).toHaveBeenCalledWith(
        PEER_HASH,
        expect.objectContaining({ settleMs: expect.any(Number), retryMs: expect.any(Number) }),
      );
    });
  });
});

/** Contact/history + live path-table route mismatch — bare getPeer selectors throw React #185. */
function seedContactLiveRouteMismatch(hash: string): void {
  useReticulumPeerStore.setState({
    peers: new Map([
      [
        hash,
        {
          destination_hash: hash,
          hops: 2,
          interface: 'RMAP World',
          path_hash: 'bb'.repeat(16),
          via_hash: 'bb'.repeat(16),
          last_seen: 1_700_000_000,
        },
      ],
    ]),
    contacts: new Map([
      [
        hash,
        {
          destination_hash: hash,
          display_name: 'Saved Contact',
          last_heard: 100,
          is_contact: true,
          hops: null,
          interface: null,
        },
      ],
    ]),
    history: new Map(),
    peerAppearanceByHash: new Map(),
    lastRefreshAt: null,
  });
}

function seedHistoryLiveRouteMismatch(hash: string): void {
  useReticulumPeerStore.setState({
    peers: new Map([
      [
        hash,
        {
          destination_hash: hash,
          display_name: 'History Peer',
          hops: 3,
          interface: 'TCP Hub',
          path_hash: 'cc'.repeat(16),
          via_hash: 'cc'.repeat(16),
          last_seen: 1_700_000_100,
        },
      ],
    ]),
    contacts: new Map(),
    history: new Map([
      [
        hash,
        {
          destination_hash: hash,
          display_name: 'History Peer',
          last_heard: 200,
          is_contact: false,
          hops: null,
          interface: null,
        },
      ],
    ]),
    peerAppearanceByHash: new Map(),
    lastRefreshAt: null,
  });
}

describe('ReticulumPeerDetailModal — getPeer selector stability (React #185)', () => {
  beforeEach(() => {
    addToast.mockClear();
    refreshReticulumPeerRouteFromPathsMock.mockClear();
    refreshReticulumPeerRouteFromPathsMock.mockResolvedValue({ ok: false, paths: [] });
    refreshReticulumPeersFromSidecarMock.mockClear();
    refreshReticulumPeersFromSidecarMock.mockResolvedValue(undefined);
    requestReticulumPeerPathMock.mockReset();
    probeReticulumPeerMock.mockReset();
    vi.mocked(window.electronAPI.db.getReticulumIdentityActivity).mockResolvedValue([]);
    vi.mocked(window.electronAPI.db.getReticulumIdentityActivityByIdentity).mockResolvedValue([]);
    vi.mocked(window.electronAPI.db.getReticulumDestinations).mockResolvedValue([]);
    vi.mocked(window.electronAPI.db.upsertReticulumDestination).mockResolvedValue(undefined);
    useReticulumIdentityActivityStore.setState({ byDestination: new Map() });
  });

  it('mounts when contact and live path-table route fields differ', async () => {
    seedContactLiveRouteMismatch(PEER_HASH);
    expect(useReticulumPeerStore.getState().getPeer(PEER_HASH)).not.toBe(
      useReticulumPeerStore.getState().getPeer(PEER_HASH),
    );

    render(
      <ReticulumPeerDetailModal peerHash={PEER_HASH} onClose={vi.fn()} onSendMessage={vi.fn()} />,
    );

    expect(
      await screen.findByRole('button', {
        name: `peerDetailModal.copyAnnouncedHashAria:peerDetailModal.aspect.unknown:${PEER_HASH}`,
      }),
    ).toBeInTheDocument();
    expect(screen.getByText('Saved Contact')).toBeInTheDocument();
  });

  it('Save as contact keeps the modal mounted when refresh leaves a route mismatch', async () => {
    const user = userEvent.setup();
    seedHistoryLiveRouteMismatch(PEER_HASH);

    refreshReticulumPeersFromSidecarMock.mockImplementation(() => {
      seedContactLiveRouteMismatch(PEER_HASH);
      return Promise.resolve(undefined);
    });

    render(
      <ReticulumPeerDetailModal peerHash={PEER_HASH} onClose={vi.fn()} onSendMessage={vi.fn()} />,
    );

    expect(screen.getByRole('button', { name: 'peerDetailModal.saveContact' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'peerDetailModal.saveContact' }));

    await waitFor(() => {
      expect(refreshReticulumPeersFromSidecarMock).toHaveBeenCalled();
    });

    // After refresh the peer is a contact — Save is gone, but the modal must still be up.
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'peerDetailModal.saveContact' })).toBeNull();
    });
    expect(
      screen.getByRole('button', {
        name: `peerDetailModal.copyAnnouncedHashAria:peerDetailModal.aspect.unknown:${PEER_HASH}`,
      }),
    ).toBeInTheDocument();
    expect(screen.getByText('Saved Contact')).toBeInTheDocument();
  });
});
