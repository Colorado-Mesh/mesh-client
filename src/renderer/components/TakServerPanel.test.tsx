import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

import { hydrateAxeThemeColors } from '../lib/a11yTestHelpers';
import { setTakChannels, useTakChannelStore } from '../stores/takChannelStore';
import { useTakRelayPrefsStore } from '../stores/takRelayPrefsStore';
import { setTakSinkActive } from '../stores/takSinkStore';
import TakServerPanel from './TakServerPanel';

describe('TakServerPanel', () => {
  beforeEach(() => {
    vi.mocked(window.electronAPI.tak.getStatus).mockResolvedValue({
      running: false,
      port: 8089,
      clientCount: 0,
    });
    vi.mocked(window.electronAPI.tak.getSettings).mockResolvedValue(null);
    vi.mocked(window.electronAPI.tak.getConnectedClients).mockResolvedValue([]);
    vi.mocked(window.electronAPI.tak.onStatus).mockReturnValue(() => {});
    vi.mocked(window.electronAPI.tak.onClientConnected).mockReturnValue(() => {});
    vi.mocked(window.electronAPI.tak.onClientDisconnected).mockReturnValue(() => {});
  });

  it('renders stopped status initially', async () => {
    render(<TakServerPanel />);
    await act(async () => {});
    expect(screen.getByText('Stopped')).toBeInTheDocument();
  });

  it('links the Docs affordance to the TAK gateway guide', async () => {
    render(<TakServerPanel />);
    await act(async () => {});
    const docsLink = screen.getByRole('link', { name: /docs/i });
    expect(docsLink).toHaveAttribute('href', 'https://colorado-mesh.github.io/mesh-client/tak/');
  });

  it('shows Start Server button when stopped', async () => {
    render(<TakServerPanel />);
    await act(async () => {});
    expect(screen.getByRole('button', { name: /start server/i })).toBeInTheDocument();
  });

  it('shows Stop Server button when running', async () => {
    vi.mocked(window.electronAPI.tak.getStatus).mockResolvedValue({
      running: true,
      port: 8089,
      clientCount: 0,
    });
    render(<TakServerPanel />);
    await act(async () => {});
    expect(screen.getByRole('button', { name: /stop server/i })).toBeInTheDocument();
  });

  it('calls tak.start with current settings on Start click', async () => {
    const user = userEvent.setup();
    render(<TakServerPanel />);
    await act(async () => {});
    await user.click(screen.getByRole('button', { name: /start server/i }));
    expect(window.electronAPI.tak.start).toHaveBeenCalledWith({
      enabled: true,
      port: 8089,
      serverName: 'mesh-client',
      requireClientCert: true,
      autoStart: false,
    });
  });

  it('loads persisted TAK settings into the form and sends them on Start', async () => {
    vi.mocked(window.electronAPI.tak.getSettings).mockResolvedValue({
      enabled: true,
      port: 9000,
      serverName: 'ops',
      requireClientCert: false,
      autoStart: true,
    });
    const user = userEvent.setup();
    render(<TakServerPanel />);
    await waitFor(() => {
      expect(screen.getByLabelText(/port \(1024/i)).toHaveValue(9000);
    });
    expect(screen.getByLabelText('Server Name')).toHaveValue('ops');
    expect(
      screen.getByRole('checkbox', { name: 'Require client certificate (mTLS)' }),
    ).not.toBeChecked();
    expect(
      screen.getByRole('checkbox', { name: 'Auto-start on application launch' }),
    ).toBeChecked();

    await user.click(screen.getByRole('button', { name: /start server/i }));
    expect(window.electronAPI.tak.start).toHaveBeenCalledWith({
      enabled: true,
      port: 9000,
      serverName: 'ops',
      requireClientCert: false,
      autoStart: true,
    });
  });

  it('disables Auto-start while Start is pending so completion cannot overwrite an edit', async () => {
    let resolveStart!: () => void;
    vi.mocked(window.electronAPI.tak.start).mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveStart = resolve;
        }),
    );
    const user = userEvent.setup();
    render(<TakServerPanel />);
    await waitFor(() => {
      expect(screen.getByLabelText(/port \(1024/i)).not.toBeDisabled();
    });
    const autoStart = screen.getByRole('checkbox', {
      name: 'Auto-start on application launch',
    });
    expect(autoStart).toBeEnabled();
    await user.click(screen.getByRole('button', { name: /start server/i }));
    expect(autoStart).toBeDisabled();
    resolveStart();
    await waitFor(() => {
      expect(autoStart).toBeEnabled();
    });
  });

  it('does not report package saved when generation fails', async () => {
    vi.mocked(window.electronAPI.tak.getStatus).mockResolvedValue({
      running: true,
      port: 8089,
      clientCount: 0,
    });
    vi.mocked(window.electronAPI.tak.generateDataPackage).mockRejectedValueOnce(
      new Error('zip failed'),
    );
    const user = userEvent.setup();
    render(<TakServerPanel />);
    await act(async () => {});
    await user.click(screen.getByRole('button', { name: /generate & reveal/i }));
    expect(await screen.findByText('zip failed')).toBeInTheDocument();
    expect(screen.queryByText(/Package saved/i)).not.toBeInTheDocument();
  });

  it('calls tak.stop on Stop click', async () => {
    vi.mocked(window.electronAPI.tak.getStatus).mockResolvedValue({
      running: true,
      port: 8089,
      clientCount: 0,
    });
    const user = userEvent.setup();
    render(<TakServerPanel />);
    await act(async () => {});
    await user.click(screen.getByRole('button', { name: /stop server/i }));
    expect(window.electronAPI.tak.stop).toHaveBeenCalled();
  });

  it('disables Start button when port is invalid', async () => {
    const user = userEvent.setup();
    render(<TakServerPanel />);
    await act(async () => {});
    const portInput = screen.getByLabelText(/port \(1024/i);
    await user.clear(portInput);
    await user.type(portInput, '80');
    expect(screen.getByRole('button', { name: /start server/i })).toBeDisabled();
  });

  it('shows port validation error for out-of-range port', async () => {
    const user = userEvent.setup();
    render(<TakServerPanel />);
    await act(async () => {});
    const portInput = screen.getByLabelText(/port \(1024/i);
    await user.clear(portInput);
    await user.type(portInput, '80');
    expect(screen.getByText(/port must be 1024/i)).toBeInTheDocument();
  });

  it('calls generateDataPackage when Generate button is clicked (server running)', async () => {
    vi.mocked(window.electronAPI.tak.getStatus).mockResolvedValue({
      running: true,
      port: 8089,
      clientCount: 0,
    });
    const user = userEvent.setup();
    render(<TakServerPanel />);
    await act(async () => {});
    await user.click(screen.getByRole('button', { name: /generate & reveal/i }));
    expect(window.electronAPI.tak.generateDataPackage).toHaveBeenCalled();
  });

  it('calls regenerateCertificates on Regenerate Certificates click', async () => {
    const user = userEvent.setup();
    render(<TakServerPanel />);
    await act(async () => {});
    await user.click(screen.getByRole('button', { name: /regenerate certificates/i }));
    expect(window.electronAPI.tak.regenerateCertificates).toHaveBeenCalled();
  });

  it("turns ATAK's MAYDAY alarm on and off, off by default, while the server runs", async () => {
    vi.mocked(window.electronAPI.tak.getStatus).mockResolvedValue({
      running: true,
      port: 8089,
      clientCount: 0,
    });
    const user = userEvent.setup();
    render(<TakServerPanel />);
    await act(async () => {});
    const box = screen.getByRole('checkbox', { name: /emergency alarm for an MECP MAYDAY/i });
    expect(box).not.toBeChecked();
    expect(box).toBeEnabled();
    expect(box).toHaveAccessibleDescription(/anyone on a channel can send a MAYDAY/i);
    await user.click(box);
    expect(useTakRelayPrefsStore.getState().mecpAlarm).toBe(true);
    await user.click(box);
    expect(useTakRelayPrefsStore.getState().mecpAlarm).toBe(false);
  });

  it('shows client count in status bar when running', async () => {
    vi.mocked(window.electronAPI.tak.getStatus).mockResolvedValue({
      running: true,
      port: 8089,
      clientCount: 2,
    });
    render(<TakServerPanel />);
    await act(async () => {});
    expect(screen.getByText('Running')).toBeInTheDocument();
    expect(screen.getByText(/2 clients/i)).toBeInTheDocument();
  });

  it('shows connected clients list when running', async () => {
    vi.mocked(window.electronAPI.tak.getStatus).mockResolvedValue({
      running: true,
      port: 8089,
      clientCount: 1,
    });
    vi.mocked(window.electronAPI.tak.getConnectedClients).mockResolvedValue([
      { id: 'a', address: '10.0.0.1', callsign: 'ALPHA', connectedAt: Date.now() - 5000 },
    ]);
    render(<TakServerPanel />);
    await act(async () => {});
    expect(screen.getByText('ALPHA')).toBeInTheDocument();
  });

  describe('messaging in ATAK', () => {
    const MESHTASTIC_ID = 'tak-panel-meshtastic';

    beforeEach(() => {
      useTakChannelStore.setState({ channelsByIdentity: {} });
      setTakSinkActive(true);
    });

    afterEach(() => {
      setTakSinkActive(false);
      useTakChannelStore.setState({ channelsByIdentity: {} });
    });

    it("shows the Meshtastic radio's channels from the TAK channel list", async () => {
      setTakChannels(MESHTASTIC_ID, [
        {
          protocol: 'meshtastic',
          index: 0,
          key: '0123456789abcdef',
          name: 'LongFast',
          atakName: '#MT LongFast',
        },
      ]);
      render(<TakServerPanel meshtasticIdentityId={MESHTASTIC_ID} />);
      await act(async () => {});
      expect(screen.getByText('Meshtastic messaging in ATAK')).toBeInTheDocument();
      expect(screen.getByLabelText('Channels in ATAK')).toHaveValue('off');
    });

    it('says a radio must connect before it has channels to list', async () => {
      render(<TakServerPanel meshtasticIdentityId={MESHTASTIC_ID} />);
      await act(async () => {});
      expect(
        screen.getByText('Connect a Meshtastic radio to list its channels.'),
      ).toBeInTheDocument();
    });
  });

  it('has no axe accessibility violations', async () => {
    const { container } = render(<TakServerPanel />);
    await act(async () => {});
    hydrateAxeThemeColors(container);
    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });
});
