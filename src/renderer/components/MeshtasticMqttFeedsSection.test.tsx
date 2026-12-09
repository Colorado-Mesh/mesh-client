import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

import { MAX_MESHTASTIC_MQTT_ENABLED_FEEDS } from '@/shared/meshtasticMqttConnections';

import { hydrateAxeThemeColors } from '../lib/a11yTestHelpers';
import { getMeshtasticMqttFeedPreset } from '../lib/meshtasticMqttFeedPresets';
import {
  createMeshtasticMqttFeed,
  flushMeshtasticMqttFeedsSave,
  loadMeshtasticMqttFeeds,
  persistMeshtasticMqttFeeds,
} from '../lib/meshtasticMqttFeeds';
import { useMeshtasticMqttFeedStatusStore } from '../stores/meshtasticMqttFeedStatusStore';
import { MeshtasticMqttFeedsSection } from './MeshtasticMqttFeedsSection';

const PRIMARY = { server: 'mqtt.meshtastic.org', port: 1883 };

function liamFeed(id: string, enabled = false) {
  const preset = getMeshtasticMqttFeedPreset('liam');
  const feed = createMeshtasticMqttFeed({
    id,
    name: `Liam ${id}`,
    preset: 'liam',
    settings: preset.settings,
  });
  if (!feed) throw new Error('feed');
  return { ...feed, enabled };
}

describe('MeshtasticMqttFeedsSection', () => {
  beforeEach(() => {
    localStorage.clear();
    useMeshtasticMqttFeedStatusStore.getState().reset();
    vi.mocked(window.electronAPI.mqtt.connect).mockClear();
    vi.mocked(window.electronAPI.mqtt.disconnect).mockClear();
  });

  afterEach(() => {
    cleanup();
  });

  it('renders the primary broker row even when no publish-only feeds exist', () => {
    render(
      <MeshtasticMqttFeedsSection
        primarySettings={PRIMARY}
        primaryBrokerRow={<li data-testid="primary-broker-row">Primary broker</li>}
      />,
    );

    expect(screen.getByTestId('primary-broker-row')).toBeInTheDocument();
  });

  it('adds a Liam-preset feed and persists it', async () => {
    const user = userEvent.setup();
    render(<MeshtasticMqttFeedsSection primarySettings={PRIMARY} />);
    await user.click(screen.getByRole('button', { name: 'Add publish-only MQTT broker' }));
    expect(screen.getByDisplayValue('mqtt.meshtastic.liamcottle.net')).toBeInTheDocument();
    await act(async () => {
      await flushMeshtasticMqttFeedsSave();
    });
    const saved = loadMeshtasticMqttFeeds();
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({
      preset: 'liam',
      enabled: false,
      publishJsonMirror: false,
      settings: { server: 'mqtt.meshtastic.liamcottle.net', port: 1883, tlsEnabled: false },
    });
  });

  it('connects a feed as a publish-only role=feed session', async () => {
    await persistMeshtasticMqttFeeds([liamFeed('f1')]);
    const user = userEvent.setup();
    render(<MeshtasticMqttFeedsSection primarySettings={PRIMARY} />);
    await user.click(screen.getByRole('button', { name: 'Connect Liam f1' }));
    await waitFor(() => {
      expect(window.electronAPI.mqtt.connect).toHaveBeenCalledWith(
        expect.objectContaining({
          connectionId: 'f1',
          role: 'feed',
          mqttTransportProtocol: 'meshtastic',
          publishJsonMirror: false,
        }),
      );
    });
  });

  it('auto-connect toggle connects and disconnects the feed', async () => {
    await persistMeshtasticMqttFeeds([liamFeed('f1')]);
    const user = userEvent.setup();
    render(<MeshtasticMqttFeedsSection primarySettings={PRIMARY} />);
    const toggle = screen.getByRole('checkbox', { name: /Liam f1 on launch/ });
    await user.click(toggle);
    await waitFor(() => {
      expect(window.electronAPI.mqtt.connect).toHaveBeenCalledTimes(1);
    });
    await user.click(toggle);
    await waitFor(() => {
      expect(window.electronAPI.mqtt.disconnect).toHaveBeenCalledWith('meshtastic', 'f1');
    });
    await act(async () => {
      await flushMeshtasticMqttFeedsSave();
    });
    expect(loadMeshtasticMqttFeeds()[0]?.enabled).toBe(false);
  });

  it('refuses to enable more than the cap', async () => {
    const feeds = Array.from({ length: MAX_MESHTASTIC_MQTT_ENABLED_FEEDS + 1 }, (_, i) =>
      liamFeed(`f${i}`, i < MAX_MESHTASTIC_MQTT_ENABLED_FEEDS),
    );
    await persistMeshtasticMqttFeeds(feeds);
    const user = userEvent.setup();
    render(<MeshtasticMqttFeedsSection primarySettings={PRIMARY} />);
    await user.click(
      screen.getByRole('checkbox', {
        name: `Connect Liam f${MAX_MESHTASTIC_MQTT_ENABLED_FEEDS} on launch`,
      }),
    );
    expect(screen.getByRole('status')).toHaveTextContent(/at most 3/);
    expect(window.electronAPI.mqtt.connect).not.toHaveBeenCalled();
  });

  it('warns when an enabled feed duplicates the primary broker', async () => {
    await persistMeshtasticMqttFeeds([liamFeed('f1')]);
    const user = userEvent.setup();
    render(
      <MeshtasticMqttFeedsSection
        primarySettings={{ server: 'mqtt.meshtastic.liamcottle.net', port: 1883 }}
      />,
    );
    await user.click(screen.getByRole('checkbox', { name: /Liam f1 on launch/ }));
    expect(screen.getByRole('status')).toHaveTextContent(/primary MQTT broker/);
  });

  it('shows feed broker errors in the list, not elsewhere', async () => {
    await persistMeshtasticMqttFeeds([liamFeed('f1')]);
    let handler: ((p: { error: string; protocol: string; connectionId?: string }) => void) | null =
      null;
    vi.mocked(window.electronAPI.mqtt.onError).mockImplementationOnce(((cb: typeof handler) => {
      handler = cb;
      return () => {};
    }) as never);
    render(<MeshtasticMqttFeedsSection primarySettings={PRIMARY} />);
    act(() => {
      handler?.({ error: 'ECONNREFUSED', protocol: 'meshcore', connectionId: 'f1' });
    });
    expect(screen.queryByRole('status')).toBeNull();
    act(() => {
      handler?.({ error: 'ECONNREFUSED', protocol: 'meshtastic', connectionId: 'f1' });
    });
    expect(screen.getByRole('status')).toHaveTextContent(/Liam f1/);
  });

  it('opens the shared broker editor with TLS before credentials and topic', async () => {
    await persistMeshtasticMqttFeeds([liamFeed('f1')]);
    const user = userEvent.setup();
    render(<MeshtasticMqttFeedsSection primarySettings={PRIMARY} />);
    await user.click(screen.getByRole('button', { name: 'Edit Liam f1' }));

    expect(screen.getByText('Edit Liam f1 settings')).toBeInTheDocument();
    const tls = document.getElementById('mt-feed-f1-tls');
    const username = document.getElementById('mt-feed-f1-username');
    const topic = document.getElementById('mt-feed-f1-topic');
    expect(tls).toBeTruthy();
    expect(username).toBeTruthy();
    expect(topic).toBeTruthy();
    expect(tls!.compareDocumentPosition(username!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(
      username!.compareDocumentPosition(topic!) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('has no axe violations (list + editor)', async () => {
    await persistMeshtasticMqttFeeds([liamFeed('f1', true)]);
    useMeshtasticMqttFeedStatusStore.getState().setStatus('f1', 'connected');
    const user = userEvent.setup();
    const { container } = render(<MeshtasticMqttFeedsSection primarySettings={PRIMARY} />);
    await user.click(screen.getByRole('button', { name: 'Edit Liam f1' }));
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
  });
});
