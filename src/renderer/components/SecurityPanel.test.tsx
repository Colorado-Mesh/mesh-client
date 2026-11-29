import { screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { resetSecureSecretCacheForTests } from '../lib/secureSecretStorage';
import { renderWithToast } from '../lib/testRenderHelpers';
import SecurityPanel from './SecurityPanel';

vi.mock('../lib/writeClipboardText', () => ({
  writeClipboardText: vi.fn().mockResolvedValue(undefined),
}));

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

describe('SecurityPanel', () => {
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

  it('shows connect hint when disconnected', () => {
    renderWithToast(
      <SecurityPanel
        onSetConfig={vi.fn().mockResolvedValue(undefined)}
        onCommit={vi.fn().mockResolvedValue(undefined)}
        isConnected={false}
        securityConfig={makeSecurityConfig()}
      />,
    );
    expect(
      screen.getByText('Connect to a device to manage security settings.'),
    ).toBeInTheDocument();
  });

  it('shows MeshCore sign section when protocol is meshcore', () => {
    renderWithToast(
      <SecurityPanel
        onSetConfig={vi.fn().mockResolvedValue(undefined)}
        onCommit={vi.fn().mockResolvedValue(undefined)}
        isConnected
        securityConfig={null}
        protocol="meshcore"
        meshcorePublicKey={new Uint8Array(32).fill(0x05)}
        onSignData={vi.fn().mockResolvedValue(new Uint8Array(8))}
        onExportPrivateKey={vi.fn().mockResolvedValue(new Uint8Array(32))}
      />,
    );
    expect(screen.getByLabelText('Sign Data')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Regenerate Keys' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Backup Keys' })).not.toBeInTheDocument();
  });

  it('hides DM private key and regenerate when configuring a remote target', () => {
    renderWithToast(
      <SecurityPanel
        onSetConfig={vi.fn().mockResolvedValue(undefined)}
        onCommit={vi.fn().mockResolvedValue(undefined)}
        isConnected
        securityConfig={makeSecurityConfig()}
        configTarget={{ mode: 'remote', nodeNum: 0x200, isReady: true, isLoading: false }}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Backup Keys' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Regenerate Keys' })).not.toBeInTheDocument();
  });
});
