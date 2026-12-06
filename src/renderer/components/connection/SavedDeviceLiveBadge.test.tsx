import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

import { hydrateAxeThemeColors } from '@/renderer/lib/a11yTestHelpers';
import i18n from '@/renderer/lib/i18n';
import {
  recordConnectionFailure,
  resetProtocolConnectionDiagnostics,
  setReconnectProgress,
} from '@/renderer/stores/connectionDiagnosticsStore';
import { REGISTERED_MESH_PROTOCOLS } from '@/shared/meshProtocol';

import { SavedDeviceLiveBadge } from './SavedDeviceLiveBadge';

const holders = vi.hoisted(() => ({ list: vi.fn(() => [] as string[]) }));
vi.mock('../../lib/serialPortClaim', () => ({
  listAnyInAppSerialHolders: holders.list,
}));

const base = {
  entryType: 'ble',
  bleConnectId: null,
  isActive: false,
  entryKey: null,
  isMostRecent: false,
  connected: false,
  fallbackReconnectDetail: null,
} as const;

beforeEach(async () => {
  await i18n.changeLanguage('en');
  holders.list.mockReturnValue([]);
});

afterEach(() => {
  cleanup();
  for (const p of REGISTERED_MESH_PROTOCOLS) resetProtocolConnectionDiagnostics(p);
});

describe('SavedDeviceLiveBadge', () => {
  it('renders nothing for an idle row', () => {
    const { container } = render(<SavedDeviceLiveBadge protocol="meshtastic" {...base} />);
    expect(container).toBeEmptyDOMElement();
  });

  it.each([...REGISTERED_MESH_PROTOCOLS])(
    'names the in-app protocol holding the serial port (%s tab)',
    (protocol) => {
      holders.list.mockReturnValue(['meshcore']);
      render(<SavedDeviceLiveBadge protocol={protocol} {...base} entryType="serial" />);
      expect(screen.getByRole('status')).toHaveTextContent(/MeshCore/);
    },
  );

  it('shows attempt, max and countdown from the diagnostics store', () => {
    setReconnectProgress('meshtastic', {
      attempt: 3,
      maxAttempts: 8,
      nextRetryAtMs: Date.now() + 4_000,
      exhaustedReason: null,
    });
    render(<SavedDeviceLiveBadge protocol="meshtastic" {...base} isActive />);
    expect(screen.getByRole('status')).toHaveTextContent(/attempt 3 of 8 · next in [34] s/);
  });

  it('explains an exhausted reconnect budget', () => {
    setReconnectProgress('meshcom', {
      attempt: 5,
      maxAttempts: 5,
      nextRetryAtMs: null,
      exhaustedReason: 'Gave up after 5 attempts',
    });
    render(<SavedDeviceLiveBadge protocol="meshcom" {...base} isMostRecent />);
    expect(screen.getByRole('status')).toHaveTextContent(/Stopped after 5 attempts/);
  });

  it('shows the last failure on the most recent disconnected row', () => {
    act(() => {
      recordConnectionFailure('meshcore', 'timeout', 'Connection timed out');
    });
    render(<SavedDeviceLiveBadge protocol="meshcore" {...base} isMostRecent />);
    expect(screen.getByRole('status')).toHaveTextContent(
      'Last attempt failed: Connection timed out',
    );
  });

  it('falls back to the panel reconnect text when the store has no progress', () => {
    render(
      <SavedDeviceLiveBadge
        protocol="meshtastic"
        {...base}
        isActive
        fallbackReconnectDetail="Reconnecting · attempt 1 of 8"
      />,
    );
    expect(screen.getByRole('status')).toHaveTextContent('Reconnecting · attempt 1 of 8');
  });

  it('has no axe violations', async () => {
    recordConnectionFailure('meshtastic', 'timeout', 'Connection timed out');
    const { container } = render(
      <SavedDeviceLiveBadge protocol="meshtastic" {...base} isMostRecent />,
    );
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
  });
});
