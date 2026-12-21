/**
 * @vitest-environment jsdom
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

import { rewriteRulesPrivate, rewriteRulesPublicRead } from '@/renderer/lib/rngit/rngitPermissions';
import { useRngitStore } from '@/renderer/stores/rngitStore';

import RngitHostPanel, { sanitizeRngitNameInput } from './RngitHostPanel';
import RngitPanel from './RngitPanel';

const proxyGet = vi.fn();
const proxyPost = vi.fn();
const proxyPut = vi.fn();
const proxyDelete = vi.fn();
let mockLocalRepos: {
  id: string;
  url: string;
  label?: string;
  path?: string;
  head?: string | null;
}[] = [];
let mockRecentRepos: { url: string; last_opened_ms?: number }[] = [];
let mockNodes: {
  destination_hash: string;
  display_name?: string | null;
  saved?: boolean;
  source?: string;
}[] = [];
const rngit = {
  chooseCloneParent: vi.fn(),
  clone: vi.fn(),
  startJob: vi.fn(),
  chooseDownloadDir: vi.fn(),
  downloadRelease: vi.fn(),
  chooseHostContentSource: vi.fn(),
  setHostContentSource: vi.fn(),
  revealPath: vi.fn(),
};

describe('rngit panels', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockLocalRepos = [];
    mockRecentRepos = [];
    mockNodes = [];
    localStorage.removeItem('mesh-client:rngit:sidebarCollapsed');
    localStorage.removeItem('mesh-client:rngit:repoTasksCollapsed');
    localStorage.removeItem('mesh-client:rngit:historyOpen');
    localStorage.removeItem('mesh-client:rngit:filesColumnCollapsed');
    useRngitStore.setState({
      status: null,
      nodes: [],
      localRepos: [],
      recentRepos: [],
      jobs: [],
      lastError: null,
    });
    proxyGet.mockImplementation((path: string) => {
      if (path === '/api/v1/rngit/status') {
        return Promise.resolve({
          ok: true,
          available: true,
          live: true,
          identity_hash: '0123456789abcdef0123456789abcdef',
          discovering: false,
          active_jobs: 0,
        });
      }
      if (path === '/api/v1/rngit/nodes') return Promise.resolve({ ok: true, nodes: mockNodes });
      if (path === '/api/v1/rngit/repos') {
        return Promise.resolve({ ok: true, local: mockLocalRepos, recent: mockRecentRepos });
      }
      if (path === '/api/v1/rngit/jobs') return Promise.resolve({ ok: true, jobs: [] });
      if (path.startsWith('/api/v1/rngit/local/')) {
        if (path.includes('/log?')) {
          return Promise.resolve({
            ok: true,
            commits: [{ id: 'abc', short_id: 'abc', author: 'A', time: 1, subject: 'Initial' }],
            has_more: false,
          });
        }
        if (path.includes('/tree?')) {
          return Promise.resolve({
            ok: true,
            entries: [{ name: 'README.md', kind: 'file', size: 7 }],
          });
        }
        if (path.includes('/file?')) {
          return Promise.resolve({ ok: true, text: '# hello', kind: 'text', size: 7 });
        }
      }
      if (path === '/api/v1/rngit/host/status') {
        return Promise.resolve({
          ok: true,
          serving: {
            enabled: false,
            running: false,
            content_source: null,
            last_error: null,
            identity_hash: 'fedcba9876543210fedcba9876543210',
          },
        });
      }
      if (path === '/api/v1/rngit/host/repos') return Promise.resolve({ ok: true, repos: [] });
      if (path === '/api/v1/rngit/host/activity') {
        return Promise.resolve({ ok: true, activity: [] });
      }
      return Promise.resolve({ ok: true });
    });
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: {
        reticulum: { proxyGet, proxyPost, proxyPut, proxyDelete, rngit },
      },
    });
  });

  it('renders the repositories panel header, empty state, and identity copy control', async () => {
    render(<RngitPanel isActive />);
    expect(await screen.findByText('rngit.title')).toBeTruthy();
    expect(screen.getByText('rngit.emptyTitle')).toBeTruthy();
    await waitFor(() => {
      expect(screen.getByLabelText('rngit.copyIdentityAria')).toBeTruthy();
    });
  });

  it('renders the hosting page with start control and folders card', async () => {
    render(<RngitHostPanel isActive />);
    expect(await screen.findByText('rngitHost.title')).toBeTruthy();
    expect(screen.getByText('rngitHost.folderTitle')).toBeTruthy();
    expect(screen.getByText('rngitHost.settingsTitle')).toBeTruthy();
    await waitFor(() => {
      expect(proxyGet).toHaveBeenCalledWith('/api/v1/rngit/host/status');
    });
  });

  it('shows a humanized message for a bare node address in the repositories panel', async () => {
    render(<RngitPanel isActive />);
    const input = await screen.findByLabelText<HTMLInputElement>('rngit.urlAria');
    fireEvent.change(input, {
      target: { value: 'rns://897772eb1331eba09a6fd411fe9f8762' },
    });
    fireEvent.click(screen.getByText('rngit.open'));
    expect(await screen.findByText('rngit.errors.nodeAddressNotRepo')).toBeTruthy();
  });

  it('sanitizes repository and group names and rewrites visibility rules', () => {
    expect(sanitizeRngitNameInput('My Repo')).toBe('My-Repo');
    expect(sanitizeRngitNameInput('bad/name  two')).toBe('badname-two');
    expect(sanitizeRngitNameInput('ok-name_1.2')).toBe('ok-name_1.2');
    const admin = '0123456789abcdef0123456789abcdef';
    expect(rewriteRulesPublicRead(`adm:${admin}\nr:none`)).toBe(`r:all\nadm:${admin}`);
    expect(rewriteRulesPublicRead(`adm:${admin}\nr:all`)).toBe(`r:all\nadm:${admin}`);
    expect(rewriteRulesPublicRead(`adm:${admin}`)).toBe(`r:all\nadm:${admin}`);
    expect(rewriteRulesPublicRead(`adm:${admin}\nr:${admin}\nr:all`)).toBe(`r:all\nadm:${admin}`);
    expect(rewriteRulesPrivate(`adm:${admin}\nr:all`)).toBe(`adm:${admin}`);
    expect(rewriteRulesPrivate(`adm:${admin}\nr:${admin}\nr:all`)).toBe(`adm:${admin}`);
    expect(rewriteRulesPrivate(`adm:${admin}\nr:all`, true)).toBe(`adm:${admin}\nr:${admin}`);
    expect(rewriteRulesPrivate('r:all')).toBe('');
    expect(rewriteRulesPrivate('r:all', true)).toBe('r:none');
  });

  it('keeps edited display name while a host status refresh poll returns the saved value', async () => {
    render(<RngitHostPanel isActive />);
    const input = await screen.findByLabelText<HTMLInputElement>('rngitHost.displayNameAria');
    await waitFor(() => {
      expect(input.value).toBe('');
    });
    fireEvent.change(input, { target: { value: 'My Mesh Git' } });
    expect(input.value).toBe('My Mesh Git');
    fireEvent.click(screen.getByLabelText('rngitHost.refresh'));
    await waitFor(() => {
      expect(
        proxyGet.mock.calls.filter(([p]) => p === '/api/v1/rngit/host/status').length,
      ).toBeGreaterThanOrEqual(2);
    });
    expect(input.value).toBe('My Mesh Git');
  });

  it('opens a local copy on HEAD, resolves the real local ref, and keeps branch selection on refresh', async () => {
    mockLocalRepos = [
      {
        id: 'r1',
        url: 'rns://6a847c8191a8f9674795f4e36da1c420/rettui-dev/rettui',
        label: 'rettui-dev/rettui',
        path: '/tmp/rettui.git',
        head: 'refs/heads/main',
      },
    ];
    const refsResponse = {
      ok: true,
      head: 'refs/heads/main',
      refs: [
        { name: 'refs/heads/main', target: 'a'.repeat(40) },
        { name: 'refs/heads/dev', target: 'b'.repeat(40) },
      ],
    };
    proxyPost.mockImplementation((path: string) =>
      path === '/api/v1/rngit/refs' ? Promise.resolve(refsResponse) : Promise.resolve({ ok: true }),
    );

    render(<RngitPanel isActive />);
    fireEvent.click(await screen.findByLabelText('rngit.openLocalRepoAria'));

    const headButton = await screen.findByRole('button', { name: 'rngit.defaultRef' });
    await waitFor(() => {
      expect(headButton.getAttribute('aria-pressed')).toBe('true');
    });
    expect(
      screen.getByRole('button', { name: 'refs/heads/main' }).getAttribute('aria-pressed'),
    ).toBe('false');
    await waitFor(() => {
      expect(proxyGet).toHaveBeenCalledWith(
        expect.stringContaining('/api/v1/rngit/local/r1/log?ref=refs%2Fheads%2Fmain'),
      );
      expect(proxyGet).toHaveBeenCalledWith(
        expect.stringContaining('/api/v1/rngit/local/r1/tree?ref=refs%2Fheads%2Fmain'),
      );
    });
    expect(proxyGet.mock.calls.some(([path]) => String(path).includes('ref=HEAD'))).toBe(false);
    const treeCallsBeforeMain = proxyGet.mock.calls.filter(([path]) =>
      String(path).includes('/api/v1/rngit/local/r1/tree?'),
    ).length;
    fireEvent.click(screen.getByRole('button', { name: 'refs/heads/main' }));
    await waitFor(() => {
      expect(
        proxyGet.mock.calls.filter(([path]) =>
          String(path).includes('/api/v1/rngit/local/r1/tree?'),
        ).length,
      ).toBeGreaterThan(treeCallsBeforeMain);
    });

    fireEvent.click(screen.getByRole('button', { name: 'refs/heads/dev' }));
    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: 'refs/heads/dev' }).getAttribute('aria-pressed'),
      ).toBe('true');
      expect(proxyGet).toHaveBeenCalledWith(
        expect.stringContaining('/api/v1/rngit/local/r1/log?ref=refs%2Fheads%2Fdev'),
      );
    });

    fireEvent.click(screen.getByRole('button', { name: 'rngit.refreshRefs' }));
    await waitFor(() => {
      expect(proxyPost.mock.calls.length).toBeGreaterThanOrEqual(2);
    });
    expect(
      screen.getByRole('button', { name: 'refs/heads/dev' }).getAttribute('aria-pressed'),
    ).toBe('true');
    expect(
      screen.getByRole('button', { name: 'rngit.defaultRef' }).getAttribute('aria-pressed'),
    ).toBe('false');
  });

  it('auto-selects the new local copy at HEAD when a clone job succeeds', async () => {
    const url = 'rns://6a847c8191a8f9674795f4e36da1c420/rettui-dev/rettui';
    proxyPost.mockImplementation((path: string) => {
      if (path === '/api/v1/rngit/refs') {
        return Promise.resolve({
          ok: true,
          head: 'refs/heads/main',
          refs: [{ name: 'refs/heads/main', target: 'a'.repeat(40) }],
        });
      }
      return Promise.resolve({ ok: true });
    });
    rngit.chooseCloneParent.mockResolvedValue({ canceled: false, path: '/tmp/clones' });
    rngit.clone.mockResolvedValue({
      ok: true,
      job: {
        id: 'clone-1',
        kind: 'clone',
        state: 'running',
        phase: 'queued',
        label: url,
        created_at_ms: 1,
        updated_at_ms: 1,
      },
    });

    render(<RngitPanel isActive />);
    const input = await screen.findByLabelText<HTMLInputElement>('rngit.urlAria');
    fireEvent.change(input, { target: { value: url } });
    fireEvent.click(screen.getByText('rngit.open'));
    const cloneButton = await screen.findByRole('button', { name: 'rngit.cloneLocal' });
    await waitFor(() => {
      expect(cloneButton).not.toBeDisabled();
    });
    fireEvent.click(cloneButton);
    await waitFor(() => {
      expect(rngit.clone).toHaveBeenCalled();
    });

    act(() => {
      useRngitStore.getState().applyJobEvent({
        id: 'clone-1',
        kind: 'clone',
        state: 'succeeded',
        phase: 'done',
        label: url,
        created_at_ms: 1,
        updated_at_ms: 2,
        result: { local_repo_id: 'r1' },
      });
    });
    await waitFor(() => {
      expect(
        proxyGet.mock.calls.filter(([path]) => path === '/api/v1/rngit/repos').length,
      ).toBeGreaterThanOrEqual(2);
    });

    mockLocalRepos = [
      {
        id: 'r1',
        url,
        label: 'rettui-dev/rettui',
        path: '/tmp/clones/rettui.git',
        head: 'refs/heads/main',
      },
    ];
    fireEvent.click(screen.getByLabelText('rngit.refresh'));
    await waitFor(() => {
      expect(proxyGet).toHaveBeenCalledWith(
        expect.stringContaining('/api/v1/rngit/local/r1/tree?ref=refs%2Fheads%2Fmain'),
      );
    });
    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: 'rngit.defaultRef' }).getAttribute('aria-pressed'),
      ).toBe('true');
    });
  });

  it('keeps the file tree visible while a highlighted file preview is open', async () => {
    mockLocalRepos = [
      {
        id: 'r1',
        url: 'rns://6a847c8191a8f9674795f4e36da1c420/rettui-dev/rettui',
        label: 'rettui-dev/rettui',
        path: '/tmp/rettui.git',
        head: 'refs/heads/main',
      },
    ];
    proxyPost.mockResolvedValue({
      ok: true,
      head: 'refs/heads/main',
      refs: [{ name: 'refs/heads/main', target: 'a'.repeat(40) }],
    });

    render(<RngitPanel isActive />);
    fireEvent.click(await screen.findByLabelText('rngit.openLocalRepoAria'));
    fireEvent.click(await screen.findByRole('button', { name: 'rngit.openEntryAria' }));
    await waitFor(() => {
      expect(proxyGet).toHaveBeenCalledWith(
        expect.stringContaining('/api/v1/rngit/local/r1/file?ref=refs%2Fheads%2Fmain'),
      );
    });
    expect(screen.getByRole('button', { name: 'rngit.openEntryAria' })).toBeTruthy();
    await waitFor(() => {
      expect(
        screen.getByText((_, el) => el?.tagName === 'PRE' && el.textContent === '# hello'),
      ).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('button', { name: 'rngit.defaultRef' }));
    expect(
      screen.getByText((_, el) => el?.tagName === 'PRE' && el.textContent === '# hello'),
    ).toBeTruthy();
  });

  it('collapses the whole left sidebar at once and restores it', async () => {
    render(<RngitPanel isActive />);
    expect(await screen.findByText('rngit.localCopies')).toBeTruthy();
    const hide = await screen.findByRole('button', { name: 'rngit.collapseSidebar' });
    fireEvent.click(hide);
    expect(screen.queryByText('rngit.localCopies')).toBeNull();
    expect(screen.queryByText('rngit.recent')).toBeNull();
    expect(screen.queryByText('rngit.nodes')).toBeNull();
    expect(localStorage.getItem('mesh-client:rngit:sidebarCollapsed')).toBe('1');
    fireEvent.click(screen.getByRole('button', { name: 'rngit.expandSidebar' }));
    expect(await screen.findByText('rngit.localCopies')).toBeTruthy();
    expect(localStorage.getItem('mesh-client:rngit:sidebarCollapsed')).toBe('0');
  });

  it('collapses the repository actions and refs panel to give files more room', async () => {
    const url = 'rns://6a847c8191a8f9674795f4e36da1c420/rettui-dev/rettui';
    proxyPost.mockImplementation((path: string) =>
      path === '/api/v1/rngit/refs'
        ? Promise.resolve({
            ok: true,
            head: 'refs/heads/main',
            refs: [{ name: 'refs/tags/v2.3.0', target: 'a'.repeat(40) }],
          })
        : Promise.resolve({ ok: true }),
    );
    render(<RngitPanel isActive />);
    const input = await screen.findByLabelText<HTMLInputElement>('rngit.urlAria');
    fireEvent.change(input, { target: { value: url } });
    fireEvent.click(screen.getByText('rngit.open'));
    expect(await screen.findByRole('button', { name: 'rngit.copyUrl' })).toBeTruthy();
    expect(await screen.findByRole('button', { name: 'refs/tags/v2.3.0' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'rngit.collapseRepoTasks' }));
    expect(screen.queryByRole('button', { name: 'rngit.copyUrl' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'refs/tags/v2.3.0' })).toBeNull();
    expect(screen.getByText(url)).toBeTruthy();
    expect(localStorage.getItem('mesh-client:rngit:repoTasksCollapsed')).toBe('1');
    fireEvent.click(screen.getByRole('button', { name: 'rngit.expandRepoTasks' }));
    expect(await screen.findByRole('button', { name: 'rngit.copyUrl' })).toBeTruthy();
  });

  it('shows public names with address tooltips for recent repos and hosting nodes', async () => {
    const hash = '6a847c8191a8f9674795f4e36da1c420';
    const url = `rns://${hash}/rettui-dev/rettui`;
    mockRecentRepos = [{ url, last_opened_ms: 1 }];
    mockNodes = [
      {
        destination_hash: hash,
        display_name: "Zeva's Git Node",
        saved: false,
        source: 'discover',
      },
    ];
    render(<RngitPanel isActive />);
    const recent = await screen.findByRole('button', { name: 'rngit.openRecentAria' });
    expect(recent.getAttribute('title')).toBe(url);
    expect(recent.textContent).toContain('rettui-dev/rettui');
    expect(recent.textContent).toContain("Zeva's Git Node");
    const nodeLabel = document.querySelector(`span[title="rns://${hash}"]`);
    expect(nodeLabel?.textContent).toBe("Zeva's Git Node");
  });

  it('places active job status in the repository section below the open dialog', async () => {
    const url = 'rns://6a847c8191a8f9674795f4e36da1c420/rettui-dev/rettui';
    proxyPost.mockImplementation((path: string) =>
      path === '/api/v1/rngit/refs'
        ? Promise.resolve({ ok: true, head: 'refs/heads/main', refs: [] })
        : Promise.resolve({ ok: true }),
    );
    render(<RngitPanel isActive />);
    const input = await screen.findByLabelText<HTMLInputElement>('rngit.urlAria');
    fireEvent.change(input, { target: { value: url } });
    fireEvent.click(screen.getByText('rngit.open'));
    const cloneButton = await screen.findByRole('button', { name: 'rngit.cloneLocal' });
    act(() => {
      useRngitStore.setState({
        jobs: [
          {
            id: 'job-1',
            kind: 'clone',
            state: 'running',
            phase: 'fetching',
            label: url,
            created_at_ms: 1,
            updated_at_ms: 2,
          },
        ],
      });
    });
    const status = await screen.findByTestId('rngit-job-status');
    expect(status.parentElement?.contains(cloneButton)).toBe(true);
    expect(input.compareDocumentPosition(status) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('keeps active client jobs cancellable without a repository selection', async () => {
    proxyDelete.mockResolvedValue({ ok: true });
    useRngitStore.setState({
      jobs: [
        {
          id: 'queued-1',
          kind: 'clone',
          state: 'queued',
          phase: 'queued',
          label: 'rns://6a847c8191a8f9674795f4e36da1c420/rettui-dev/rettui',
          created_at_ms: 1,
          updated_at_ms: 1,
        },
      ],
    });
    render(<RngitPanel isActive />);
    const status = await screen.findByTestId('rngit-job-status');
    expect(status.textContent).toContain('clone');
    fireEvent.click(screen.getByRole('button', { name: 'rngit.cancelJob' }));
    await waitFor(() => {
      expect(proxyDelete).toHaveBeenCalledWith('/api/v1/rngit/jobs/queued-1');
    });
  });

  it('offers cancel for queued hosting jobs only', async () => {
    proxyDelete.mockResolvedValue({ ok: true });
    useRngitStore.setState({
      jobs: [
        {
          id: 'host-q',
          kind: 'host_follow',
          state: 'queued',
          phase: 'queued',
          label: 'public/demo',
          created_at_ms: 1,
          updated_at_ms: 1,
        },
        {
          id: 'host-r',
          kind: 'host_sync',
          state: 'running',
          phase: 'fetching',
          label: 'public/demo',
          created_at_ms: 2,
          updated_at_ms: 2,
        },
      ],
    });
    render(<RngitHostPanel isActive />);
    expect(await screen.findByText(/host_follow: queued/)).toBeTruthy();
    expect(screen.getByText(/host_sync: fetching/)).toBeTruthy();
    const cancelButtons = screen.getAllByRole('button', { name: 'rngit.cancelJob' });
    expect(cancelButtons).toHaveLength(1);
    fireEvent.click(cancelButtons[0]);
    await waitFor(() => {
      expect(proxyDelete).toHaveBeenCalledWith('/api/v1/rngit/jobs/host-q');
    });
  });

  it('shows an inline explanation when repo permissions are admin-only', async () => {
    const url = 'rns://6a847c8191a8f9674795f4e36da1c420/rettui-dev/rettui';
    proxyPost.mockImplementation((path: string) => {
      if (path === '/api/v1/rngit/refs') {
        return Promise.resolve({ ok: true, head: 'refs/heads/main', refs: [] });
      }
      if (path === '/api/v1/rngit/perms/repo') {
        return Promise.resolve({ ok: false, error: 'node_not allowed: Not allowed' });
      }
      return Promise.resolve({ ok: true });
    });
    render(<RngitPanel isActive />);
    const input = await screen.findByLabelText<HTMLInputElement>('rngit.urlAria');
    fireEvent.change(input, { target: { value: url } });
    fireEvent.click(screen.getByText('rngit.open'));
    fireEvent.click(await screen.findByRole('button', { name: 'rngit.tab.admin' }));
    expect(await screen.findByText('rngit.errors.permsAdminOnly')).toBeTruthy();
    expect(screen.queryByText('rngit.errors.notAllowed')).toBeNull();
  });

  it('defaults the Files tab to files and contents with optional collapsible history', async () => {
    mockLocalRepos = [
      {
        id: 'r1',
        url: 'rns://6a847c8191a8f9674795f4e36da1c420/rettui-dev/rettui',
        label: 'rettui-dev/rettui',
        path: '/tmp/rettui.git',
        head: 'refs/heads/main',
      },
    ];
    proxyPost.mockResolvedValue({
      ok: true,
      head: 'refs/heads/main',
      refs: [{ name: 'refs/heads/main', target: 'a'.repeat(40) }],
    });
    render(<RngitPanel isActive />);
    fireEvent.click(await screen.findByLabelText('rngit.openLocalRepoAria'));
    expect(await screen.findByText('rngit.fileContents')).toBeTruthy();
    expect(screen.getByText('rngit.selectFile')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'rngit.openEntryAria' })).toBeTruthy();
    expect(screen.queryByText('Initial')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'rngit.history' }));
    expect(await screen.findByRole('button', { name: 'rngit.openCommitAria' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'rngit.collapseHistory' }));
    expect(screen.queryByRole('button', { name: 'rngit.openCommitAria' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'rngit.collapseFiles' }));
    expect(screen.queryByRole('button', { name: 'rngit.openEntryAria' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'rngit.expandFiles' }));
    expect(await screen.findByRole('button', { name: 'rngit.openEntryAria' })).toBeTruthy();
  });

  it('uses full-width work document fields', async () => {
    const url = 'rns://6a847c8191a8f9674795f4e36da1c420/rettui-dev/rettui';
    proxyPost.mockImplementation((path: string) =>
      path === '/api/v1/rngit/refs'
        ? Promise.resolve({ ok: true, head: 'refs/heads/main', refs: [] })
        : Promise.resolve({ ok: true }),
    );
    render(<RngitPanel isActive />);
    const input = await screen.findByLabelText<HTMLInputElement>('rngit.urlAria');
    fireEvent.change(input, { target: { value: url } });
    fireEvent.click(screen.getByText('rngit.open'));
    fireEvent.click(await screen.findByRole('button', { name: 'rngit.tab.work' }));
    const title = await screen.findByLabelText('rngit.workTitleAria');
    const text = screen.getByLabelText('rngit.workTextAria');
    expect(title.className).toContain('w-full');
    expect(text.className).toContain('w-full');
  });
});
