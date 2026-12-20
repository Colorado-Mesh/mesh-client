import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

const VIRTUALIZER_VISIBLE_CAP = 3;

vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: (opts: Record<string, unknown> & { count: number; enabled?: boolean }) => {
    const enabled = opts.enabled !== false;
    const total = opts.count;
    const visible = enabled && total > 100 ? Math.min(total, VIRTUALIZER_VISIBLE_CAP) : total;
    return {
      getVirtualItems: () =>
        Array.from({ length: visible }, (_, index) => ({
          index,
          start: index * 44,
          end: (index + 1) * 44,
          size: 44,
          key: index,
          lane: 0,
        })),
      getTotalSize: () => total * 44,
      measureElement: vi.fn(),
      measure: vi.fn(),
    };
  },
}));

const reticulumSidecarMocks = vi.hoisted(() => ({
  isReticulumSidecarRunning: vi.fn(),
  requestReticulumPeerPath: vi.fn(),
  probeReticulumPeer: vi.fn(),
  refreshReticulumPeersFromSidecar: vi.fn(),
  refreshReticulumPeerRouteFromPaths: vi.fn(),
}));

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => {} },
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, string | number>) => {
      if (opts && 'count' in opts) return `${key}:${String(opts.count)}`;
      if (opts && 'error' in opts) return `${key}:${String(opts.error)}`;
      if (opts && 'hops' in opts) return `${key}:${String(opts.hops)}`;
      if (opts && 'openPrefix' in opts) {
        return `${key}:${String(opts.openPrefix)}:${String(opts.alternatePrefix ?? '')}:${String(opts.name ?? '')}`;
      }
      if (opts && 'interface' in opts) return `${key}:${String(opts.interface)}`;
      return key;
    },
  }),
}));

vi.mock('@/renderer/lib/reticulum/reticulumSidecarReads', () => ({
  isReticulumSidecarRunning: reticulumSidecarMocks.isReticulumSidecarRunning,
  requestReticulumPeerPath: reticulumSidecarMocks.requestReticulumPeerPath,
  probeReticulumPeer: reticulumSidecarMocks.probeReticulumPeer,
  formatReticulumPeerPathToast: (
    _t: (key: string) => string,
    result: { ok: boolean; error?: string },
  ) =>
    result.ok
      ? { message: 'peerDetailModal.pathOk', variant: 'success' as const }
      : { message: `peerDetailModal.pathFailed:${result.error ?? ''}`, variant: 'error' as const },
  formatReticulumPeerProbeToast: (
    _t: (key: string) => string,
    result: { ok: boolean; hops?: number; error?: string },
  ) => {
    if (result.ok && result.hops != null) {
      return { message: `peerDetailModal.probeHops:${result.hops}`, variant: 'success' as const };
    }
    return {
      message: `peerDetailModal.probeFailed:${result.error ?? ''}`,
      variant: 'error' as const,
    };
  },
}));

vi.mock('@/renderer/lib/reticulum/reticulumPathMedium', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    refreshReticulumPeerRouteFromPaths: (...args: unknown[]) =>
      reticulumSidecarMocks.refreshReticulumPeerRouteFromPaths(...args),
  };
});

vi.mock('../stores/reticulumPeerStore', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    refreshReticulumPeersFromSidecar: reticulumSidecarMocks.refreshReticulumPeersFromSidecar,
  };
});

import { hydrateAxeThemeColors } from '../lib/a11yTestHelpers';
import { reticulumHashToNodeId } from '../lib/reticulum/destHash';
import { notifyReticulumDestinationVerificationChanged } from '../lib/reticulum/reticulumDestinationVerificationEvents';
import {
  dismissReticulumStaleAlternate,
  resetReticulumStaleAlternateDismissForTests,
} from '../lib/reticulum/reticulumStaleAlternateDismiss';
import { useNomadNetworkStore } from '../stores/nomadNetworkStore';
import { useReticulumIdentityActivityStore } from '../stores/reticulumIdentityActivityStore';
import { useReticulumPeerStore } from '../stores/reticulumPeerStore';
import ReticulumPeerListPanel from './ReticulumPeerListPanel';
import { ToastProvider } from './Toast';

function fillLargePeerMap(count: number, buried?: { hash: string; name: string }) {
  const peers = new Map<string, { destination_hash: string; display_name: string; hops: number }>();
  for (let i = 0; i < count; i++) {
    const hash = `peer${i.toString(16).padStart(8, '0')}`;
    peers.set(hash, {
      destination_hash: hash,
      display_name: `Peer ${i}`,
      hops: i % 5,
    });
  }
  if (buried) {
    peers.set(buried.hash, {
      destination_hash: buried.hash,
      display_name: buried.name,
      hops: 1,
    });
  }
  return peers;
}

describe('ReticulumPeerListPanel', () => {
  beforeEach(() => {
    resetReticulumStaleAlternateDismissForTests();
    reticulumSidecarMocks.isReticulumSidecarRunning.mockResolvedValue(true);
    reticulumSidecarMocks.requestReticulumPeerPath.mockReset();
    reticulumSidecarMocks.probeReticulumPeer.mockReset();
    reticulumSidecarMocks.refreshReticulumPeersFromSidecar.mockReset();
    reticulumSidecarMocks.refreshReticulumPeersFromSidecar.mockResolvedValue([]);
    reticulumSidecarMocks.refreshReticulumPeerRouteFromPaths.mockReset();
    reticulumSidecarMocks.refreshReticulumPeerRouteFromPaths.mockResolvedValue(false);
    useNomadNetworkStore.setState({ nodes: new Map() });
    useReticulumIdentityActivityStore.setState({ byDestination: new Map() });
    useReticulumPeerStore.setState({
      peers: new Map([
        [
          'abc',
          {
            destination_hash: 'abc',
            display_name: 'Alpha Peer',
            hops: 2,
            last_seen: Date.now() / 1000,
          },
        ],
        [
          'def',
          {
            destination_hash: 'def',
            display_name: 'Contact Peer',
            hops: 1,
            last_seen: Date.now() / 1000,
          },
        ],
      ]),
      contacts: new Map([
        [
          'def',
          {
            destination_hash: 'def',
            display_name: 'Contact Peer',
            last_heard: Date.now() / 1000,
            is_contact: true,
          },
        ],
      ]),
      history: new Map([
        [
          'def',
          {
            destination_hash: 'def',
            display_name: 'Contact Peer',
            last_heard: Date.now() / 1000,
          },
        ],
        [
          'hist1',
          {
            destination_hash: 'hist1',
            display_name: 'History Peer',
            last_heard: Date.now() / 1000,
          },
        ],
      ]),
      lastRefreshAt: null,
      peerAppearanceByHash: new Map(),
      peersRevision: 0,
    });
  });

  it('labels the hop count with the medium of the active path', () => {
    useReticulumPeerStore.setState({
      peers: new Map([
        [
          'abc',
          {
            destination_hash: 'abc',
            display_name: 'Alpha Peer',
            hops: 2,
            interface: 'TCPInterface[gateway/10.0.0.5:4242]',
            last_seen: Date.now() / 1000,
          },
        ],
      ]),
      peersRevision: 1,
    });

    render(
      <ReticulumPeerListPanel isConnected={false} onPeerClick={vi.fn()} onSendMessage={vi.fn()} />,
    );

    // Hop cell badge (not the insights pie legend) names the active path medium.
    const peerRow = screen.getByRole('button', { name: /Alpha Peer/ }).closest('tr');
    expect(peerRow).not.toBeNull();
    expect(within(peerRow as HTMLElement).getByText('TCP')).toBeTruthy();
  });

  it('opens a peer from its name button and marks the one shown in the pane', async () => {
    const user = userEvent.setup();
    const onPeerClick = vi.fn();
    const { rerender } = render(
      <ReticulumPeerListPanel
        isConnected={false}
        onPeerClick={onPeerClick}
        onSendMessage={vi.fn()}
      />,
    );
    const name = screen.getByRole('button', { name: 'Alpha Peer' });
    name.focus();
    await user.keyboard('{Enter}');
    expect(onPeerClick).toHaveBeenCalledExactlyOnceWith('abc');
    expect(name).not.toHaveAttribute('aria-current');

    rerender(
      <ReticulumPeerListPanel
        isConnected={false}
        onPeerClick={onPeerClick}
        onSendMessage={vi.fn()}
        selectedPeerHash="abc"
      />,
    );
    expect(screen.getByRole('button', { name: 'Alpha Peer' })).toHaveAttribute(
      'aria-current',
      'true',
    );
  });

  it('omits the medium badge when the peer has no hop count', () => {
    useReticulumPeerStore.setState({
      peers: new Map([
        [
          'abc',
          {
            destination_hash: 'abc',
            display_name: 'Alpha Peer',
            hops: null,
            interface: 'TCPInterface[gateway/10.0.0.5:4242]',
            last_seen: Date.now() / 1000,
          },
        ],
      ]),
      peersRevision: 1,
    });

    render(
      <ReticulumPeerListPanel isConnected={false} onPeerClick={vi.fn()} onSendMessage={vi.fn()} />,
    );

    expect(screen.queryByText('TCP')).toBeNull();
  });

  it('renders peer rows with contact badge on peers tab', () => {
    render(
      <ReticulumPeerListPanel isConnected={false} onPeerClick={vi.fn()} onSendMessage={vi.fn()} />,
    );
    expect(screen.getByText('Alpha Peer')).toBeInTheDocument();
    expect(screen.getByText('peerListPanel.colContact')).toBeInTheDocument();
    expect(screen.getAllByText('peerListPanel.contactNo').length).toBeGreaterThan(0);
    expect(screen.getByText('peerListPanel.contactYes')).toBeInTheDocument();
  });

  it('shows empty outline avatar when peer has no custom icon', () => {
    render(
      <ReticulumPeerListPanel isConnected={false} onPeerClick={vi.fn()} onSendMessage={vi.fn()} />,
    );
    const label = screen.getByText('Alpha Peer');
    const rowLabel = label.closest('span.inline-flex');
    expect(rowLabel?.querySelector('.border-dashed')).toBeTruthy();
    expect(rowLabel?.querySelector('svg')).toBeNull();
  });

  it('shows people icon when peer has user appearance', () => {
    useReticulumPeerStore.setState({
      peerAppearanceByHash: new Map([['abc', { icon_name: 'user', icon_color: 'green' }]]),
    });
    render(
      <ReticulumPeerListPanel isConnected={false} onPeerClick={vi.fn()} onSendMessage={vi.fn()} />,
    );
    const label = screen.getByText('Alpha Peer');
    const rowLabel = label.closest('span.inline-flex');
    expect(rowLabel?.querySelector('.border-dashed')).toBeNull();
    expect(rowLabel?.querySelector('svg')).toBeTruthy();
  });

  it('renders contacts tab with last heard column', async () => {
    const user = userEvent.setup();
    render(
      <ReticulumPeerListPanel isConnected={false} onPeerClick={vi.fn()} onSendMessage={vi.fn()} />,
    );
    await user.click(screen.getByRole('radio', { name: 'peerListPanel.tabContacts' }));
    expect(screen.getByText('peerListPanel.colLastHeard')).toBeInTheDocument();
    expect(screen.getByText('Contact Peer')).toBeInTheDocument();
    expect(screen.queryByText('History Peer')).not.toBeInTheDocument();
  });

  it('shows no contacts when the selected contact group is empty', async () => {
    const user = userEvent.setup();
    render(
      <ReticulumPeerListPanel
        isConnected={false}
        onPeerClick={vi.fn()}
        onSendMessage={vi.fn()}
        contactGroupsEnabled
        groups={[{ group_id: 1, name: 'Empty', member_count: 0 }]}
        selectedGroupId={1}
        groupMemberIds={new Set()}
        onGroupChange={vi.fn()}
      />,
    );
    await user.click(screen.getByRole('radio', { name: 'peerListPanel.tabContacts' }));
    expect(screen.getByText('peerListPanel.emptyContacts')).toBeInTheDocument();
    expect(screen.queryByText('Contact Peer')).not.toBeInTheDocument();
  });

  it('handles favorite-toggle persistence failures without an unhandled rejection', async () => {
    const user = userEvent.setup();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.mocked(window.electronAPI.db.upsertReticulumDestination).mockRejectedValueOnce(
      new Error('db locked'),
    );
    try {
      render(
        <ReticulumPeerListPanel
          isConnected={false}
          onPeerClick={vi.fn()}
          onSendMessage={vi.fn()}
        />,
      );
      await user.click(screen.getByRole('radio', { name: 'peerListPanel.tabContacts' }));
      await user.click(screen.getByRole('button', { name: 'peerListPanel.toggleFavorite' }));
      await waitFor(() => {
        expect(warnSpy).toHaveBeenCalledWith(
          expect.stringContaining('mcL1656 [ReticulumPeerListPanel] toggle favorite'),
        );
      });
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('reloads verified destinations on verification changes, not every peer patch', async () => {
    const getDestinations = vi.mocked(window.electronAPI.db.getReticulumDestinations);
    getDestinations.mockClear();
    getDestinations.mockResolvedValue([]);
    render(
      <ReticulumPeerListPanel isConnected={false} onPeerClick={vi.fn()} onSendMessage={vi.fn()} />,
    );
    await waitFor(() => {
      expect(getDestinations).toHaveBeenCalledTimes(1);
    });

    useReticulumPeerStore.setState({ peersRevision: 99 });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(getDestinations).toHaveBeenCalledTimes(1);

    getDestinations.mockResolvedValue([{ destination_hash: 'abc', verified: 1 }]);
    notifyReticulumDestinationVerificationChanged();
    await waitFor(() => {
      expect(getDestinations).toHaveBeenCalledTimes(2);
    });
  });

  it('renders favorited history-only peers on Favorites tab', async () => {
    const user = userEvent.setup();
    const favHash = 'favhist01'.padEnd(32, '0');
    useReticulumPeerStore.setState({
      peers: new Map(),
      contacts: new Map(),
      history: new Map([
        [
          favHash,
          {
            destination_hash: favHash,
            display_name: 'History Favorite',
            last_heard: Date.now() / 1000,
            favorited: true,
          },
        ],
      ]),
    });
    render(
      <ReticulumPeerListPanel isConnected={false} onPeerClick={vi.fn()} onSendMessage={vi.fn()} />,
    );
    await user.click(screen.getByRole('radio', { name: 'peerListPanel.tabFavorites' }));
    expect(screen.getByText('History Favorite')).toBeInTheDocument();
  });

  it('renders history tab with messaged peers that are not saved contacts', async () => {
    const user = userEvent.setup();
    render(
      <ReticulumPeerListPanel isConnected={false} onPeerClick={vi.fn()} onSendMessage={vi.fn()} />,
    );
    await user.click(screen.getByRole('radio', { name: 'peerListPanel.tabHistory' }));
    expect(screen.getByRole('button', { name: 'peerListPanel.colLastHeard' })).toBeInTheDocument();
    expect(screen.getByText('History Peer')).toBeInTheDocument();
    expect(screen.getByText('Contact Peer')).toBeInTheDocument();
  });

  it('marks every sortable column with the same sort arrows as the node tables', async () => {
    const user = userEvent.setup();
    render(
      <ReticulumPeerListPanel isConnected={false} onPeerClick={vi.fn()} onSendMessage={vi.fn()} />,
    );
    const sortState = (name: string) =>
      screen
        .getByRole('button', { name })
        .querySelector('svg[data-sort]')
        ?.getAttribute('data-sort');
    // Name sorts ascending by default; the other sortable columns show the unsorted arrows.
    expect(sortState('peerListPanel.colName')).toBe('asc');
    expect(sortState('connectionPanel.reticulumPeers.hops')).toBe('none');
    expect(sortState('peerListPanel.colLastSeen')).toBe('none');
    expect(sortState('peerListPanel.colInterface')).toBe('none');
    await user.click(screen.getByRole('button', { name: 'peerListPanel.colName' }));
    expect(sortState('peerListPanel.colName')).toBe('desc');
  });

  it('keeps the tab control in place: the count sits after it, not in the heading', async () => {
    const user = userEvent.setup();
    render(
      <ReticulumPeerListPanel isConnected={false} onPeerClick={vi.fn()} onSendMessage={vi.fn()} />,
    );
    const title = screen.getByRole('heading', { name: 'peerListPanel.heading' });
    const tabs = screen.getByRole('radiogroup', { name: 'peerListPanel.heading' });
    expect(title.nextElementSibling).toBe(tabs);
    expect(tabs.nextElementSibling).toHaveAttribute('data-list-count');
    await user.click(screen.getByRole('radio', { name: 'peerListPanel.tabHistory' }));
    expect(title.nextElementSibling).toBe(tabs);
  });

  it('shows empty history state', async () => {
    useReticulumPeerStore.setState({ history: new Map() });
    const user = userEvent.setup();
    render(
      <ReticulumPeerListPanel isConnected={false} onPeerClick={vi.fn()} onSendMessage={vi.fn()} />,
    );
    await user.click(screen.getByRole('radio', { name: 'peerListPanel.tabHistory' }));
    expect(screen.getByText('peerListPanel.emptyHistory')).toBeInTheDocument();
  });

  it('shows empty contacts state', async () => {
    useReticulumPeerStore.setState({ contacts: new Map() });
    const user = userEvent.setup();
    render(
      <ReticulumPeerListPanel isConnected={false} onPeerClick={vi.fn()} onSendMessage={vi.fn()} />,
    );
    await user.click(screen.getByRole('radio', { name: 'peerListPanel.tabContacts' }));
    expect(screen.getByText('peerListPanel.emptyContacts')).toBeInTheDocument();
  });

  it('does not show path-table peers on contacts tab when LXMF contacts are empty', async () => {
    useReticulumPeerStore.setState({ contacts: new Map() });
    const contactNodes = new Map([
      [
        0xabc123,
        {
          node_id: 0xabc123,
          reticulum_destination_hash: 'abc123',
          long_name: 'Path Table Peer',
          short_name: 'Pat',
          hw_model: 'Reticulum',
          snr: 0,
          battery: 0,
          last_heard: Date.now(),
          latitude: null,
          longitude: null,
          favorited: false,
          source: 'rf' as const,
        },
      ],
    ]);
    const user = userEvent.setup();
    render(
      <ReticulumPeerListPanel
        isConnected={false}
        onPeerClick={vi.fn()}
        onSendMessage={vi.fn()}
        contactNodes={contactNodes}
      />,
    );
    await user.click(screen.getByRole('radio', { name: 'peerListPanel.tabContacts' }));
    expect(screen.getByText('peerListPanel.emptyContacts')).toBeInTheDocument();
    expect(screen.queryByText('Path Table Peer')).not.toBeInTheDocument();
  });

  it('filters peers by search query', async () => {
    const user = userEvent.setup();
    render(
      <ReticulumPeerListPanel isConnected={false} onPeerClick={vi.fn()} onSendMessage={vi.fn()} />,
    );
    const search = screen.getByLabelText('peerListPanel.searchAria');
    await user.type(search, 'nomatch');
    await waitFor(() => {
      expect(screen.queryByText('Alpha Peer')).not.toBeInTheDocument();
    });
  });

  it('virtualizes large peer lists to a small DOM window', async () => {
    useReticulumPeerStore.setState({
      peers: fillLargePeerMap(150),
      contacts: new Map(),
    });
    render(
      <ReticulumPeerListPanel isConnected={false} onPeerClick={vi.fn()} onSendMessage={vi.fn()} />,
    );
    await waitFor(() => {
      expect(screen.getByText('Peer 0')).toBeInTheDocument();
    });
    expect(screen.queryByText('Peer 50')).not.toBeInTheDocument();
    expect(document.querySelector('[data-list-count]')).toHaveTextContent('(150)');
  });

  it('finds a buried peer by display name after search', async () => {
    const user = userEvent.setup();
    useReticulumPeerStore.setState({
      peers: fillLargePeerMap(150, {
        hash: 'burieddeadbeef01',
        name: 'Unique Buried Peer',
      }),
      contacts: new Map(),
    });
    render(
      <ReticulumPeerListPanel isConnected={false} onPeerClick={vi.fn()} onSendMessage={vi.fn()} />,
    );
    expect(screen.queryByText('Unique Buried Peer')).not.toBeInTheDocument();

    await user.type(screen.getByLabelText('peerListPanel.searchAria'), 'Unique Buried');
    await waitFor(() => {
      expect(screen.getByText('Unique Buried Peer')).toBeInTheDocument();
    });
    expect(screen.queryByText('Peer 0')).not.toBeInTheDocument();
  });

  it('finds a buried peer by destination hash fragment', async () => {
    const user = userEvent.setup();
    useReticulumPeerStore.setState({
      peers: fillLargePeerMap(150, {
        hash: 'cafe1234buried99',
        name: 'Hash Target Peer',
      }),
      contacts: new Map(),
    });
    render(
      <ReticulumPeerListPanel isConnected={false} onPeerClick={vi.fn()} onSendMessage={vi.fn()} />,
    );

    await user.type(screen.getByLabelText('peerListPanel.searchAria'), 'cafe1234');
    await waitFor(() => {
      expect(screen.getByText('Hash Target Peer')).toBeInTheDocument();
    });
  });

  it('finds a peer via Nomad overlay label when path-table name is a hash alias', async () => {
    const user = userEvent.setup();
    const hash = 'aa'.repeat(16);
    useReticulumPeerStore.setState({
      peers: new Map([
        ...fillLargePeerMap(120),
        [
          hash,
          {
            destination_hash: hash,
            display_name: hash.slice(0, 12),
            hops: 1,
          },
        ],
      ]),
      contacts: new Map(),
    });
    useNomadNetworkStore.setState({
      nodes: new Map([
        [
          hash,
          {
            destination_hash: hash,
            display_name: 'Nomad Overlay Friend',
            hops: 1,
            last_heard: Date.now() / 1000,
            favorited: false,
          },
        ],
      ]),
    });

    render(
      <ReticulumPeerListPanel isConnected={false} onPeerClick={vi.fn()} onSendMessage={vi.fn()} />,
    );
    await user.type(screen.getByLabelText('peerListPanel.searchAria'), 'Overlay Friend');
    await waitFor(() => {
      expect(screen.getByText('Nomad Overlay Friend')).toBeInTheDocument();
    });
  });

  it('finds a peer via contactNodes long_name overlay', async () => {
    const user = userEvent.setup();
    const hash = 'bb'.repeat(16);
    const nodeId = reticulumHashToNodeId(hash);
    useReticulumPeerStore.setState({
      peers: new Map([
        ...fillLargePeerMap(120),
        [
          hash,
          {
            destination_hash: hash,
            display_name: hash.slice(0, 12),
            hops: 2,
          },
        ],
      ]),
      contacts: new Map(),
    });
    const contactNodes = new Map([
      [
        nodeId,
        {
          node_id: nodeId,
          reticulum_destination_hash: hash,
          long_name: 'LXMF Contact Overlay',
          short_name: 'LXMF',
          hw_model: 'Reticulum',
          snr: 0,
          battery: 0,
          last_heard: Date.now(),
          latitude: null,
          longitude: null,
          favorited: false,
          source: 'rf' as const,
        },
      ],
    ]);

    render(
      <ReticulumPeerListPanel
        isConnected={false}
        onPeerClick={vi.fn()}
        onSendMessage={vi.fn()}
        contactNodes={contactNodes}
      />,
    );
    await user.type(screen.getByLabelText('peerListPanel.searchAria'), 'LXMF Contact');
    await waitFor(() => {
      expect(screen.getByText('LXMF Contact Overlay')).toBeInTheDocument();
    });
  });

  it('shows toast after path and probe actions', async () => {
    const user = userEvent.setup();
    reticulumSidecarMocks.requestReticulumPeerPath.mockResolvedValue({ ok: true });
    reticulumSidecarMocks.probeReticulumPeer.mockResolvedValue({ ok: true, hops: 2 });

    render(
      <ToastProvider>
        <ReticulumPeerListPanel isConnected={false} onPeerClick={vi.fn()} onSendMessage={vi.fn()} />
      </ToastProvider>,
    );

    await user.click(
      screen.getAllByRole('button', { name: 'connectionPanel.reticulumPeers.path' })[0],
    );
    await waitFor(() => {
      expect(reticulumSidecarMocks.requestReticulumPeerPath).toHaveBeenCalledWith('abc');
    });
    expect(await screen.findByText('peerDetailModal.pathOk')).toBeInTheDocument();

    await user.click(
      screen.getAllByRole('button', { name: 'connectionPanel.reticulumPeers.probe' })[0],
    );
    await waitFor(() => {
      expect(reticulumSidecarMocks.probeReticulumPeer).toHaveBeenCalledWith('abc');
    });
    expect(await screen.findByText('peerDetailModal.probeHops:2')).toBeInTheDocument();
  });

  it('looks up a destination hash with path and probe', async () => {
    const user = userEvent.setup();
    const onPeerClick = vi.fn();
    const hash = '368f994c056de0d8882855eb0d627497';
    reticulumSidecarMocks.requestReticulumPeerPath.mockResolvedValue({ ok: true });
    reticulumSidecarMocks.probeReticulumPeer.mockResolvedValue({ ok: true, hops: 3 });
    reticulumSidecarMocks.refreshReticulumPeersFromSidecar.mockImplementation(() => {
      useReticulumPeerStore
        .getState()
        .replacePeers([{ destination_hash: hash, display_name: 'Looked Up', hops: 3 }]);
      return Promise.resolve([]);
    });

    render(
      <ToastProvider>
        <ReticulumPeerListPanel isConnected onPeerClick={onPeerClick} onSendMessage={vi.fn()} />
      </ToastProvider>,
    );

    await user.type(screen.getByLabelText('peerListPanel.lookupAria'), hash);
    await user.click(screen.getByRole('button', { name: 'peerListPanel.lookupSubmitAria' }));

    await waitFor(() => {
      expect(reticulumSidecarMocks.requestReticulumPeerPath).toHaveBeenCalledWith(hash);
    });
    expect(reticulumSidecarMocks.probeReticulumPeer).toHaveBeenCalledWith(hash);
    await waitFor(() => {
      expect(onPeerClick).toHaveBeenCalledWith(hash);
    });
  });

  it('shows lookup validation error for invalid hash', async () => {
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <ReticulumPeerListPanel isConnected onPeerClick={vi.fn()} onSendMessage={vi.fn()} />
      </ToastProvider>,
    );
    await user.type(screen.getByLabelText('peerListPanel.lookupAria'), 'not-a-hash');
    await user.click(screen.getByRole('button', { name: 'peerListPanel.lookupSubmitAria' }));
    expect(await screen.findByText('peerListPanel.lookupInvalid')).toBeInTheDocument();
    expect(reticulumSidecarMocks.requestReticulumPeerPath).not.toHaveBeenCalled();
  });

  it('skips mount refresh when peers are already in the store', async () => {
    const onRefresh = vi.fn().mockResolvedValue(undefined);
    const onSoftRefresh = vi.fn().mockResolvedValue(undefined);
    render(
      <ReticulumPeerListPanel
        isConnected
        onPeerClick={vi.fn()}
        onSendMessage={vi.fn()}
        onRefresh={onRefresh}
        onSoftRefresh={onSoftRefresh}
      />,
    );
    await waitFor(() => {
      expect(screen.getByText('Alpha Peer')).toBeInTheDocument();
    });
    expect(onRefresh).not.toHaveBeenCalled();
    expect(onSoftRefresh).not.toHaveBeenCalled();
    expect(reticulumSidecarMocks.refreshReticulumPeersFromSidecar).not.toHaveBeenCalled();
  });

  it('soft-refreshes on mount when connected and the peer store is empty', async () => {
    useReticulumPeerStore.setState({
      peers: new Map(),
      contacts: new Map(),
    });
    const onRefresh = vi.fn().mockResolvedValue(undefined);
    const onSoftRefresh = vi.fn().mockResolvedValue(undefined);
    render(
      <ReticulumPeerListPanel
        isConnected
        onPeerClick={vi.fn()}
        onSendMessage={vi.fn()}
        onRefresh={onRefresh}
        onSoftRefresh={onSoftRefresh}
      />,
    );
    await waitFor(() => {
      expect(onSoftRefresh).toHaveBeenCalledTimes(1);
    });
    expect(onRefresh).not.toHaveBeenCalled();
  });

  it('forced Refresh button uses onRefresh, not soft refresh', async () => {
    const user = userEvent.setup();
    const onRefresh = vi.fn().mockResolvedValue(undefined);
    const onSoftRefresh = vi.fn().mockResolvedValue(undefined);
    render(
      <ReticulumPeerListPanel
        isConnected
        onPeerClick={vi.fn()}
        onSendMessage={vi.fn()}
        onRefresh={onRefresh}
        onSoftRefresh={onSoftRefresh}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'common.refresh' }));
    await waitFor(() => {
      expect(onRefresh).toHaveBeenCalledTimes(1);
    });
    expect(onSoftRefresh).not.toHaveBeenCalled();
  });

  it('enables Chat after lxmf.delivery activity lands for a telephony-only peer', async () => {
    const identity = '0f79468863d76b3ba574baa92606ffcb';
    const lxmf = 'e3359f1314aff4fb6261400a8202149b';
    const telephony = 'ab1d53d6923d6983dfb4451e3869b878';
    useReticulumPeerStore.setState({
      peers: new Map([
        [
          telephony,
          {
            destination_hash: telephony,
            display_name: 'Voice Only',
            identity_hash: identity,
            hops: 1,
            last_seen: Date.now() / 1000,
          },
        ],
      ]),
      contacts: new Map(),
      history: new Map(),
      lastRefreshAt: null,
      peersRevision: 1,
    });
    useReticulumIdentityActivityStore.setState({
      byDestination: new Map([
        [
          telephony,
          [
            {
              destination_hash: telephony,
              aspect: 'lxst.telephony',
              identity_hash: identity,
              last_seen: 1,
            },
          ],
        ],
      ]),
    });

    render(
      <ToastProvider>
        <ReticulumPeerListPanel isConnected onPeerClick={vi.fn()} onSendMessage={vi.fn()} />
      </ToastProvider>,
    );

    const chatBtn = await screen.findByRole('button', { name: 'peerListPanel.openChat' });
    expect(chatBtn).toBeDisabled();
    const voiceBadge = screen.getByText('peerListPanel.voiceAspectBadge');
    const nameCell = voiceBadge.closest('td');
    expect(nameCell?.textContent).toContain('Voice Only');
    expect(chatBtn.closest('td')).not.toBe(nameCell);

    useReticulumIdentityActivityStore.setState({
      byDestination: new Map([
        [
          telephony,
          [
            {
              destination_hash: telephony,
              aspect: 'lxst.telephony',
              identity_hash: identity,
              last_seen: 1,
            },
          ],
        ],
        [
          lxmf,
          [
            {
              destination_hash: lxmf,
              aspect: 'lxmf.delivery',
              identity_hash: identity,
              last_seen: 2,
            },
          ],
        ],
      ]),
    });

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'peerListPanel.openChat' })).not.toBeDisabled();
    });
  });

  it('renders secondary tinted Actions and a Diagnostics column', () => {
    const hash = '368f994c056de0d8882855eb0d627497';
    const identity = '0f79468863d76b3ba574baa92606ffcb';
    useReticulumPeerStore.setState({
      peers: new Map([
        [
          hash,
          {
            destination_hash: hash,
            display_name: 'Action Peer',
            identity_hash: identity,
            hops: 1,
            last_seen: Date.now() / 1000,
          },
        ],
      ]),
      contacts: new Map(),
      history: new Map(),
      lastRefreshAt: null,
      peersRevision: 1,
    });
    useReticulumIdentityActivityStore.setState({
      byDestination: new Map([
        [
          hash,
          [
            {
              destination_hash: hash,
              aspect: 'lxst.telephony',
              identity_hash: identity,
              last_seen: 1,
            },
          ],
        ],
      ]),
    });
    render(
      <ToastProvider>
        <ReticulumPeerListPanel
          isConnected
          onPeerClick={vi.fn()}
          onSendMessage={vi.fn()}
          hasLxstVoice
          hasLrgpGames
        />
      </ToastProvider>,
    );

    expect(screen.getByText('peerListPanel.colDiagnostics')).toBeInTheDocument();
    expect(screen.getByText('connectionPanel.reticulumPeers.actions')).toBeInTheDocument();

    const chatBtn = screen.getByRole('button', { name: 'peerListPanel.openChat' });
    expect(chatBtn.className).toContain('bg-sidebar-active-bg');
    expect(chatBtn.className).not.toContain('border-cyan-500/35');
    expect(chatBtn.className).not.toContain('hover:underline');
    expect(chatBtn.querySelector('svg.text-yellow-400')).toBeTruthy();
    expect(chatBtn.textContent).toContain('peerListPanel.chat');

    const callBtn = screen.getByRole('button', {
      name: /reticulumVoice\.callAria/,
    });
    expect(callBtn.className).toContain('bg-sidebar-active-bg');
    expect(callBtn.className).not.toContain('border-cyan-500/35');
    expect(callBtn.querySelector('svg.text-cyan-400')).toBeTruthy();
    expect(callBtn.textContent).toContain('reticulumVoice.capabilityHeardShort');

    const challengeBtn = screen.getByRole('button', { name: 'gamesPanel.challengeAria' });
    expect(challengeBtn.className).toContain('bg-sidebar-active-bg');
    expect(challengeBtn.querySelector('svg.text-purple-400')).toBeTruthy();

    const pathBtn = screen.getByRole('button', { name: 'connectionPanel.reticulumPeers.path' });
    expect(pathBtn.className).toContain('text-yellow-400');
    expect(pathBtn.className).toContain('hover:underline');
    expect(pathBtn.closest('td')).not.toBe(chatBtn.closest('td'));
  });

  it('shows TCP hub cue for transport-hub paths and not for RNode', async () => {
    const hub = 'd010ea4417f71ff4fd15a6182747aaec';
    const rf = 'e3359f1314aff4fb6261400a8202149b';
    useReticulumPeerStore.setState({
      peers: new Map([
        [
          hub,
          {
            destination_hash: hub,
            display_name: 'Ceorl-wired',
            hops: 2,
            last_seen: Date.now() / 1000,
            interface: 'RNS_Transport_US-East',
          },
        ],
        [
          rf,
          {
            destination_hash: rf,
            display_name: 'Ceorl-test',
            hops: 1,
            last_seen: Date.now() / 1000,
            interface: 'RNodeInterface',
          },
        ],
      ]),
      contacts: new Map(),
      history: new Map(),
      peersRevision: 1,
    });
    const { container } = render(
      <ToastProvider>
        <ReticulumPeerListPanel isConnected onPeerClick={vi.fn()} onSendMessage={vi.fn()} />
      </ToastProvider>,
    );
    expect(screen.getByText('peerListPanel.heardViaTcpHub')).toBeInTheDocument();
    expect(
      screen.getByTitle(/peerListPanel.heardViaTcpHubTitle:RNS_Transport_US-East/),
    ).toBeInTheDocument();
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('toasts stale-alternate hint when opening Chat on a name-family MeshChatX-era dest', async () => {
    const user = userEvent.setup();
    const wired = 'd010ea4417f71ff4fd15a6182747aaec';
    const wiredId = '098c1ee916253f73459dda7ced773c60';
    const testLxmf = 'e3359f1314aff4fb6261400a8202149b';
    const testId = '0f79468863d76b3ba574baa92606ffcb';
    useReticulumPeerStore.setState({
      peers: new Map([
        [
          wired,
          {
            destination_hash: wired,
            display_name: 'Ceorl-wired',
            identity_hash: wiredId,
            hops: 2,
            last_seen: Date.now() / 1000,
            interface: 'RNS_Transport_US-East',
          },
        ],
        [
          testLxmf,
          {
            destination_hash: testLxmf,
            display_name: 'Ceorl-test',
            identity_hash: testId,
            hops: 1,
            last_seen: Date.now() / 1000,
            interface: 'RNodeInterface',
          },
        ],
      ]),
      contacts: new Map(),
      history: new Map(),
      peersRevision: 2,
    });
    useReticulumIdentityActivityStore.setState({
      byDestination: new Map([
        [
          wired,
          [
            {
              destination_hash: wired,
              aspect: 'lxmf.delivery',
              identity_hash: wiredId,
              last_seen: 100,
            },
          ],
        ],
        [
          testLxmf,
          [
            {
              destination_hash: testLxmf,
              aspect: 'lxmf.delivery',
              identity_hash: testId,
              last_seen: 200,
            },
          ],
        ],
      ]),
    });
    const onSendMessage = vi.fn();
    render(
      <ToastProvider>
        <ReticulumPeerListPanel isConnected onPeerClick={vi.fn()} onSendMessage={onSendMessage} />
      </ToastProvider>,
    );
    const chatButtons = screen.getAllByRole('button', { name: 'peerListPanel.openChat' });
    // First row is Ceorl-test (lexicographic / prepare order may vary) — click the wired peer's chat.
    // Find by row: open chat on the peer that shows TCP hub badge's row.
    const hubBadge = screen.getByText('peerListPanel.heardViaTcpHub');
    const row = hubBadge.closest('tr');
    expect(row).toBeTruthy();
    const chatBtn = row!.querySelector('button[aria-label="peerListPanel.openChat"]');
    expect(chatBtn).toBeTruthy();
    await user.click(chatBtn!);
    expect(onSendMessage).toHaveBeenCalled();
    await waitFor(() => {
      expect(
        screen.getByText(/peerListPanel.staleAlternateToastNamed:d010ea44:e3359f13:Ceorl-test/),
      ).toBeInTheDocument();
    });
    expect(chatButtons.length).toBeGreaterThanOrEqual(1);
  });

  it('skips stale-alternate toast when that pair was already dismissed', async () => {
    const user = userEvent.setup();
    const wired = 'd010ea4417f71ff4fd15a6182747aaec';
    const wiredId = '098c1ee916253f73459dda7ced773c60';
    const testLxmf = 'e3359f1314aff4fb6261400a8202149b';
    const testId = '0f79468863d76b3ba574baa92606ffcb';
    dismissReticulumStaleAlternate(wired, testLxmf);
    useReticulumPeerStore.setState({
      peers: new Map([
        [
          wired,
          {
            destination_hash: wired,
            display_name: 'Ceorl-wired',
            identity_hash: wiredId,
            hops: 2,
            last_seen: Date.now() / 1000,
            interface: 'RNS_Transport_US-East',
          },
        ],
        [
          testLxmf,
          {
            destination_hash: testLxmf,
            display_name: 'Ceorl-test',
            identity_hash: testId,
            hops: 1,
            last_seen: Date.now() / 1000,
            interface: 'RNodeInterface',
          },
        ],
      ]),
      contacts: new Map(),
      history: new Map(),
      peersRevision: 3,
    });
    useReticulumIdentityActivityStore.setState({
      byDestination: new Map([
        [
          wired,
          [
            {
              destination_hash: wired,
              aspect: 'lxmf.delivery',
              identity_hash: wiredId,
              last_seen: 100,
            },
          ],
        ],
        [
          testLxmf,
          [
            {
              destination_hash: testLxmf,
              aspect: 'lxmf.delivery',
              identity_hash: testId,
              last_seen: 200,
            },
          ],
        ],
      ]),
    });
    const onSendMessage = vi.fn();
    render(
      <ToastProvider>
        <ReticulumPeerListPanel isConnected onPeerClick={vi.fn()} onSendMessage={onSendMessage} />
      </ToastProvider>,
    );
    const hubBadge = screen.getByText('peerListPanel.heardViaTcpHub');
    const row = hubBadge.closest('tr');
    expect(row).toBeTruthy();
    const chatBtn = row!.querySelector('button[aria-label="peerListPanel.openChat"]');
    expect(chatBtn).toBeTruthy();
    await user.click(chatBtn!);
    expect(onSendMessage).toHaveBeenCalled();
    expect(screen.queryByText(/peerListPanel.staleAlternateToastNamed/)).not.toBeInTheDocument();
  });

  it('has no serious axe violations', async () => {
    const { container } = render(
      <ToastProvider>
        <ReticulumPeerListPanel isConnected={false} onPeerClick={vi.fn()} onSendMessage={vi.fn()} />
      </ToastProvider>,
    );
    hydrateAxeThemeColors(container);
    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });
});
