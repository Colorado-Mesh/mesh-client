// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { WadameshDeviceCard } from './WadameshDeviceCard';

describe('WadameshDeviceCard', () => {
  it('shows Bluetooth as the full companion link and keeps the Wi-Fi console separate', () => {
    render(
      <WadameshDeviceCard
        protocol="meshcore"
        connectionType="ble"
        radioKey="aabbccddeeff00112233445566778899aabbccddeeff00112233445566778899"
        isConnected
      />,
    );
    expect(screen.getByText('Bluetooth companion — full MeshCore link')).toBeInTheDocument();
    expect(screen.getByText('Device web console')).toBeInTheDocument();
    expect(screen.getByText(/not the companion link this app uses/i)).toBeInTheDocument();
  });

  it('names a WebSocket companion as Wi-Fi companion, not as the console', async () => {
    vi.mocked(window.electronAPI.db.probeWadameshConsole).mockResolvedValue({
      ok: true,
      url: 'http://192.168.1.193:8765/',
      tabs: { dashboard: true, mesh: true, screen: false, files: false, settings: true },
    });
    render(
      <WadameshDeviceCard
        protocol="meshcore"
        connectionType="http"
        address="ws://192.168.1.193:8765"
        radioKey="aabbccddeeff00112233445566778899aabbccddeeff00112233445566778899"
        isConnected
      />,
    );
    expect(
      screen.getByText('Wi-Fi companion (WebSocket) — full MeshCore link'),
    ).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Settings' })).toBeInTheDocument();
  });

  it('shows no companion link while disconnected and offers WebSocket connect from the console address', async () => {
    const onConnectCompanion = vi.fn();
    render(
      <WadameshDeviceCard
        protocol="meshcore"
        connectionType="http"
        radioKey="aabbccddeeff00112233445566778899aabbccddeeff00112233445566778899"
        onConnectCompanion={onConnectCompanion}
      />,
    );
    expect(screen.getByText('No companion link connected')).toBeInTheDocument();
    const input = screen.getByLabelText('WADAMESH web console address');
    input.setAttribute('value', 'http://192.168.1.193:8765/');
    // React controlled input: use fireEvent change
    const { fireEvent } = await import('@testing-library/react');
    fireEvent.change(input, { target: { value: 'http://192.168.1.193:8765/' } });
    fireEvent.click(
      await screen.findByRole('button', { name: 'Connect as MeshCore device (Wi-Fi companion)' }),
    );
    expect(onConnectCompanion).toHaveBeenCalledWith('ws://192.168.1.193:8765/');
  });

  it('refuses WebSocket connect while another MeshCore device is connected', async () => {
    const onConnectCompanion = vi.fn();
    render(
      <WadameshDeviceCard
        protocol="meshcore"
        connectionType="ble"
        radioKey="11223344556677889900aabbccddeeff11223344556677889900aabbccddeeff"
        isConnected
        onConnectCompanion={onConnectCompanion}
      />,
    );
    const { fireEvent } = await import('@testing-library/react');
    fireEvent.change(screen.getByLabelText('WADAMESH web console address'), {
      target: { value: 'http://192.168.1.193:8765/' },
    });
    expect(
      await screen.findByText(/Another MeshCore device is already connected/),
    ).toBeInTheDocument();
    fireEvent.click(
      await screen.findByRole('button', { name: 'Connect as MeshCore device (Wi-Fi companion)' }),
    );
    expect(onConnectCompanion).not.toHaveBeenCalled();
    expect(screen.getAllByText(/Disconnect it first/).length).toBeGreaterThan(0);
  });

  it('invalidates a probe when the address changes and ignores stale completions', async () => {
    const { fireEvent } = await import('@testing-library/react');
    let resolveProbe!: (value: {
      ok: boolean;
      url?: string;
      tabs?: Record<'dashboard' | 'mesh' | 'screen' | 'files' | 'settings', boolean>;
    }) => void;
    const probe = vi.fn().mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveProbe = resolve;
        }),
    );
    vi.mocked(window.electronAPI.db.probeWadameshConsole).mockImplementation(probe);
    const onConnectCompanion = vi.fn();
    render(
      <WadameshDeviceCard
        protocol="meshcore"
        connectionType="http"
        radioKey="aabbccddeeff00112233445566778899aabbccddeeff00112233445566778899"
        onConnectCompanion={onConnectCompanion}
      />,
    );
    const input = screen.getByLabelText('WADAMESH web console address');
    fireEvent.change(input, { target: { value: 'http://device-a.local:8765/' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check console' }));
    fireEvent.change(input, { target: { value: 'http://device-b.local:8765/' } });
    resolveProbe({
      ok: true,
      url: 'http://device-a.local:8765/',
      tabs: { dashboard: true, mesh: false, screen: false, files: false, settings: false },
    });
    await Promise.resolve();
    expect(input).toHaveValue('http://device-b.local:8765/');
    fireEvent.click(
      await screen.findByRole('button', { name: 'Connect as MeshCore device (Wi-Fi companion)' }),
    );
    expect(onConnectCompanion).toHaveBeenCalledWith('ws://device-b.local:8765/');
  });

  it('keeps probe results visible when main normalizes a URL without a trailing slash', async () => {
    const { fireEvent } = await import('@testing-library/react');
    vi.mocked(window.electronAPI.db.probeWadameshConsole).mockResolvedValue({
      ok: true,
      url: 'http://192.168.1.193:8765/',
      tabs: { dashboard: true, mesh: false, screen: false, files: false, settings: true },
    });
    render(
      <WadameshDeviceCard
        protocol="meshcore"
        connectionType="http"
        radioKey="aabbccddeeff00112233445566778899aabbccddeeff00112233445566778899"
      />,
    );
    fireEvent.change(screen.getByLabelText('WADAMESH web console address'), {
      target: { value: 'http://192.168.1.193:8765' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Check console' }));
    expect(await screen.findByRole('button', { name: 'Settings' })).toBeInTheDocument();
  });

  it('does not auto-probe while disconnected or clobber a saved https:// TLS proxy URL', async () => {
    localStorage.clear();
    const key = 'aabbccddeeff00112233445566778899aabbccddeeff00112233445566778899';
    localStorage.setItem(`mesh-client:wadameshConsole:v1:${key}`, 'https://wadamesh.local:8443/');
    const probe = vi.mocked(window.electronAPI.db.probeWadameshConsole);
    probe.mockClear();
    probe.mockResolvedValue({
      ok: true,
      url: 'http://192.168.1.193:8765/',
      tabs: { dashboard: true, mesh: false, screen: false, files: false, settings: true },
    });
    const { rerender } = render(
      <WadameshDeviceCard
        protocol="meshcore"
        connectionType="http"
        address="ws://192.168.1.193:8765"
        radioKey={key}
        isConnected={false}
      />,
    );
    await Promise.resolve();
    expect(probe).not.toHaveBeenCalled();

    rerender(
      <WadameshDeviceCard
        protocol="meshcore"
        connectionType="http"
        address="ws://192.168.1.193:8765"
        radioKey={key}
        isConnected
      />,
    );
    expect(await screen.findByRole('button', { name: 'Settings' })).toBeInTheDocument();
    expect(localStorage.getItem(`mesh-client:wadameshConsole:v1:${key}`)).toBe(
      'https://wadamesh.local:8443/',
    );
  });

  it('renders nothing for non-MeshCore protocols', () => {
    const { container } = render(<WadameshDeviceCard protocol="meshtastic" connectionType="ble" />);
    expect(container).toBeEmptyDOMElement();
  });
});
