/**
 * @vitest-environment jsdom
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

import { useRngitStore } from '@/renderer/stores/rngitStore';

import RngitHostPanel from './RngitHostPanel';
import RngitPanel from './RngitPanel';

const proxyGet = vi.fn();
const proxyPost = vi.fn();
const proxyPut = vi.fn();
const proxyDelete = vi.fn();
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
      if (path === '/api/v1/rngit/nodes') return Promise.resolve({ ok: true, nodes: [] });
      if (path === '/api/v1/rngit/repos') {
        return Promise.resolve({ ok: true, local: [], recent: [] });
      }
      if (path === '/api/v1/rngit/jobs') return Promise.resolve({ ok: true, jobs: [] });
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
});
