import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts && Object.keys(opts).length > 0 ? `${key}:${JSON.stringify(opts)}` : key,
  }),
}));

const refreshIdentity = vi.fn();

const { TEST_IDENTITY_HASH, identityState } = vi.hoisted(() => {
  const TEST_IDENTITY_HASH = 'aabbccddeeff00112233445566778899';
  return {
    TEST_IDENTITY_HASH,
    identityState: {
      configured: true,
      identity_hash: TEST_IDENTITY_HASH,
      lxmf_hash: 'def0123456789abcdef0123456789abc',
      display_name: 'Existing Name',
      public_key: null as string | null,
    },
  };
});

vi.mock('@/renderer/lib/reticulum/useReticulumSidecarApi', () => ({
  useReticulumSidecarApi: () => ({
    sidecarApiReady: true,
    identity: identityState,
    statsSummary: null,
    appInfo: null,
    refreshIdentity,
  }),
}));

vi.mock('./QrCodeImage', () => ({
  default: ({ value, ariaLabel }: { value: string; ariaLabel?: string }) => (
    <img alt={ariaLabel} data-testid="identity-qr" data-value={value} />
  ),
}));

vi.mock('../stores/reticulumPeerStore', () => ({
  refreshReticulumPeersFromSidecar: vi.fn().mockResolvedValue([]),
  useReticulumPeerStore: (selector: (s: { peers: Map<string, unknown> }) => unknown) =>
    selector({ peers: new Map([['a', {}]]) }),
}));

import { useBlockStore } from '@/renderer/stores/blockStore';
import { buildLxmaContactUri } from '@/shared/meshClientDeepLink';
import { formatReticulumIdentityFingerprint } from '@/shared/reticulumIdentityFingerprint';

import { ReticulumNetworkPanel } from './ReticulumNetworkPanel';
import { ToastProvider } from './Toast';

describe('ReticulumNetworkPanel', () => {
  it('shows an error toast when the setup guide destination is unavailable', async () => {
    const onOpenSetupGuide = vi.fn().mockReturnValue(false);
    render(
      <ToastProvider>
        <ReticulumNetworkPanel
          connecting={false}
          onStartStack={vi.fn()}
          onOpenSetupGuide={onOpenSetupGuide}
        />
      </ToastProvider>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'reticulumSetup.open' }));
    expect(onOpenSetupGuide).toHaveBeenCalledOnce();
    expect(await screen.findByText('reticulumSetup.tabUnavailable')).toBeVisible();
    expect(screen.getByRole('button', { name: 'common.dismiss' })).toBeInTheDocument();
  });

  it('offers the setup guide through the Connection navigation callback', async () => {
    const onOpenSetupGuide = vi.fn().mockReturnValue(true);
    render(
      <ReticulumNetworkPanel
        connecting={false}
        onStartStack={vi.fn()}
        onOpenSetupGuide={onOpenSetupGuide}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'reticulumSetup.open' }));
    expect(onOpenSetupGuide).toHaveBeenCalledOnce();
  });

  beforeEach(() => {
    refreshIdentity.mockReset();
    identityState.public_key = null;
    identityState.lxmf_hash = 'def0123456789abcdef0123456789abc';
    identityState.identity_hash = TEST_IDENTITY_HASH;
    identityState.display_name = 'Existing Name';
    window.electronAPI.reticulum.proxyGet = vi.fn().mockImplementation((path: string) => {
      if (path === '/api/v1/stack/settings') {
        return Promise.resolve({
          enable_transport: true,
          share_instance: true,
          loglevel: 3,
          announce_interval_sec: 600,
        });
      }
      return Promise.resolve({});
    });
    window.electronAPI.reticulum.proxyPut = vi.fn().mockResolvedValue({ ok: true });
    window.electronAPI.reticulum.proxyPost = vi.fn().mockResolvedValue({ ok: true });
    useBlockStore.setState({ byProtocol: {} });
  });

  it('does not render flasher or factory reset sections', () => {
    render(<ReticulumNetworkPanel connecting={false} onStartStack={async () => {}} />);

    expect(screen.queryByText('flasher.title')).not.toBeInTheDocument();
    expect(screen.queryByText('adminPanel.reticulumFactoryReset.title')).not.toBeInTheDocument();
  });

  it('renders the blocked contacts section for a hydrated Reticulum identity', () => {
    useBlockStore.setState({
      byProtocol: {
        reticulum: { identityId: 'id-1', hashes: new Set(), entries: [], loaded: true },
      },
    });

    render(<ReticulumNetworkPanel connecting={false} onStartStack={async () => {}} />);

    expect(screen.getByText('appPanel.reticulumBlocklist.title')).toBeInTheDocument();
    expect(screen.getByText('appPanel.reticulumBlocklist.exportButton')).toBeInTheDocument();
    expect(screen.getByText('appPanel.reticulumBlocklist.importButton')).toBeInTheDocument();
  });

  it('hides the blocked contacts section when the hydrated identity is not Reticulum', () => {
    useBlockStore.setState({
      byProtocol: {
        meshtastic: { identityId: 'id-1', hashes: new Set(), entries: [], loaded: true },
      },
    });

    render(<ReticulumNetworkPanel connecting={false} onStartStack={async () => {}} />);

    expect(screen.queryByText('appPanel.reticulumBlocklist.title')).not.toBeInTheDocument();
  });

  it('renders RMAP discovery section when sidecar is ready', async () => {
    window.electronAPI.reticulum.proxyGet = vi.fn().mockImplementation((path: string) => {
      if (path === '/api/v1/stack/settings') {
        return Promise.resolve({
          enable_transport: true,
          share_instance: true,
          loglevel: 3,
          announce_interval_sec: 600,
        });
      }
      if (path === '/api/v1/interfaces') {
        return Promise.resolve({ interfaces: [] });
      }
      return Promise.resolve({});
    });
    render(<ReticulumNetworkPanel connecting={false} onStartStack={async () => {}} />);
    expect(await screen.findByText('reticulumRmapDiscovery.sectionTitle')).toBeInTheDocument();
  });

  it('saves only dirty stack-settings fields without announce_interval_sec', async () => {
    const user = userEvent.setup();
    render(<ReticulumNetworkPanel connecting={false} onStartStack={async () => {}} />);

    const enableTransport = await screen.findByRole('checkbox', {
      name: 'networkPanel.reticulumStackSettings.enableTransport',
    });
    const saveBtn = await screen.findByRole('button', {
      name: 'networkPanel.reticulumStackSettings.save',
    });
    await waitFor(() => {
      expect(saveBtn).not.toBeDisabled();
    });
    await user.click(enableTransport);
    await user.click(saveBtn);

    await waitFor(() => {
      expect(window.electronAPI.reticulum.proxyPut).toHaveBeenCalledWith('/api/v1/stack/settings', {
        enable_transport: false,
      });
    });
    const putArg = vi
      .mocked(window.electronAPI.reticulum.proxyPut)
      .mock.calls.find((c) => c[0] === '/api/v1/stack/settings')?.[1] as Record<string, unknown>;
    expect(putArg).not.toHaveProperty('announce_interval_sec');
    expect(putArg).not.toHaveProperty('share_instance');
  });

  it('defaults the slow-RF announce filter on and saves toggling it off', async () => {
    const user = userEvent.setup();
    render(<ReticulumNetworkPanel connecting={false} onStartStack={async () => {}} />);

    const filterToggle = await screen.findByRole('checkbox', {
      name: 'networkPanel.reticulumStackSettings.slowRfAnnounceFilter',
    });
    // beforeEach settings payload omits slow_rf_announce_filter -> default on.
    expect(filterToggle).toBeChecked();

    const saveBtn = await screen.findByRole('button', {
      name: 'networkPanel.reticulumStackSettings.save',
    });
    await waitFor(() => {
      expect(saveBtn).not.toBeDisabled();
    });
    await user.click(filterToggle);
    await user.click(saveBtn);

    await waitFor(() => {
      expect(window.electronAPI.reticulum.proxyPut).toHaveBeenCalledWith('/api/v1/stack/settings', {
        slow_rf_announce_filter: false,
      });
    });
  });

  it('defaults stamping on but enforcement off, and saves toggles with a restart toast', async () => {
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <ReticulumNetworkPanel connecting={false} onStartStack={async () => {}} />
      </ToastProvider>,
    );

    const enableStamping = await screen.findByRole('checkbox', {
      name: 'networkPanel.reticulumStackSettings.enableStampingAria',
    });
    const enforceStamps = screen.getByRole('checkbox', {
      name: 'networkPanel.reticulumStackSettings.enforceStampsAria',
    });
    const linkMtu = screen.getByRole('checkbox', {
      name: 'networkPanel.reticulumStackSettings.linkMtuDiscoveryAria',
    });
    // Fixture omits enable_stamping -> defaults on (Reticulum 1.6.1+ emission).
    expect(enableStamping).toBeChecked();
    expect(enforceStamps).not.toBeChecked();
    expect(linkMtu).toBeChecked();

    const saveBtn = await screen.findByRole('button', {
      name: 'networkPanel.reticulumStackSettings.save',
    });
    await waitFor(() => {
      expect(saveBtn).not.toBeDisabled();
    });
    await user.click(enableStamping);
    await user.click(enforceStamps);
    await user.click(linkMtu);
    await user.click(saveBtn);

    await waitFor(() => {
      expect(window.electronAPI.reticulum.proxyPut).toHaveBeenCalledWith('/api/v1/stack/settings', {
        enable_stamping: false,
        enforce_stamps: true,
        link_mtu_discovery: false,
      });
    });
    expect(
      await screen.findByText('networkPanel.reticulumStackSettings.stampMtuRestartRequired'),
    ).toBeInTheDocument();
  });

  it('saves the duplicate-hashlist cap and shows live transport tables', async () => {
    window.electronAPI.reticulum.proxyGet = vi.fn().mockImplementation((path: string) => {
      if (path === '/api/v1/stack/settings') {
        return Promise.resolve({ hashlist_maxsize: 0 });
      }
      if (path === '/api/v1/diagnostics') {
        return Promise.resolve({
          tables: {
            path_table: 12,
            announce_table: 3,
            held_announces: 1,
            link_table: 2,
            reverse_table: 4,
            packet_hashlist: 55,
            packet_hashlist_max: 1_000,
          },
        });
      }
      return Promise.resolve({});
    });
    const user = userEvent.setup();
    render(<ReticulumNetworkPanel connecting={false} onStartStack={async () => {}} />);

    expect(await screen.findByTestId('reticulum-transport-tables')).toHaveTextContent(
      'networkPanel.reticulumStackSettings.transportTables',
    );
    const input = screen.getByRole('spinbutton', {
      name: 'networkPanel.reticulumStackSettings.hashlistMaxsizeAria',
    });
    await user.clear(input);
    await user.type(input, '250000');
    const saveBtn = await screen.findByRole('button', {
      name: 'networkPanel.reticulumStackSettings.save',
    });
    await waitFor(() => {
      expect(saveBtn).not.toBeDisabled();
    });
    await user.click(saveBtn);
    await waitFor(() => {
      expect(window.electronAPI.reticulum.proxyPut).toHaveBeenCalledWith('/api/v1/stack/settings', {
        hashlist_maxsize: 250_000,
      });
    });
  });

  it('skips stack settings PUT when the form is unchanged', async () => {
    const user = userEvent.setup();
    render(<ReticulumNetworkPanel connecting={false} onStartStack={async () => {}} />);

    const saveBtn = await screen.findByRole('button', {
      name: 'networkPanel.reticulumStackSettings.save',
    });
    await waitFor(() => {
      expect(saveBtn).not.toBeDisabled();
    });
    vi.mocked(window.electronAPI.reticulum.proxyPut).mockClear();
    await user.click(saveBtn);

    expect(window.electronAPI.reticulum.proxyPut).not.toHaveBeenCalledWith(
      '/api/v1/stack/settings',
      expect.anything(),
    );
  });

  it('keeps Save disabled while stack-settings baseline has not loaded', () => {
    window.electronAPI.reticulum.proxyGet = vi.fn().mockImplementation((path: string) => {
      if (path === '/api/v1/stack/settings') {
        return new Promise(() => {
          /* never resolves — baseline stays unset */
        });
      }
      return Promise.resolve({ ok: true, preference: 'lowest', pins: {} });
    });
    render(<ReticulumNetworkPanel connecting={false} onStartStack={async () => {}} />);
    expect(screen.getByText('networkPanel.reticulumStackSettings.save')).toBeDisabled();
  });

  it('renders private key and backup import controls when identity is configured', async () => {
    render(<ReticulumNetworkPanel connecting={false} onStartStack={async () => {}} />);
    expect(
      await screen.findByLabelText('connectionPanel.reticulumIdentity.importPrivateKeyLabel'),
    ).toBeInTheDocument();
    expect(
      screen.getByLabelText('connectionPanel.reticulumIdentity.importBackupLabel'),
    ).toBeInTheDocument();
    expect(
      screen.getByLabelText('connectionPanel.reticulumIdentity.importBackupPin'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('connectionPanel.reticulumIdentity.replaceIdentitySection'),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'connectionPanel.reticulumIdentity.exportAria' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'connectionPanel.reticulumIdentity.exportRawAria' }),
    ).toBeInTheDocument();
    expect(
      screen.getByLabelText('connectionPanel.reticulumIdentity.exportPassphraseConfirm'),
    ).toBeInTheDocument();
  });

  it('renders lxma identity QR when public_key is 128 hex', async () => {
    const user = userEvent.setup();
    const pub = 'ab'.repeat(64);
    identityState.public_key = pub;
    const expected = buildLxmaContactUri(identityState.lxmf_hash, pub);
    render(<ReticulumNetworkPanel connecting={false} onStartStack={async () => {}} />);
    await user.click(await screen.findByRole('button', { name: 'qrIngest.showIdentityQrAria' }));
    const img = await screen.findByTestId('identity-qr');
    expect(img.getAttribute('data-value')).toBe(expected);
  });

  it('renders identity hash label when identity is configured', async () => {
    render(<ReticulumNetworkPanel connecting={false} onStartStack={async () => {}} />);

    expect(
      await screen.findByText('connectionPanel.reticulumIdentity.identityHashLabel'),
    ).toBeInTheDocument();
    expect(screen.getByText(`${TEST_IDENTITY_HASH.slice(0, 24)}…`)).toBeInTheDocument();
  });

  it('writes full identity hash to clipboard via electronAPI', async () => {
    const user = userEvent.setup();
    const writeText = vi.mocked(window.electronAPI.clipboard.writeText);
    writeText.mockClear();

    render(<ReticulumNetworkPanel connecting={false} onStartStack={async () => {}} />);

    await user.click(
      await screen.findByRole('button', {
        name: 'connectionPanel.reticulumIdentity.copyIdentityHash',
      }),
    );
    expect(writeText).toHaveBeenCalledWith(TEST_IDENTITY_HASH);
  });

  it('shows and copies the full identity fingerprint', async () => {
    const user = userEvent.setup();
    const writeText = vi.mocked(window.electronAPI.clipboard.writeText);
    writeText.mockClear();
    const fingerprint = formatReticulumIdentityFingerprint(TEST_IDENTITY_HASH);

    render(<ReticulumNetworkPanel connecting={false} onStartStack={async () => {}} />);

    expect(
      await screen.findByText('connectionPanel.reticulumIdentity.fingerprintLabel'),
    ).toBeInTheDocument();
    expect(screen.getByText(fingerprint)).toBeInTheDocument();
    await user.click(
      screen.getByRole('button', { name: 'connectionPanel.reticulumIdentity.copyFingerprint' }),
    );
    expect(writeText).toHaveBeenCalledWith(fingerprint);
  });

  it('writes full LXMF hash to clipboard via electronAPI', async () => {
    const user = userEvent.setup();
    const writeText = vi.mocked(window.electronAPI.clipboard.writeText);
    writeText.mockClear();

    render(<ReticulumNetworkPanel connecting={false} onStartStack={async () => {}} />);

    await user.click(
      await screen.findByRole('button', { name: 'connectionPanel.reticulumIdentity.copyLxmfHash' }),
    );
    expect(writeText).toHaveBeenCalledWith('def0123456789abcdef0123456789abc');
  });

  it('saves display name via identity display-name API and refreshes identity', async () => {
    const user = userEvent.setup();
    render(<ReticulumNetworkPanel connecting={false} onStartStack={async () => {}} />);

    const nameInput = await screen.findByLabelText('connectionPanel.reticulumIdentity.displayName');
    expect(nameInput).toHaveValue('Existing Name');
    await user.clear(nameInput);
    await user.type(nameInput, 'NV0N');
    await user.click(screen.getByText('connectionPanel.reticulumIdentity.saveDisplayName'));

    await waitFor(() => {
      expect(window.electronAPI.reticulum.proxyPost).toHaveBeenCalledWith(
        '/api/v1/identity/display-name',
        { display_name: 'NV0N' },
      );
    });
    expect(refreshIdentity).toHaveBeenCalled();
    expect(
      await screen.findByText('connectionPanel.reticulumIdentity.displayNameSaved'),
    ).toBeInTheDocument();
  });

  it('serializes identity generate and disables other identity actions while in flight', async () => {
    identityState.lxmf_hash = '';
    const user = userEvent.setup();
    let resolveGenerate: ((value: unknown) => void) | undefined;
    const proxyPost = vi.fn().mockImplementation((path: string) => {
      if (path === '/api/v1/identity/generate') {
        return new Promise((resolve) => {
          resolveGenerate = resolve;
        });
      }
      return Promise.resolve({ ok: true });
    });
    window.electronAPI.reticulum.proxyPost = proxyPost;
    render(<ReticulumNetworkPanel connecting={false} onStartStack={async () => {}} />);

    const generateBtn = await screen.findByRole('button', {
      name: 'connectionPanel.reticulumIdentity.generate',
    });
    const importBtn = screen.getByRole('button', {
      name: 'connectionPanel.reticulumIdentity.import',
    });
    await user.click(generateBtn);
    await waitFor(() => {
      expect(proxyPost).toHaveBeenCalledTimes(1);
    });
    expect(generateBtn).toBeDisabled();
    expect(importBtn).toBeDisabled();
    await user.click(importBtn);
    expect(proxyPost).toHaveBeenCalledTimes(1);

    resolveGenerate?.({ ok: true, mnemonic: 'test mnemonic' });
    await waitFor(() => {
      expect(generateBtn).not.toBeDisabled();
    });
  });

  it('gates stack settings controls until the baseline snapshot has loaded', async () => {
    let resolveSettings: ((value: unknown) => void) | undefined;
    window.electronAPI.reticulum.proxyGet = vi.fn().mockImplementation((path: string) => {
      if (path === '/api/v1/stack/settings') {
        return new Promise((resolve) => {
          resolveSettings = resolve;
        });
      }
      return Promise.resolve({});
    });
    render(<ReticulumNetworkPanel connecting={false} onStartStack={async () => {}} />);

    const enableTransport = await screen.findByRole('checkbox', {
      name: 'networkPanel.reticulumStackSettings.enableTransport',
    });
    expect(enableTransport).toBeDisabled();
    const retry = screen.getByRole('button', { name: 'common.retry' });
    expect(retry).toBeDisabled();
    resolveSettings?.({
      enable_transport: true,
      share_instance: false,
      loglevel: 4,
    });
    await waitFor(() => {
      expect(enableTransport).not.toBeDisabled();
    });
    expect(screen.queryByRole('button', { name: 'common.retry' })).not.toBeInTheDocument();
    expect(enableTransport).toBeChecked();
  });

  it('offers retry after the initial stack settings load fails', async () => {
    const user = userEvent.setup();
    const debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {});
    let calls = 0;
    window.electronAPI.reticulum.proxyGet = vi.fn().mockImplementation((path: string) => {
      if (path === '/api/v1/stack/settings') {
        calls += 1;
        if (calls === 1) return Promise.reject(new Error('proxy down'));
        return Promise.resolve({
          enable_transport: true,
          share_instance: false,
          loglevel: 3,
        });
      }
      return Promise.resolve({});
    });
    try {
      render(<ReticulumNetworkPanel connecting={false} onStartStack={async () => {}} />);
      await waitFor(() => {
        expect(debugSpy).toHaveBeenCalledWith(expect.stringContaining('stack settings proxy down'));
      });
      const retry = screen.getByRole('button', { name: 'common.retry' });
      await user.click(retry);
      const enableTransport = screen.getByRole('checkbox', {
        name: 'networkPanel.reticulumStackSettings.enableTransport',
      });
      await waitFor(() => {
        expect(enableTransport).not.toBeDisabled();
      });
      expect(enableTransport).toBeChecked();
    } finally {
      debugSpy.mockRestore();
    }
  });

  it('disables Retry while a retry request is pending', async () => {
    const user = userEvent.setup();
    const debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {});
    let calls = 0;
    let resolveRetry: ((value: unknown) => void) | undefined;
    window.electronAPI.reticulum.proxyGet = vi.fn().mockImplementation((path: string) => {
      if (path === '/api/v1/stack/settings') {
        calls += 1;
        if (calls === 1) return Promise.reject(new Error('proxy down'));
        return new Promise((resolve) => {
          resolveRetry = resolve;
        });
      }
      return Promise.resolve({});
    });
    try {
      render(<ReticulumNetworkPanel connecting={false} onStartStack={async () => {}} />);
      await waitFor(() => {
        expect(debugSpy).toHaveBeenCalledWith(expect.stringContaining('stack settings proxy down'));
      });
      const retry = screen.getByRole('button', { name: 'common.retry' });
      expect(retry).toBeEnabled();
      await user.click(retry);
      expect(retry).toBeDisabled();
      expect(calls).toBe(2);
      resolveRetry?.({
        enable_transport: true,
        share_instance: false,
        loglevel: 3,
      });
      const enableTransport = screen.getByRole('checkbox', {
        name: 'networkPanel.reticulumStackSettings.enableTransport',
      });
      await waitFor(() => {
        expect(enableTransport).not.toBeDisabled();
      });
      expect(enableTransport).toBeChecked();
    } finally {
      debugSpy.mockRestore();
    }
  });

  it('shows replace confirm when importing private key over existing identity', async () => {
    const user = userEvent.setup();
    window.electronAPI.reticulum.proxyPost = vi.fn().mockResolvedValue({
      ok: false,
      error: 'identity_already_configured',
    });
    render(<ReticulumNetworkPanel connecting={false} onStartStack={async () => {}} />);

    const textarea = await screen.findByLabelText(
      'connectionPanel.reticulumIdentity.importPrivateKeyLabel',
    );
    await user.click(textarea);
    await user.paste('aa'.repeat(64));
    await user.click(screen.getByText('connectionPanel.reticulumIdentity.importPrivateKey'));

    expect(
      await screen.findByText('connectionPanel.reticulumIdentity.replaceIdentityConfirmTitle'),
    ).toBeInTheDocument();
  });

  it('blocks .rsi export when backup PINs do not match', async () => {
    const user = userEvent.setup();
    const proxyPost = vi.fn().mockResolvedValue({ ok: true });
    window.electronAPI.reticulum.proxyPost = proxyPost;
    render(<ReticulumNetworkPanel connecting={false} onStartStack={async () => {}} />);

    await user.type(
      await screen.findByLabelText('connectionPanel.reticulumIdentity.exportPassphrase'),
      '123456',
    );
    await user.type(
      screen.getByLabelText('connectionPanel.reticulumIdentity.exportPassphraseConfirm'),
      '654321',
    );
    await user.click(
      screen.getByRole('button', { name: 'connectionPanel.reticulumIdentity.exportAria' }),
    );

    expect(
      await screen.findByText('connectionPanel.reticulumIdentity.exportPassphraseMismatch'),
    ).toBeInTheDocument();
    expect(proxyPost).not.toHaveBeenCalledWith('/api/v1/identity/export', expect.anything());
  });

  it('blocks .rsi export when backup PIN is empty', async () => {
    const user = userEvent.setup();
    const proxyPost = vi.fn().mockResolvedValue({ ok: true });
    window.electronAPI.reticulum.proxyPost = proxyPost;
    render(<ReticulumNetworkPanel connecting={false} onStartStack={async () => {}} />);

    await user.click(
      await screen.findByRole('button', { name: 'connectionPanel.reticulumIdentity.exportAria' }),
    );

    expect(
      await screen.findByText('connectionPanel.reticulumIdentity.exportPassphraseRequired'),
    ).toBeInTheDocument();
    expect(proxyPost).not.toHaveBeenCalledWith('/api/v1/identity/export', expect.anything());
  });

  it('blocks raw identity export when backup PIN is empty', async () => {
    const user = userEvent.setup();
    render(<ReticulumNetworkPanel connecting={false} onStartStack={async () => {}} />);

    await user.click(
      await screen.findByRole('button', {
        name: 'connectionPanel.reticulumIdentity.exportRawAria',
      }),
    );

    expect(
      await screen.findByText('connectionPanel.reticulumIdentity.exportPassphraseRequired'),
    ).toBeInTheDocument();
  });

  it('blocks raw identity export when backup PINs do not match', async () => {
    const user = userEvent.setup();
    render(<ReticulumNetworkPanel connecting={false} onStartStack={async () => {}} />);

    await user.type(
      await screen.findByLabelText('connectionPanel.reticulumIdentity.exportPassphrase'),
      '123456',
    );
    await user.type(
      screen.getByLabelText('connectionPanel.reticulumIdentity.exportPassphraseConfirm'),
      '654321',
    );
    await user.click(
      screen.getByRole('button', { name: 'connectionPanel.reticulumIdentity.exportRawAria' }),
    );

    expect(
      await screen.findByText('connectionPanel.reticulumIdentity.exportPassphraseMismatch'),
    ).toBeInTheDocument();
  });

  it('saves .rsi export via dialog and clears PIN fields', async () => {
    const user = userEvent.setup();
    const saveDialog = vi.fn().mockResolvedValue({ path: '/tmp/out.rsi', error: null });
    window.electronAPI.reticulum.saveIdentityExportDialog = saveDialog;
    window.electronAPI.reticulum.proxyPost = vi.fn().mockImplementation((path: string) => {
      if (path === '/api/v1/identity/export') {
        return Promise.resolve({
          ok: true,
          backup: { format: 'ratspeak.identity.v2', file_name: 'abc-ratspeak-identity.rsi' },
          file_name: 'abc-ratspeak-identity.rsi',
        });
      }
      return Promise.resolve({ ok: true });
    });
    render(<ReticulumNetworkPanel connecting={false} onStartStack={async () => {}} />);

    const pin = await screen.findByLabelText('connectionPanel.reticulumIdentity.exportPassphrase');
    const confirm = screen.getByLabelText(
      'connectionPanel.reticulumIdentity.exportPassphraseConfirm',
    );
    await user.type(pin, '123456');
    await user.type(confirm, '123456');
    await user.click(
      screen.getByRole('button', { name: 'connectionPanel.reticulumIdentity.exportAria' }),
    );

    await waitFor(() => {
      expect(saveDialog).toHaveBeenCalledWith(
        expect.objectContaining({ defaultPath: 'abc-ratspeak-identity.rsi' }),
      );
    });
    expect(pin).toHaveValue('');
    expect(confirm).toHaveValue('');
    expect(screen.queryByDisplayValue(/ratspeak\.identity\.v2/)).not.toBeInTheDocument();
  });

  it('sends backup PIN and opens save dialog for raw identity export', async () => {
    const user = userEvent.setup();
    const saveDialog = vi.fn().mockResolvedValue({ path: '/tmp/out.identity', error: null });
    window.electronAPI.reticulum.saveIdentityExportDialog = saveDialog;
    window.electronAPI.reticulum.proxyPost = vi.fn().mockImplementation((path: string) => {
      if (path === '/api/v1/identity/export-raw') {
        return Promise.resolve({
          ok: true,
          raw: { data_base64: Buffer.alloc(64, 1).toString('base64'), file_name: 'id.identity' },
        });
      }
      return Promise.resolve({ ok: true });
    });
    render(<ReticulumNetworkPanel connecting={false} onStartStack={async () => {}} />);

    await user.type(
      await screen.findByLabelText('connectionPanel.reticulumIdentity.exportPassphrase'),
      '123456',
    );
    await user.type(
      screen.getByLabelText('connectionPanel.reticulumIdentity.exportPassphraseConfirm'),
      '123456',
    );
    await user.click(
      await screen.findByRole('button', {
        name: 'connectionPanel.reticulumIdentity.exportRawAria',
      }),
    );
    await waitFor(() => {
      expect(window.electronAPI.reticulum.proxyPost).toHaveBeenCalledWith(
        '/api/v1/identity/export-raw',
        { passphrase: '123456' },
      );
    });
    expect(saveDialog).toHaveBeenCalled();
  });

  it('rejects non-object .rsi JSON (null and array) without calling import-backup', async () => {
    const user = userEvent.setup();
    const proxyPost = vi.fn().mockResolvedValue({ ok: true });
    window.electronAPI.reticulum.proxyPost = proxyPost;
    render(<ReticulumNetworkPanel connecting={false} onStartStack={async () => {}} />);

    const textarea = await screen.findByLabelText(
      'connectionPanel.reticulumIdentity.importBackupLabel',
    );
    await user.clear(textarea);
    await user.click(textarea);
    await user.paste('null');
    await user.click(
      screen.getByRole('button', {
        name: 'connectionPanel.reticulumIdentity.importBackupAria',
      }),
    );
    expect(await screen.findByText('connectionPanel.reticulumIdentity.failed')).toBeInTheDocument();
    expect(proxyPost).not.toHaveBeenCalledWith('/api/v1/identity/import-backup', expect.anything());

    await user.clear(textarea);
    await user.click(textarea);
    await user.paste('[]');
    await user.click(
      screen.getByRole('button', {
        name: 'connectionPanel.reticulumIdentity.importBackupAria',
      }),
    );
    expect(await screen.findByText('connectionPanel.reticulumIdentity.failed')).toBeInTheDocument();
    expect(proxyPost).not.toHaveBeenCalledWith('/api/v1/identity/import-backup', expect.anything());
  });

  it('loads .rsi backup text from the open dialog', async () => {
    const user = userEvent.setup();
    window.electronAPI.reticulum.showIdentityBackupImportDialog = vi.fn().mockResolvedValue({
      path: '/tmp/id.rsi',
      contentText: '{"format":"ratspeak.identity.v2"}',
      error: null,
    });
    render(<ReticulumNetworkPanel connecting={false} onStartStack={async () => {}} />);

    await user.click(
      await screen.findByRole('button', {
        name: 'connectionPanel.reticulumIdentity.importBackupFromFileAria',
      }),
    );
    expect(
      await screen.findByDisplayValue('{"format":"ratspeak.identity.v2"}'),
    ).toBeInTheDocument();
  });

  it('renders Check config ok result via validateConfig', async () => {
    const user = userEvent.setup();
    const validateConfig = vi.fn().mockResolvedValue({ ok: true, issues: [] });
    window.electronAPI.reticulum.validateConfig = validateConfig;
    render(<ReticulumNetworkPanel connecting={false} onStartStack={async () => {}} />);

    await user.click(
      screen.getByRole('button', { name: 'networkPanel.reticulumConfigValidate.aria' }),
    );
    await waitFor(() => {
      expect(validateConfig).toHaveBeenCalled();
    });
    expect(await screen.findByText('networkPanel.reticulumConfigValidate.ok')).toBeInTheDocument();
  });

  it('explains why system Reticulum is not used next to the Share toggle', () => {
    render(<ReticulumNetworkPanel connecting={false} onStartStack={async () => {}} />);
    expect(screen.getByText('reticulum.systemRns.whyNotSupported')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'reticulum.systemRns.learnMoreAria' })).toHaveAttribute(
      'href',
      expect.stringContaining('#using-mesh-client-with-other-reticulum-apps'),
    );
    expect(
      screen.getByRole('button', { name: 'reticulum.systemRns.shareShowAria' }),
    ).toBeInTheDocument();
  });

  it('renders Check config issues via audit i18n keys', async () => {
    const user = userEvent.setup();
    window.electronAPI.reticulum.validateConfig = vi.fn().mockResolvedValue({
      ok: false,
      issues: [
        {
          kind: 'shared_instance_conflict',
          severity: 'warning',
          message: 'English sidecar message',
          interface_name: null,
        },
      ],
    });
    render(<ReticulumNetworkPanel connecting={false} onStartStack={async () => {}} />);

    await user.click(
      screen.getByRole('button', { name: 'networkPanel.reticulumConfigValidate.aria' }),
    );
    expect(
      await screen.findByText(
        'diagnosticsPanel.reticulum.audit.shared_instance_conflict:{"name":"","message":"English sidecar message"}',
      ),
    ).toBeInTheDocument();
  });

  it('renders Scan / import as its own section outside Identity', async () => {
    render(<ReticulumNetworkPanel connecting={false} onStartStack={async () => {}} />);
    expect(await screen.findByText('networkPanel.reticulumScanImport.title')).toBeInTheDocument();
    expect(screen.getByText('networkPanel.reticulumScanImport.hint')).toBeInTheDocument();
    expect(screen.getByText('connectionPanel.reticulumIdentity.title')).toBeInTheDocument();
    // Identity no longer nests the multi-purpose QR ingest control.
    const identityHeading = screen.getByText('connectionPanel.reticulumIdentity.title');
    const scanHeading = screen.getByText('networkPanel.reticulumScanImport.title');
    expect(
      scanHeading.compareDocumentPosition(identityHeading) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('renders Check config failure when validateConfig throws', async () => {
    const user = userEvent.setup();
    window.electronAPI.reticulum.validateConfig = vi
      .fn()
      .mockRejectedValue(new Error('spawn failed'));
    render(<ReticulumNetworkPanel connecting={false} onStartStack={async () => {}} />);

    await user.click(
      screen.getByRole('button', { name: 'networkPanel.reticulumConfigValidate.aria' }),
    );
    expect(
      await screen.findByText(
        'networkPanel.reticulumConfigValidate.failed:{"message":"spawn failed"}',
      ),
    ).toBeInTheDocument();
  });

  it('opens and scrolls Propagation nodes into view when propagationSectionOpenKey increments', async () => {
    const scrollIntoView = vi
      .spyOn(HTMLElement.prototype, 'scrollIntoView')
      .mockImplementation(() => {});
    try {
      const { rerender } = render(
        <ReticulumNetworkPanel
          connecting={false}
          onStartStack={async () => {}}
          propagationSectionOpenKey={0}
        />,
      );
      const summary = await screen.findByText('connectionPanel.reticulumPropagation.title');
      const details = summary.closest('details');
      expect(details).not.toBeNull();
      expect(details?.open).toBe(false);

      rerender(
        <ReticulumNetworkPanel
          connecting={false}
          onStartStack={async () => {}}
          propagationSectionOpenKey={1}
        />,
      );
      await waitFor(() => {
        const reopened = screen
          .getByText('connectionPanel.reticulumPropagation.title')
          .closest('details');
        expect(reopened?.open).toBe(true);
        expect(scrollIntoView).toHaveBeenCalledWith({ behavior: 'smooth', block: 'start' });
      });
    } finally {
      scrollIntoView.mockRestore();
    }
  });

  it('RET-30: retains imported private key file contentBase64 across replace confirmation modal', async () => {
    const user = userEvent.setup();
    const fakeKeyBase64 = Buffer.from(new Uint8Array(64).fill(0x41)).toString('base64');
    window.electronAPI.reticulum.showIdentityImportDialog = vi.fn().mockResolvedValue({
      contentBase64: fakeKeyBase64,
    });
    const proxyPost = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, error: 'identity_already_configured' })
      .mockResolvedValueOnce({ ok: true });
    vi.mocked(window.electronAPI.reticulum.proxyPost).mockImplementation(proxyPost);

    render(<ReticulumNetworkPanel connecting={false} onStartStack={async () => {}} />);

    // Open Identity section / Import controls if collapsible, then click Import Private Key File.
    const importBtn = await screen.findByRole('button', {
      name: 'connectionPanel.reticulumIdentity.importPrivateKeyFromFile',
    });
    await user.click(importBtn);

    await waitFor(() => {
      expect(proxyPost).toHaveBeenCalledWith(
        '/api/v1/identity/import-private',
        expect.objectContaining({
          private_key: fakeKeyBase64,
          replace: false,
        }),
      );
    });

    const confirmBtn = await screen.findByRole('button', {
      name: 'connectionPanel.reticulumIdentity.replaceIdentityConfirmAction',
    });
    await user.click(confirmBtn);

    await waitFor(() => {
      expect(proxyPost).toHaveBeenCalledWith(
        '/api/v1/identity/import-private',
        expect.objectContaining({
          private_key: fakeKeyBase64,
          replace: true,
        }),
      );
    });
  });
});
