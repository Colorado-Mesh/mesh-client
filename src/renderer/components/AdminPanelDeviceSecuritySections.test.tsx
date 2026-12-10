import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

import { hydrateAxeThemeColors } from '../lib/a11yTestHelpers';
import { hasMeshtasticDmKeyBackup } from '../lib/meshtasticDmKeyBackupStorage';
import { resetSecureSecretCacheForTests } from '../lib/secureSecretStorage';
import { renderWithToast } from '../lib/testRenderHelpers';
import { AdminPanelDeviceSecuritySections } from './AdminPanelDeviceSecuritySections';

function makeSecurityConfig() {
  return {
    publicKey: new Uint8Array(32).fill(0x01),
    privateKey: new Uint8Array(32).fill(0x02),
    adminKey: [] as Uint8Array[],
    isManaged: false,
    serialEnabled: false,
    debugLogApiEnabled: false,
    adminChannelEnabled: false,
  };
}

describe('AdminPanelDeviceSecuritySections', () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    localStorage.clear();
    resetSecureSecretCacheForTests();
    vi.mocked(window.electronAPI.secureSecrets.status).mockResolvedValue({
      available: true,
      persistent: false,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('applies the packet signature policy with the admin settings', async () => {
    const user = userEvent.setup();
    const onSetConfig = vi.fn().mockResolvedValue(undefined);
    renderWithToast(
      <AdminPanelDeviceSecuritySections
        onSetConfig={onSetConfig}
        onCommit={vi.fn().mockResolvedValue(undefined)}
        isConnected
        securityConfig={{ ...makeSecurityConfig(), packetSignaturePolicy: 0 }}
      />,
    );
    await user.click(screen.getByText('Administration Settings'));
    await user.selectOptions(
      screen.getByRole('combobox', { name: 'Packet signature policy' }),
      'Strict',
    );
    await user.click(screen.getByRole('button', { name: 'Apply Settings' }));
    await waitFor(() => {
      expect(onSetConfig).toHaveBeenCalledWith({
        payloadVariant: {
          case: 'security',
          value: expect.objectContaining({ packetSignaturePolicy: 2, isManaged: false }),
        },
      });
    });
  });

  it('backs up keys per nodeNum when persistent secure storage is available', async () => {
    const user = userEvent.setup();
    vi.mocked(window.electronAPI.secureSecrets.status).mockResolvedValue({
      available: true,
      persistent: true,
    });

    renderWithToast(
      <AdminPanelDeviceSecuritySections
        onSetConfig={vi.fn().mockResolvedValue(undefined)}
        onCommit={vi.fn().mockResolvedValue(undefined)}
        isConnected
        securityConfig={makeSecurityConfig()}
        localNodeNum={0x100}
        localNodeLabel="Test Node"
      />,
    );

    await waitFor(() => {
      expect(
        screen.queryByText(
          'System keychain encryption is not available on this platform. Backup and restore are disabled.',
        ),
      ).not.toBeInTheDocument();
    });

    await user.click(screen.getByText('Key Backup / Restore'));
    await user.click(screen.getByRole('button', { name: 'Backup Keys' }));

    await waitFor(() => {
      expect(window.electronAPI.secureSecrets.set).toHaveBeenCalled();
    });
    expect(hasMeshtasticDmKeyBackup(0x100)).toBe(true);
  });

  it('shows MeshCore key backup when protocol is meshcore', async () => {
    vi.mocked(window.electronAPI.secureSecrets.status).mockResolvedValue({
      available: true,
      persistent: true,
    });
    renderWithToast(
      <AdminPanelDeviceSecuritySections
        onSetConfig={vi.fn().mockResolvedValue(undefined)}
        onCommit={vi.fn().mockResolvedValue(undefined)}
        isConnected
        securityConfig={null}
        protocol="meshcore"
        meshcorePublicKey={new Uint8Array(32).fill(0x05)}
        meshcoreNodeId={0x300}
        onExportPrivateKey={vi.fn().mockResolvedValue(new Uint8Array(32))}
        onExportDeviceBackup={vi.fn().mockResolvedValue('{}')}
        onImportDeviceBackup={vi.fn().mockResolvedValue(undefined)}
      />,
    );
    await userEvent.setup().click(screen.getByText('Key Backup / Restore'));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Backup Keys' })).toBeInTheDocument();
    });
  });

  it('hides key backup when configuring a remote target', () => {
    renderWithToast(
      <AdminPanelDeviceSecuritySections
        onSetConfig={vi.fn().mockResolvedValue(undefined)}
        onCommit={vi.fn().mockResolvedValue(undefined)}
        isConnected
        securityConfig={makeSecurityConfig()}
        configTarget={{ mode: 'remote', nodeNum: 0x200, isReady: true, isLoading: false }}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Backup Keys' })).not.toBeInTheDocument();
    expect(screen.getByText('Admin Keys')).toBeInTheDocument();
  });

  it('gives security toggles accessible switch labels, high-contrast thumbs, and zero axe violations', async () => {
    const user = userEvent.setup();
    const { container } = renderWithToast(
      <AdminPanelDeviceSecuritySections
        onSetConfig={vi.fn().mockResolvedValue(undefined)}
        onCommit={vi.fn().mockResolvedValue(undefined)}
        isConnected
        securityConfig={{ ...makeSecurityConfig(), isManaged: true }}
      />,
    );
    await user.click(screen.getByText('Administration Settings'));
    const switches = screen.getAllByRole('switch');
    expect(switches.length).toBeGreaterThanOrEqual(4);
    for (const sw of switches) {
      expect(sw).toHaveAccessibleName();
    }
    const checkedSwitch = switches.find((sw) => sw.getAttribute('aria-checked') === 'true');
    expect(checkedSwitch).toBeDefined();
    expect(checkedSwitch?.querySelector('span[aria-hidden="true"]')).toHaveClass('bg-app-bg');
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
  });
});
