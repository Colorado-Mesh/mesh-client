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
        myNodeName="Wada Node"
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
        myNodeName="Wada Node"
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
        myNodeName="Wada Node"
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
        myNodeName="Other Node"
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

  it('renders nothing for non-MeshCore protocols', () => {
    const { container } = render(<WadameshDeviceCard protocol="meshtastic" connectionType="ble" />);
    expect(container).toBeEmptyDOMElement();
  });
});
