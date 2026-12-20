/**
 * @vitest-environment jsdom
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

// `t` must keep a stable identity across renders, as real i18next does: the panel's
// refresh callback depends on it, and a fresh identity would re-run the refresh
// effect on every render and wipe action errors.
const translate = (key: string, opts?: Record<string, string | number>) => {
  if (opts && 'path' in opts) return `${key}:${String(opts.path)}`;
  if (opts && 'pages' in opts) {
    return `${key}:${String(opts.pages)}/${String(opts.files)}/${String(opts.requests)}/${String(opts.visitors ?? 0)}`;
  }
  return key;
};
const translation = { t: translate };

vi.mock('react-i18next', () => ({
  useTranslation: () => translation,
}));

const isReticulumSidecarRunning = vi.fn();
const onReticulumStatus = vi.fn();
const proxyGet = vi.fn();
const proxyPut = vi.fn();
const proxyDelete = vi.fn();
const showNomadContentSourceDialog = vi.fn();
const setNomadContentSource = vi.fn();

vi.mock('@/renderer/lib/reticulum/reticulumSidecarReads', () => ({
  isReticulumSidecarRunning: () => isReticulumSidecarRunning(),
}));

import { hydrateAxeThemeColors } from '@/renderer/lib/a11yTestHelpers';

import {
  resetReticulumIdentityStoreForTests,
  useReticulumIdentityStore,
} from '../stores/reticulumIdentityStore';
import NomadPageServerPanel from './NomadPageServerPanel';

const servingStatus = {
  enabled: true,
  running: true,
  destination_hash: 'aabbccddeeff00112233445566778899',
  identity_hash: '11223344556677889900aabbccddeeff',
  display_name: 'Home',
  page_count: 1,
  file_count: 0,
  stats: {
    request_count: 2,
    page_hits: 2,
    file_hits: 0,
    not_found_count: 0,
    last_request_ms: null,
    visitors: 1,
  },
  content_root: '/tmp/nomadnetwork',
  content_source: '/tmp/nomad-page',
  content_layout: 'site_root',
  watcher_status: 'ok',
  last_error: null,
  allow_executable_pages: false,
};

describe('NomadPageServerPanel', () => {
  beforeEach(() => {
    isReticulumSidecarRunning.mockResolvedValue(true);
    onReticulumStatus.mockReturnValue(() => {});
    proxyGet.mockReset();
    proxyPut.mockReset();
    proxyDelete.mockReset();
    proxyDelete.mockResolvedValue({ ok: true });
    showNomadContentSourceDialog.mockReset();
    setNomadContentSource.mockReset();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: {
        getPlatform: vi.fn().mockReturnValue('linux'),
        reticulum: {
          onStatus: onReticulumStatus,
          proxyGet,
          proxyPut,
          proxyDelete,
          showNomadContentSourceDialog,
          setNomadContentSource,
        },
      },
    });
    proxyGet.mockImplementation((path: string) => {
      if (path === '/api/v1/nomadnetwork/serving') {
        return Promise.resolve({ ok: true, serving: servingStatus });
      }
      if (path === '/api/v1/nomadnetwork/serving/pages') {
        return Promise.resolve({
          ok: true,
          pages: [
            { path: 'index.mu', size: 12 },
            { path: 'about.mu', size: 8 },
          ],
        });
      }
      return Promise.resolve({ ok: false, error: 'unexpected' });
    });
  });

  it('loads serving status and pages when active', async () => {
    render(<NomadPageServerPanel isActive />);
    await waitFor(() => {
      expect(screen.getByText('index.mu')).toBeInTheDocument();
    });
    expect(screen.getByText('about.mu')).toBeInTheDocument();
    expect(screen.queryByText('readme.txt')).toBeNull();
    expect(screen.queryByText('nomadNetwork.serving.myFiles')).toBeNull();
    expect(screen.getByDisplayValue('Home')).toBeInTheDocument();
    expect(screen.getByText('nomadNetwork.serving.servingChip')).toBeInTheDocument();
    expect(screen.getByText('/tmp/nomad-page')).toBeInTheDocument();
    expect(screen.getByText('nomadNetwork.serving.stats:1/0/2/1')).toBeInTheDocument();
    const executableSwitch = screen.getByRole('switch', {
      name: 'nomadNetwork.serving.allowExecutablePages',
    });
    expect(executableSwitch).toHaveAttribute('aria-checked', 'false');
  });

  it('runs a trailing refresh after an action triggered while a refresh is in flight', async () => {
    const user = userEvent.setup();
    const statusCb: { current: ((status: { running: boolean; port: number }) => void) | null } = {
      current: null,
    };
    onReticulumStatus.mockImplementation(
      (cb: (status: { running: boolean; port: number }) => void) => {
        statusCb.current = cb;
        return () => {};
      },
    );
    let resolveDeferredPages: ((value: unknown) => void) | undefined;
    let pagesCalls = 0;
    proxyGet.mockImplementation((path: string) => {
      if (path === '/api/v1/nomadnetwork/serving') {
        return Promise.resolve({ ok: true, serving: servingStatus });
      }
      if (path === '/api/v1/nomadnetwork/serving/pages') {
        pagesCalls += 1;
        if (pagesCalls === 1) {
          return Promise.resolve({
            ok: true,
            pages: [
              { path: 'index.mu', size: 12 },
              { path: 'about.mu', size: 8 },
            ],
          });
        }
        if (pagesCalls === 2) {
          return new Promise((resolve) => {
            resolveDeferredPages = resolve;
          });
        }
        return Promise.resolve({ ok: true, pages: [{ path: 'about.mu', size: 8 }] });
      }
      return Promise.resolve({ ok: false, error: 'unexpected' });
    });

    render(<NomadPageServerPanel isActive />);
    await waitFor(() => {
      expect(screen.getByText('index.mu')).toBeInTheDocument();
    });

    statusCb.current?.({ running: true, port: 7700 });
    await waitFor(() => {
      expect(pagesCalls).toBe(2);
    });

    await user.click(
      screen.getByRole('button', { name: 'nomadNetwork.serving.deletePage:index.mu' }),
    );
    await user.click(
      screen.getByRole('button', { name: 'nomadNetwork.serving.deleteConfirmAria' }),
    );
    await waitFor(() => {
      expect(proxyDelete).toHaveBeenCalledWith('/api/v1/nomadnetwork/serving/pages?path=index.mu');
    });

    // The in-flight refresh returns the pre-delete list; the queued trailing refresh then applies
    // the post-delete list.
    resolveDeferredPages?.({ ok: true, pages: [{ path: 'index.mu', size: 12 }] });
    await waitFor(() => {
      expect(pagesCalls).toBe(3);
    });
    await waitFor(() => {
      expect(screen.queryByText('index.mu')).not.toBeInTheDocument();
    });
    expect(screen.getByText('about.mu')).toBeInTheDocument();
  });

  it('toggles allow executable pages via serving PUT', async () => {
    const user = userEvent.setup();
    proxyPut.mockResolvedValueOnce({
      ok: true,
      serving: { ...servingStatus, allow_executable_pages: true },
    });
    render(<NomadPageServerPanel isActive />);
    await waitFor(() => {
      expect(screen.getByDisplayValue('Home')).toBeInTheDocument();
      expect(
        screen.getByRole('switch', { name: 'nomadNetwork.serving.allowExecutablePages' }),
      ).toBeEnabled();
    });
    await user.click(
      screen.getByRole('switch', { name: 'nomadNetwork.serving.allowExecutablePages' }),
    );
    await waitFor(() => {
      expect(proxyPut).toHaveBeenCalledWith('/api/v1/nomadnetwork/serving', {
        enabled: true,
        display_name: 'Home',
        allow_executable_pages: true,
      });
    });
  });

  it('disables executable pages switch on Windows', async () => {
    (window.electronAPI.getPlatform as ReturnType<typeof vi.fn>).mockReturnValue('win32');
    render(<NomadPageServerPanel isActive />);
    await waitFor(() => {
      expect(
        screen.getByRole('switch', { name: 'nomadNetwork.serving.allowExecutablePages' }),
      ).toBeDisabled();
    });
    expect(
      screen.getByText('nomadNetwork.serving.allowExecutablePagesUnsupported'),
    ).toBeInTheDocument();
  });

  it('exposes page authoring controls but no upload or local-files list UI', async () => {
    render(<NomadPageServerPanel isActive />);
    await waitFor(() => {
      expect(screen.getByText('index.mu')).toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: 'nomadNetwork.serving.newPage' })).toBeEnabled();
    expect(
      screen.getByRole('button', { name: 'nomadNetwork.serving.editPage:about.mu' }),
    ).toBeEnabled();
    expect(
      screen.getByRole('button', { name: 'nomadNetwork.serving.deletePage:about.mu' }),
    ).toBeEnabled();

    // Folder-only rule still stands: no file uploads and no local-files list.
    expect(
      screen.queryByRole('button', { name: 'nomadNetwork.serving.uploadFileAria' }),
    ).toBeNull();
    expect(screen.queryByText('nomadNetwork.serving.myFiles')).toBeNull();
    expect(screen.queryByText('nomadNetwork.serving.noFiles')).toBeNull();
    // The editor is a modal, so no source field until a page is opened.
    expect(screen.queryByRole('textbox', { name: /nomadNetwork.serving.editorAria/ })).toBeNull();
  });

  it('opens the editor for an existing page using the listed path verbatim', async () => {
    const user = userEvent.setup();
    proxyGet.mockImplementation((path: string) => {
      if (path === '/api/v1/nomadnetwork/serving') {
        return Promise.resolve({ ok: true, serving: servingStatus });
      }
      if (path === '/api/v1/nomadnetwork/serving/pages') {
        return Promise.resolve({ ok: true, pages: [{ path: 'page/about.mu', size: 8 }] });
      }
      if (path === '/api/v1/nomadnetwork/serving/page?path=page%2Fabout.mu') {
        return Promise.resolve({ ok: true, path: 'page/about.mu', content: '>About us' });
      }
      return Promise.resolve({ ok: false, error: 'unexpected' });
    });
    render(<NomadPageServerPanel isActive />);
    await waitFor(() => {
      expect(screen.getByText('page/about.mu')).toBeInTheDocument();
    });

    await user.click(
      screen.getByRole('button', { name: 'nomadNetwork.serving.editPage:page/about.mu' }),
    );

    await waitFor(() => {
      expect(screen.getByRole('textbox', { name: 'nomadNetwork.serving.editorAria' })).toHaveValue(
        '>About us',
      );
    });
    expect(proxyGet).toHaveBeenCalledWith('/api/v1/nomadnetwork/serving/page?path=page%2Fabout.mu');
  });

  it('surfaces a read failure instead of opening an empty editor', async () => {
    const user = userEvent.setup();
    proxyGet.mockImplementation((path: string) => {
      if (path === '/api/v1/nomadnetwork/serving') {
        return Promise.resolve({ ok: true, serving: servingStatus });
      }
      if (path === '/api/v1/nomadnetwork/serving/pages') {
        return Promise.resolve({ ok: true, pages: [{ path: 'about.mu', size: 8 }] });
      }
      return Promise.resolve({ ok: false, error: 'page_not_found' });
    });
    render(<NomadPageServerPanel isActive />);
    await waitFor(() => {
      expect(screen.getByText('about.mu')).toBeInTheDocument();
    });

    await user.click(
      screen.getByRole('button', { name: 'nomadNetwork.serving.editPage:about.mu' }),
    );

    await waitFor(() => {
      expect(screen.getByText('nomadNetwork.serving.pageNotFound')).toBeInTheDocument();
    });
    expect(screen.queryByRole('textbox', { name: /nomadNetwork.serving.editorAria/ })).toBeNull();
  });

  it('opens a new page editor via PromptModal after validating and normalizing the filename', async () => {
    const user = userEvent.setup();
    render(<NomadPageServerPanel isActive />);
    await waitFor(() => {
      expect(screen.getByText('index.mu')).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: 'nomadNetwork.serving.newPage' }));
    const nameInput = screen.getByRole('textbox', { name: 'nomadNetwork.serving.newPageName' });
    const createBtn = screen.getByRole('button', { name: 'nomadNetwork.serving.newPageConfirm' });

    // Empty name is rejected inline and keeps the dialog open.
    await user.click(createBtn);
    expect(screen.getByRole('alert')).toHaveTextContent('nomadNetwork.serving.invalidPageName');
    expect(screen.queryByRole('textbox', { name: /nomadNetwork.serving.editorAria/ })).toBeNull();

    // Unsupported extension is rejected.
    await user.type(nameInput, 'notes.txt');
    await user.click(createBtn);
    expect(screen.getByRole('alert')).toHaveTextContent('nomadNetwork.serving.invalidPageName');
    expect(screen.queryByRole('textbox', { name: /nomadNetwork.serving.editorAria/ })).toBeNull();

    // Path traversal is rejected.
    await user.clear(nameInput);
    await user.type(nameInput, '../escape.mu');
    await user.click(createBtn);
    expect(screen.getByRole('alert')).toHaveTextContent('nomadNetwork.serving.invalidPageName');
    expect(screen.queryByRole('textbox', { name: /nomadNetwork.serving.editorAria/ })).toBeNull();

    // Bare name automatically appends .mu and opens the editor.
    await user.clear(nameInput);
    await user.type(nameInput, 'notes');
    await user.click(createBtn);

    await waitFor(() => {
      expect(
        screen.getByRole('textbox', { name: 'nomadNetwork.serving.editorAria' }),
      ).toBeInTheDocument();
    });
    expect(screen.getByText('notes.mu')).toBeInTheDocument();
    // A brand-new page cannot be deleted before it exists on disk.
    expect(
      screen.queryByRole('button', { name: 'nomadNetwork.serving.deletePage:notes.mu' }),
    ).toBeNull();
  });

  it('pre-fills index.mu in the new page dialog when index.mu does not exist yet', async () => {
    const user = userEvent.setup();
    proxyGet.mockImplementation((path: string) => {
      if (path === '/api/v1/nomadnetwork/serving') {
        return Promise.resolve({ ok: true, serving: servingStatus });
      }
      if (path === '/api/v1/nomadnetwork/serving/pages') {
        return Promise.resolve({ ok: true, pages: [] });
      }
      return Promise.resolve({ ok: false, error: 'unexpected' });
    });
    render(<NomadPageServerPanel isActive />);
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'nomadNetwork.serving.newPage' })).toBeEnabled();
    });

    await user.click(screen.getByRole('button', { name: 'nomadNetwork.serving.newPage' }));
    expect(screen.getByRole('textbox', { name: 'nomadNetwork.serving.newPageName' })).toHaveValue(
      'index.mu',
    );

    await user.click(screen.getByRole('button', { name: 'common.cancel' }));
    expect(screen.queryByRole('textbox', { name: 'nomadNetwork.serving.newPageName' })).toBeNull();
  });

  it('deletes a page after confirmation and refreshes the list', async () => {
    const user = userEvent.setup();
    render(<NomadPageServerPanel isActive />);
    await waitFor(() => {
      expect(screen.getByText('about.mu')).toBeInTheDocument();
    });

    await user.click(
      screen.getByRole('button', { name: 'nomadNetwork.serving.deletePage:about.mu' }),
    );
    expect(proxyDelete).not.toHaveBeenCalled();

    const pageListCallsBefore = proxyGet.mock.calls.filter(
      (c) => c[0] === '/api/v1/nomadnetwork/serving/pages',
    ).length;
    await user.click(
      screen.getByRole('button', { name: 'nomadNetwork.serving.deleteConfirmAria' }),
    );

    await waitFor(() => {
      expect(proxyDelete).toHaveBeenCalledWith('/api/v1/nomadnetwork/serving/pages?path=about.mu');
    });
    await waitFor(() => {
      const after = proxyGet.mock.calls.filter(
        (c) => c[0] === '/api/v1/nomadnetwork/serving/pages',
      ).length;
      expect(after).toBeGreaterThan(pageListCallsBefore);
    });
  });

  it('surfaces a delete failure as translated copy', async () => {
    const user = userEvent.setup();
    proxyDelete.mockResolvedValue({ ok: false, error: 'page_too_large' });
    render(<NomadPageServerPanel isActive />);
    await waitFor(() => {
      expect(screen.getByText('about.mu')).toBeInTheDocument();
    });

    await user.click(
      screen.getByRole('button', { name: 'nomadNetwork.serving.deletePage:about.mu' }),
    );
    await user.click(
      screen.getByRole('button', { name: 'nomadNetwork.serving.deleteConfirmAria' }),
    );

    await waitFor(() => {
      expect(screen.getByText('nomadNetwork.serving.pageTooLarge')).toBeInTheDocument();
    });
  });

  it('gates authoring controls on a content source, not on active serving', async () => {
    proxyGet.mockImplementation((path: string) => {
      if (path === '/api/v1/nomadnetwork/serving') {
        return Promise.resolve({
          ok: true,
          // Serving stopped but a folder is configured: mutations still work.
          serving: { ...servingStatus, running: false },
        });
      }
      if (path === '/api/v1/nomadnetwork/serving/pages') {
        return Promise.resolve({ ok: true, pages: [{ path: 'index.mu', size: 12 }] });
      }
      return Promise.resolve({ ok: false, error: 'unexpected' });
    });
    render(<NomadPageServerPanel isActive />);
    await waitFor(() => {
      expect(screen.getByText('index.mu')).toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: 'nomadNetwork.serving.newPage' })).toBeEnabled();
    expect(
      screen.getByRole('button', { name: 'nomadNetwork.serving.editPage:index.mu' }),
    ).toBeEnabled();
  });

  it('disables authoring controls when no content source is set', async () => {
    proxyGet.mockImplementation((path: string) => {
      if (path === '/api/v1/nomadnetwork/serving') {
        return Promise.resolve({
          ok: true,
          serving: {
            ...servingStatus,
            running: false,
            content_source: null,
            content_layout: null,
          },
        });
      }
      if (path === '/api/v1/nomadnetwork/serving/pages') {
        return Promise.resolve({ ok: true, pages: [{ path: 'index.mu', size: 12 }] });
      }
      return Promise.resolve({ ok: false, error: 'unexpected' });
    });
    render(<NomadPageServerPanel isActive />);
    await waitFor(() => {
      expect(screen.getByText('nomadNetwork.serving.contentSourceNone')).toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: 'nomadNetwork.serving.newPage' })).toBeDisabled();
    expect(
      screen.getByRole('button', { name: 'nomadNetwork.serving.editPage:index.mu' }),
    ).toBeDisabled();
  });

  it('chooses a content folder via the dialog', async () => {
    const user = userEvent.setup();
    showNomadContentSourceDialog.mockResolvedValue({
      canceled: false,
      path: '/Users/me/repos/nomad-page',
    });
    setNomadContentSource.mockResolvedValue({
      ok: true,
      serving: { ...servingStatus, content_source: '/Users/me/repos/nomad-page' },
    });
    render(<NomadPageServerPanel isActive />);
    await waitFor(() => {
      expect(screen.getByText('index.mu')).toBeInTheDocument();
    });
    await user.click(screen.getByRole('button', { name: 'nomadNetwork.serving.chooseFolderAria' }));
    await waitFor(() => {
      expect(setNomadContentSource).toHaveBeenCalledWith('/Users/me/repos/nomad-page');
    });
  });

  it('accepts a new empty folder so the first page can be authored', async () => {
    const user = userEvent.setup();
    let currentStatus = {
      ...servingStatus,
      running: false,
      content_source: null as string | null,
      content_layout: null as string | null,
    };
    proxyGet.mockImplementation((path: string) => {
      if (path === '/api/v1/nomadnetwork/serving') {
        return Promise.resolve({ ok: true, serving: currentStatus });
      }
      if (path === '/api/v1/nomadnetwork/serving/pages') {
        return Promise.resolve({ ok: true, pages: [] });
      }
      return Promise.resolve({ ok: false, error: 'unexpected' });
    });
    showNomadContentSourceDialog.mockResolvedValue({
      canceled: false,
      path: '/Users/me/new-pages',
    });
    setNomadContentSource.mockImplementation(() => {
      currentStatus = {
        ...currentStatus,
        content_source: '/Users/me/new-pages',
        content_layout: 'pages_dir',
      };
      return Promise.resolve({ ok: true, serving: currentStatus });
    });
    render(<NomadPageServerPanel isActive />);
    await waitFor(() => {
      expect(screen.getByText('nomadNetwork.serving.contentSourceNone')).toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: 'nomadNetwork.serving.newPage' })).toBeDisabled();

    await user.click(screen.getByRole('button', { name: 'nomadNetwork.serving.chooseFolderAria' }));

    await waitFor(() => {
      expect(screen.getByText('/Users/me/new-pages')).toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: 'nomadNetwork.serving.newPage' })).toBeEnabled();
  });

  it('explains why a folder was rejected', async () => {
    const user = userEvent.setup();
    showNomadContentSourceDialog.mockResolvedValue({
      canceled: false,
      path: '/Users/me/notes',
    });
    setNomadContentSource.mockResolvedValue({ ok: false, error: 'invalid_content_source' });
    render(<NomadPageServerPanel isActive />);
    await waitFor(() => {
      expect(screen.getByText('index.mu')).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: 'nomadNetwork.serving.chooseFolderAria' }));

    await waitFor(() => {
      expect(screen.getByText('nomadNetwork.serving.invalidContentSource')).toBeInTheDocument();
    });
  });

  it('does not offer a clear-folder control once a content source is set', async () => {
    render(<NomadPageServerPanel isActive />);
    await waitFor(() => {
      expect(screen.getByText('/tmp/nomad-page')).toBeInTheDocument();
    });
    expect(
      screen.getByRole('button', { name: 'nomadNetwork.serving.chooseFolderAria' }),
    ).toBeTruthy();
    const labels = screen.getAllByRole('button').map((b) => b.getAttribute('aria-label') ?? '');
    expect(labels.some((label) => /clearFolder/i.test(label))).toBe(false);
  });

  it('disables start serving until a content folder is chosen', async () => {
    proxyGet.mockImplementation((path: string) => {
      if (path === '/api/v1/nomadnetwork/serving') {
        return Promise.resolve({
          ok: true,
          serving: {
            ...servingStatus,
            running: false,
            content_source: null,
            content_layout: null,
          },
        });
      }
      if (path === '/api/v1/nomadnetwork/serving/pages') {
        return Promise.resolve({ ok: true, pages: [] });
      }
      return Promise.resolve({ ok: false, error: 'unexpected' });
    });
    render(<NomadPageServerPanel isActive />);
    await waitFor(() => {
      expect(screen.getByText('nomadNetwork.serving.contentSourceNone')).toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: 'nomadNetwork.serving.enable' })).toBeDisabled();
  });

  it('surfaces last_error from serving status', async () => {
    proxyGet.mockImplementation((path: string) => {
      if (path === '/api/v1/nomadnetwork/serving') {
        return Promise.resolve({
          ok: true,
          serving: {
            ...servingStatus,
            running: false,
            last_error: 'content_source_unavailable',
          },
        });
      }
      if (path === '/api/v1/nomadnetwork/serving/pages') {
        return Promise.resolve({ ok: true, pages: [] });
      }
      return Promise.resolve({ ok: false, error: 'unexpected' });
    });
    render(<NomadPageServerPanel isActive />);
    await waitFor(() => {
      expect(screen.getByText('nomadNetwork.serving.contentSourceUnavailable')).toBeInTheDocument();
    });
  });

  it('invokes preview callback for the local destination', async () => {
    const user = userEvent.setup();
    const onPreviewHostedSite = vi.fn();
    render(<NomadPageServerPanel isActive onPreviewHostedSite={onPreviewHostedSite} />);
    await waitFor(() => {
      expect(screen.getByText('nomadNetwork.serving.servingChip')).toBeInTheDocument();
    });
    await user.click(screen.getByRole('button', { name: 'nomadNetwork.serving.previewSiteAria' }));
    expect(onPreviewHostedSite).toHaveBeenCalledWith('aabbccddeeff00112233445566778899');
  });

  it('keeps an in-progress display name across status refresh', async () => {
    let statusListener: ((s: { running: boolean; port: number }) => void) | undefined;
    onReticulumStatus.mockImplementation((cb: (s: { running: boolean; port: number }) => void) => {
      statusListener = cb;
      return () => {};
    });
    render(<NomadPageServerPanel isActive />);
    await waitFor(() => {
      expect(screen.getByDisplayValue('Home')).toBeInTheDocument();
    });

    const input = screen.getByLabelText('nomadNetwork.serving.displayName');
    fireEvent.change(input, { target: { value: 'My Node' } });
    expect(input).toHaveValue('My Node');

    proxyGet.mockImplementation((path: string) => {
      if (path === '/api/v1/nomadnetwork/serving') {
        return Promise.resolve({
          ok: true,
          serving: { ...servingStatus, display_name: 'Nomad node' },
        });
      }
      if (path === '/api/v1/nomadnetwork/serving/pages') {
        return Promise.resolve({ ok: true, pages: [{ path: 'index.mu', size: 12 }] });
      }
      return Promise.resolve({ ok: false, error: 'unexpected' });
    });
    const servingCallsBefore = proxyGet.mock.calls.filter(
      (c) => c[0] === '/api/v1/nomadnetwork/serving',
    ).length;
    statusListener?.({ running: true, port: 7700 });

    await waitFor(() => {
      const servingCalls = proxyGet.mock.calls.filter(
        (c) => c[0] === '/api/v1/nomadnetwork/serving',
      ).length;
      expect(servingCalls).toBeGreaterThan(servingCallsBefore);
    });
    expect(screen.getByDisplayValue('My Node')).toBeInTheDocument();
  });

  it('surfaces pages-list errors instead of clearing them', async () => {
    proxyGet.mockImplementation((path: string) => {
      if (path === '/api/v1/nomadnetwork/serving') {
        return Promise.resolve({
          ok: true,
          serving: { ...servingStatus, running: false },
        });
      }
      if (path === '/api/v1/nomadnetwork/serving/pages') {
        return Promise.resolve({ ok: false, error: 'nomad_busy' });
      }
      return Promise.resolve({ ok: false, error: 'unexpected' });
    });
    render(<NomadPageServerPanel isActive />);
    await waitFor(() => {
      expect(screen.getByText('nomadNetwork.errors.nomadBusy')).toBeInTheDocument();
    });
  });

  it('has no axe violations for serving chip contrast', async () => {
    const { container } = render(<NomadPageServerPanel isActive />);
    await waitFor(() => {
      expect(screen.getByText('nomadNetwork.serving.servingChip')).toBeInTheDocument();
    });
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
  });

  describe('page access', () => {
    const OWN = '0123456789abcdef0123456789abcdef';
    const FRIEND = 'fedcba9876543210fedcba9876543210';

    function mockAcl(acl: Record<string, unknown>) {
      proxyGet.mockImplementation((path: string) => {
        if (path === '/api/v1/nomadnetwork/serving') {
          return Promise.resolve({ ok: true, serving: servingStatus });
        }
        if (path === '/api/v1/nomadnetwork/serving/pages') {
          return Promise.resolve({ ok: true, pages: [{ path: 'members/board.mu', size: 8 }] });
        }
        if (path === '/api/v1/nomadnetwork/serving/acl?path=members%2Fboard.mu') {
          return Promise.resolve(acl);
        }
        return Promise.resolve({ ok: false, error: 'unexpected' });
      });
    }

    async function openAccess(user: ReturnType<typeof userEvent.setup>) {
      render(<NomadPageServerPanel isActive />);
      await waitFor(() => {
        expect(screen.getByText('members/board.mu')).toBeInTheDocument();
      });
      await user.click(
        screen.getByRole('button', {
          name: 'nomadNetwork.serving.restrictPageAria:members/board.mu',
        }),
      );
      return screen.findByRole('dialog');
    }

    function listBox() {
      return screen.getByRole('textbox', {
        name: 'nomadNetwork.serving.restrictListAria:members/board.mu',
      });
    }

    beforeEach(() => {
      resetReticulumIdentityStoreForTests();
      useReticulumIdentityStore.setState({
        identity: { configured: true, identity_hash: OWN, lxmf_hash: FRIEND },
      });
      proxyPut.mockResolvedValue({ ok: true });
    });

    it('loads the page access list through the acl route and saves it', async () => {
      const user = userEvent.setup();
      mockAcl({ ok: true, path: 'members/board.mu', exists: false, content: '' });
      await openAccess(user);

      expect(proxyGet).toHaveBeenCalledWith(
        '/api/v1/nomadnetwork/serving/acl?path=members%2Fboard.mu',
      );
      expect(screen.getByText('nomadNetwork.serving.restrictStatusOff')).toBeInTheDocument();
      expect(screen.getByText('nomadNetwork.serving.restrictEmptyWarning')).toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: /nomadNetwork.serving.restrictRemoveAria/ }),
      ).toBeNull();

      await user.type(listBox(), FRIEND);
      const pageListCallsBefore = proxyGet.mock.calls.filter(
        (c) => c[0] === '/api/v1/nomadnetwork/serving/pages',
      ).length;
      await user.click(
        screen.getByRole('button', {
          name: 'nomadNetwork.serving.restrictSaveAria:members/board.mu',
        }),
      );

      await waitFor(() => {
        expect(proxyPut).toHaveBeenCalledWith('/api/v1/nomadnetwork/serving/acl', {
          path: 'members/board.mu',
          content: FRIEND,
        });
      });
      await waitFor(() => {
        expect(screen.queryByRole('dialog')).toBeNull();
      });
      await waitFor(() => {
        const after = proxyGet.mock.calls.filter(
          (c) => c[0] === '/api/v1/nomadnetwork/serving/pages',
        ).length;
        expect(after).toBeGreaterThan(pageListCallsBefore);
      });
    });

    it('adds my own identity hash once', async () => {
      const user = userEvent.setup();
      mockAcl({ ok: true, path: 'members/board.mu', exists: true, content: `${FRIEND}\n` });
      await openAccess(user);
      await waitFor(() => {
        expect(listBox()).toHaveValue(`${FRIEND}\n`);
      });

      const addSelf = screen.getByRole('button', {
        name: 'nomadNetwork.serving.restrictAddSelfAria',
      });
      await user.click(addSelf);
      expect(listBox()).toHaveValue(`${FRIEND}\n${OWN}\n`);
      expect(addSelf).toBeDisabled();
    });

    it('blocks saving when a line is not an identity hash', async () => {
      const user = userEvent.setup();
      mockAcl({ ok: true, path: 'members/board.mu', exists: false, content: '' });
      await openAccess(user);

      await user.type(listBox(), 'not-a-hash');
      expect(screen.getByRole('alert')).toHaveTextContent(
        'nomadNetwork.serving.restrictInvalidLines',
      );
      expect(
        screen.getByRole('button', {
          name: 'nomadNetwork.serving.restrictSaveAria:members/board.mu',
        }),
      ).toBeDisabled();
    });

    it('removes an existing restriction only after confirmation', async () => {
      const user = userEvent.setup();
      mockAcl({ ok: true, path: 'members/board.mu', exists: true, content: `${OWN}\n` });
      await openAccess(user);

      await user.click(
        await screen.findByRole('button', {
          name: 'nomadNetwork.serving.restrictRemoveAria:members/board.mu',
        }),
      );
      expect(proxyDelete).not.toHaveBeenCalled();
      await user.click(
        screen.getByRole('button', { name: 'nomadNetwork.serving.restrictRemoveConfirmAria' }),
      );
      await waitFor(() => {
        expect(proxyDelete).toHaveBeenCalledWith(
          '/api/v1/nomadnetwork/serving/acl?path=members%2Fboard.mu',
        );
      });
      await waitFor(() => {
        expect(screen.queryByRole('dialog')).toBeNull();
      });
    });

    it('surfaces a load failure', async () => {
      const user = userEvent.setup();
      mockAcl({ ok: false, error: 'page_not_found' });
      await openAccess(user);
      expect(await screen.findByText('nomadNetwork.serving.pageNotFound')).toBeInTheDocument();
    });

    it('keeps Save disabled after a load failure so the empty draft cannot overwrite the list', async () => {
      const user = userEvent.setup();
      mockAcl({ ok: false, error: 'page_io_error' });
      await openAccess(user);
      await waitFor(() => {
        expect(listBox()).toBeEnabled();
      });
      await user.type(listBox(), FRIEND);
      expect(
        screen.getByRole('button', {
          name: 'nomadNetwork.serving.restrictSaveAria:members/board.mu',
        }),
      ).toBeDisabled();
      expect(proxyPut).not.toHaveBeenCalled();
    });

    it('ignores Escape and backdrop clicks while a save is in flight', async () => {
      const user = userEvent.setup();
      mockAcl({ ok: true, path: 'members/board.mu', exists: false, content: '' });
      let finishSave: (body: unknown) => void = () => {};
      proxyPut.mockImplementation(
        () =>
          new Promise((resolve) => {
            finishSave = resolve;
          }),
      );
      await openAccess(user);
      await user.type(listBox(), FRIEND);
      await user.click(
        screen.getByRole('button', {
          name: 'nomadNetwork.serving.restrictSaveAria:members/board.mu',
        }),
      );
      await waitFor(() => {
        expect(proxyPut).toHaveBeenCalled();
      });

      fireEvent.keyDown(document, { key: 'Escape' });
      await user.click(
        screen.getByRole('button', { name: 'nomadNetwork.serving.restrictCloseAria' }),
      );
      expect(screen.getByRole('dialog')).toBeInTheDocument();

      finishSave({ ok: true });
      await waitFor(() => {
        expect(screen.queryByRole('dialog')).toBeNull();
      });
    });

    it('recognises my identity hash regardless of case', async () => {
      const user = userEvent.setup();
      useReticulumIdentityStore.setState({
        identity: { configured: true, identity_hash: ` ${OWN.toUpperCase()} `, lxmf_hash: FRIEND },
      });
      mockAcl({ ok: true, path: 'members/board.mu', exists: true, content: `${OWN}\n` });
      await openAccess(user);
      await waitFor(() => {
        expect(listBox()).toHaveValue(`${OWN}\n`);
      });
      expect(
        screen.getByRole('button', { name: 'nomadNetwork.serving.restrictAddSelfAria' }),
      ).toBeDisabled();
    });

    it('has no axe violations in the access dialog', async () => {
      const user = userEvent.setup();
      mockAcl({ ok: true, path: 'members/board.mu', exists: true, content: `${OWN}\n` });
      const dialog = await openAccess(user);
      await waitFor(() => {
        expect(listBox()).toHaveValue(`${OWN}\n`);
      });
      hydrateAxeThemeColors(dialog);
      expect(await axe(dialog)).toHaveNoViolations();
    });
  });
});
