import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

import { hydrateAxeThemeColors } from '@/renderer/lib/a11yTestHelpers';
import {
  NOMAD_PAGE_FETCH_DEBOUNCE_MS,
  NOMAD_PAGE_FETCH_RETRY_SETTLE_MS,
} from '@/renderer/lib/timeConstants';
import { mockConsoleWarn } from '@/renderer/lib/vitestConsoleMock';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, string | number>) => {
      if (opts && 'count' in opts) return `${key}:${String(opts.count)}`;
      return key;
    },
  }),
}));

const isReticulumSidecarRunning = vi.fn();
const onReticulumStatus = vi.fn();

vi.mock('@/renderer/lib/reticulum/reticulumSidecarReads', () => ({
  isReticulumSidecarRunning: () => isReticulumSidecarRunning(),
  isReticulumSidecarExpectedProxyError: () => false,
}));

vi.mock('./NomadPageServerPanel', () => ({
  default: ({
    isActive,
    onPreviewHostedSite,
  }: {
    isActive?: boolean;
    onPreviewHostedSite?: (hash: string) => void;
  }) => (
    <div data-testid="nomad-page-server-panel" data-active={String(Boolean(isActive))}>
      <button
        type="button"
        aria-label="preview-hosted"
        onClick={() => onPreviewHostedSite?.('aabbccddeeff00112233445566778899')}
      >
        preview
      </button>
    </div>
  ),
}));

const addToast = vi.fn();
vi.mock('./Toast', () => ({
  useToast: () => ({ addToast }),
  pushAppToast: vi.fn(),
}));

import {
  clearNomadImageCache,
  nomadImageCacheSizeForTests,
  setNomadImageCache,
} from '@/renderer/lib/nomad/nomadImageCache';
import {
  clearNomadPageCache,
  nomadPageCacheSizeForTests,
  setNomadPageCache,
} from '@/renderer/lib/nomad/nomadPageCache';

import { useNomadNetworkStore } from '../stores/nomadNetworkStore';
import {
  resetNomadPageViewerStoreForTests,
  useNomadPageViewerStore,
} from '../stores/nomadPageViewerStore';
import NomadNetworkPanel from './NomadNetworkPanel';

const realToggleFavorite = useNomadNetworkStore.getState().toggleFavorite;
const realSetIdentify = useNomadNetworkStore.getState().setIdentify;

async function openAnnouncesNode(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('radio', { name: 'nomadNetwork.announces' }));
  await user.click(screen.getByRole('button', { name: 'nomadNetwork.openNode' }));
}

const originalMatchMedia = Object.getOwnPropertyDescriptor(window, 'matchMedia');

describe('NomadNetworkPanel', () => {
  beforeEach(() => {
    clearNomadPageCache();
    clearNomadImageCache();
    addToast.mockReset();
    resetNomadPageViewerStoreForTests();
    localStorage.removeItem('mesh-client:nomadPageFitWidth');
    localStorage.removeItem('mesh-client:nomadNodeListCollapsed');
    localStorage.removeItem('mesh-client:nomadNodeSort');
    isReticulumSidecarRunning.mockResolvedValue(false);
    onReticulumStatus.mockReturnValue(() => {});
    window.electronAPI.reticulum.onStatus = onReticulumStatus;
    useNomadNetworkStore.setState({
      nodes: new Map([
        [
          'abc',
          {
            destination_hash: 'abc1234567890',
            display_name: 'TOPICS! The Nomad Forum',
            favorited: true,
          },
        ],
        [
          'def',
          {
            destination_hash: 'def1234567890',
            display_name: 'Announce only',
            favorited: false,
          },
        ],
      ]),
      lastRefreshAt: Date.now(),
      nomadApiAvailable: true,
      refreshFromSidecar: vi.fn().mockResolvedValue(undefined),
      fetchNomadPage: vi.fn().mockResolvedValue({ ok: true, content: 'hello' }),
      fetchNomadFile: vi.fn().mockResolvedValue({ ok: true, content_base64: 'aGVsbG8=' }),
      fetchNomadMedia: vi.fn().mockResolvedValue({ ok: true, content_base64: 'aGVsbG8=' }),
    });
  });

  it('defaults to favourites tab and filters search query', async () => {
    const user = userEvent.setup();
    render(<NomadNetworkPanel />);

    expect(screen.getByRole('radio', { name: 'nomadNetwork.favourites' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    expect(screen.getByRole('radio', { name: 'nomadNetwork.announces' })).toHaveAttribute(
      'aria-checked',
      'false',
    );
    expect(screen.getByText('TOPICS! The Nomad Forum')).toBeInTheDocument();
    expect(screen.queryByText('Announce only')).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'satellitePanel.open' })).toHaveLength(1);

    await user.click(screen.getByRole('radio', { name: 'nomadNetwork.announces' }));
    expect(screen.getByText('TOPICS! The Nomad Forum')).toBeInTheDocument();
    expect(screen.getByText('Announce only')).toBeInTheDocument();

    const search = screen.getByRole('searchbox');
    await user.type(search, 'topics');
    expect(screen.getByText('TOPICS! The Nomad Forum')).toBeInTheDocument();
    expect(screen.queryByText('Announce only')).not.toBeInTheDocument();
  });

  afterEach(() => {
    if (originalMatchMedia) Object.defineProperty(window, 'matchMedia', originalMatchMedia);
    else Reflect.deleteProperty(window, 'matchMedia');
  });

  it.each(['linux', 'darwin', 'win32'] as const)(
    'keeps desktop filters and focus across repeated list toggles on %s',
    async (platform) => {
      vi.mocked(window.electronAPI.getPlatform).mockReturnValue(platform);
      const user = userEvent.setup();
      const { container } = render(<NomadNetworkPanel />);
      const favourites = screen.getByRole('radio', { name: 'nomadNetwork.favourites' });
      favourites.focus();
      await user.keyboard('{ArrowRight}');
      expect(screen.getByRole('radio', { name: 'nomadNetwork.announces' })).toHaveFocus();
      await user.type(screen.getByRole('searchbox'), 'topics');
      await user.click(screen.getByRole('button', { name: 'nomadNetwork.sortByNameAsc' }));
      await user.click(screen.getByRole('button', { name: 'nomadNetwork.openNode' }));
      for (let pass = 0; pass < 3; pass += 1) {
        await user.click(screen.getByLabelText('nomadNetwork.collapseNodeList'));
        expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
        expect(screen.getByLabelText('nomadNetwork.expandNodeList')).toHaveFocus();
        await user.keyboard('{Enter}');
        expect(screen.getByLabelText('nomadNetwork.collapseNodeList')).toHaveFocus();
        expect(screen.getByRole('searchbox')).toHaveValue('topics');
        expect(screen.getByRole('radio', { name: 'nomadNetwork.announces' })).toBeChecked();
        expect(screen.getByRole('button', { name: 'nomadNetwork.sortByNameAsc' })).toHaveAttribute(
          'aria-pressed',
          'true',
        );
        expect(screen.getByRole('button', { name: 'nomadNetwork.openNode' })).toHaveAttribute(
          'aria-current',
          'page',
        );
      }
      hydrateAxeThemeColors(document.documentElement);
      expect(await axe(container)).toHaveNoViolations();
    },
  );

  it.each(['linux', 'darwin', 'win32'] as const)(
    'switches between the full-width list, page and My Pages on compact %s',
    async (platform) => {
      vi.mocked(window.electronAPI.getPlatform).mockReturnValue(platform);
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        writable: true,
        value: vi.fn((query: string) => ({
          matches: query === '(max-width: 767px)' || query === '(max-width: 1279px)',
          media: query,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        })),
      });
      const user = userEvent.setup();
      const { container } = render(<NomadNetworkPanel />);
      expect(container.querySelector('[data-layout="compact"]')).toBeInTheDocument();
      expect(screen.getByLabelText('nomadNetwork.urlBarAria')).not.toBeVisible();
      await user.click(screen.getByLabelText('nomadNetwork.showBrowser'));
      expect(screen.getByLabelText('nomadNetwork.urlBarAria')).toBeInTheDocument();
      await user.click(screen.getByLabelText('nomadNetwork.expandNodeList'));
      await user.type(screen.getByRole('searchbox'), 'topics');
      for (let pass = 0; pass < 3; pass += 1) {
        const node = screen.getByRole('button', { name: 'nomadNetwork.openNode' });
        node.focus();
        await user.keyboard('{Enter}');
        expect(screen.queryByRole('searchbox')).not.toBeInTheDocument();
        expect(screen.getByLabelText('nomadNetwork.expandNodeList')).toHaveFocus();
        await user.keyboard('{Enter}');
        expect(screen.getByRole('searchbox')).toHaveValue('topics');
        expect(screen.getByRole('radio', { name: 'nomadNetwork.favourites' })).toHaveFocus();
      }
      await user.click(screen.getByLabelText('nomadNetwork.showBrowser'));
      await waitFor(() => {
        expect(document.querySelector('.nomad-micron-page')).toBeInTheDocument();
      });
      const pageView = document.querySelector('.nomad-micron-page');
      await user.click(screen.getByLabelText('nomadNetwork.expandNodeList'));
      await user.click(screen.getByLabelText('nomadNetwork.showBrowser'));
      expect(document.querySelector('.nomad-micron-page')).toBe(pageView);
      await user.click(screen.getByLabelText('nomadNetwork.expandNodeList'));
      await act(async () => {
        await useNomadPageViewerStore.getState().loadPage('abc1234567890', '/page/other.mu');
      });
      expect(screen.getByLabelText('nomadNetwork.urlBarAria')).toHaveValue(
        'abc1234567890:/page/other.mu',
      );
      expect(screen.getByLabelText('nomadNetwork.expandNodeList')).toHaveFocus();
      await user.click(screen.getByLabelText('nomadNetwork.expandNodeList'));
      await user.click(screen.getByRole('radio', { name: 'nomadNetwork.myPagesTab' }));
      expect(screen.getByTestId('nomad-page-server-panel')).toBeInTheDocument();
      expect(screen.getByLabelText('nomadNetwork.expandNodeList')).toHaveFocus();
      await user.click(screen.getByLabelText('nomadNetwork.expandNodeList'));
      const list = screen.getByRole('complementary');
      expect(within(list).getByRole('radio', { name: 'nomadNetwork.myPagesTab' })).toHaveFocus();
      await user.keyboard('{Home}');
      expect(screen.getByRole('searchbox')).toHaveValue('topics');
      hydrateAxeThemeColors(document.documentElement);
      expect(await axe(container)).toHaveNoViolations();
    },
  );

  it.each(['linux', 'darwin', 'win32'] as const)(
    'keeps external navigation and close behavior after resizing on %s',
    async (platform) => {
      vi.mocked(window.electronAPI.getPlatform).mockReturnValue(platform);
      let compact = false;
      const listeners = new Set<() => void>();
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        writable: true,
        value: (query: string) => ({
          matches: compact && query === '(max-width: 767px)',
          media: query,
          addEventListener: (_event: string, listener: () => void) => listeners.add(listener),
          removeEventListener: (_event: string, listener: () => void) => listeners.delete(listener),
        }),
      });
      const user = userEvent.setup();
      render(<NomadNetworkPanel />);
      for (let pass = 0; pass < 3; pass += 1) {
        act(() => {
          compact = true;
          listeners.forEach((listener) => {
            listener();
          });
        });
        expect(screen.getByRole('searchbox')).toBeVisible();
        await act(async () => {
          await useNomadPageViewerStore.getState().loadPage('abc1234567890', '/page/other.mu');
        });
        expect(screen.getByLabelText('nomadNetwork.urlBarAria')).toBeVisible();
        expect(screen.getByLabelText('nomadNetwork.expandNodeList')).toHaveFocus();
        await user.click(screen.getByLabelText('nomadNetwork.expandNodeList'));
        act(() => {
          useNomadPageViewerStore.getState().closeViewer();
        });
        expect(screen.getByRole('searchbox')).toBeVisible();
        expect(screen.getByLabelText('nomadNetwork.urlBarAria')).not.toBeVisible();
        act(() => {
          compact = false;
          listeners.forEach((listener) => {
            listener();
          });
        });
      }
    },
  );

  it('shows empty-state URL entry before a node is selected', async () => {
    render(<NomadNetworkPanel />);

    const hint = screen.getByText('nomadNetwork.enterUrlHint');
    expect(hint).toBeInTheDocument();
    expect(screen.getByLabelText('nomadNetwork.urlBarAria')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'nomadNetwork.goToUrl' })).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'nomadNetwork.closeViewer' }),
    ).not.toBeInTheDocument();

    // Scope to the empty-state paste UI (panel chrome tabs are outside a tablist).
    const emptyState = hint.closest('div');
    expect(emptyState).toBeTruthy();
    hydrateAxeThemeColors(emptyState!);
    expect(await axe(emptyState!)).toHaveNoViolations();
  });

  it('opens a pasted absolute Nomad URL without a listed node', async () => {
    const user = userEvent.setup();
    const hash = '53819f99223ed8a5676b5900d285eb3f';
    const fetchNomadPage = vi.fn().mockResolvedValue({
      ok: true,
      content: 'pasted page',
      content_type: 'text/plain',
    });
    useNomadNetworkStore.setState({
      nodes: new Map(),
      fetchNomadPage,
    });

    render(<NomadNetworkPanel />);
    const urlBar = screen.getByLabelText('nomadNetwork.urlBarAria');
    await user.clear(urlBar);
    await user.type(urlBar, `${hash}:/page/index.mu`);
    await user.click(screen.getByRole('button', { name: 'nomadNetwork.goToUrl' }));

    await waitFor(() => {
      expect(fetchNomadPage).toHaveBeenCalledWith(
        hash,
        '/page/index.mu',
        undefined,
        expect.objectContaining({ requestId: expect.any(String) }),
      );
    });
    expect(screen.getByText(hash.slice(0, 16))).toBeInTheDocument();
    expect(screen.getByLabelText('nomadNetwork.urlBarAria')).toHaveValue(`${hash}:/page/index.mu`);
    expect(screen.getByText('pasted page')).toBeInTheDocument();
  });

  it('submits multi-variable forum thread URL bar destinations with cat and thread', async () => {
    const user = userEvent.setup();
    const hash = '9ce92808be498e9e05590ff27cbfdfe4';
    const destination = `${hash}:/page/forum/thread.mu\`cat=general|thread=rns-161-released`;
    const fetchNomadPage = vi.fn().mockResolvedValue({
      ok: true,
      content: '`!Forum Thread:`!',
      content_type: 'micron',
    });
    useNomadNetworkStore.setState({
      nodes: new Map(),
      fetchNomadPage,
    });

    render(<NomadNetworkPanel />);
    const urlBar = screen.getByLabelText('nomadNetwork.urlBarAria');
    await user.clear(urlBar);
    await user.type(urlBar, destination);
    await user.click(screen.getByRole('button', { name: 'nomadNetwork.goToUrl' }));

    await waitFor(() => {
      expect(fetchNomadPage).toHaveBeenCalledWith(
        hash,
        '/page/forum/thread.mu',
        {
          var_cat: 'general',
          var_thread: 'rns-161-released',
        },
        expect.objectContaining({ requestId: expect.any(String) }),
      );
    });
    expect(screen.getByLabelText('nomadNetwork.urlBarAria')).toHaveValue(destination);
  });

  it('shows invalid URL error from empty-state paste without opening viewer', async () => {
    const user = userEvent.setup();
    const fetchNomadPage = vi.fn();
    useNomadNetworkStore.setState({ fetchNomadPage });

    render(<NomadNetworkPanel />);
    const urlBar = screen.getByLabelText('nomadNetwork.urlBarAria');
    await user.type(urlBar, 'not-a-nomad-url');
    await user.click(screen.getByRole('button', { name: 'nomadNetwork.goToUrl' }));

    expect(fetchNomadPage).not.toHaveBeenCalled();
    expect(screen.getByText('nomadNetwork.pageFailed')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'nomadNetwork.closeViewer' }),
    ).not.toBeInTheDocument();
  });

  it('rejects relative path paste when no page is open', async () => {
    const user = userEvent.setup();
    const fetchNomadPage = vi.fn();
    useNomadNetworkStore.setState({ fetchNomadPage });

    render(<NomadNetworkPanel />);
    const urlBar = screen.getByLabelText('nomadNetwork.urlBarAria');
    await user.type(urlBar, ':/page/other.mu');
    await user.click(screen.getByRole('button', { name: 'nomadNetwork.goToUrl' }));

    expect(fetchNomadPage).not.toHaveBeenCalled();
    expect(screen.getByText('nomadNetwork.pageFailed')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'nomadNetwork.closeViewer' }),
    ).not.toBeInTheDocument();
  });

  it('sorts announces by last heard by default and by hops when selected', async () => {
    const user = userEvent.setup();
    useNomadNetworkStore.setState({
      nodes: new Map([
        [
          'old',
          {
            destination_hash: 'oldhash0001',
            display_name: 'Older Node',
            favorited: false,
            last_seen: 100,
            hops: 1,
          },
        ],
        [
          'new',
          {
            destination_hash: 'newhash0001',
            display_name: 'Newer Node',
            favorited: false,
            last_seen: 300,
            hops: 5,
          },
        ],
      ]),
    });
    render(<NomadNetworkPanel />);

    await user.click(screen.getByRole('radio', { name: 'nomadNetwork.announces' }));

    const openButtons = screen.getAllByRole('button', { name: 'nomadNetwork.openNode' });
    // Default sort: last heard desc → newest first
    expect(openButtons[0]).toHaveTextContent('Newer Node');
    expect(openButtons[1]).toHaveTextContent('Older Node');

    await user.click(screen.getByRole('button', { name: 'nomadNetwork.sortByHopsAsc' }));

    const afterHops = screen.getAllByRole('button', { name: 'nomadNetwork.openNode' });
    // Hops asc → closest first (Older has 1 hop)
    expect(afterHops[0]).toHaveTextContent('Older Node');
    expect(afterHops[1]).toHaveTextContent('Newer Node');
    expect(localStorage.getItem('mesh-client:nomadNodeSort')).toBe(
      JSON.stringify({ key: 'hops', dir: 'asc' }),
    );

    hydrateAxeThemeColors(document.documentElement);
    const sortToolbar = screen.getByRole('toolbar', { name: 'nomadNetwork.sortToolbar' });
    expect(await axe(sortToolbar)).toHaveNoViolations();
  });

  it('shows My Pages hosting panel and hides search when selected', async () => {
    const user = userEvent.setup();
    render(<NomadNetworkPanel />);

    expect(screen.queryByTestId('nomad-page-server-panel')).not.toBeInTheDocument();
    await user.click(screen.getByRole('radio', { name: 'nomadNetwork.myPagesTab' }));

    expect(screen.getByRole('radio', { name: 'nomadNetwork.myPagesTab' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    expect(screen.getByTestId('nomad-page-server-panel')).toHaveAttribute('data-active', 'true');
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument();
    expect(screen.queryByText('TOPICS! The Nomad Forum')).not.toBeInTheDocument();
  });

  it('preview from My Pages switches to announces and refreshes', async () => {
    const user = userEvent.setup();
    const refreshFromSidecar = vi.fn().mockResolvedValue(undefined);
    const fetchNomadPage = vi.fn().mockResolvedValue({ ok: true, content: 'hosted' });
    useNomadNetworkStore.setState({ refreshFromSidecar, fetchNomadPage });

    render(<NomadNetworkPanel />);
    await user.click(screen.getByRole('radio', { name: 'nomadNetwork.myPagesTab' }));
    await user.click(screen.getByRole('button', { name: 'preview-hosted' }));

    expect(screen.getByRole('radio', { name: 'nomadNetwork.announces' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await waitFor(() => {
      expect(refreshFromSidecar).toHaveBeenCalled();
    });
    await waitFor(() => {
      expect(fetchNomadPage).toHaveBeenCalled();
    });
  });

  it('renders formatted micron page content', async () => {
    const user = userEvent.setup();
    const fetchNomadPage = vi.fn().mockResolvedValue({
      ok: true,
      content: '`!Hello Nomad:`!\n`[More`:/page/other.mu`]',
      content_type: 'micron',
    });
    useNomadNetworkStore.setState({
      fetchNomadPage,
      nodes: new Map([
        [
          'abc1234567890',
          {
            destination_hash: 'abc1234567890',
            display_name: 'Test Node',
            favorited: false,
          },
        ],
      ]),
    });

    render(<NomadNetworkPanel />);
    await openAnnouncesNode(user);

    await waitFor(() => {
      const micronRoot = document.querySelector('.nomad-micron-page');
      expect(micronRoot?.textContent).toContain('Hello Nomad');
    });
    const micronRoot = document.querySelector('.nomad-micron-page')!;
    const internalLink = micronRoot.querySelector('[data-action="openNode"]');
    expect(internalLink?.textContent).toContain('More');
  });

  it('calls toggleFavorite when star is clicked', async () => {
    const user = userEvent.setup();
    const toggleFavorite = vi.fn().mockResolvedValue(true);
    useNomadNetworkStore.setState({
      toggleFavorite,
      nodes: new Map([
        [
          'abc1234567890',
          {
            destination_hash: 'abc1234567890',
            display_name: 'TOPICS! The Nomad Forum',
            favorited: true,
          },
        ],
      ]),
    });

    render(<NomadNetworkPanel />);
    await user.click(screen.getByRole('button', { name: 'nomadNetwork.toggleFavorite' }));

    expect(toggleFavorite).toHaveBeenCalledWith('abc1234567890', false);
  });

  it('calls onOpenDm when Message button is clicked', async () => {
    const user = userEvent.setup();
    const onOpenDm = vi.fn();
    isReticulumSidecarRunning.mockResolvedValue(true);
    const fetchNomadPage = vi.fn().mockResolvedValue({
      ok: true,
      content: 'hello',
      content_type: 'text/plain',
    });
    useNomadNetworkStore.setState({
      fetchNomadPage,
      nodes: new Map([
        [
          'abc1234567890abcdef1234567890ab',
          {
            destination_hash: 'abc1234567890abcdef1234567890ab',
            display_name: 'Test Node',
            favorited: false,
          },
        ],
      ]),
    });

    render(<NomadNetworkPanel onOpenDm={onOpenDm} />);
    await openAnnouncesNode(user);

    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: 'nomadNetwork.sendMessageAria' }),
      ).toBeInTheDocument();
    });
    await user.click(screen.getByRole('button', { name: 'nomadNetwork.sendMessageAria' }));
    expect(onOpenDm).toHaveBeenCalledWith('abc1234567890abcdef1234567890ab');
  });

  it('uses page cache on second load of the same address', async () => {
    const user = userEvent.setup();
    const fetchNomadPage = vi.fn().mockResolvedValue({
      ok: true,
      content: '`!Hello Nomad:`!\n`[More`:/page/other.mu`]',
      content_type: 'micron',
    });
    useNomadNetworkStore.setState({
      fetchNomadPage,
      nodes: new Map([
        [
          'abc1234567890',
          {
            destination_hash: 'abc1234567890',
            display_name: 'Test Node',
            favorited: false,
          },
        ],
      ]),
    });

    render(<NomadNetworkPanel />);
    await openAnnouncesNode(user);
    await waitFor(() => {
      expect(document.querySelector('.nomad-micron-page')?.textContent).toContain('Hello Nomad');
    });
    const callsAfterFirstLoad = fetchNomadPage.mock.calls.length;

    await user.click(screen.getByRole('button', { name: 'nomadNetwork.homePage' }));
    await waitFor(() => {
      expect(document.querySelector('.nomad-micron-page')?.textContent).toContain('Hello Nomad');
    });
    // Session cache must satisfy home navigation without another wire fetch.
    expect(fetchNomadPage).toHaveBeenCalledTimes(callsAfterFirstLoad);
  });

  it('reload bypasses cache and refetches', async () => {
    const user = userEvent.setup();
    const fetchNomadPage = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        content: '`!Hello Nomad:`!',
        content_type: 'micron',
      })
      .mockResolvedValueOnce({
        ok: true,
        content: '`!Reloaded:`!',
        content_type: 'micron',
      });
    useNomadNetworkStore.setState({
      fetchNomadPage,
      nodes: new Map([
        [
          'abc1234567890',
          {
            destination_hash: 'abc1234567890',
            display_name: 'Test Node',
            favorited: false,
          },
        ],
      ]),
    });

    render(<NomadNetworkPanel />);
    await openAnnouncesNode(user);
    await waitFor(() => {
      expect(document.querySelector('.nomad-micron-page')?.textContent).toContain('Hello Nomad');
    });
    await user.click(screen.getByRole('button', { name: 'nomadNetwork.reloadPage' }));
    await waitFor(() => {
      expect(document.querySelector('.nomad-micron-page')?.textContent).toContain('Reloaded');
    });
    expect(fetchNomadPage).toHaveBeenCalledTimes(2);
  });

  it('clear browser caches empties page and image LRUs', async () => {
    const user = userEvent.setup();

    setNomadPageCache({ hash: 'abc1234567890', path: '/page/index.mu' }, { content: 'cached' });
    setNomadImageCache(
      { hash: 'abc1234567890', mediaPath: '/media/demo.webp' },
      { content_base64: 'aGVsbG8=' },
    );
    expect(nomadPageCacheSizeForTests()).toBe(1);
    expect(nomadImageCacheSizeForTests()).toBe(1);

    useNomadNetworkStore.setState({
      fetchNomadPage: vi.fn().mockResolvedValue({
        ok: true,
        content: '`!Hello Nomad:`!',
        content_type: 'micron',
      }),
      nodes: new Map([
        [
          'abc1234567890',
          {
            destination_hash: 'abc1234567890',
            display_name: 'Test Node',
            favorited: false,
          },
        ],
      ]),
    });

    render(<NomadNetworkPanel />);
    await openAnnouncesNode(user);
    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: 'nomadNetwork.clearBrowserCaches' }),
      ).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: 'nomadNetwork.clearBrowserCaches' }));
    expect(nomadPageCacheSizeForTests()).toBe(0);
    expect(nomadImageCacheSizeForTests()).toBe(0);
    expect(addToast).toHaveBeenCalledWith('nomadNetwork.clearedBrowserCaches', 'success');
  });

  it('fetches distinct content for same path with different requestData', async () => {
    const user = userEvent.setup();
    const fetchNomadPage = vi
      .fn()
      .mockImplementation((_hash: string, path: string, requestData?: Record<string, string>) => {
        if (path === '/page/index.mu') {
          return {
            ok: true,
            content:
              '`[Thread A`:/page/forum/thread.mu`thread_id=aaa]`\n`[Thread B`:/page/forum/thread.mu`thread_id=bbb]`',
            content_type: 'micron',
          };
        }
        if (path === '/page/forum/thread.mu' && requestData?.var_thread_id === 'aaa') {
          return { ok: true, content: '`!Thread A body:`!', content_type: 'micron' };
        }
        if (path === '/page/forum/thread.mu' && requestData?.var_thread_id === 'bbb') {
          return { ok: true, content: '`!Thread B body:`!', content_type: 'micron' };
        }
        return { ok: false, error: 'Invalid thread.' };
      });
    useNomadNetworkStore.setState({
      fetchNomadPage,
      nodes: new Map([
        [
          'abc1234567890',
          {
            destination_hash: 'abc1234567890',
            display_name: 'Forum Node',
            favorited: false,
          },
        ],
      ]),
    });

    render(<NomadNetworkPanel />);
    await openAnnouncesNode(user);
    await waitFor(() => {
      expect(document.querySelector('.nomad-micron-page')?.textContent).toContain('Thread A');
    });

    const links = () =>
      Array.from(document.querySelectorAll('.nomad-micron-page [data-action="openNode"]'));

    await user.click(links().find((el) => el.textContent?.includes('Thread A'))!);
    await waitFor(() => {
      expect(document.querySelector('.nomad-micron-page')?.textContent).toContain('Thread A body');
    });
    expect(screen.getByLabelText('nomadNetwork.urlBarAria')).toHaveValue(
      'abc1234567890:/page/forum/thread.mu`thread_id=aaa',
    );
    expect(fetchNomadPage).toHaveBeenCalledWith(
      'abc1234567890',
      '/page/forum/thread.mu',
      {
        var_thread_id: 'aaa',
      },
      expect.objectContaining({ requestId: expect.any(String) }),
    );

    await user.click(screen.getByRole('button', { name: 'nomadNetwork.homePage' }));
    await waitFor(() => {
      expect(document.querySelector('.nomad-micron-page')?.textContent).toContain('Thread B');
    });

    await user.click(links().find((el) => el.textContent?.includes('Thread B'))!);
    await waitFor(() => {
      expect(document.querySelector('.nomad-micron-page')?.textContent).toContain('Thread B body');
    });
    expect(screen.getByLabelText('nomadNetwork.urlBarAria')).toHaveValue(
      'abc1234567890:/page/forum/thread.mu`thread_id=bbb',
    );
    expect(fetchNomadPage).toHaveBeenCalledWith(
      'abc1234567890',
      '/page/forum/thread.mu',
      {
        var_thread_id: 'bbb',
      },
      expect.objectContaining({ requestId: expect.any(String) }),
    );

    const threadFetches = fetchNomadPage.mock.calls.filter(
      (call) => call[1] === '/page/forum/thread.mu',
    );
    expect(threadFetches).toHaveLength(2);

    await user.click(screen.getByRole('button', { name: 'nomadNetwork.reloadPage' }));
    await waitFor(() => {
      expect(document.querySelector('.nomad-micron-page')?.textContent).toContain('Thread B body');
    });
    const reloadCalls = fetchNomadPage.mock.calls.filter(
      (call) => call[1] === '/page/forum/thread.mu' && call[2]?.var_thread_id === 'bbb',
    );
    expect(reloadCalls.length).toBeGreaterThanOrEqual(2);
  });

  it('navigates back without refetching when page is cached', async () => {
    const user = userEvent.setup();
    const fetchNomadPage = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        content: '`!Hello Nomad:`!\n`[Other`:/page/other.mu`]',
        content_type: 'micron',
      })
      .mockResolvedValueOnce({
        ok: true,
        content: '`!Other Page:`!',
        content_type: 'micron',
      });
    useNomadNetworkStore.setState({
      fetchNomadPage,
      nodes: new Map([
        [
          'abc1234567890',
          {
            destination_hash: 'abc1234567890',
            display_name: 'Test Node',
            favorited: false,
          },
        ],
      ]),
    });

    render(<NomadNetworkPanel />);
    await openAnnouncesNode(user);
    await waitFor(() => {
      expect(document.querySelector('.nomad-micron-page')?.textContent).toContain('Hello Nomad');
    });

    const micronRoot = document.querySelector('.nomad-micron-page')!;
    const internalLink = micronRoot.querySelector('[data-action="openNode"]');
    expect(internalLink).toBeTruthy();
    await user.click(internalLink!);
    await waitFor(() => {
      expect(document.querySelector('.nomad-micron-page')?.textContent).toContain('Other Page');
    });

    const backButton = screen.getByRole('button', { name: 'nomadNetwork.back' });
    expect(backButton).toBeEnabled();
    await user.click(backButton);
    await waitFor(() => {
      expect(document.querySelector('.nomad-micron-page')?.textContent).toContain('Hello Nomad');
    });
    expect(fetchNomadPage).toHaveBeenCalledTimes(2);
  });

  it('resets to favourites when becoming active without an open page', async () => {
    const user = userEvent.setup();

    function Harness() {
      const [isActive, setIsActive] = useState(true);
      return (
        <>
          <button
            type="button"
            onClick={() => {
              setIsActive((prev) => !prev);
            }}
          >
            toggle-active
          </button>
          <NomadNetworkPanel isActive={isActive} />
        </>
      );
    }

    render(<Harness />);
    await user.click(screen.getByRole('radio', { name: 'nomadNetwork.announces' }));
    expect(screen.getByRole('radio', { name: 'nomadNetwork.announces' })).toHaveAttribute(
      'aria-checked',
      'true',
    );

    await user.click(screen.getByRole('button', { name: 'toggle-active' }));
    await user.click(screen.getByRole('button', { name: 'toggle-active' }));

    expect(screen.getByRole('radio', { name: 'nomadNetwork.favourites' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    expect(screen.getByRole('radio', { name: 'nomadNetwork.announces' })).toHaveAttribute(
      'aria-checked',
      'false',
    );
  });

  it('keeps announces tab when becoming active with an open page', async () => {
    const user = userEvent.setup();
    const fetchNomadPage = vi.fn().mockResolvedValue({
      ok: true,
      content: 'hello',
      content_type: 'text/plain',
    });
    useNomadNetworkStore.setState({
      fetchNomadPage,
      nodes: new Map([
        [
          'def1234567890',
          {
            destination_hash: 'def1234567890',
            display_name: 'Announce only',
            favorited: false,
          },
        ],
      ]),
    });

    function Harness() {
      const [isActive, setIsActive] = useState(true);
      return (
        <>
          <button
            type="button"
            onClick={() => {
              setIsActive((prev) => !prev);
            }}
          >
            toggle-active
          </button>
          <NomadNetworkPanel isActive={isActive} />
        </>
      );
    }

    render(<Harness />);
    await user.click(screen.getByRole('radio', { name: 'nomadNetwork.announces' }));
    await user.click(screen.getByRole('button', { name: 'nomadNetwork.openNode' }));
    await waitFor(() => {
      expect(document.querySelector('.nomad-micron-page')?.textContent).toContain('hello');
    });

    await user.click(screen.getByRole('button', { name: 'toggle-active' }));
    await user.click(screen.getByRole('button', { name: 'toggle-active' }));

    expect(screen.getByRole('radio', { name: 'nomadNetwork.announces' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    expect(document.querySelector('.nomad-micron-page')?.textContent).toContain('hello');
  });

  it('collapses node list and persists preference', async () => {
    localStorage.removeItem('mesh-client:nomadNodeListCollapsed');
    const user = userEvent.setup();
    render(<NomadNetworkPanel />);

    expect(screen.getByRole('searchbox')).toBeInTheDocument();
    await user.click(screen.getByLabelText('nomadNetwork.collapseNodeList'));

    expect(localStorage.getItem('mesh-client:nomadNodeListCollapsed')).toBe('true');
    expect(screen.getByLabelText('nomadNetwork.expandNodeList')).toBeInTheDocument();
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument();
    expect(
      screen.queryByRole('radio', { name: 'nomadNetwork.favourites' }),
    ).not.toBeInTheDocument();
    expect(screen.queryByLabelText('nomadNetwork.openNode')).not.toBeInTheDocument();
    expect(screen.getByLabelText('nomadNetwork.expandNodeList')).toHaveFocus();
  });

  it('reopens the hidden node list before opening a node', async () => {
    localStorage.setItem('mesh-client:nomadNodeListCollapsed', 'true');
    const user = userEvent.setup();
    const fetchNomadPage = vi.fn().mockResolvedValue({
      ok: true,
      content: '`!Collapsed browse:`!',
      content_type: 'micron',
    });
    useNomadNetworkStore.setState({
      fetchNomadPage,
      nodes: new Map([
        [
          'abc1234567890',
          {
            destination_hash: 'abc1234567890',
            display_name: 'TOPICS! The Nomad Forum',
            favorited: true,
          },
        ],
      ]),
    });

    render(<NomadNetworkPanel />);
    await user.click(screen.getByLabelText('nomadNetwork.expandNodeList'));
    await user.click(screen.getByLabelText('nomadNetwork.openNode'));

    await waitFor(() => {
      expect(document.querySelector('.nomad-micron-page')?.textContent).toContain(
        'Collapsed browse',
      );
    });
  });

  it('keeps page content in a dual-axis scroll shell like Rooms', async () => {
    localStorage.removeItem('mesh-client:nomadNodeListCollapsed');
    const user = userEvent.setup();
    const fetchNomadPage = vi.fn().mockResolvedValue({
      ok: true,
      content: '`!Hello Nomad:`!',
      content_type: 'micron',
    });
    useNomadNetworkStore.setState({
      fetchNomadPage,
      nodes: new Map([
        [
          'abc1234567890',
          {
            destination_hash: 'abc1234567890',
            display_name: 'Test Node',
            favorited: false,
          },
        ],
      ]),
    });

    render(
      <div className="flex flex-col" style={{ height: '600px' }}>
        <NomadNetworkPanel />
      </div>,
    );
    await openAnnouncesNode(user);

    await waitFor(() => {
      expect(screen.getByTestId('nomad-page-scroll')).toBeInTheDocument();
    });

    const scroll = screen.getByTestId('nomad-page-scroll');
    expect(scroll).toHaveClass('nomad-page-scroll', 'overflow-auto');
    expect(scroll.parentElement).toHaveClass('min-h-0', 'min-w-0', 'flex-1');
  });

  it('defaults to fit-width and toggles/persists open width', async () => {
    localStorage.removeItem('mesh-client:nomadPageFitWidth');
    const user = userEvent.setup();
    const fetchNomadPage = vi.fn().mockResolvedValue({
      ok: true,
      content: '`!Hello Nomad:`!',
      content_type: 'micron',
    });
    useNomadNetworkStore.setState({
      fetchNomadPage,
      nodes: new Map([
        [
          'abc1234567890',
          {
            destination_hash: 'abc1234567890',
            display_name: 'Test Node',
            favorited: false,
          },
        ],
      ]),
    });

    render(<NomadNetworkPanel onOpenDm={vi.fn()} />);
    await openAnnouncesNode(user);

    await waitFor(() => {
      expect(document.querySelector('.nomad-micron-page')).toHaveClass(
        'nomad-micron-page--fit-width',
      );
    });

    const toggle = screen.getByLabelText('nomadNetwork.openWidth');
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    expect(toggle).toHaveAttribute('title', 'nomadNetwork.openWidth');
    expect(screen.getByRole('button', { name: 'nomadNetwork.back' })).toHaveAttribute(
      'title',
      'nomadNetwork.back',
    );
    expect(screen.getByRole('button', { name: 'nomadNetwork.reloadPage' })).toHaveAttribute(
      'title',
      'nomadNetwork.reloadPage',
    );
    expect(screen.getByRole('button', { name: 'nomadNetwork.clearBrowserCaches' })).toHaveAttribute(
      'title',
      'nomadNetwork.clearBrowserCachesHint',
    );
    expect(screen.getByRole('button', { name: 'nomadNetwork.sendMessageAria' })).toHaveAttribute(
      'title',
      'nomadNetwork.sendMessageAria',
    );
    expect(screen.getByRole('button', { name: 'nomadNetwork.forward' })).toHaveAttribute(
      'title',
      'nomadNetwork.forward',
    );
    expect(screen.getByRole('button', { name: 'nomadNetwork.homePage' })).toHaveAttribute(
      'title',
      'nomadNetwork.homePage',
    );
    expect(screen.getByRole('button', { name: 'nomadNetwork.showSource' })).toHaveAttribute(
      'title',
      'nomadNetwork.showSource',
    );
    expect(screen.getByRole('button', { name: 'nomadNetwork.closeViewer' })).toHaveAttribute(
      'title',
      'nomadNetwork.closeViewer',
    );
    await user.click(toggle);

    expect(localStorage.getItem('mesh-client:nomadPageFitWidth')).toBe('false');
    expect(document.querySelector('.nomad-micron-page')).not.toHaveClass(
      'nomad-micron-page--fit-width',
    );
    expect(screen.getByLabelText('nomadNetwork.fitWidth')).toHaveAttribute('aria-pressed', 'false');
  });

  it('restores open-width preference from localStorage', async () => {
    localStorage.setItem('mesh-client:nomadPageFitWidth', 'false');
    const user = userEvent.setup();
    const fetchNomadPage = vi.fn().mockResolvedValue({
      ok: true,
      content: '`!Hello Nomad:`!',
      content_type: 'micron',
    });
    useNomadNetworkStore.setState({
      fetchNomadPage,
      nodes: new Map([
        [
          'abc1234567890',
          {
            destination_hash: 'abc1234567890',
            display_name: 'Test Node',
            favorited: false,
          },
        ],
      ]),
    });

    render(<NomadNetworkPanel />);
    await openAnnouncesNode(user);

    await waitFor(() => {
      expect(document.querySelector('.nomad-micron-page')).toBeTruthy();
    });
    expect(document.querySelector('.nomad-micron-page')).not.toHaveClass(
      'nomad-micron-page--fit-width',
    );
    expect(screen.getByLabelText('nomadNetwork.fitWidth')).toHaveAttribute('aria-pressed', 'false');
  });

  it('auto-retries once after path_timeout with forcePathRefresh and renders on success', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { restore } = mockConsoleWarn();
    try {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const fetchNomadPage = vi
        .fn()
        .mockResolvedValueOnce({ ok: false, error: 'path_timeout' })
        .mockResolvedValueOnce({
          ok: true,
          content: '>>>hello after retry',
          content_type: 'micron',
        });
      useNomadNetworkStore.setState({
        nodes: new Map([
          [
            'abc1234567890',
            {
              destination_hash: 'abc1234567890',
              display_name: 'Retry Node',
              favorited: false,
              last_seen: 100,
              hops: 3,
            },
          ],
        ]),
        fetchNomadPage,
      });

      render(<NomadNetworkPanel />);
      await openAnnouncesNode(user);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(NOMAD_PAGE_FETCH_DEBOUNCE_MS);
      });
      await waitFor(() => {
        expect(fetchNomadPage).toHaveBeenCalledTimes(1);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(NOMAD_PAGE_FETCH_RETRY_SETTLE_MS);
      });
      await waitFor(() => {
        expect(fetchNomadPage).toHaveBeenCalledTimes(2);
        expect(document.querySelector('.nomad-micron-page')).toBeTruthy();
      });
      expect(fetchNomadPage).toHaveBeenNthCalledWith(
        1,
        'abc1234567890',
        '/page/index.mu',
        undefined,
        expect.objectContaining({ requestId: expect.any(String) }),
      );
      expect(fetchNomadPage).toHaveBeenNthCalledWith(
        2,
        'abc1234567890',
        '/page/index.mu',
        undefined,
        expect.objectContaining({ forcePathRefresh: true, requestId: expect.any(String) }),
      );
      expect(screen.queryByText(/nomadNetwork.pageFailed/)).not.toBeInTheDocument();
    } finally {
      restore();
      vi.useRealTimers();
    }
  });

  it('does not auto-retry RF link_timeout (shows error after one fetch)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { restore } = mockConsoleWarn();
    try {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const fetchNomadPage = vi
        .fn()
        .mockResolvedValue({ ok: false, error: 'link_timeout', egress: 'rf' });
      useNomadNetworkStore.setState({
        nodes: new Map([
          [
            'abc1234567890',
            {
              destination_hash: 'abc1234567890',
              display_name: 'Fail Node',
              favorited: false,
              last_seen: 100,
              hops: 3,
            },
          ],
        ]),
        fetchNomadPage,
      });

      render(<NomadNetworkPanel />);
      await openAnnouncesNode(user);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(NOMAD_PAGE_FETCH_DEBOUNCE_MS);
      });
      await waitFor(() => {
        expect(fetchNomadPage).toHaveBeenCalledTimes(1);
        expect(screen.getByText(/nomadNetwork.pageFailed/)).toBeInTheDocument();
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(NOMAD_PAGE_FETCH_RETRY_SETTLE_MS);
      });
      expect(fetchNomadPage).toHaveBeenCalledTimes(1);
    } finally {
      restore();
      vi.useRealTimers();
    }
  });

  it('auto-retries TCP link_timeout once with forcePathRefresh', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { restore } = mockConsoleWarn();
    try {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const fetchNomadPage = vi
        .fn()
        .mockResolvedValueOnce({ ok: false, error: 'link_timeout', egress: 'tcp' })
        .mockResolvedValueOnce({
          ok: true,
          content: '>>>hello after tcp retry',
          content_type: 'micron',
          egress: 'tcp',
        });
      useNomadNetworkStore.setState({
        nodes: new Map([
          [
            'abc1234567890',
            {
              destination_hash: 'abc1234567890',
              display_name: 'TTP Node',
              favorited: false,
              last_seen: 100,
              hops: 1,
            },
          ],
        ]),
        fetchNomadPage,
      });

      render(<NomadNetworkPanel />);
      await openAnnouncesNode(user);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(NOMAD_PAGE_FETCH_DEBOUNCE_MS);
      });
      await waitFor(() => {
        expect(fetchNomadPage).toHaveBeenCalledTimes(1);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(NOMAD_PAGE_FETCH_RETRY_SETTLE_MS);
      });
      await waitFor(() => {
        expect(fetchNomadPage).toHaveBeenCalledTimes(2);
        expect(document.querySelector('.nomad-micron-page')).toBeTruthy();
      });
      expect(fetchNomadPage).toHaveBeenNthCalledWith(
        2,
        'abc1234567890',
        '/page/index.mu',
        undefined,
        expect.objectContaining({ forcePathRefresh: true, requestId: expect.any(String) }),
      );
    } finally {
      restore();
      vi.useRealTimers();
    }
  });

  it('announce reload after TCP link_timeout uses forcePathRefresh', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { restore } = mockConsoleWarn();
    try {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const fetchNomadPage = vi
        .fn()
        .mockResolvedValueOnce({ ok: false, error: 'link_timeout', egress: 'tcp' })
        .mockResolvedValueOnce({ ok: false, error: 'link_timeout', egress: 'tcp' })
        .mockResolvedValueOnce({
          ok: true,
          content: '>>>hello after announce',
          content_type: 'micron',
          egress: 'tcp',
        });
      useNomadNetworkStore.setState({
        nodes: new Map([
          [
            'abc1234567890',
            {
              destination_hash: 'abc1234567890',
              display_name: 'TTP Node',
              favorited: false,
              last_seen: 100,
              hops: 1,
            },
          ],
        ]),
        fetchNomadPage,
      });

      render(<NomadNetworkPanel />);
      await openAnnouncesNode(user);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(NOMAD_PAGE_FETCH_DEBOUNCE_MS);
      });
      await waitFor(() => {
        expect(fetchNomadPage).toHaveBeenCalledTimes(1);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(NOMAD_PAGE_FETCH_RETRY_SETTLE_MS);
      });
      await waitFor(() => {
        expect(fetchNomadPage).toHaveBeenCalledTimes(2);
        expect(screen.getByText(/nomadNetwork.pageFailed/)).toBeInTheDocument();
      });

      act(() => {
        useNomadNetworkStore.setState({
          nodes: new Map([
            [
              'abc1234567890',
              {
                destination_hash: 'abc1234567890',
                display_name: 'TTP Node',
                favorited: false,
                last_seen: 200,
                hops: 1,
              },
            ],
          ]),
        });
      });

      await waitFor(() => {
        expect(fetchNomadPage).toHaveBeenCalledTimes(3);
        expect(document.querySelector('.nomad-micron-page')).toBeTruthy();
      });
      expect(fetchNomadPage).toHaveBeenNthCalledWith(
        3,
        'abc1234567890',
        '/page/index.mu',
        undefined,
        expect.objectContaining({ forcePathRefresh: true, requestId: expect.any(String) }),
      );
    } finally {
      restore();
      vi.useRealTimers();
    }
  });

  it('shows page error once when both path_timeout fetch attempts fail', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { restore } = mockConsoleWarn();
    try {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const fetchNomadPage = vi
        .fn()
        .mockResolvedValueOnce({ ok: false, error: 'path_timeout' })
        .mockResolvedValueOnce({ ok: false, error: 'path_timeout' });
      useNomadNetworkStore.setState({
        nodes: new Map([
          [
            'abc1234567890',
            {
              destination_hash: 'abc1234567890',
              display_name: 'Fail Node',
              favorited: false,
              last_seen: 100,
              hops: 3,
            },
          ],
        ]),
        fetchNomadPage,
      });

      render(<NomadNetworkPanel />);
      await openAnnouncesNode(user);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(NOMAD_PAGE_FETCH_DEBOUNCE_MS);
      });
      await waitFor(() => {
        expect(fetchNomadPage).toHaveBeenCalledTimes(1);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(NOMAD_PAGE_FETCH_RETRY_SETTLE_MS);
      });
      await waitFor(() => {
        expect(fetchNomadPage).toHaveBeenCalledTimes(2);
        expect(screen.getByText(/nomadNetwork.pageFailed/)).toBeInTheDocument();
      });
    } finally {
      restore();
      vi.useRealTimers();
    }
  });

  it('reloads once after announce refresh while a retryable error is showing', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { restore } = mockConsoleWarn();
    try {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const fetchNomadPage = vi
        .fn()
        .mockResolvedValueOnce({ ok: false, error: 'path_timeout' })
        .mockResolvedValueOnce({ ok: false, error: 'path_timeout' })
        .mockResolvedValueOnce({
          ok: true,
          content: '>>>hello after announce',
          content_type: 'micron',
        });
      useNomadNetworkStore.setState({
        nodes: new Map([
          [
            'abc1234567890',
            {
              destination_hash: 'abc1234567890',
              display_name: 'Stale Node',
              favorited: false,
              last_seen: 100,
              hops: 4,
            },
          ],
        ]),
        fetchNomadPage,
      });

      render(<NomadNetworkPanel />);
      await openAnnouncesNode(user);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(NOMAD_PAGE_FETCH_DEBOUNCE_MS);
      });
      await waitFor(() => {
        expect(fetchNomadPage).toHaveBeenCalledTimes(1);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(NOMAD_PAGE_FETCH_RETRY_SETTLE_MS);
      });
      await waitFor(() => {
        expect(fetchNomadPage).toHaveBeenCalledTimes(2);
        expect(screen.getByText(/nomadNetwork.pageFailed/)).toBeInTheDocument();
      });

      act(() => {
        useNomadNetworkStore.setState({
          nodes: new Map([
            [
              'abc1234567890',
              {
                destination_hash: 'abc1234567890',
                display_name: 'Stale Node',
                favorited: false,
                last_seen: 200,
                hops: 3,
              },
            ],
          ]),
        });
      });

      await waitFor(() => {
        expect(fetchNomadPage).toHaveBeenCalledTimes(3);
        expect(document.querySelector('.nomad-micron-page')).toBeTruthy();
      });
      expect(fetchNomadPage).toHaveBeenNthCalledWith(
        2,
        'abc1234567890',
        '/page/index.mu',
        undefined,
        expect.objectContaining({ forcePathRefresh: true, requestId: expect.any(String) }),
      );
      expect(fetchNomadPage).toHaveBeenNthCalledWith(
        3,
        'abc1234567890',
        '/page/index.mu',
        undefined,
        expect.objectContaining({ forcePathRefresh: true, requestId: expect.any(String) }),
      );

      act(() => {
        useNomadNetworkStore.setState({
          nodes: new Map([
            [
              'abc1234567890',
              {
                destination_hash: 'abc1234567890',
                display_name: 'Stale Node',
                favorited: false,
                last_seen: 300,
                hops: 2,
              },
            ],
          ]),
        });
      });

      await act(async () => {
        await vi.advanceTimersByTimeAsync(50);
      });
      expect(fetchNomadPage).toHaveBeenCalledTimes(3);
    } finally {
      restore();
      vi.useRealTimers();
    }
  });

  it('has no axe violations for stale-last-seen page error state', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { restore } = mockConsoleWarn();
    try {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const nowSec = Math.floor(Date.now() / 1000);
      const fetchNomadPage = vi.fn().mockResolvedValue({ ok: false, error: 'link_timeout' });
      useNomadNetworkStore.setState({
        nodes: new Map([
          [
            'abc1234567890',
            {
              destination_hash: 'abc1234567890',
              display_name: 'Stale Peer',
              favorited: false,
              last_seen: nowSec - 3 * 60 * 60,
              hops: 2,
            },
          ],
        ]),
        fetchNomadPage,
      });

      render(<NomadNetworkPanel />);
      await openAnnouncesNode(user);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(NOMAD_PAGE_FETCH_DEBOUNCE_MS);
      });
      await waitFor(() => {
        expect(screen.getByText(/nomadNetwork.staleLastSeenHint/)).toBeInTheDocument();
      });

      const staleHint = screen.getByText(/nomadNetwork.staleLastSeenHint/);
      hydrateAxeThemeColors(staleHint);
      expect(await axe(staleHint)).toHaveNoViolations();
    } finally {
      restore();
      vi.useRealTimers();
    }
  });

  describe('URL bar favourite', () => {
    const hash = '53819f99223ed8a5676b5900d285eb3f';

    async function openPastedUnlisted(user: ReturnType<typeof userEvent.setup>) {
      const urlBar = screen.getByLabelText('nomadNetwork.urlBarAria');
      await user.type(urlBar, `${hash}:/page/index.mu`);
      await user.click(screen.getByRole('button', { name: 'nomadNetwork.goToUrl' }));
      await screen.findByText('pasted page');
    }

    const originalProxyPost = window.electronAPI.reticulum.proxyPost;

    afterEach(() => {
      window.electronAPI.reticulum.proxyPost = originalProxyPost;
    });

    beforeEach(() => {
      isReticulumSidecarRunning.mockResolvedValue(true);
      useNomadNetworkStore.setState({
        nodes: new Map(),
        toggleFavorite: realToggleFavorite,
        setIdentify: vi.fn().mockResolvedValue(true),
        fetchNomadPage: vi.fn().mockResolvedValue({
          ok: true,
          content: 'pasted page',
          content_type: 'text/plain',
        }),
      });
    });

    it('favourites an unlisted node from the URL bar and lists it under Favourites', async () => {
      const user = userEvent.setup();
      const proxyPost = vi.fn().mockResolvedValue({ ok: true });
      window.electronAPI.reticulum.proxyPost = proxyPost;
      render(<NomadNetworkPanel />);
      await openPastedUnlisted(user);

      const star = screen.getByRole('button', { name: 'nomadNetwork.favoriteSiteAria' });
      expect(star).toHaveAttribute('aria-pressed', 'false');
      await waitFor(() => {
        expect(star).toBeEnabled();
      });
      await user.click(star);

      await waitFor(() => {
        expect(proxyPost).toHaveBeenCalledWith('/api/v1/nomadnetwork/nodes/favorite', {
          destination_hash: hash,
          favorited: true,
        });
      });
      await waitFor(() => {
        expect(
          screen.getByRole('button', { name: 'nomadNetwork.unfavoriteSiteAria' }),
        ).toHaveAttribute('aria-pressed', 'true');
      });
      expect(addToast).toHaveBeenCalledWith('nomadNetwork.favoriteAddedToast', 'info');
      expect(useNomadNetworkStore.getState().getNode(hash)?.favorited).toBe(true);
      expect(screen.getByRole('button', { name: 'nomadNetwork.openNode' })).toBeInTheDocument();
    });

    it('reverts the star and shows an error toast when the save fails', async () => {
      const user = userEvent.setup();
      mockConsoleWarn();
      const proxyPost = vi.fn().mockResolvedValue({ ok: false, error: 'disk_full' });
      window.electronAPI.reticulum.proxyPost = proxyPost;
      render(<NomadNetworkPanel />);
      await openPastedUnlisted(user);

      const star = screen.getByRole('button', { name: 'nomadNetwork.favoriteSiteAria' });
      await waitFor(() => {
        expect(star).toBeEnabled();
      });
      await user.click(star);

      await waitFor(() => {
        expect(addToast).toHaveBeenCalledWith('nomadNetwork.favoriteFailedToast', 'error');
      });
      expect(screen.getByRole('button', { name: 'nomadNetwork.favoriteSiteAria' })).toHaveAttribute(
        'aria-pressed',
        'false',
      );
      expect(useNomadNetworkStore.getState().getNode(hash)).toBeUndefined();
    });

    it('disables the star while a favourite save is pending', async () => {
      const user = userEvent.setup();
      let finishSave: (body: unknown) => void = () => {};
      const proxyPost = vi.fn(
        () =>
          new Promise<unknown>((resolve) => {
            finishSave = resolve;
          }),
      );
      window.electronAPI.reticulum.proxyPost = proxyPost;
      render(<NomadNetworkPanel />);
      await openPastedUnlisted(user);

      const star = screen.getByRole('button', { name: 'nomadNetwork.favoriteSiteAria' });
      await waitFor(() => {
        expect(star).toBeEnabled();
      });
      await user.click(star);
      await waitFor(() => {
        expect(proxyPost).toHaveBeenCalledTimes(1);
      });
      const pending = screen.getByRole('button', { name: 'nomadNetwork.unfavoriteSiteAria' });
      expect(pending).toBeDisabled();
      for (const listStar of screen.getAllByRole('button', {
        name: 'nomadNetwork.toggleFavorite',
      })) {
        expect(listStar).toBeDisabled();
      }
      await user.click(pending);
      expect(proxyPost).toHaveBeenCalledTimes(1);

      await act(async () => {
        finishSave({ ok: true });
        await Promise.resolve();
      });
      await waitFor(() => {
        expect(
          screen.getByRole('button', { name: 'nomadNetwork.unfavoriteSiteAria' }),
        ).toBeEnabled();
      });
    });

    it('offers the identify toggle for an unlisted node', async () => {
      const user = userEvent.setup();
      render(<NomadNetworkPanel />);
      await openPastedUnlisted(user);

      const toggle = screen.getByRole('button', { name: 'nomadNetwork.identifyEnableAria' });
      await waitFor(() => {
        expect(toggle).toBeEnabled();
      });
      await user.click(toggle);
      expect(screen.getByText('nomadNetwork.identifyConfirmTitle')).toBeInTheDocument();
    });

    it('has no axe violations for the URL bar with the star', async () => {
      const user = userEvent.setup();
      render(<NomadNetworkPanel />);
      await openPastedUnlisted(user);
      const form = screen.getByLabelText('nomadNetwork.urlBarAria').closest('form');
      expect(form).toBeTruthy();
      hydrateAxeThemeColors(form!);
      expect(await axe(form!)).toHaveNoViolations();
    });
  });

  describe('identify toggle', () => {
    const hash = 'aabbccddeeff00112233445566778899';
    const otherHash = '00112233445566778899aabbccddeeff';

    function seedIdentifyNodes(identify: boolean) {
      const setIdentify = vi.fn().mockResolvedValue(true);
      const clearAllIdentify = vi.fn().mockResolvedValue(1);
      const fetchNomadPage = vi.fn().mockResolvedValue({ ok: true, content: 'hello' });
      useNomadNetworkStore.setState({
        nodes: new Map([
          [hash, { destination_hash: hash, display_name: 'Forum', favorited: true, identify }],
          [
            otherHash,
            {
              destination_hash: otherHash,
              display_name: 'Other',
              favorited: true,
              identify: false,
            },
          ],
        ]),
        setIdentify,
        clearAllIdentify,
        fetchNomadPage,
      });
      return { setIdentify, clearAllIdentify, fetchNomadPage };
    }

    async function openForum(user: ReturnType<typeof userEvent.setup>) {
      const forumRow = screen.getByText('Forum').closest('button');
      expect(forumRow).toBeTruthy();
      await user.click(forumRow!);
    }

    beforeEach(() => {
      isReticulumSidecarRunning.mockResolvedValue(true);
    });

    it('asks for confirmation before identifying, then saves and reloads the page', async () => {
      const user = userEvent.setup();
      const { setIdentify, fetchNomadPage } = seedIdentifyNodes(false);
      render(<NomadNetworkPanel />);
      await openForum(user);

      const toggle = await screen.findByRole('button', { name: 'nomadNetwork.identifyEnableAria' });
      expect(toggle).toHaveAttribute('aria-pressed', 'false');
      await waitFor(() => {
        expect(toggle).toBeEnabled();
      });
      await waitFor(() => {
        expect(fetchNomadPage).toHaveBeenCalled();
      });
      const callsBefore = fetchNomadPage.mock.calls.length;

      await user.click(toggle);
      expect(screen.getByText('nomadNetwork.identifyConfirmTitle')).toBeInTheDocument();
      expect(screen.getByText('nomadNetwork.identifyConfirmBody')).toBeInTheDocument();
      expect(setIdentify).not.toHaveBeenCalled();

      await user.click(screen.getByRole('button', { name: 'nomadNetwork.identifyConfirmAccept' }));
      await waitFor(() => {
        expect(setIdentify).toHaveBeenCalledWith(hash, true);
      });
      await waitFor(() => {
        expect(addToast).toHaveBeenCalledWith('nomadNetwork.identifyEnabledToast', 'success');
      });
      await waitFor(() => {
        expect(fetchNomadPage.mock.calls.length).toBeGreaterThan(callsBefore);
      });
      expect(screen.queryByText('nomadNetwork.identifyConfirmTitle')).not.toBeInTheDocument();
    });

    it('cancelling the confirmation does not save', async () => {
      const user = userEvent.setup();
      const { setIdentify } = seedIdentifyNodes(false);
      render(<NomadNetworkPanel />);
      await openForum(user);

      const toggle = await screen.findByRole('button', { name: 'nomadNetwork.identifyEnableAria' });
      await waitFor(() => {
        expect(toggle).toBeEnabled();
      });
      await user.click(toggle);
      const dialog = screen.getByRole('alertdialog');
      await user.click(within(dialog).getByRole('button', { name: 'common.cancel' }));
      expect(setIdentify).not.toHaveBeenCalled();
      expect(screen.queryByText('nomadNetwork.identifyConfirmTitle')).not.toBeInTheDocument();
    });

    it('turns identification off immediately without a confirmation', async () => {
      const user = userEvent.setup();
      const { setIdentify } = seedIdentifyNodes(true);
      render(<NomadNetworkPanel />);
      await openForum(user);

      const toolbar = await screen.findAllByRole('button', {
        name: 'nomadNetwork.identifyStopAria',
      });
      const toggle = toolbar.find((el) => el.hasAttribute('aria-pressed'));
      expect(toggle).toBeTruthy();
      expect(toggle).toHaveAttribute('aria-pressed', 'true');
      await waitFor(() => {
        expect(toggle).toBeEnabled();
      });

      hydrateAxeThemeColors(toggle!);
      expect(await axe(toggle!)).toHaveNoViolations();

      await user.click(toggle!);
      expect(screen.queryByText('nomadNetwork.identifyConfirmTitle')).not.toBeInTheDocument();
      await waitFor(() => {
        expect(setIdentify).toHaveBeenCalledWith(hash, false);
      });
      await waitFor(() => {
        expect(addToast).toHaveBeenCalledWith('nomadNetwork.identifyDisabledToast', 'info');
      });
    });

    it('shows a list badge that stops identifying without opening the node', async () => {
      const user = userEvent.setup();
      const { setIdentify, fetchNomadPage } = seedIdentifyNodes(true);
      render(<NomadNetworkPanel />);
      await act(async () => {});

      expect(screen.getByText('nomadNetwork.identifyingBadge')).toBeInTheDocument();
      const badge = screen.getByRole('button', { name: 'nomadNetwork.identifyStopAria' });
      hydrateAxeThemeColors(badge);
      expect(await axe(badge)).toHaveNoViolations();

      await user.click(badge);
      await waitFor(() => {
        expect(setIdentify).toHaveBeenCalledWith(hash, false);
      });
      expect(fetchNomadPage).not.toHaveBeenCalled();
      expect(screen.getByText('nomadNetwork.enterUrlHint')).toBeInTheDocument();
    });

    it('shows an error toast when saving fails', async () => {
      const user = userEvent.setup();
      const { setIdentify } = seedIdentifyNodes(true);
      setIdentify.mockResolvedValue(false);
      render(<NomadNetworkPanel />);

      await user.click(screen.getByRole('button', { name: 'nomadNetwork.identifyStopAria' }));
      await waitFor(() => {
        expect(addToast).toHaveBeenCalledWith('nomadNetwork.identifyFailedToast', 'error');
      });
    });

    it('serializes identify saves so out-of-order failures restore the original flag', async () => {
      const user = userEvent.setup();
      mockConsoleWarn();
      seedIdentifyNodes(false);
      useNomadNetworkStore.setState({ setIdentify: realSetIdentify });
      const saves: ((body: unknown) => void)[] = [];
      const proxyPost = vi.fn(
        () =>
          new Promise<unknown>((resolve) => {
            saves.push(resolve);
          }),
      );
      const originalProxyPost = window.electronAPI.reticulum.proxyPost;
      window.electronAPI.reticulum.proxyPost = proxyPost;
      const enableAndConfirm = async () => {
        const toggle = screen.getByRole('button', { name: 'nomadNetwork.identifyEnableAria' });
        await waitFor(() => {
          expect(toggle).toBeEnabled();
        });
        await user.click(toggle);
        await user.click(
          screen.getByRole('button', { name: 'nomadNetwork.identifyConfirmAccept' }),
        );
      };
      try {
        render(<NomadNetworkPanel />);
        await openForum(user);

        await enableAndConfirm();
        await waitFor(() => {
          expect(proxyPost).toHaveBeenCalledTimes(1);
        });
        const stopButtons = screen.getAllByRole('button', {
          name: 'nomadNetwork.identifyStopAria',
        });
        expect(stopButtons).toHaveLength(2);
        for (const button of stopButtons) expect(button).toBeDisabled();
        expect(
          screen.getByRole('button', { name: 'nomadNetwork.identifyClearAllAria:1' }),
        ).toBeDisabled();

        await user.click(stopButtons[0]);
        await user.click(stopButtons[1]);
        expect(proxyPost).toHaveBeenCalledTimes(1);

        await act(async () => {
          saves[0]?.({ ok: false, error: 'disk_full' });
          await Promise.resolve();
        });
        await waitFor(() => {
          expect(addToast).toHaveBeenCalledWith('nomadNetwork.identifyFailedToast', 'error');
        });
        expect(useNomadNetworkStore.getState().getNode(hash)?.identify).toBe(false);

        await enableAndConfirm();
        await waitFor(() => {
          expect(proxyPost).toHaveBeenCalledTimes(2);
        });
        await act(async () => {
          saves[1]?.({ ok: false, error: 'disk_full' });
          await Promise.resolve();
        });
        await waitFor(() => {
          expect(addToast).toHaveBeenCalledTimes(2);
        });
        expect(useNomadNetworkStore.getState().getNode(hash)?.identify).toBe(false);
        expect(
          screen.getByRole('button', { name: 'nomadNetwork.identifyEnableAria' }),
        ).toBeEnabled();
      } finally {
        window.electronAPI.reticulum.proxyPost = originalProxyPost;
      }
    });

    it('hides "stop identifying to all" when no node is identified', async () => {
      seedIdentifyNodes(false);
      render(<NomadNetworkPanel />);
      await act(async () => {});
      expect(
        screen.queryByRole('button', { name: /nomadNetwork.identifyClearAllAria/ }),
      ).not.toBeInTheDocument();
      expect(screen.queryByText('nomadNetwork.identifyingBadge')).not.toBeInTheDocument();
    });

    it('confirms and clears identification for every node', async () => {
      const user = userEvent.setup();
      const { clearAllIdentify } = seedIdentifyNodes(true);
      render(<NomadNetworkPanel />);

      const stopAll = screen.getByRole('button', { name: 'nomadNetwork.identifyClearAllAria:1' });
      await waitFor(() => {
        expect(stopAll).toBeEnabled();
      });
      await user.click(stopAll);
      expect(screen.getByText('nomadNetwork.identifyClearAllTitle')).toBeInTheDocument();
      expect(screen.getByText('nomadNetwork.identifyClearAllBody:1')).toBeInTheDocument();
      expect(clearAllIdentify).not.toHaveBeenCalled();

      await user.click(screen.getByRole('button', { name: 'nomadNetwork.identifyClearAll' }));
      await waitFor(() => {
        expect(clearAllIdentify).toHaveBeenCalledTimes(1);
      });
      await waitFor(() => {
        expect(addToast).toHaveBeenCalledWith('nomadNetwork.identifyClearedAllToast:1', 'info');
      });
    });
  });
});
