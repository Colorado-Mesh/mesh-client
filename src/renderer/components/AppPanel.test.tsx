import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

import { useDisplayUnitsStore } from '@/renderer/stores/displayUnitsStore';
import { LOCAL_API_DOCS_URL } from '@/shared/docsSite';

import joeyPreferences from '../../../e2e/fixtures/renderer-preferences.json';
import { hydrateAxeThemeColors } from '../lib/a11yTestHelpers';
import {
  APP_SETTINGS_STORAGE_KEY,
  setMeshcoreReachCheckServerUrl,
} from '../lib/appSettingsStorage';
import { FONT_SCALE_STORAGE_KEY } from '../lib/fontScale';
import { GPS_SETTINGS_STORAGE_KEY } from '../lib/gpsSource';
import * as identityByProtocol from '../lib/identityByProtocol';
import { MESSAGE_RETENTION_KEYS } from '../lib/messageRetention';
import {
  OFFLINE_MESHCOM_IDENTITY_ID,
  OFFLINE_MESHCORE_IDENTITY_ID,
  OFFLINE_MESHTASTIC_IDENTITY_ID,
} from '../lib/offlineProtocolIdentities';
import {
  resetSavedLocationsCacheForTests,
  SAVED_LOCATIONS_STORAGE_KEY,
  saveNewLocation,
} from '../lib/savedLocations';
import { mockConsoleWarn } from '../lib/vitestConsoleMock';
import {
  resetLiveChannelKeyStoreForTests,
  setLiveChannelKeys,
} from '../stores/liveChannelKeyStore';
import AppPanel from './AppPanel';
import { ToastProvider } from './Toast';

describe('AppPanel GPS refresh with Share off', () => {
  afterEach(() => {
    localStorage.removeItem(APP_SETTINGS_STORAGE_KEY);
    localStorage.removeItem(GPS_SETTINGS_STORAGE_KEY);
    localStorage.removeItem(SAVED_LOCATIONS_STORAGE_KEY);
    resetSavedLocationsCacheForTests();
  });

  it('keeps Refresh Now enabled when share is off so radio/static GPS can re-resolve locally', async () => {
    localStorage.setItem(APP_SETTINGS_STORAGE_KEY, JSON.stringify({ shareMyLocation: false }));
    const onRefreshGps = vi.fn();
    render(
      <ToastProvider>
        <AppPanel
          protocol="meshtastic"
          nodeCount={0}
          messageCount={0}
          channels={[]}
          myNodeNum={null}
          onLocationFilterChange={vi.fn()}
          onRefreshGps={onRefreshGps}
        />
      </ToastProvider>,
    );
    fireEvent.click(await screen.findByText('GPS / Location'));
    const refresh = screen.getByRole('button', { name: 'Refresh Now' });
    expect(refresh).toBeEnabled();
    expect(
      screen.getByText(/Radio GPS and saved locations still work locally/),
    ).toBeInTheDocument();
    fireEvent.click(refresh);
    expect(onRefreshGps).toHaveBeenCalledOnce();
  });

  it('disables Refresh Now when no onRefreshGps is wired', async () => {
    localStorage.setItem(APP_SETTINGS_STORAGE_KEY, JSON.stringify({ shareMyLocation: false }));
    render(
      <ToastProvider>
        <AppPanel
          protocol="reticulum"
          nodeCount={0}
          messageCount={0}
          channels={[]}
          myNodeNum={null}
          onLocationFilterChange={vi.fn()}
        />
      </ToastProvider>,
    );
    fireEvent.click(await screen.findByText('GPS / Location'));
    expect(screen.getByRole('button', { name: 'Refresh Now' })).toBeDisabled();
  });

  it('mentions saved location local use when share is off and static is active', async () => {
    localStorage.setItem(APP_SETTINGS_STORAGE_KEY, JSON.stringify({ shareMyLocation: false }));
    saveNewLocation({ name: 'Desktop', lat: 41.59375, lon: -73.02428, fixed: true });
    render(
      <ToastProvider>
        <AppPanel
          protocol="meshtastic"
          nodeCount={0}
          messageCount={0}
          channels={[]}
          myNodeNum={null}
          onLocationFilterChange={vi.fn()}
          onRefreshGps={vi.fn()}
        />
      </ToastProvider>,
    );
    fireEvent.click(await screen.findByText('GPS / Location'));
    expect(screen.getByRole('button', { name: 'Refresh Now' })).toBeEnabled();
    expect(
      screen.getByText(/Your active saved location \(and radio GPS when available\)/),
    ).toBeInTheDocument();
  });
});

describe('AppPanel docs link', () => {
  it('links Docs to the settings guide', async () => {
    render(
      <ToastProvider>
        <AppPanel
          protocol="meshtastic"
          nodeCount={0}
          messageCount={0}
          channels={[]}
          myNodeNum={null}
          onLocationFilterChange={vi.fn()}
        />
      </ToastProvider>,
    );
    await screen.findByText('App Settings');
    const docsHrefs = screen
      .getAllByRole('link', { name: /docs/i })
      .map((link) => link.getAttribute('href'));
    expect(docsHrefs).toContain('https://colorado-mesh.github.io/mesh-client/settings/');
    expect(docsHrefs).toContain(LOCAL_API_DOCS_URL);
  });
});

describe('AppPanel migrated settings preservation', () => {
  it('shows a saved manual GPS interval instead of replacing zero with the hourly default', async () => {
    localStorage.setItem('mesh-client:gpsSettings', JSON.stringify({ refreshInterval: 0 }));
    render(
      <ToastProvider>
        <AppPanel
          protocol="meshtastic"
          nodeCount={0}
          messageCount={0}
          channels={[]}
          myNodeNum={null}
          onLocationFilterChange={vi.fn()}
        />
      </ToastProvider>,
    );
    await screen.findByText('App Settings');
    expect(document.getElementById('apppanel-gps-interval')).toHaveValue('0');
    expect(JSON.parse(localStorage.getItem('mesh-client:gpsSettings')!).refreshInterval).toBe(0);
  });

  it('persists only its changed field and never replays other panels captured at mount', async () => {
    localStorage.setItem(APP_SETTINGS_STORAGE_KEY, JSON.stringify(joeyPreferences));
    render(
      <ToastProvider>
        <AppPanel
          protocol="meshtastic"
          nodeCount={0}
          messageCount={0}
          channels={[]}
          myNodeNum={null}
          onLocationFilterChange={vi.fn()}
        />
      </ToastProvider>,
    );
    await screen.findByText('App Settings');
    await act(async () => {});
    const current = JSON.parse(localStorage.getItem(APP_SETTINGS_STORAGE_KEY)!);
    const updates = {
      mapViewport: { center: [40, -105], zoom: 13 },
      reticulumAutostart: true,
      envMode: 'canyon',
      reticulumRmapAnnounceIntervalMin: 29,
      'meshcoreRoomLastPost:7': '1800000000000',
      unknownFutureField: { enabled: true },
    };
    localStorage.setItem(APP_SETTINGS_STORAGE_KEY, JSON.stringify({ ...current, ...updates }));
    fireEvent.click(document.getElementById('distanceFilter')!);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 350));
    });
    const actual = JSON.parse(localStorage.getItem(APP_SETTINGS_STORAGE_KEY)!);
    for (const [key, value] of Object.entries(updates)) expect(actual[key], key).toEqual(value);
    for (const key of [
      'autoPruneEnabled',
      'mecpComposeEnabled',
      'mecpRebroadcastRules',
      'meshcoreContactCapCount',
      'sarnegComposeEnabled',
      'sarnegIncidentAutoDecode',
      'use24HourTime',
      'translationTargetLanguage',
      'translationReadLanguages',
    ])
      expect(actual[key], key).toEqual(joeyPreferences[key as keyof typeof joeyPreferences]);
  });
});

describe('AppPanel accessibility', () => {
  const defaultProps = {
    protocol: 'meshtastic' as const,
    nodeCount: 0,
    messageCount: 0,
    channels: [] as { index: number; name: string }[],
    myNodeNum: null as number | null,
    onLocationFilterChange: vi.fn(),
  };

  it('has no axe violations with empty state', async () => {
    const { container } = render(
      <ToastProvider>
        <AppPanel {...defaultProps} />
      </ToastProvider>,
    );
    await act(async () => {});
    hydrateAxeThemeColors(container);
    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });

  it('groups collapsed MECP and SARNEG in Emergency & SAR above cautions and Danger Zone', async () => {
    const { container } = render(
      <ToastProvider>
        <AppPanel {...defaultProps} />
      </ToastProvider>,
    );
    await act(async () => {});
    const mecp = screen
      .getByRole('heading', { name: 'Mesh Emergency Communications Protocol (MECP)' })
      .closest('details');
    const sarneg = screen.getByRole('heading', { name: 'SARNEG / SARDOT' }).closest('details');
    const emergency = screen.getByText('Emergency & SAR').closest('details');
    const storage = container.querySelector(
      'details[data-setting-anchor="app.storageCleanup.clean"]',
    );
    const danger = screen.getByText('Danger Zone').closest('details');
    expect(mecp).toBeInstanceOf(HTMLDetailsElement);
    expect(sarneg).toBeInstanceOf(HTMLDetailsElement);
    expect(emergency).toBeInstanceOf(HTMLDetailsElement);
    expect(storage).toBeInstanceOf(HTMLDetailsElement);
    expect(danger).toBeInstanceOf(HTMLDetailsElement);
    expect(mecp!.open).toBe(false);
    expect(sarneg!.open).toBe(false);
    expect(emergency!.open).toBe(false);
    expect((storage as HTMLDetailsElement).open).toBe(false);
    expect(danger!.open).toBe(false);
    expect(emergency?.textContent).toContain('Emergency & SAR');
    expect(emergency?.textContent).toContain('Mesh Emergency Communications Protocol (MECP)');
    expect(emergency?.textContent).toContain('SARNEG / SARDOT');
    // Emergency group sits above the warning card, which sits above Danger Zone.
    expect(
      (emergency as Node).compareDocumentPosition(storage as Node) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      (storage as Node).compareDocumentPosition(danger as Node) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('sorts inner MECP and SARNEG cards A→Z and keeps every nested card collapsed', async () => {
    render(
      <ToastProvider>
        <AppPanel {...defaultProps} />
      </ToastProvider>,
    );
    await act(async () => {});
    const mecp = screen
      .getByRole('heading', { name: 'Mesh Emergency Communications Protocol (MECP)' })
      .closest('details') as HTMLElement;
    const sarneg = screen
      .getByRole('heading', { name: 'SARNEG / SARDOT' })
      .closest('details') as HTMLElement;
    const summaries = (root: HTMLElement) => {
      const body = root.querySelector<HTMLElement>(':scope > div') ?? root;
      return Array.from(body.querySelectorAll('details > summary')).map((s) =>
        s.textContent?.trim(),
      );
    };
    expect(summaries(mecp)).toEqual([
      'Blocked emergency senders',
      'Export MECP log',
      'Incident Command station (standing alert)',
      'RF rebroadcast bridge',
      'Show MECP buttons in Chat',
    ]);
    expect(summaries(sarneg)).toEqual([
      'SARNEG is not encryption',
      'Chat',
      'Code word',
      'Dated words',
      'Number and letter of the day',
      'Options',
      'SARDOT reference point',
      'Share / import',
    ]);
    for (const details of [
      ...mecp.querySelectorAll('details'),
      ...sarneg.querySelectorAll('details'),
    ]) {
      expect(details.open).toBe(false);
    }
  });

  it('sorts Renderer Performance and Support into normal A→Z App section order', async () => {
    const { container } = render(
      <ToastProvider>
        <AppPanel {...defaultProps} />
      </ToastProvider>,
    );
    await act(async () => {});
    const memory = container.querySelector(
      'details[data-setting-anchor="app.support.rendererMemory"]',
    );
    const retention = container
      .querySelector('[data-setting-anchor="app.retention.autoPruneNodes"]')
      ?.closest('details');
    const support = container
      .querySelector('[data-setting-anchor="app.support.troubleshoot"]')
      ?.closest('details');
    const translation = container.querySelector('details[data-setting-anchor="app.translation"]');
    expect(memory).toBeInstanceOf(HTMLDetailsElement);
    expect(retention).toBeInstanceOf(HTMLDetailsElement);
    expect(support).toBeInstanceOf(HTMLDetailsElement);
    expect(translation).toBeInstanceOf(HTMLDetailsElement);
    expect((memory as HTMLDetailsElement).open).toBe(false);
    expect(retention!.open).toBe(false);
    expect(support!.open).toBe(false);
    // English titles: Reach check, Renderer Performance & Metrics, Retention & limits, Support, Translation.
    expect(
      (memory as Node).compareDocumentPosition(retention as Node) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      (retention as Node).compareDocumentPosition(support as Node) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      (support as Node).compareDocumentPosition(translation as Node) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('places Units between Translation and Updates in A→Z App section order', async () => {
    const { container } = render(
      <ToastProvider>
        <AppPanel {...defaultProps} />
      </ToastProvider>,
    );
    await act(async () => {});
    const translation = container.querySelector('details[data-setting-anchor="app.translation"]');
    const units = container.querySelector('details[data-setting-anchor="app.units"]');
    const updates = container
      .querySelector('[data-setting-anchor="app.updates.autoDownload"]')
      ?.closest('details');
    expect(translation).toBeInstanceOf(HTMLDetailsElement);
    expect(units).toBeInstanceOf(HTMLDetailsElement);
    expect(updates).toBeInstanceOf(HTMLDetailsElement);
    expect((units as HTMLDetailsElement).open).toBe(false);
    // English titles: "Translation", then "Units", then "Updates".
    expect(
      (translation as Node).compareDocumentPosition(units as Node) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      (units as Node).compareDocumentPosition(updates as Node) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });
});

describe('AppPanel: DB-backed message retention card (issue #387)', () => {
  const defaultProps = {
    nodeCount: 0,
    messageCount: 0,
    channels: [] as { index: number; name: string }[],
    myNodeNum: null as number | null,
    onLocationFilterChange: vi.fn(),
  };

  beforeEach(() => {
    vi.mocked(window.electronAPI.appSettings.getAll).mockReset();
    vi.mocked(window.electronAPI.appSettings.set).mockReset();
    vi.mocked(window.electronAPI.appSettings.getAll).mockResolvedValue({
      [MESSAGE_RETENTION_KEYS.meshtasticEnabled]: '1',
      [MESSAGE_RETENTION_KEYS.meshtasticCount]: '4000',
      [MESSAGE_RETENTION_KEYS.meshcoreEnabled]: '1',
      [MESSAGE_RETENTION_KEYS.meshcoreCount]: '4000',
    });
    vi.mocked(window.electronAPI.appSettings.set).mockResolvedValue({ changes: 1 });
  });

  it('hydrates the meshtastic count from the SQLite-backed app_settings IPC', async () => {
    vi.mocked(window.electronAPI.appSettings.getAll).mockResolvedValue({
      [MESSAGE_RETENTION_KEYS.meshtasticEnabled]: '1',
      [MESSAGE_RETENTION_KEYS.meshtasticCount]: '7500',
      [MESSAGE_RETENTION_KEYS.meshcoreEnabled]: '1',
      [MESSAGE_RETENTION_KEYS.meshcoreCount]: '4000',
    });

    render(
      <ToastProvider>
        <AppPanel {...defaultProps} protocol="meshtastic" />
      </ToastProvider>,
    );

    // Other mounted settings sections can read the same snapshot. Avoid scanning the whole
    // panel while they settle; check this input and its accessible name directly.
    await waitFor(() => {
      expect(document.getElementById('apppanel-message-retention-meshtastic-count')).toHaveValue(
        7500,
      );
    });
    const input = document.getElementById('apppanel-message-retention-meshtastic-count');
    expect(input).toHaveAttribute(
      'aria-label',
      expect.stringMatching(/Cap stored messages, keep newest 7500 messages/i),
    );
  });

  it('debounces count edits and persists via appSettings.set with the meshtastic key', async () => {
    render(
      <ToastProvider>
        <AppPanel {...defaultProps} protocol="meshtastic" />
      </ToastProvider>,
    );

    // Prefer the stable id over findByLabelText: AccName walks the whole AppPanel and can
    // exceed the default 5s test timeout on loaded CI shards (same pattern as the hydrate test).
    await waitFor(() => {
      expect(document.getElementById('apppanel-message-retention-meshtastic-count')).toHaveValue(
        4000,
      );
    });
    const input = document.getElementById('apppanel-message-retention-meshtastic-count');
    expect(input).toBeInstanceOf(HTMLInputElement);

    fireEvent.change(input as HTMLInputElement, { target: { value: '6000' } });
    expect(window.electronAPI.appSettings.set).not.toHaveBeenCalledWith(
      MESSAGE_RETENTION_KEYS.meshtasticCount,
      expect.anything(),
    );

    await waitFor(
      () => {
        expect(window.electronAPI.appSettings.set).toHaveBeenCalledWith(
          MESSAGE_RETENTION_KEYS.meshtasticCount,
          '6000',
        );
      },
      { timeout: 1500 },
    );
  });

  it('toggling the checkbox writes "1"/"0" via appSettings.set', async () => {
    render(
      <ToastProvider>
        <AppPanel {...defaultProps} protocol="meshtastic" />
      </ToastProvider>,
    );

    // Distinguish the checkbox (no count suffix) from the number input.
    const checkbox = await screen.findByRole('checkbox', {
      name: /^Cap stored messages, keep newest$/,
    });

    await waitFor(() => {
      expect(checkbox).toBeChecked();
    });

    act(() => {
      fireEvent.click(checkbox);
    });

    await waitFor(() => {
      expect(window.electronAPI.appSettings.set).toHaveBeenCalledWith(
        MESSAGE_RETENTION_KEYS.meshtasticEnabled,
        '0',
      );
    });
  });

  it('shows the meshcore field when protocol is meshcore', async () => {
    render(
      <ToastProvider>
        <AppPanel {...defaultProps} protocol="meshcore" />
      </ToastProvider>,
    );

    await waitFor(() => {
      expect(document.getElementById('apppanel-message-retention-meshcore-count')).toHaveValue(
        4000,
      );
    });
    const input = document.getElementById('apppanel-message-retention-meshcore-count');
    expect(input).toBeInstanceOf(HTMLInputElement);
    expect(input).toHaveAttribute(
      'aria-label',
      expect.stringMatching(/Cap stored messages, keep newest 4000 messages/i),
    );
  });
});

describe('AppPanel: theme presets', () => {
  const defaultProps = {
    protocol: 'meshtastic' as const,
    nodeCount: 0,
    messageCount: 0,
    channels: [] as { index: number; name: string }[],
    myNodeNum: null as number | null,
    onLocationFilterChange: vi.fn(),
  };

  beforeEach(() => {
    localStorage.removeItem('mesh-client:themeColors');
    localStorage.removeItem('mesh-client:themeSurface');
  });

  it('wraps the swatches of each colour row on phones and keeps one line on desktop', async () => {
    // A row of 27 swatches is about 750px, so under 768px (SHELL_COMPACT_QUERY, Tailwind md) it
    // must wrap; a nested overflow-x-auto strip is not an option (App.test.tsx, issue #356).
    // From md up the row keeps the single-line layout desktop had before.
    render(
      <ToastProvider>
        <AppPanel {...defaultProps} />
      </ToastProvider>,
    );
    await screen.findByRole('button', { name: 'Slate' });
    const rows = document.querySelectorAll(
      '[role="group"][aria-labelledby^="theme-color-heading-"]',
    );
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      const classes = row.className.split(/\s+/);
      expect(classes).toContain('flex-wrap');
      expect(classes).not.toContain('flex-nowrap');
      expect(classes).toContain('md:flex-nowrap');
      expect(classes).toContain('md:flex-1');
    }
  });

  it('picks surfaces and an accent separately, one click each', async () => {
    render(
      <ToastProvider>
        <AppPanel {...defaultProps} />
      </ToastProvider>,
    );
    const slate = await screen.findByRole('button', { name: 'Slate' });
    const sky = screen.getByRole('button', { name: 'Sky' });
    expect(slate).toHaveAttribute('aria-pressed', 'true');
    expect(sky).toHaveAttribute('aria-pressed', 'true');

    // Midnight replaces the neutrals everywhere (every ink-* class) and keeps the accent.
    fireEvent.click(screen.getByRole('button', { name: 'Midnight' }));
    expect(screen.getByRole('button', { name: 'Midnight' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(slate).toHaveAttribute('aria-pressed', 'false');
    expect(sky).toHaveAttribute('aria-pressed', 'true');
    const root = document.documentElement;
    expect(root.style.getPropertyValue('--color-ink-800')).toBe('#212d40');
    expect(root.style.getPropertyValue('--color-app-bg')).toBe('#11151c');
    expect(localStorage.getItem('mesh-client:themeSurface')).toBe('midnight');

    // Meshtastic changes the accent and sent bubbles and keeps Midnight.
    fireEvent.click(screen.getByRole('button', { name: 'Meshtastic' }));
    expect(screen.getByRole('button', { name: 'Meshtastic' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByRole('button', { name: 'Midnight' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(root.style.getPropertyValue('--color-brand-green')).toBe('#67e8b4');

    fireEvent.click(slate);
    fireEvent.click(sky);
    expect(localStorage.getItem('mesh-client:themeColors')).toBeNull();
    expect(localStorage.getItem('mesh-client:themeSurface')).toBeNull();
    expect(root.style.getPropertyValue('--color-ink-800')).toBe('#1e293b');
  });

  it('says so when an unreadable accent is put back to the default', async () => {
    render(
      <ToastProvider>
        <AppPanel {...defaultProps} />
      </ToastProvider>,
    );
    const accentSwatches = await screen.findByRole('group', { name: /^Accent Primary/ });
    fireEvent.click(within(accentSwatches).getByRole('button', { name: 'Slate 950 #020617' }));
    expect(await screen.findByText(/too close to the app background to read/)).toBeInTheDocument();
    expect(document.documentElement.style.getPropertyValue('--color-brand-green')).toBe('#38bdf8');
  });
});

describe('AppPanel: sound notification toggle', () => {
  const defaultProps = {
    protocol: 'meshtastic' as const,
    nodeCount: 0,
    messageCount: 0,
    channels: [] as { index: number; name: string }[],
    myNodeNum: null as number | null,
    onLocationFilterChange: vi.fn(),
  };

  beforeEach(() => {
    localStorage.removeItem('mesh-client:notifMuted');
  });

  it('renders checked by default when localStorage has no mute value', async () => {
    render(
      <ToastProvider>
        <AppPanel {...defaultProps} />
      </ToastProvider>,
    );
    const checkbox = await screen.findByRole('checkbox', { name: /sound notifications/i });
    expect(checkbox).toBeChecked();
  });

  it('renders unchecked when localStorage notifMuted is 1', async () => {
    localStorage.setItem('mesh-client:notifMuted', '1');
    render(
      <ToastProvider>
        <AppPanel {...defaultProps} />
      </ToastProvider>,
    );
    const checkbox = await screen.findByRole('checkbox', { name: /sound notifications/i });
    expect(checkbox).not.toBeChecked();
  });

  it('unchecking writes notifMuted=1 to localStorage', async () => {
    render(
      <ToastProvider>
        <AppPanel {...defaultProps} />
      </ToastProvider>,
    );
    const checkbox = await screen.findByRole('checkbox', { name: /sound notifications/i });
    act(() => {
      fireEvent.click(checkbox);
    });
    expect(checkbox).not.toBeChecked();
    expect(localStorage.getItem('mesh-client:notifMuted')).toBe('1');
  });

  it('checking restores notifMuted=0 in localStorage', async () => {
    localStorage.setItem('mesh-client:notifMuted', '1');
    render(
      <ToastProvider>
        <AppPanel {...defaultProps} />
      </ToastProvider>,
    );
    const checkbox = await screen.findByRole('checkbox', { name: /sound notifications/i });
    act(() => {
      fireEvent.click(checkbox);
    });
    expect(checkbox).toBeChecked();
    expect(localStorage.getItem('mesh-client:notifMuted')).toBe('0');
  });
});

describe('AppPanel: auto-download updates toggle', () => {
  const defaultProps = {
    protocol: 'meshtastic' as const,
    nodeCount: 0,
    messageCount: 0,
    channels: [] as { index: number; name: string }[],
    myNodeNum: null as number | null,
    onLocationFilterChange: vi.fn(),
  };

  beforeEach(() => {
    localStorage.removeItem(APP_SETTINGS_STORAGE_KEY);
    vi.mocked(window.electronAPI.appSettings.set).mockReset();
    vi.mocked(window.electronAPI.appSettings.set).mockResolvedValue({ changes: 1 });
  });

  it('renders checked by default', async () => {
    render(
      <ToastProvider>
        <AppPanel {...defaultProps} />
      </ToastProvider>,
    );
    const checkbox = await screen.findByRole('checkbox', {
      name: /download updates automatically/i,
    });
    expect(checkbox).toBeChecked();
  });

  it('unchecking persists 0 to localStorage and SQLite', async () => {
    render(
      <ToastProvider>
        <AppPanel {...defaultProps} />
      </ToastProvider>,
    );
    const checkbox = await screen.findByRole('checkbox', {
      name: /download updates automatically/i,
    });
    act(() => {
      fireEvent.click(checkbox);
    });
    expect(checkbox).not.toBeChecked();
    const parsed = JSON.parse(localStorage.getItem(APP_SETTINGS_STORAGE_KEY) ?? '{}') as Record<
      string,
      unknown
    >;
    expect(parsed.autoUpdateDownloadEnabled).toBe(false);
    expect(window.electronAPI.appSettings.set).toHaveBeenCalledWith(
      'autoUpdateDownloadEnabled',
      '0',
    );

    act(() => {
      fireEvent.click(checkbox);
    });
    expect(checkbox).toBeChecked();
    expect(window.electronAPI.appSettings.set).toHaveBeenLastCalledWith(
      'autoUpdateDownloadEnabled',
      '1',
    );
  });

  it('rolls back the checkbox and localStorage and shows an error when the SQLite write fails', async () => {
    vi.mocked(window.electronAPI.appSettings.set).mockRejectedValueOnce(new Error('db locked'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    render(
      <ToastProvider>
        <AppPanel {...defaultProps} />
      </ToastProvider>,
    );
    const checkbox = await screen.findByRole('checkbox', {
      name: /download updates automatically/i,
    });
    act(() => {
      fireEvent.click(checkbox);
    });
    await waitFor(() => {
      expect(checkbox).toBeChecked();
    });
    const parsed = JSON.parse(localStorage.getItem(APP_SETTINGS_STORAGE_KEY) ?? '{}') as Record<
      string,
      unknown
    >;
    expect(parsed.autoUpdateDownloadEnabled).toBe(true);
    expect(
      await screen.findByText('Could not save the automatic update download setting.'),
    ).toBeInTheDocument();
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('[AppPanel] autoUpdateDownloadEnabled persist failed'),
    );
    warn.mockRestore();
  });

  it('does not let a slow SQLite hydrate overwrite a change made while it was pending', async () => {
    let resolveGetAll: (value: Record<string, string>) => void = () => {};
    vi.mocked(window.electronAPI.appSettings.getAll).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveGetAll = resolve;
      }),
    );
    render(
      <ToastProvider>
        <AppPanel {...defaultProps} />
      </ToastProvider>,
    );
    const checkbox = await screen.findByRole('checkbox', {
      name: /download updates automatically/i,
    });
    act(() => {
      fireEvent.click(checkbox);
    });
    expect(checkbox).not.toBeChecked();

    await act(async () => {
      resolveGetAll({ autoUpdateDownloadEnabled: '1' });
      await Promise.resolve();
    });
    expect(checkbox).not.toBeChecked();
  });

  it('hydrates any non-1 SQLite value as off', async () => {
    vi.mocked(window.electronAPI.appSettings.getAll).mockResolvedValueOnce({
      autoUpdateDownloadEnabled: 'yes',
    });
    render(
      <ToastProvider>
        <AppPanel {...defaultProps} />
      </ToastProvider>,
    );
    const checkbox = await screen.findByRole('checkbox', {
      name: /download updates automatically/i,
    });
    await waitFor(() => {
      expect(checkbox).not.toBeChecked();
    });
  });

  it('turns the checkbox off when SQLite settings cannot be read', async () => {
    vi.mocked(window.electronAPI.appSettings.getAll).mockRejectedValueOnce(new Error('db down'));
    render(
      <ToastProvider>
        <AppPanel {...defaultProps} />
      </ToastProvider>,
    );
    const checkbox = await screen.findByRole('checkbox', {
      name: /download updates automatically/i,
    });
    await waitFor(() => {
      expect(checkbox).not.toBeChecked();
    });
  });

  it('hydrates an off value from SQLite on mount', async () => {
    vi.mocked(window.electronAPI.appSettings.getAll).mockResolvedValueOnce({
      autoUpdateDownloadEnabled: '0',
    });
    render(
      <ToastProvider>
        <AppPanel {...defaultProps} />
      </ToastProvider>,
    );
    const checkbox = await screen.findByRole('checkbox', {
      name: /download updates automatically/i,
    });
    await waitFor(() => {
      expect(checkbox).not.toBeChecked();
    });
  });
});

describe('AppPanel: close to tray toggle', () => {
  const defaultProps = {
    protocol: 'meshtastic' as const,
    nodeCount: 0,
    messageCount: 0,
    channels: [] as { index: number; name: string }[],
    myNodeNum: null as number | null,
    onLocationFilterChange: vi.fn(),
  };

  beforeEach(() => {
    localStorage.removeItem(APP_SETTINGS_STORAGE_KEY);
    vi.mocked(window.electronAPI.appSettings.set).mockReset();
    vi.mocked(window.electronAPI.appSettings.set).mockResolvedValue({ changes: 1 });
  });

  it('renders checked by default', async () => {
    render(
      <ToastProvider>
        <AppPanel {...defaultProps} />
      </ToastProvider>,
    );
    const checkbox = await screen.findByRole('checkbox', { name: /close to system tray/i });
    expect(checkbox).toBeChecked();
  });

  it('unchecking persists 0 to localStorage and SQLite, rechecking persists 1', async () => {
    render(
      <ToastProvider>
        <AppPanel {...defaultProps} />
      </ToastProvider>,
    );
    const checkbox = await screen.findByRole('checkbox', { name: /close to system tray/i });
    act(() => {
      fireEvent.click(checkbox);
    });
    expect(checkbox).not.toBeChecked();
    const parsed = JSON.parse(localStorage.getItem(APP_SETTINGS_STORAGE_KEY) ?? '{}') as Record<
      string,
      unknown
    >;
    expect(parsed.closeToTray).toBe(false);
    expect(window.electronAPI.appSettings.set).toHaveBeenCalledWith('closeToTray', '0');

    act(() => {
      fireEvent.click(checkbox);
    });
    expect(checkbox).toBeChecked();
    expect(window.electronAPI.appSettings.set).toHaveBeenLastCalledWith('closeToTray', '1');
  });

  it('rolls back the checkbox and localStorage and shows an error when the SQLite write fails', async () => {
    vi.mocked(window.electronAPI.appSettings.set).mockRejectedValueOnce(new Error('db locked'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    render(
      <ToastProvider>
        <AppPanel {...defaultProps} />
      </ToastProvider>,
    );
    const checkbox = await screen.findByRole('checkbox', { name: /close to system tray/i });
    act(() => {
      fireEvent.click(checkbox);
    });
    await waitFor(() => {
      expect(checkbox).toBeChecked();
    });
    const parsed = JSON.parse(localStorage.getItem(APP_SETTINGS_STORAGE_KEY) ?? '{}') as Record<
      string,
      unknown
    >;
    expect(parsed.closeToTray).toBe(true);
    expect(
      await screen.findByText('Could not save the close-to-tray setting.'),
    ).toBeInTheDocument();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('[AppPanel] closeToTray persist'));
    warn.mockRestore();
  });

  it('does not let a slow SQLite hydrate overwrite a change made while it was pending', async () => {
    let resolveGetAll: (value: Record<string, string>) => void = () => {};
    vi.mocked(window.electronAPI.appSettings.getAll).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveGetAll = resolve;
      }),
    );
    render(
      <ToastProvider>
        <AppPanel {...defaultProps} />
      </ToastProvider>,
    );
    const checkbox = await screen.findByRole('checkbox', { name: /close to system tray/i });
    act(() => {
      fireEvent.click(checkbox);
    });
    expect(checkbox).not.toBeChecked();

    await act(async () => {
      resolveGetAll({ closeToTray: '1' });
      await Promise.resolve();
    });
    expect(checkbox).not.toBeChecked();
  });

  it('hydrates an off value from SQLite on mount', async () => {
    vi.mocked(window.electronAPI.appSettings.getAll).mockResolvedValueOnce({
      closeToTray: '0',
    });
    render(
      <ToastProvider>
        <AppPanel {...defaultProps} />
      </ToastProvider>,
    );
    const checkbox = await screen.findByRole('checkbox', { name: /close to system tray/i });
    await waitFor(() => {
      expect(checkbox).not.toBeChecked();
    });
  });

  it('keeps the checkbox on when SQLite settings cannot be read', async () => {
    vi.mocked(window.electronAPI.appSettings.getAll).mockRejectedValueOnce(new Error('db down'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    render(
      <ToastProvider>
        <AppPanel {...defaultProps} />
      </ToastProvider>,
    );
    const checkbox = await screen.findByRole('checkbox', { name: /close to system tray/i });
    await waitFor(() => {
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('[AppPanel] app settings hydrate failed'),
      );
    });
    expect(checkbox).toBeChecked();
    warn.mockRestore();
  });
});

describe('AppPanel: keep computer awake select', () => {
  const defaultProps = {
    protocol: 'meshtastic' as const,
    nodeCount: 0,
    messageCount: 0,
    channels: [] as { index: number; name: string }[],
    myNodeNum: null as number | null,
    onLocationFilterChange: vi.fn(),
  };

  beforeEach(() => {
    localStorage.removeItem(APP_SETTINGS_STORAGE_KEY);
    vi.mocked(window.electronAPI.appSettings.set).mockReset();
    vi.mocked(window.electronAPI.appSettings.set).mockResolvedValue({ changes: 1 });
  });

  it('defaults to radio link only and persists always when selected', async () => {
    render(
      <ToastProvider>
        <AppPanel {...defaultProps} />
      </ToastProvider>,
    );
    const select = await screen.findByRole('combobox', {
      name: /keep computer awake while connected/i,
    });
    expect(select).toHaveValue('rf');
    act(() => {
      fireEvent.change(select, { target: { value: 'always' } });
    });
    expect(select).toHaveValue('always');
    expect(window.electronAPI.appSettings.set).toHaveBeenCalledWith(
      'preventSleepWhileConnected',
      'always',
    );
    const parsed = JSON.parse(localStorage.getItem(APP_SETTINGS_STORAGE_KEY) ?? '{}') as Record<
      string,
      unknown
    >;
    expect(parsed.preventSleepWhileConnected).toBe('always');
  });

  it('hydrates off from SQLite and falls back to rf for garbage', async () => {
    vi.mocked(window.electronAPI.appSettings.getAll).mockResolvedValueOnce({
      preventSleepWhileConnected: 'off',
    });
    const { unmount } = render(
      <ToastProvider>
        <AppPanel {...defaultProps} />
      </ToastProvider>,
    );
    const select = await screen.findByRole('combobox', {
      name: /keep computer awake while connected/i,
    });
    await waitFor(() => {
      expect(select).toHaveValue('off');
    });
    unmount();

    vi.mocked(window.electronAPI.appSettings.getAll).mockResolvedValueOnce({
      preventSleepWhileConnected: 'garbage',
    });
    render(
      <ToastProvider>
        <AppPanel {...defaultProps} />
      </ToastProvider>,
    );
    const select2 = await screen.findByRole('combobox', {
      name: /keep computer awake while connected/i,
    });
    await waitFor(() => {
      expect(select2).toHaveValue('rf');
    });
  });

  it('rolls back the select and shows an error when the SQLite write fails', async () => {
    vi.mocked(window.electronAPI.appSettings.set).mockRejectedValueOnce(new Error('db locked'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    render(
      <ToastProvider>
        <AppPanel {...defaultProps} />
      </ToastProvider>,
    );
    const select = await screen.findByRole('combobox', {
      name: /keep computer awake while connected/i,
    });
    act(() => {
      fireEvent.change(select, { target: { value: 'off' } });
    });
    await waitFor(() => {
      expect(select).toHaveValue('rf');
    });
    expect(await screen.findByText('Could not save the keep-awake setting.')).toBeInTheDocument();
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('[AppPanel] preventSleepWhileConnected persist'),
    );
    warn.mockRestore();
  });
});

describe('AppPanel: RRC unread all room messages toggle', () => {
  const defaultProps = {
    nodeCount: 0,
    messageCount: 0,
    channels: [] as { index: number; name: string }[],
    myNodeNum: null as number | null,
    onLocationFilterChange: vi.fn(),
  };

  beforeEach(() => {
    localStorage.removeItem('mesh-client:appSettings');
  });

  it('shows the toggle only on the Reticulum protocol tab, checked by default', async () => {
    const { unmount } = render(
      <ToastProvider>
        <AppPanel {...defaultProps} protocol="meshtastic" />
      </ToastProvider>,
    );
    expect(
      screen.queryByRole('checkbox', { name: /RRC unread for all room messages/i }),
    ).toBeNull();
    unmount();

    const { unmount: unmountMeshcore } = render(
      <ToastProvider>
        <AppPanel {...defaultProps} protocol="meshcore" />
      </ToastProvider>,
    );
    expect(
      screen.queryByRole('checkbox', { name: /RRC unread for all room messages/i }),
    ).toBeNull();
    unmountMeshcore();

    render(
      <ToastProvider>
        <AppPanel {...defaultProps} protocol="reticulum" />
      </ToastProvider>,
    );
    const checkbox = await screen.findByRole('checkbox', {
      name: /RRC unread for all room messages/i,
    });
    expect(checkbox).toBeChecked();
  });

  it('persists rrcUnreadAllRoomMessages false and remounts unchecked', async () => {
    const { unmount } = render(
      <ToastProvider>
        <AppPanel {...defaultProps} protocol="reticulum" />
      </ToastProvider>,
    );
    const checkbox = await screen.findByRole('checkbox', {
      name: /RRC unread for all room messages/i,
    });
    act(() => {
      fireEvent.click(checkbox);
    });
    await waitFor(() => {
      const raw = localStorage.getItem('mesh-client:appSettings');
      expect(raw).toContain('"rrcUnreadAllRoomMessages":false');
    });
    unmount();

    render(
      <ToastProvider>
        <AppPanel {...defaultProps} protocol="reticulum" />
      </ToastProvider>,
    );
    expect(
      await screen.findByRole('checkbox', { name: /RRC unread for all room messages/i }),
    ).not.toBeChecked();
  });
});

describe('AppPanel: MeshCore Radio-owned settings are not on App', () => {
  const defaultProps = {
    nodeCount: 0,
    messageCount: 0,
    channels: [] as { index: number; name: string }[],
    myNodeNum: null as number | null,
    onLocationFilterChange: vi.fn(),
  };

  beforeEach(() => {
    localStorage.removeItem('mesh-client:appSettings');
  });

  it('does not stamp meshcorePathHashMode or Open-wire into app settings on mount', async () => {
    render(
      <ToastProvider>
        <AppPanel {...defaultProps} protocol="meshcore" />
      </ToastProvider>,
    );
    await screen.findByText('App Settings');
    await act(async () => {});
    const raw = localStorage.getItem('mesh-client:appSettings') ?? '';
    expect(raw).not.toContain('meshcorePathHashMode');
    expect(raw).not.toContain('meshcoreOpenWireCompatEnabled');
  });

  it('does not show Open-wire or path-hash controls on App', async () => {
    const { container } = render(
      <ToastProvider>
        <AppPanel {...defaultProps} protocol="meshcore" />
      </ToastProvider>,
    );
    await screen.findByText('App Settings');
    expect(
      screen.queryByRole('checkbox', { name: /Enable MeshCore Open compatibility/i }),
    ).toBeNull();
    expect(screen.queryByLabelText(/Default path hash size/i)).toBeNull();
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
  }, 15_000);
});

describe('AppPanel: support bundle exports', () => {
  const defaultProps = {
    nodeCount: 0,
    messageCount: 0,
    channels: [] as { index: number; name: string }[],
    myNodeNum: null as number | null,
    onLocationFilterChange: vi.fn(),
  };

  beforeEach(() => {
    vi.mocked(window.electronAPI.support.exportBundle).mockReset();
    vi.mocked(window.electronAPI.support.exportBundle).mockResolvedValue(
      '/tmp/mesh-client-github-report.zip',
    );
  });

  it.each(['meshtastic', 'meshcore', 'reticulum'] as const)(
    'shows renderer memory and exports a GitHub bundle for %s',
    async (protocol) => {
      const { container } = render(
        <ToastProvider>
          <AppPanel {...defaultProps} protocol={protocol} />
        </ToastProvider>,
      );
      const memory = await waitFor(() => {
        const details = container.querySelector(
          'details[data-setting-anchor="app.support.rendererMemory"]',
        );
        expect(details).toBeInstanceOf(HTMLDetailsElement);
        return details as HTMLDetailsElement;
      });
      expect(memory.open).toBe(false);
      memory.open = true;
      // Process working-set sampling remains available without COI (force-file recovery).
      expect(await screen.findByRole('button', { name: 'Sample now' })).toBeEnabled();
      expect(screen.getByText(/recovery mode/i)).toBeInTheDocument();
      // Support export actions live in the sibling Support / Bug reports collapsible.
      const supportSibling = memory.parentElement?.previousElementSibling;
      const supportDetails = supportSibling?.querySelector('details') ?? supportSibling;
      expect(supportDetails).toBeInstanceOf(HTMLDetailsElement);
      (supportDetails as HTMLDetailsElement).open = true;
      fireEvent.click(
        await screen.findByRole('button', { name: /Export support bundle for GitHub/i }),
      );
      await waitFor(() => {
        expect(window.electronAPI.support.exportBundle).toHaveBeenCalledWith(
          'github',
          expect.stringContaining('"rendererMemory"'),
        );
      });
    },
  );

  it('invokes support.exportBundle with developer mode', async () => {
    const { container } = render(
      <ToastProvider>
        <AppPanel {...defaultProps} protocol="meshtastic" />
      </ToastProvider>,
    );

    const memory = await waitFor(() => {
      const details = container.querySelector(
        'details[data-setting-anchor="app.support.rendererMemory"]',
      );
      expect(details).toBeInstanceOf(HTMLDetailsElement);
      return details as HTMLDetailsElement;
    });
    const supportSibling = memory.parentElement?.previousElementSibling;
    const supportDetails = supportSibling?.querySelector('details') ?? supportSibling;
    expect(supportDetails).toBeInstanceOf(HTMLDetailsElement);
    (supportDetails as HTMLDetailsElement).open = true;

    expect(
      await screen.findByText(/MECP emergency audit logs.*sender and channel identifiers/i),
    ).toBeInTheDocument();

    fireEvent.click(
      await screen.findByRole('button', { name: /Export support bundle for developer/i }),
    );

    await waitFor(() => {
      expect(window.electronAPI.support.exportBundle).toHaveBeenCalledWith(
        'developer',
        expect.stringContaining('"capturedAt"'),
      );
    });
  });
});

describe('AppPanel: Danger Zone delete-nodes age', () => {
  const defaultProps = {
    protocol: 'meshtastic' as const,
    nodeCount: 0,
    messageCount: 0,
    channels: [] as { index: number; name: string }[],
    myNodeNum: null as number | null,
    onLocationFilterChange: vi.fn(),
  };

  afterEach(() => {
    localStorage.removeItem(APP_SETTINGS_STORAGE_KEY);
  });

  it('falls back to default deleteNodesDays when stored value is a non-integer string', async () => {
    localStorage.setItem(APP_SETTINGS_STORAGE_KEY, JSON.stringify({ deleteNodesDays: '30abc' }));
    render(
      <ToastProvider>
        <AppPanel {...defaultProps} />
      </ToastProvider>,
    );
    fireEvent.click(screen.getByText('Destructive actions'));
    // Prefer the stable id over findByLabelText: AccName walks the whole AppPanel and can
    // exceed the default 5s test timeout on loaded CI shards.
    await waitFor(() => {
      expect(document.getElementById('apppanel-delete-age-days')).toHaveValue(90);
    });
  });

  it('hydrates the age input from persisted AppSettings', async () => {
    localStorage.setItem(APP_SETTINGS_STORAGE_KEY, JSON.stringify({ deleteNodesDays: 10 }));
    render(
      <ToastProvider>
        <AppPanel {...defaultProps} />
      </ToastProvider>,
    );

    fireEvent.click(screen.getByText('Destructive actions'));
    await waitFor(() => {
      expect(document.getElementById('apppanel-delete-age-days')).toHaveValue(10);
    });
  });

  it('persists age changes to AppSettings localStorage', async () => {
    render(
      <ToastProvider>
        <AppPanel {...defaultProps} />
      </ToastProvider>,
    );

    fireEvent.click(screen.getByText('Destructive actions'));
    await waitFor(() => {
      expect(document.getElementById('apppanel-delete-age-days')).toBeInstanceOf(HTMLInputElement);
    });
    const input = document.getElementById('apppanel-delete-age-days');
    expect(input).toBeInstanceOf(HTMLInputElement);
    fireEvent.change(input as HTMLInputElement, { target: { value: '15' } });

    await waitFor(() => {
      const raw = localStorage.getItem(APP_SETTINGS_STORAGE_KEY);
      expect(raw).toBeTruthy();
      expect(JSON.parse(raw ?? '{}')).toMatchObject({ deleteNodesDays: 15 });
    });
  });
});

describe('AppPanel: Reticulum clear contacts danger zone', () => {
  const defaultProps = {
    nodeCount: 0,
    messageCount: 0,
    channels: [] as { index: number; name: string }[],
    myNodeNum: null as number | null,
    onLocationFilterChange: vi.fn(),
  };

  it('shows clear-all contacts only on the Reticulum tab when sidecar is ready', async () => {
    const { rerender } = render(
      <ToastProvider>
        <AppPanel {...defaultProps} protocol="meshtastic" reticulumSidecarReady />
      </ToastProvider>,
    );

    fireEvent.click(screen.getByText('Destructive actions'));
    expect(screen.queryByRole('button', { name: /Clear All Contacts/i })).not.toBeInTheDocument();

    rerender(
      <ToastProvider>
        <AppPanel {...defaultProps} protocol="reticulum" reticulumSidecarReady />
      </ToastProvider>,
    );

    fireEvent.click(screen.getByText('Destructive actions'));
    expect(await screen.findByRole('button', { name: /Clear All Contacts \(0\)/i })).toBeEnabled();
  });

  it('disables clear-all contacts when the sidecar is not ready', async () => {
    render(
      <ToastProvider>
        <AppPanel {...defaultProps} protocol="reticulum" reticulumSidecarReady={false} />
      </ToastProvider>,
    );

    fireEvent.click(screen.getByText('Destructive actions'));
    expect(await screen.findByRole('button', { name: /Clear All Contacts \(0\)/i })).toBeDisabled();
  });
});

describe('AppPanel: font size control', () => {
  const defaultProps = {
    protocol: 'meshtastic' as const,
    nodeCount: 0,
    messageCount: 0,
    channels: [] as { index: number; name: string }[],
    myNodeNum: null as number | null,
    onLocationFilterChange: vi.fn(),
  };

  beforeEach(() => {
    localStorage.removeItem(FONT_SCALE_STORAGE_KEY);
    document.documentElement.style.fontSize = '';
  });

  it('hydrates the slider and percentage label from the stored scale', async () => {
    localStorage.setItem(FONT_SCALE_STORAGE_KEY, '1.2');
    render(
      <ToastProvider>
        <AppPanel {...defaultProps} />
      </ToastProvider>,
    );

    const slider = await screen.findByRole('slider', { name: /font size/i });
    expect(slider).toHaveValue('1.2');
    expect(screen.getByText('120%')).toBeInTheDocument();
  });

  it('dragging the slider applies and persists the scale', async () => {
    render(
      <ToastProvider>
        <AppPanel {...defaultProps} />
      </ToastProvider>,
    );

    const slider = await screen.findByRole('slider', { name: /font size/i });
    act(() => {
      fireEvent.change(slider, { target: { value: '1.25' } });
    });

    expect(document.documentElement.style.fontSize).toBe('125%');
    expect(localStorage.getItem(FONT_SCALE_STORAGE_KEY)).toBe('1.25');
    expect(screen.getByText('125%')).toBeInTheDocument();
  });

  it('increase and decrease buttons step by FONT_SCALE_STEP', () => {
    render(
      <ToastProvider>
        <AppPanel {...defaultProps} />
      </ToastProvider>,
    );

    act(() => {
      fireEvent.click(screen.getByRole('button', { name: /increase font size/i }));
    });
    expect(localStorage.getItem(FONT_SCALE_STORAGE_KEY)).toBe('1.05');

    act(() => {
      fireEvent.click(screen.getByRole('button', { name: /decrease font size/i }));
    });
    expect(localStorage.getItem(FONT_SCALE_STORAGE_KEY)).toBe('1');
  });

  it('reset clears storage and returns the label to 100%', async () => {
    localStorage.setItem(FONT_SCALE_STORAGE_KEY, '1.5');
    render(
      <ToastProvider>
        <AppPanel {...defaultProps} />
      </ToastProvider>,
    );

    const fontSizeLabel = await screen.findByText('150%');
    expect(fontSizeLabel).toBeInTheDocument();

    act(() => {
      fireEvent.click(screen.getByRole('button', { name: /reset font size/i }));
    });

    expect(localStorage.getItem(FONT_SCALE_STORAGE_KEY)).toBeNull();
    expect(document.documentElement.style.fontSize).toBe('100%');
    expect(fontSizeLabel).toHaveTextContent('100%');
  });

  it('has no axe violations at the maximum scale', async () => {
    localStorage.setItem(FONT_SCALE_STORAGE_KEY, '1.5');
    const { container } = render(
      <ToastProvider>
        <AppPanel {...defaultProps} />
      </ToastProvider>,
    );
    await act(async () => {});
    hydrateAxeThemeColors(container);
    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });
});

describe('AppPanel: Clear All Nodes success toast', () => {
  const defaultProps = {
    protocol: 'meshtastic' as const,
    nodeCount: 3,
    messageCount: 0,
    channels: [] as { index: number; name: string }[],
    myNodeNum: null as number | null,
    onLocationFilterChange: vi.fn(),
  };

  beforeEach(() => {
    vi.mocked(window.electronAPI.appSettings.getAll).mockResolvedValue({});
    vi.mocked(window.electronAPI.db.clearNodes).mockResolvedValue(undefined);
  });

  it('shows the resolved node count in the success toast', async () => {
    render(
      <ToastProvider>
        <AppPanel {...defaultProps} />
      </ToastProvider>,
    );

    fireEvent.click(screen.getByText('Destructive actions'));
    fireEvent.click(screen.getByRole('button', { name: /Clear All Nodes \(3\)/i }));
    fireEvent.click(screen.getByRole('button', { name: /Clear 3 Nodes/i }));

    expect(
      await screen.findByText('Clear All Nodes (3) completed successfully.'),
    ).toBeInTheDocument();
    expect(window.electronAPI.db.clearNodes).toHaveBeenCalled();
  });
});

describe('AppPanel: Protocols section (#1124)', () => {
  const defaultProps = {
    protocol: 'meshtastic' as const,
    nodeCount: 0,
    messageCount: 0,
    channels: [] as { index: number; name: string }[],
    myNodeNum: null as number | null,
    onLocationFilterChange: vi.fn(),
  };

  beforeEach(() => {
    localStorage.removeItem(APP_SETTINGS_STORAGE_KEY);
    vi.mocked(window.electronAPI.appSettings.getAll).mockResolvedValue({});
  });

  it('enables Meshtastic/MeshCore/Reticulum by default; MeshCom stays opt-in', () => {
    render(
      <ToastProvider>
        <AppPanel {...defaultProps} />
      </ToastProvider>,
    );
    for (const name of ['Meshtastic', 'MeshCore', 'Reticulum']) {
      const box = screen.getByRole('checkbox', { name: `Enable ${name}` });
      expect(box).toBeChecked();
      expect(box).toBeEnabled();
    }
    expect(screen.getByRole('checkbox', { name: 'Enable MeshCom' })).not.toBeChecked();
  });

  it('persists hidden protocols, reports them, and keeps the last one enabled', async () => {
    const onHiddenProtocolsChange = vi.fn();
    render(
      <ToastProvider>
        <AppPanel {...defaultProps} onHiddenProtocolsChange={onHiddenProtocolsChange} />
      </ToastProvider>,
    );
    expect(onHiddenProtocolsChange).toHaveBeenLastCalledWith(['meshcom']);

    fireEvent.click(screen.getByRole('checkbox', { name: 'Enable MeshCore' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Enable Reticulum' }));

    await waitFor(() => {
      expect(onHiddenProtocolsChange).toHaveBeenLastCalledWith([
        'meshcom',
        'meshcore',
        'reticulum',
      ]);
    });
    const stored = JSON.parse(localStorage.getItem(APP_SETTINGS_STORAGE_KEY) ?? '{}') as {
      hiddenProtocols?: string[];
    };
    expect(stored.hiddenProtocols).toEqual(['meshcom', 'meshcore', 'reticulum']);

    const last = screen.getByRole('checkbox', { name: 'Enable Meshtastic' });
    expect(last).toBeChecked();
    expect(last).toBeDisabled();
  });

  it('shows MeshCom license notice before enabling and persists acknowledgment', async () => {
    const onHiddenProtocolsChange = vi.fn();
    render(
      <ToastProvider>
        <AppPanel {...defaultProps} onHiddenProtocolsChange={onHiddenProtocolsChange} />
      </ToastProvider>,
    );
    fireEvent.click(screen.getByRole('checkbox', { name: 'Enable MeshCom' }));
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    expect(screen.getByText(/licensed amateur radio/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /I understand/i }));
    await waitFor(() => {
      expect(onHiddenProtocolsChange).toHaveBeenLastCalledWith([]);
    });
    const stored = JSON.parse(localStorage.getItem(APP_SETTINGS_STORAGE_KEY) ?? '{}') as {
      meshcomLicenseAcknowledged?: boolean;
      hiddenProtocols?: string[];
    };
    expect(stored.meshcomLicenseAcknowledged).toBe(true);
    expect(stored.hiddenProtocols ?? []).not.toContain('meshcom');
  });

  it('has no axe violations with one protocol left enabled', async () => {
    localStorage.setItem(
      APP_SETTINGS_STORAGE_KEY,
      JSON.stringify({ hiddenProtocols: ['meshcore', 'reticulum', 'meshcom'] }),
    );
    const { container } = render(
      <ToastProvider>
        <AppPanel {...defaultProps} />
      </ToastProvider>,
    );
    await act(async () => {});
    hydrateAxeThemeColors(container);
    const results = await axe(container);
    expect(results).toHaveNoViolations();
  }, 15_000);
});

describe('AppPanel: clear messages by channel (#1098)', () => {
  const props = {
    protocol: 'meshcore' as const,
    nodeCount: 0,
    messageCount: 12,
    channels: [{ index: 3, name: '#test' }],
    myNodeNum: null as number | null,
    onLocationFilterChange: vi.fn(),
  };

  beforeEach(() => {
    vi.spyOn(identityByProtocol, 'getIdentityIdForProtocol').mockImplementation((protocol) =>
      protocol === 'meshcore' ? OFFLINE_MESHCORE_IDENTITY_ID : OFFLINE_MESHTASTIC_IDENTITY_ID,
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('reloads the channel list each time the panel is shown', async () => {
    const getChannels = vi.mocked(window.electronAPI.db.getMeshcoreMessageChannels);
    getChannels.mockReset();
    getChannels.mockResolvedValue([]);
    const { rerender } = render(
      <ToastProvider>
        <AppPanel {...props} isActive />
      </ToastProvider>,
    );
    const select = await screen.findByRole('combobox', { name: 'Channel' });
    expect(within(select).getAllByRole('option')).toHaveLength(1);

    // Messages arrive on channel 3 while another panel is open.
    getChannels.mockResolvedValue([{ channel: 3 }]);
    rerender(
      <ToastProvider>
        <AppPanel {...props} isActive={false} />
      </ToastProvider>,
    );
    rerender(
      <ToastProvider>
        <AppPanel {...props} isActive />
      </ToastProvider>,
    );
    expect(
      await within(select).findByRole('option', { name: 'Channel 3: #test' }),
    ).toBeInTheDocument();
    expect(getChannels).toHaveBeenCalledTimes(2);
  });

  it('clears the selected channel for the radio that was connected when Clear was clicked', async () => {
    vi.mocked(window.electronAPI.db.getMeshcoreMessageChannels).mockResolvedValue([{ channel: 3 }]);
    const clearByChannel = vi.mocked(window.electronAPI.db.clearMeshcoreMessagesByChannel);
    clearByChannel.mockReset();
    clearByChannel.mockResolvedValue(undefined);
    render(
      <ToastProvider>
        <AppPanel {...props} myNodeNum={1} isActive />
      </ToastProvider>,
    );
    fireEvent.click(screen.getByText('Destructive actions'));
    const select = await screen.findByRole('combobox', { name: 'Channel' });
    fireEvent.change(select, { target: { value: '3' } });
    fireEvent.click(screen.getByRole('button', { name: 'Clear Messages (12)' }));
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', {
        name: 'Clear Channel 3: #test',
      }),
    );
    await waitFor(() => {
      expect(clearByChannel).toHaveBeenCalledWith(3, 1, undefined, OFFLINE_MESHCORE_IDENTITY_ID);
    });
  });

  it('clears by live channel identity key when the slot key is known', async () => {
    setLiveChannelKeys('meshcore', { radioNodeId: 1, keyByIndex: { 3: 'abcdef0123456789' } });
    vi.mocked(window.electronAPI.db.getMeshcoreMessageChannels).mockResolvedValue([{ channel: 3 }]);
    const clearByChannel = vi.mocked(window.electronAPI.db.clearMeshcoreMessagesByChannel);
    clearByChannel.mockReset();
    clearByChannel.mockResolvedValue(undefined);
    try {
      render(
        <ToastProvider>
          <AppPanel {...props} myNodeNum={1} isActive />
        </ToastProvider>,
      );
      fireEvent.click(screen.getByText('Destructive actions'));
      const select = await screen.findByRole('combobox', { name: 'Channel' });
      fireEvent.change(select, { target: { value: '3' } });
      fireEvent.click(screen.getByRole('button', { name: 'Clear Messages (12)' }));
      fireEvent.click(
        within(screen.getByRole('alertdialog')).getByRole('button', {
          name: 'Clear Channel 3: #test',
        }),
      );
      await waitFor(() => {
        expect(clearByChannel).toHaveBeenCalledWith(
          3,
          1,
          'abcdef0123456789',
          OFFLINE_MESHCORE_IDENTITY_ID,
        );
      });
    } finally {
      resetLiveChannelKeyStoreForTests();
    }
  });

  it('clears nothing if another radio connected before the clear was confirmed', async () => {
    vi.mocked(window.electronAPI.db.getMeshcoreMessageChannels).mockResolvedValue([{ channel: 3 }]);
    const clearByChannel = vi.mocked(window.electronAPI.db.clearMeshcoreMessagesByChannel);
    clearByChannel.mockReset();
    clearByChannel.mockResolvedValue(undefined);
    const { rerender } = render(
      <ToastProvider>
        <AppPanel {...props} myNodeNum={1} isActive />
      </ToastProvider>,
    );
    fireEvent.click(screen.getByText('Destructive actions'));
    const select = await screen.findByRole('combobox', { name: 'Channel' });
    fireEvent.change(select, { target: { value: '3' } });
    fireEvent.click(screen.getByRole('button', { name: 'Clear Messages (12)' }));
    rerender(
      <ToastProvider>
        <AppPanel {...props} myNodeNum={2} isActive />
      </ToastProvider>,
    );
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', {
        name: 'Clear Channel 3: #test',
      }),
    );
    expect(clearByChannel).not.toHaveBeenCalled();
    expect(
      await screen.findByText(
        'The connected radio changed while this was open, so messages in Channel 3: #test were not cleared.',
      ),
    ).toBeInTheDocument();
  });

  it('does not clear a Meshtastic channel when no live key was captured', async () => {
    vi.mocked(window.electronAPI.db.getMessageChannels).mockResolvedValue([{ channel: 3 }]);
    const clearByChannel = vi.mocked(window.electronAPI.db.clearMessagesByChannel);
    clearByChannel.mockReset();
    clearByChannel.mockResolvedValue(undefined);
    render(
      <ToastProvider>
        <AppPanel {...props} protocol="meshtastic" myNodeNum={1} isActive />
      </ToastProvider>,
    );
    fireEvent.click(screen.getByText('Destructive actions'));
    const select = await screen.findByRole('combobox', { name: 'Channel' });
    fireEvent.change(select, { target: { value: '3' } });
    fireEvent.click(screen.getByRole('button', { name: 'Clear Messages (12)' }));
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', {
        name: 'Clear Channel 3: #test',
      }),
    );
    expect(clearByChannel).not.toHaveBeenCalled();
    expect(
      await screen.findByText(
        'Channel 3: #test is no longer in that slot on the radio, so nothing was cleared.',
      ),
    ).toBeInTheDocument();
  });

  it('clears nothing if the slot channel key changed before the clear was confirmed', async () => {
    setLiveChannelKeys('meshcore', { radioNodeId: 1, keyByIndex: { 3: 'abcdef0123456789' } });
    vi.mocked(window.electronAPI.db.getMeshcoreMessageChannels).mockResolvedValue([{ channel: 3 }]);
    const clearByChannel = vi.mocked(window.electronAPI.db.clearMeshcoreMessagesByChannel);
    clearByChannel.mockReset();
    clearByChannel.mockResolvedValue(undefined);
    try {
      render(
        <ToastProvider>
          <AppPanel {...props} myNodeNum={1} isActive />
        </ToastProvider>,
      );
      fireEvent.click(screen.getByText('Destructive actions'));
      const select = await screen.findByRole('combobox', { name: 'Channel' });
      fireEvent.change(select, { target: { value: '3' } });
      fireEvent.click(screen.getByRole('button', { name: 'Clear Messages (12)' }));
      setLiveChannelKeys('meshcore', { radioNodeId: 1, keyByIndex: { 3: '0123456789abcdef' } });
      fireEvent.click(
        within(screen.getByRole('alertdialog')).getByRole('button', {
          name: 'Clear Channel 3: #test',
        }),
      );
      expect(clearByChannel).not.toHaveBeenCalled();
      expect(
        await screen.findByText(
          'Channel 3: #test is no longer in that slot on the radio, so nothing was cleared.',
        ),
      ).toBeInTheDocument();
    } finally {
      resetLiveChannelKeyStoreForTests();
    }
  });
});

describe('AppPanel fresh location consent', () => {
  beforeEach(() => {
    localStorage.clear();
  });
  it.each(['meshtastic', 'meshcore', 'reticulum'] as const)(
    'starts %s sharing off and preserves an explicit opt-in',
    async (protocol) => {
      const props = {
        protocol,
        nodeCount: 0,
        messageCount: 0,
        channels: [],
        myNodeNum: null,
        onLocationFilterChange: vi.fn(),
      };
      const first = render(
        <ToastProvider>
          <AppPanel {...props} />
        </ToastProvider>,
      );
      fireEvent.click(await screen.findByText('GPS / Location'));
      const sharing = screen.getByRole('checkbox', { name: 'Share my location' });
      expect(sharing).not.toBeChecked();
      fireEvent.click(sharing);
      expect(JSON.parse(localStorage.getItem(APP_SETTINGS_STORAGE_KEY) ?? '{}')).toMatchObject({
        shareMyLocation: true,
      });
      first.unmount();
      render(
        <ToastProvider>
          <AppPanel {...props} />
        </ToastProvider>,
      );
      fireEvent.click(await screen.findByText('GPS / Location'));
      expect(screen.getByRole('checkbox', { name: 'Share my location' })).toBeChecked();
    },
  );
});

// AppPanel mounts many SettingsCollapsible sections; CI shards can exceed the default 5s.
describe('AppPanel: reach check server address', { timeout: 15_000 }, () => {
  const props = {
    nodeCount: 0,
    messageCount: 0,
    channels: [] as { index: number; name: string }[],
    myNodeNum: null as number | null,
    onLocationFilterChange: vi.fn(),
  };

  function renderPanel(protocol: 'meshcore' | 'meshtastic' = 'meshcore') {
    return render(
      <ToastProvider>
        <AppPanel {...props} protocol={protocol} />
      </ToastProvider>,
    );
  }

  function storedServer(): unknown {
    return (
      JSON.parse(localStorage.getItem(APP_SETTINGS_STORAGE_KEY) ?? '{}') as Record<string, unknown>
    ).meshcoreReachCheckServerUrl;
  }

  function storedPrefix(): unknown {
    return (
      JSON.parse(localStorage.getItem(APP_SETTINGS_STORAGE_KEY) ?? '{}') as Record<string, unknown>
    ).meshcoreReachCheckCodePrefix;
  }

  beforeEach(() => {
    localStorage.clear();
  });

  it('shows a blank field with a generic example on MeshCore', () => {
    renderPanel('meshcore');
    expect(screen.getByLabelText('Reach check server')).toHaveValue('');
    expect(screen.getByLabelText('Reach check server')).toHaveAttribute(
      'placeholder',
      'https://healthcheck.example.org',
    );
  });

  it('defaults the code prefix to MHC', () => {
    renderPanel('meshcore');
    expect(screen.getByLabelText('Reach check code prefix')).toHaveValue('MHC');
  });

  it('saves a comma-separated prefix list in upper case', () => {
    renderPanel();
    const input = screen.getByLabelText('Reach check code prefix');
    fireEvent.change(input, { target: { value: ' cm, mhc, cm ' } });
    fireEvent.blur(input);
    expect(input).toHaveValue('CM, MHC');
    expect(storedPrefix()).toBe('CM, MHC');
  });

  it('refuses a prefix longer than 8 characters and keeps the saved list', () => {
    localStorage.setItem(
      APP_SETTINGS_STORAGE_KEY,
      JSON.stringify({ meshcoreReachCheckCodePrefix: 'MHC' }),
    );
    renderPanel();
    const input = screen.getByLabelText('Reach check code prefix');
    fireEvent.change(input, { target: { value: 'TOOLONG99' } });
    fireEvent.blur(input);
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Use 1 to 8 letters or numbers per prefix, separated by commas.',
    );
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(storedPrefix()).toBe('MHC');
  });

  it('falls back to MHC when the field is cleared', () => {
    localStorage.setItem(
      APP_SETTINGS_STORAGE_KEY,
      JSON.stringify({ meshcoreReachCheckCodePrefix: 'CM' }),
    );
    renderPanel();
    const input = screen.getByLabelText('Reach check code prefix');
    expect(input).toHaveValue('CM');
    fireEvent.change(input, { target: { value: '  ' } });
    fireEvent.blur(input);
    expect(input).toHaveValue('MHC');
    expect(storedPrefix()).toBe('MHC');
  });

  it('says the prefix was not saved when storage refuses it, and saves on a retry', () => {
    localStorage.setItem(
      APP_SETTINGS_STORAGE_KEY,
      JSON.stringify({ meshcoreReachCheckCodePrefix: 'MHC' }),
    );
    renderPanel();
    const input = screen.getByLabelText('Reach check code prefix');
    const warn = mockConsoleWarn();
    const originalSetItem = localStorage.setItem.bind(localStorage);
    const setItem = vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
      if (key === APP_SETTINGS_STORAGE_KEY) {
        throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
      }
      originalSetItem(key, value);
    });
    try {
      fireEvent.change(input, { target: { value: 'CM' } });
      fireEvent.blur(input);
      expect(setItem).toHaveBeenCalledWith(APP_SETTINGS_STORAGE_KEY, expect.any(String));
    } finally {
      setItem.mockRestore();
      warn.restore();
    }
    expect(screen.getByRole('alert')).toHaveTextContent('Could not save the prefix. Try again.');
    // The prefix itself is valid; only the save failed.
    expect(input).not.toHaveAttribute('aria-invalid');
    expect(input).toHaveValue('CM');
    expect(storedPrefix()).toBe('MHC');

    fireEvent.keyDown(input, { key: 'Enter' });
    expect(storedPrefix()).toBe('CM');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('has no field on Meshtastic', () => {
    renderPanel('meshtastic');
    expect(screen.queryByLabelText('Reach check server')).toBeNull();
  });

  it('saves a pasted page address as its origin when the field loses focus', () => {
    renderPanel();
    const input = screen.getByLabelText('Reach check server');
    fireEvent.change(input, { target: { value: 'https://rangecheck.example.org/app?x=1' } });
    fireEvent.blur(input);
    expect(input).toHaveValue('https://rangecheck.example.org');
    expect(storedServer()).toBe('https://rangecheck.example.org');
  });

  it('saves on Enter', () => {
    renderPanel();
    const input = screen.getByLabelText('Reach check server');
    fireEvent.change(input, { target: { value: 'https://healthcheck.example.net' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(storedServer()).toBe('https://healthcheck.example.net');
  });

  it('does not save on the Enter that commits typed input-method text', () => {
    renderPanel();
    const input = screen.getByLabelText('Reach check server');
    fireEvent.change(input, { target: { value: 'http://rangecheck.example.org' } });
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(storedServer()).toBeUndefined();
  });

  it('shows a blank field for a saved value that is not text, and can save over it', () => {
    localStorage.setItem(
      APP_SETTINGS_STORAGE_KEY,
      JSON.stringify({ meshcoreReachCheckServerUrl: 42 }),
    );
    renderPanel();
    const input = screen.getByLabelText('Reach check server');
    expect(input).toHaveValue('');
    fireEvent.blur(input);
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.change(input, { target: { value: 'https://healthcheck.example.net' } });
    fireEvent.blur(input);
    expect(storedServer()).toBe('https://healthcheck.example.net');
  });

  it.each([
    ['http://rangecheck.example.org', 'Enter an https:// address.'],
    ['https://10.0.0.5', "Use the server's public internet address."],
  ])('refuses %s, shows why and keeps the saved address', (value, message) => {
    localStorage.setItem(
      APP_SETTINGS_STORAGE_KEY,
      JSON.stringify({ meshcoreReachCheckServerUrl: 'https://rangecheck.example.org' }),
    );
    renderPanel();
    const input = screen.getByLabelText('Reach check server');
    fireEvent.change(input, { target: { value } });
    fireEvent.blur(input);
    expect(screen.getByRole('alert')).toHaveTextContent(message);
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(storedServer()).toBe('https://rangecheck.example.org');
  });

  it('shows an address the Chat setup dialog saves while the panel stays open', () => {
    localStorage.setItem(
      APP_SETTINGS_STORAGE_KEY,
      JSON.stringify({ meshcoreReachCheckServerUrl: 'https://rangecheck.example.org' }),
    );
    renderPanel();
    const input = screen.getByLabelText('Reach check server');
    expect(input).toHaveValue('https://rangecheck.example.org');
    act(() => {
      setMeshcoreReachCheckServerUrl('https://healthcheck.example.net');
    });
    expect(input).toHaveValue('https://healthcheck.example.net');
    fireEvent.blur(input);
    expect(storedServer()).toBe('https://healthcheck.example.net');
  });

  it('says the address was not saved when storage refuses it, and saves on a retry', () => {
    localStorage.setItem(
      APP_SETTINGS_STORAGE_KEY,
      JSON.stringify({ meshcoreReachCheckServerUrl: 'https://rangecheck.example.org' }),
    );
    renderPanel();
    const input = screen.getByLabelText('Reach check server');
    const warn = mockConsoleWarn();
    const originalSetItem = localStorage.setItem.bind(localStorage);
    const setItem = vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
      if (key === APP_SETTINGS_STORAGE_KEY) {
        throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
      }
      originalSetItem(key, value);
    });
    try {
      fireEvent.change(input, { target: { value: 'https://healthcheck.example.net' } });
      fireEvent.blur(input);
      expect(setItem).toHaveBeenCalledWith(APP_SETTINGS_STORAGE_KEY, expect.any(String));
    } finally {
      setItem.mockRestore();
      warn.restore();
    }
    expect(screen.getByRole('alert')).toHaveTextContent('Could not save the address. Try again.');
    // The address itself is valid; only the save failed.
    expect(input).not.toHaveAttribute('aria-invalid');
    expect(input).toHaveAttribute('aria-describedby', expect.stringContaining('-error'));
    expect(input).toHaveValue('https://healthcheck.example.net');
    expect(storedServer()).toBe('https://rangecheck.example.org');

    fireEvent.keyDown(input, { key: 'Enter' });
    expect(storedServer()).toBe('https://healthcheck.example.net');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('clears the saved address when the field is emptied', () => {
    localStorage.setItem(
      APP_SETTINGS_STORAGE_KEY,
      JSON.stringify({ meshcoreReachCheckServerUrl: 'https://rangecheck.example.org' }),
    );
    renderPanel();
    const input = screen.getByLabelText('Reach check server');
    expect(input).toHaveValue('https://rangecheck.example.org');
    fireEvent.change(input, { target: { value: '   ' } });
    fireEvent.blur(input);
    expect(storedServer()).toBe('');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('has no axe violations with an error shown', async () => {
    const { container } = renderPanel();
    // Let the panel's load-time updates settle before acting, as the other full-panel axe tests do.
    await screen.findByText('App Settings');
    const input = screen.getByLabelText('Reach check server');
    fireEvent.change(input, { target: { value: 'http://rangecheck.example.org' } });
    fireEvent.blur(input);
    hydrateAxeThemeColors(container);
    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });
});

describe('AppPanel: clears without a protocol identity', () => {
  const props = {
    nodeCount: 0,
    messageCount: 4,
    channels: [{ index: 3, name: '#test' }],
    myNodeNum: 1 as number | null,
    onLocationFilterChange: vi.fn(),
  };

  beforeEach(() => {
    vi.spyOn(identityByProtocol, 'getIdentityIdForProtocol').mockReturnValue(null);
    vi.mocked(window.electronAPI.appSettings.getAll).mockResolvedValue({});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function confirmClearAll(): void {
    fireEvent.click(screen.getByText('Destructive actions'));
    fireEvent.click(screen.getByRole('button', { name: 'Clear All Local Data & Browser Session' }));
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Clear Everything' }),
    );
  }

  it.each(['meshcore', 'meshtastic', 'meshcom', 'reticulum'] as const)(
    "Clear All Local Data clears every profile's %s history and the wardrive tables first",
    async (protocol) => {
      const api = window.electronAPI;
      const calls: string[] = [];
      vi.mocked(api.db.clearNodes).mockImplementation(() => {
        calls.push('clearNodes');
        return Promise.resolve(undefined);
      });
      vi.mocked(api.wardrive.clearAll).mockImplementation(() => {
        calls.push('wardrive.clearAll');
        return Promise.resolve({ ok: true });
      });
      vi.mocked(api.clearSessionData).mockImplementation(() => {
        calls.push('clearSessionData');
        return Promise.resolve();
      });
      render(
        <ToastProvider>
          <AppPanel {...props} protocol={protocol} isActive />
        </ToastProvider>,
      );
      confirmClearAll();
      await waitFor(() => {
        expect(calls).toContain('clearSessionData');
      });
      // Every mesh profile, as before profiles existed; not only the resolved one.
      expect(api.db.clearAllProfilesChatHistory).toHaveBeenCalledWith(protocol);
      expect(api.db.clearMeshcoreMessages).not.toHaveBeenCalled();
      expect(api.db.clearMeshcoreContacts).not.toHaveBeenCalled();
      expect(api.db.clearMessages).not.toHaveBeenCalled();
      expect(calls).toContain('clearNodes');
      expect(calls).toContain('wardrive.clearAll');
      expect(calls.indexOf('wardrive.clearAll')).toBeLessThan(calls.indexOf('clearSessionData'));
    },
  );

  it('Clear All Local Data still resets the app when wardrive is unavailable', async () => {
    const api = window.electronAPI;
    vi.mocked(api.wardrive.clearAll).mockRejectedValueOnce(new Error('Wardrive unavailable'));
    const warn = mockConsoleWarn();
    try {
      render(
        <ToastProvider>
          <AppPanel {...props} protocol="meshtastic" isActive />
        </ToastProvider>,
      );
      vi.mocked(api.clearSessionData).mockClear();
      confirmClearAll();
      await waitFor(() => {
        expect(api.clearSessionData).toHaveBeenCalledTimes(1);
      });
      expect(warn.spy).toHaveBeenCalledWith(expect.stringMatching(/^mcL\d{4} \[AppPanel\] /));
    } finally {
      warn.restore();
    }
  });

  it('clears one MeshCore channel without a protocol identity', async () => {
    vi.mocked(window.electronAPI.db.getMeshcoreMessageChannels).mockResolvedValue([{ channel: 3 }]);
    const clearByChannel = vi.mocked(window.electronAPI.db.clearMeshcoreMessagesByChannel);
    clearByChannel.mockReset();
    clearByChannel.mockResolvedValue(undefined);
    render(
      <ToastProvider>
        <AppPanel {...props} protocol="meshcore" isActive />
      </ToastProvider>,
    );
    fireEvent.click(screen.getByText('Destructive actions'));
    const select = await screen.findByRole('combobox', { name: 'Channel' });
    fireEvent.change(select, { target: { value: '3' } });
    fireEvent.click(screen.getByRole('button', { name: 'Clear Messages (4)' }));
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', {
        name: 'Clear Channel 3: #test',
      }),
    );
    await waitFor(() => {
      expect(clearByChannel).toHaveBeenCalledWith(3, 1, undefined, OFFLINE_MESHCORE_IDENTITY_ID);
    });
  });

  it('clears all messages for the history bucket without a protocol identity', async () => {
    const clearAll = vi.mocked(window.electronAPI.db.clearMeshcoreMessages);
    clearAll.mockClear();
    render(
      <ToastProvider>
        <AppPanel {...props} protocol="meshcore" isActive />
      </ToastProvider>,
    );
    fireEvent.click(screen.getByText('Destructive actions'));
    fireEvent.click(screen.getByRole('button', { name: 'Clear Messages (4)' }));
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Clear 4 Messages' }),
    );
    await waitFor(() => {
      expect(clearAll).toHaveBeenCalledWith(OFFLINE_MESHCORE_IDENTITY_ID);
    });
  });
});

describe('AppPanel MeshCom danger zone', () => {
  const props = {
    protocol: 'meshcom' as const,
    nodeCount: 3,
    messageCount: 7,
    channels: [],
    myNodeNum: 1,
    onLocationFilterChange: vi.fn(),
  };

  beforeEach(() => {
    vi.spyOn(identityByProtocol, 'getIdentityIdForProtocol').mockReturnValue(
      OFFLINE_MESHCOM_IDENTITY_ID,
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('clears MeshCom messages instead of the Meshtastic table', async () => {
    vi.mocked(window.electronAPI.db.getMeshcomMessageChannels).mockResolvedValue([
      { channel: 0 },
      { channel: 42 },
    ]);
    const clearAll = vi.mocked(window.electronAPI.db.clearMeshcomMessages);
    const clearMeshtastic = vi.mocked(window.electronAPI.db.clearMessages);
    clearAll.mockClear();
    clearMeshtastic.mockClear();

    render(
      <ToastProvider>
        <AppPanel {...props} isActive />
      </ToastProvider>,
    );
    fireEvent.click(screen.getByText('Destructive actions'));
    expect(await screen.findByRole('option', { name: 'ALL (*)' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Clear Messages (7)' }));
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Clear 7 Messages' }),
    );

    await waitFor(() => {
      expect(clearAll).toHaveBeenCalledWith(OFFLINE_MESHCOM_IDENTITY_ID);
    });
    expect(clearMeshtastic).not.toHaveBeenCalled();
  });

  it('clears one MeshCom GRC channel by channel id', async () => {
    vi.mocked(window.electronAPI.db.getMeshcomMessageChannels).mockResolvedValue([
      { channel: 0 },
      { channel: 42 },
    ]);
    const clearChannel = vi.mocked(window.electronAPI.db.clearMeshcomMessagesByChannel);
    clearChannel.mockClear();

    render(
      <ToastProvider>
        <AppPanel {...props} isActive />
      </ToastProvider>,
    );
    fireEvent.click(screen.getByText('Destructive actions'));
    const select = await screen.findByRole('combobox', { name: 'Channel' });
    fireEvent.change(select, { target: { value: '42' } });
    fireEvent.click(screen.getByRole('button', { name: 'Clear Messages (7)' }));
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', {
        name: 'Clear Group 42',
      }),
    );

    await waitFor(() => {
      expect(clearChannel).toHaveBeenCalledWith(42, OFFLINE_MESHCOM_IDENTITY_ID);
    });
  });

  it('clears MeshCom contacts for Clear All Nodes', async () => {
    const clearContacts = vi.mocked(window.electronAPI.db.clearMeshcomContacts);
    const clearNodes = vi.mocked(window.electronAPI.db.clearNodes);
    clearContacts.mockClear();
    clearNodes.mockClear();

    render(
      <ToastProvider>
        <AppPanel {...props} isActive />
      </ToastProvider>,
    );
    fireEvent.click(screen.getByText('Destructive actions'));
    fireEvent.click(screen.getByRole('button', { name: 'Clear All Nodes (3)' }));
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Clear 3 Nodes' }),
    );

    await waitFor(() => {
      expect(clearContacts).toHaveBeenCalledWith(OFFLINE_MESHCOM_IDENTITY_ID);
    });
    expect(clearNodes).not.toHaveBeenCalled();
  });
});

describe('AppPanel Danger Zone capability gating across protocols', () => {
  const baseProps = {
    nodeCount: 4,
    messageCount: 2,
    channels: [],
    myNodeNum: 1,
    onLocationFilterChange: vi.fn(),
  };

  beforeEach(() => {
    vi.mocked(window.electronAPI.appSettings.getAll).mockResolvedValue({});
    vi.mocked(window.electronAPI.db.clearNodes).mockClear();
    vi.mocked(window.electronAPI.db.clearNodes).mockResolvedValue(undefined);
    vi.mocked(window.electronAPI.db.clearMeshcoreContacts).mockClear();
    vi.mocked(window.electronAPI.db.clearMeshcoreContacts).mockResolvedValue(undefined);
    vi.mocked(window.electronAPI.db.clearMeshcomContacts).mockClear();
    vi.mocked(window.electronAPI.db.clearMeshcomContacts).mockResolvedValue({ changes: 0 });
  });

  it.each(['meshtastic', 'meshcore', 'reticulum', 'meshcom'] as const)(
    'gates Meshtastic-only node pruning controls cleanly on %s',
    (protocol) => {
      render(
        <ToastProvider>
          <AppPanel {...baseProps} protocol={protocol} isActive />
        </ToastProvider>,
      );
      fireEvent.click(screen.getByText('Destructive actions'));

      const hasMeshtasticPruners = protocol === 'meshtastic';
      expect(screen.queryByRole('button', { name: 'Clear GPS Data' }) != null).toBe(
        hasMeshtasticPruners,
      );
      expect(screen.queryByRole('button', { name: 'Delete Old Nodes' }) != null).toBe(
        hasMeshtasticPruners,
      );
      expect(screen.queryByRole('button', { name: /Prune MQTT-only nodes/i }) != null).toBe(
        hasMeshtasticPruners,
      );
      expect(screen.queryByRole('button', { name: /Clear All Nodes \(4\)/i }) != null).toBe(
        protocol !== 'reticulum',
      );
    },
  );

  it('clears MeshCore contacts instead of Meshtastic nodes on MeshCore Clear All Nodes', async () => {
    vi.spyOn(identityByProtocol, 'getIdentityIdForProtocol').mockReturnValue(
      OFFLINE_MESHCORE_IDENTITY_ID,
    );
    try {
      render(
        <ToastProvider>
          <AppPanel {...baseProps} protocol="meshcore" isActive />
        </ToastProvider>,
      );
      fireEvent.click(screen.getByText('Destructive actions'));
      fireEvent.click(screen.getByRole('button', { name: 'Clear All Nodes (4)' }));
      fireEvent.click(
        within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Clear 4 Nodes' }),
      );

      await waitFor(() => {
        expect(window.electronAPI.db.clearMeshcoreContacts).toHaveBeenCalledWith(
          OFFLINE_MESHCORE_IDENTITY_ID,
        );
      });
      expect(window.electronAPI.db.clearNodes).not.toHaveBeenCalled();
    } finally {
      vi.restoreAllMocks();
    }
  });
});

describe('AppPanel distance filter unit flip', () => {
  afterEach(() => {
    localStorage.removeItem(APP_SETTINGS_STORAGE_KEY);
    useDisplayUnitsStore.setState({
      system: 'metric',
      units: { distance: 'km', temperature: 'c', wind: 'kmh', precip: 'mm' },
      explicit: { distance: 'km', temperature: 'c', wind: 'kmh', precip: 'mm' },
      radioSyncedCustom: false,
    });
  });

  it('converts distanceFilterMax when the display distance unit flips', async () => {
    localStorage.setItem(
      APP_SETTINGS_STORAGE_KEY,
      JSON.stringify({ distanceFilterMax: 500, distanceFilterEnabled: true }),
    );
    useDisplayUnitsStore.setState({
      system: 'metric',
      units: { distance: 'km', temperature: 'c', wind: 'kmh', precip: 'mm' },
      explicit: { distance: 'km', temperature: 'c', wind: 'kmh', precip: 'mm' },
      radioSyncedCustom: false,
    });
    const onLocationFilterChange = vi.fn();
    render(
      <ToastProvider>
        <AppPanel
          protocol="meshtastic"
          nodeCount={0}
          messageCount={0}
          channels={[]}
          myNodeNum={null}
          onLocationFilterChange={onLocationFilterChange}
        />
      </ToastProvider>,
    );
    await waitFor(() => {
      expect(onLocationFilterChange).toHaveBeenCalledWith(
        expect.objectContaining({ maxDistance: 500, unit: 'km' }),
      );
    });
    act(() => {
      useDisplayUnitsStore.getState().setDistance('miles');
    });
    await waitFor(() => {
      expect(useDisplayUnitsStore.getState().units.distance).toBe('miles');
      expect(onLocationFilterChange).toHaveBeenLastCalledWith(
        expect.objectContaining({ maxDistance: 311, unit: 'miles' }),
      );
    });
    const savedMiles = JSON.parse(localStorage.getItem(APP_SETTINGS_STORAGE_KEY) ?? '{}') as {
      distanceFilterMax?: number;
      distanceFilterExact?: number;
    };
    expect(savedMiles.distanceFilterMax).toBe(311);
    expect(savedMiles.distanceFilterExact).toBeGreaterThan(310);
    expect(savedMiles.distanceFilterExact).toBeLessThan(311);
    onLocationFilterChange.mockClear();
    act(() => {
      useDisplayUnitsStore.getState().setDistance('km');
    });
    await waitFor(() => {
      expect(useDisplayUnitsStore.getState().units.distance).toBe('km');
      expect(onLocationFilterChange).toHaveBeenLastCalledWith(
        expect.objectContaining({ maxDistance: 500, unit: 'km' }),
      );
    });
    const savedKm = JSON.parse(localStorage.getItem(APP_SETTINGS_STORAGE_KEY) ?? '{}') as {
      distanceFilterMax?: number;
      distanceFilterExact?: number;
    };
    expect(savedKm.distanceFilterMax).toBe(500);
    expect(savedKm.distanceFilterExact).toBeCloseTo(500, 5);
  });

  it('rolls the distance unit back when the converted maximum cannot be saved', async () => {
    localStorage.setItem(
      APP_SETTINGS_STORAGE_KEY,
      JSON.stringify({ distanceFilterMax: 500, distanceFilterEnabled: true }),
    );
    useDisplayUnitsStore.setState({
      system: 'metric',
      units: { distance: 'km', temperature: 'c', wind: 'kmh', precip: 'mm' },
      explicit: { distance: 'km', temperature: 'c', wind: 'kmh', precip: 'mm' },
      radioSyncedCustom: false,
    });
    const setItem = localStorage.setItem.bind(localStorage);
    const spy = vi
      .spyOn(localStorage, 'setItem')
      .mockImplementation((key: string, value: string) => {
        if (value.includes('"distanceFilterMax":311')) {
          throw new Error('quota');
        }
        setItem(key, value);
      });
    try {
      const onLocationFilterChange = vi.fn();
      render(
        <ToastProvider>
          <AppPanel
            protocol="meshtastic"
            nodeCount={0}
            messageCount={0}
            channels={[]}
            myNodeNum={null}
            onLocationFilterChange={onLocationFilterChange}
          />
        </ToastProvider>,
      );
      await waitFor(() => {
        expect(onLocationFilterChange).toHaveBeenCalledWith(
          expect.objectContaining({ maxDistance: 500, unit: 'km' }),
        );
      });
      act(() => {
        useDisplayUnitsStore.setState({
          units: { distance: 'miles', temperature: 'c', wind: 'kmh', precip: 'mm' },
        });
      });
      await waitFor(() => {
        expect(useDisplayUnitsStore.getState().units.distance).toBe('km');
      });
      const saved = JSON.parse(localStorage.getItem(APP_SETTINGS_STORAGE_KEY) ?? '{}') as {
        distanceFilterMax?: number;
      };
      expect(saved.distanceFilterMax).toBe(500);
    } finally {
      spy.mockRestore();
    }
  });
});
