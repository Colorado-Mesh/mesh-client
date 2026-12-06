import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

import { REGISTERED_MESH_PROTOCOLS } from '@/shared/meshProtocol';
import type { MqttLinkStatsSnapshot } from '@/shared/mqttLinkStats';

import { hydrateAxeThemeColors } from '../lib/a11yTestHelpers';
import { MQTT_LINK_STATS_ADVISORY_MS } from '../lib/timeConstants';
import { MqttLinkActivity } from './MqttLinkActivity';

function stats(patch: Partial<MqttLinkStatsSnapshot> = {}): MqttLinkStatsSnapshot {
  return {
    rxPublishes: 0,
    txPublishes: 0,
    lastRxAt: null,
    lastTxAt: null,
    connectedAt: Date.now() - MQTT_LINK_STATS_ADVISORY_MS - 5000,
    tls: true,
    ...patch,
  };
}

describe('MqttLinkActivity', () => {
  afterEach(() => {
    cleanup();
    vi.mocked(window.electronAPI.mqtt.getLinkStats).mockResolvedValue(null);
  });

  it.each(REGISTERED_MESH_PROTOCOLS)('renders counts and TLS for %s', async (protocol) => {
    vi.mocked(window.electronAPI.mqtt.getLinkStats).mockResolvedValue(
      stats({ rxPublishes: 12, txPublishes: 3 }),
    );
    render(<MqttLinkActivity protocol={protocol} active expectsInbound />);
    expect(await screen.findByText(/Received 12 · Sent 3 · TLS/)).toBeInTheDocument();
    expect(window.electronAPI.mqtt.getLinkStats).toHaveBeenCalledWith(protocol, undefined);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('shows the zero-RX hint when connected with no inbound messages', async () => {
    vi.mocked(window.electronAPI.mqtt.getLinkStats).mockResolvedValue(stats());
    render(<MqttLinkActivity protocol="meshtastic" active expectsInbound />);
    expect(await screen.findByRole('status')).toHaveTextContent(/no messages have arrived/i);
  });

  it('omits the hint for publish-only feeds and in compact rows', async () => {
    vi.mocked(window.electronAPI.mqtt.getLinkStats).mockResolvedValue(stats());
    const { rerender } = render(
      <MqttLinkActivity protocol="meshcore" connectionId="feed-1" active expectsInbound={false} />,
    );
    await screen.findByText(/Received 0/);
    expect(screen.queryByRole('status')).toBeNull();
    rerender(
      <MqttLinkActivity protocol="meshcore" connectionId="feed-1" active expectsInbound compact />,
    );
    await screen.findByText(/Received 0/);
    expect(screen.queryByRole('status')).toBeNull();
    expect(window.electronAPI.mqtt.getLinkStats).toHaveBeenCalledWith('meshcore', 'feed-1');
  });

  it('renders nothing and does not poll while inactive', () => {
    const { container } = render(
      <MqttLinkActivity protocol="meshtastic" active={false} expectsInbound />,
    );
    expect(container).toBeEmptyDOMElement();
    expect(window.electronAPI.mqtt.getLinkStats).not.toHaveBeenCalled();
  });

  it('renders nothing when main has no session', async () => {
    vi.mocked(window.electronAPI.mqtt.getLinkStats).mockResolvedValue(null);
    const { container } = render(<MqttLinkActivity protocol="meshcom" active expectsInbound />);
    await waitFor(() => {
      expect(window.electronAPI.mqtt.getLinkStats).toHaveBeenCalled();
    });
    expect(container).toBeEmptyDOMElement();
  });

  it('has no axe violations with the advisory visible', async () => {
    vi.mocked(window.electronAPI.mqtt.getLinkStats).mockResolvedValue(stats());
    const { container } = render(<MqttLinkActivity protocol="meshtastic" active expectsInbound />);
    await screen.findByRole('status');
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
  });
});
