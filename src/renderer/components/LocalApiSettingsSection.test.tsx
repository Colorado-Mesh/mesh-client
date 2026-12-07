import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

import { hydrateAxeThemeColors } from '@/renderer/lib/a11yTestHelpers';
import type { LocalApiStatus } from '@/shared/hobbyistGapsContracts';
import { HOBBYIST_SETTING_KEYS } from '@/shared/hobbyistGapsContracts';

import LocalApiSettingsSection from './LocalApiSettingsSection';

function status(overrides: Partial<LocalApiStatus> = {}): LocalApiStatus {
  return {
    enabled: false,
    authEnabled: true,
    credentialsConfigured: true,
    listening: false,
    host: '127.0.0.1',
    port: 18765,
    userId: 'bot',
    ...overrides,
  };
}

describe('LocalApiSettingsSection', () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.mocked(window.electronAPI.localApi.getStatus).mockResolvedValue(status());
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('refuses a user id with a colon before saving', async () => {
    const user = userEvent.setup();
    vi.mocked(window.electronAPI.localApi.getStatus).mockResolvedValue(
      status({ credentialsConfigured: false, userId: null }),
    );
    render(<LocalApiSettingsSection />);
    await user.type(screen.getByLabelText('User ID'), 'bot:one');
    await user.type(screen.getByLabelText('Password'), 'hunter2-long-enough');
    await user.click(screen.getByRole('button', { name: 'Save credentials' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The user ID cannot contain a colon (:).',
    );
    expect(window.electronAPI.localApi.setCredentials).not.toHaveBeenCalled();
  });

  it('toggles authentication required via setAuthEnabled', async () => {
    const user = userEvent.setup();
    vi.mocked(window.electronAPI.localApi.getStatus).mockResolvedValue(
      status({ authEnabled: false, credentialsConfigured: false, userId: null }),
    );
    vi.mocked(window.electronAPI.localApi.setAuthEnabled).mockResolvedValue(
      status({ authEnabled: true, credentialsConfigured: false, userId: null }),
    );
    render(<LocalApiSettingsSection />);
    const authToggle = await screen.findByRole('checkbox', { name: 'Authentication required' });
    expect(authToggle).not.toBeChecked();
    expect(authToggle).toBeEnabled();
    await user.click(authToggle);
    expect(window.electronAPI.localApi.setAuthEnabled).toHaveBeenCalledWith(true);
  });

  it('allows enabling without credentials when authentication is off', async () => {
    const user = userEvent.setup();
    vi.mocked(window.electronAPI.localApi.getStatus).mockResolvedValue(
      status({ authEnabled: false, credentialsConfigured: false, userId: null }),
    );
    vi.mocked(window.electronAPI.localApi.setEnabled).mockResolvedValue(
      status({
        enabled: true,
        authEnabled: false,
        credentialsConfigured: false,
        listening: true,
        userId: null,
      }),
    );
    render(<LocalApiSettingsSection />);
    const toggle = await screen.findByRole('checkbox', { name: 'Enable local API' });
    await waitFor(() => {
      expect(toggle).toBeEnabled();
    });
    await user.click(toggle);
    expect(window.electronAPI.localApi.setEnabled).toHaveBeenCalledWith(true);
  });

  it('says the port is in use and leaves the switch off when the listener cannot start', async () => {
    const user = userEvent.setup();
    vi.mocked(window.electronAPI.localApi.setEnabled).mockRejectedValueOnce(
      new Error(
        "Error invoking remote method 'localApi:setEnabled': Error: localApi: port 18765 is in use",
      ),
    );
    render(<LocalApiSettingsSection />);
    const toggle = await screen.findByRole('checkbox', { name: 'Enable local API' });
    await waitFor(() => {
      expect(toggle).toBeEnabled();
    });
    await user.click(toggle);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Port 18765 is in use by another program. Choose another port, apply it, and enable the local API again.',
    );
    expect(toggle).not.toBeChecked();
    expect(window.electronAPI.appSettings.set).not.toHaveBeenCalledWith(
      HOBBYIST_SETTING_KEYS.localApiEnabled,
      'true',
    );
  });

  it('warns when the API is on but not listening', async () => {
    vi.mocked(window.electronAPI.localApi.getStatus).mockResolvedValue(
      status({ enabled: true, listening: false, port: 18999 }),
    );
    render(<LocalApiSettingsSection />);
    expect(
      await screen.findByText(
        'The local API is on but not listening on port 18999. Another program may be using that port; apply a different one.',
      ),
    ).toBeInTheDocument();
  });

  it('defers initial getStatus IPC while collapsed and fetches once opened', async () => {
    const { rerender } = render(<LocalApiSettingsSection open={false} />);
    expect(window.electronAPI.localApi.getStatus).not.toHaveBeenCalled();

    rerender(<LocalApiSettingsSection open={true} />);
    await waitFor(() => {
      expect(window.electronAPI.localApi.getStatus).toHaveBeenCalledTimes(1);
    });
  });

  it('has no axe violations with the not-listening warning shown', async () => {
    vi.mocked(window.electronAPI.localApi.getStatus).mockResolvedValue(
      status({ enabled: true, listening: false }),
    );
    const { container } = render(<LocalApiSettingsSection />);
    await screen.findByText(/not listening on port/);
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
  });
});
