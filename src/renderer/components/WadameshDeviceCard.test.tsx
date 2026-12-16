// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { WadameshDeviceCard } from './WadameshDeviceCard';

describe('WadameshDeviceCard', () => {
  it('shows Bluetooth as the full companion link and keeps the Wi-Fi console separate', () => {
    render(<WadameshDeviceCard protocol="meshcore" connectionType="ble" myNodeName="Wada Node" />);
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
      />,
    );
    expect(
      screen.getByText('Wi-Fi companion (WebSocket) — full MeshCore link'),
    ).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Settings' })).toBeInTheDocument();
  });

  it('renders nothing for non-MeshCore protocols', () => {
    const { container } = render(<WadameshDeviceCard protocol="meshtastic" connectionType="ble" />);
    expect(container).toBeEmptyDOMElement();
  });
});
