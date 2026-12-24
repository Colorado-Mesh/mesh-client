import { afterEach, describe, expect, it, vi } from 'vitest';

import { useMeshcoreMqttFeedStatusStore } from '../stores/meshcoreMqttFeedStatusStore';
import { useMeshtasticMqttFeedStatusStore } from '../stores/meshtasticMqttFeedStatusStore';
import { APP_SETTINGS_STORAGE_KEY } from './appSettingsStorage';
import { COLORADO_MQTT_REGION_ACK_KEY } from './connectionPanelStorageMigrations';
import { MESHCORE_IDENTITY_STORAGE_KEY, WAEV_HOST } from './letsMeshJwt';
import {
  beginMeshcoreChatClear,
  bumpMeshcoreChatRevision,
  endMeshcoreChatClear,
} from './meshcoreMqttSettingsStorage';
import { MESHTASTIC_MQTT_SETTINGS_KEY } from './meshtasticMqttSettingsStorage';
import { tryAutoLaunchMqtt } from './mqttAutoLaunch';
import { MESHCORE_IDENTITY_SECRET_KEY, setSecureSecret } from './secureSecretStorage';

describe('tryAutoLaunchMqtt', () => {
  afterEach(() => {
    localStorage.removeItem(MESHTASTIC_MQTT_SETTINGS_KEY);
    localStorage.removeItem('mesh-client:mqttSettings:meshcore');
    localStorage.removeItem('mesh-client:mqttPreset:meshcore');
    localStorage.removeItem('mesh-client:mqttFeeds:meshcore');
    localStorage.removeItem('mesh-client:mqttFeeds:meshtastic');
    useMeshcoreMqttFeedStatusStore.getState().reset();
    useMeshtasticMqttFeedStatusStore.getState().reset();
    localStorage.removeItem(COLORADO_MQTT_REGION_ACK_KEY);
    localStorage.removeItem(APP_SETTINGS_STORAGE_KEY);
    vi.restoreAllMocks();
  });

  it('connects Meshtastic MQTT when autoLaunch is enabled', async () => {
    localStorage.setItem(
      MESHTASTIC_MQTT_SETTINGS_KEY,
      JSON.stringify({
        server: 'mqtt.meshtastic.org',
        port: 1883,
        username: 'meshdev',
        password: 'large4cats',
        topicPrefix: 'msh/US/',
        autoLaunch: true,
      }),
    );
    const connect = vi.mocked(window.electronAPI.mqtt.connect);
    connect.mockReset().mockResolvedValue(undefined);

    await tryAutoLaunchMqtt('meshtastic');

    expect(connect).toHaveBeenCalledOnce();
    expect(connect.mock.calls[0][0]).toMatchObject({
      mqttTransportProtocol: 'meshtastic',
      autoLaunch: true,
    });
  });

  it('skips Meshtastic MQTT when autoLaunch is disabled', async () => {
    localStorage.setItem(
      MESHTASTIC_MQTT_SETTINGS_KEY,
      JSON.stringify({ autoLaunch: false, server: 'mqtt.meshtastic.org' }),
    );
    const connect = vi.mocked(window.electronAPI.mqtt.connect);
    connect.mockReset().mockResolvedValue(undefined);

    await tryAutoLaunchMqtt('meshtastic');

    expect(connect).not.toHaveBeenCalled();
  });

  const seedMeshtasticFeeds = (enabled: boolean[]): void => {
    localStorage.setItem(
      'mesh-client:mqttFeeds:meshtastic',
      JSON.stringify({
        version: 1,
        feeds: enabled.map((on, i) => ({
          id: `feed-${i}`,
          name: `Feed ${i}`,
          preset: 'liam',
          enabled: on,
          publishJsonMirror: false,
          settings: {
            server: 'mqtt.meshtastic.liamcottle.net',
            port: 1883,
            username: 'uplink',
            topicPrefix: 'msh/US/',
            tlsEnabled: false,
          },
        })),
      }),
    );
  };

  it('connects enabled Meshtastic feeds as publish-only even when the primary autoLaunch is off', async () => {
    seedMeshtasticFeeds([true, false]);
    localStorage.setItem(
      MESHTASTIC_MQTT_SETTINGS_KEY,
      JSON.stringify({ autoLaunch: false, server: 'mqtt.meshtastic.org' }),
    );
    const connect = vi.mocked(window.electronAPI.mqtt.connect);
    connect.mockReset().mockResolvedValue(undefined);

    await tryAutoLaunchMqtt('meshtastic');

    expect(connect).toHaveBeenCalledOnce();
    expect(connect.mock.calls[0][0]).toMatchObject({
      connectionId: 'feed-0',
      role: 'feed',
      mqttTransportProtocol: 'meshtastic',
      publishJsonMirror: false,
      autoLaunch: false,
    });
  });

  it('still starts Meshtastic feeds when the primary connect fails', async () => {
    seedMeshtasticFeeds([true]);
    localStorage.setItem(
      MESHTASTIC_MQTT_SETTINGS_KEY,
      JSON.stringify({ autoLaunch: true, server: 'mqtt.meshtastic.org' }),
    );
    const connect = vi.mocked(window.electronAPI.mqtt.connect);
    connect
      .mockReset()
      .mockRejectedValueOnce(new Error('primary down'))
      .mockResolvedValue(undefined);

    await expect(tryAutoLaunchMqtt('meshtastic')).rejects.toThrow('primary down');

    expect(connect).toHaveBeenCalledTimes(2);
    expect(connect.mock.calls[1][0]).toMatchObject({ connectionId: 'feed-0', role: 'feed' });
  });

  it('does not replace live Meshtastic feed sessions at startup', async () => {
    seedMeshtasticFeeds([true]);
    useMeshtasticMqttFeedStatusStore.getState().setStatus('feed-0', 'connected');
    const connect = vi.mocked(window.electronAPI.mqtt.connect);
    connect.mockReset().mockResolvedValue(undefined);

    await tryAutoLaunchMqtt('meshtastic');

    expect(connect).not.toHaveBeenCalled();
  });

  it('skips a protocol disabled in App → Protocols', async () => {
    localStorage.setItem(
      MESHTASTIC_MQTT_SETTINGS_KEY,
      JSON.stringify({ autoLaunch: true, server: 'mqtt.meshtastic.org' }),
    );
    localStorage.setItem(
      APP_SETTINGS_STORAGE_KEY,
      JSON.stringify({ hiddenProtocols: ['meshtastic'] }),
    );
    const connect = vi.mocked(window.electronAPI.mqtt.connect);
    connect.mockReset().mockResolvedValue(undefined);
    vi.spyOn(console, 'debug').mockImplementation(() => {});

    await tryAutoLaunchMqtt('meshtastic');

    expect(connect).not.toHaveBeenCalled();
  });

  it('skips Reticulum (no MQTT transport)', async () => {
    localStorage.setItem(
      MESHTASTIC_MQTT_SETTINGS_KEY,
      JSON.stringify({ autoLaunch: true, server: 'mqtt.meshtastic.org' }),
    );
    const connect = vi.mocked(window.electronAPI.mqtt.connect);
    connect.mockReset().mockResolvedValue(undefined);

    await tryAutoLaunchMqtt('reticulum');

    expect(connect).not.toHaveBeenCalled();
  });

  const seedCustomFeed = (): void => {
    localStorage.setItem(
      'mesh-client:mqttFeeds:meshcore',
      JSON.stringify({
        version: 1,
        feeds: [
          {
            id: 'feed-1',
            name: 'Local analyzer',
            preset: 'custom',
            enabled: true,
            settings: {
              server: 'analyzer.local',
              port: 1883,
              username: '',
              topicPrefix: 'meshcore/DEN',
              useWebSocket: false,
              tlsEnabled: false,
              meshcorePacketLoggerEnabled: true,
            },
          },
        ],
      }),
    );
  };

  it('connects enabled feeds when the chat auto-launch is off', async () => {
    seedCustomFeed();
    localStorage.setItem(
      'mesh-client:mqttSettings:meshcore',
      JSON.stringify({
        server: 'chat.local',
        port: 1883,
        topicPrefix: 'meshcore/DEN',
        autoLaunch: false,
        useWebSocket: false,
        tlsEnabled: false,
      }),
    );
    const connect = vi.mocked(window.electronAPI.mqtt.connect);
    connect.mockReset().mockResolvedValue(undefined);

    await tryAutoLaunchMqtt('meshcore');

    expect(connect).toHaveBeenCalledOnce();
    expect(connect.mock.calls[0][0]).toMatchObject({
      connectionId: 'feed-1',
      role: 'feed',
      mqttTransportProtocol: 'meshcore',
    });
  });

  it('moves a connected feed to the login of a newly connected radio', async () => {
    const first = new Array<number>(32).fill(0xab);
    const second = new Array<number>(32).fill(0xcd);
    const useRadio = async (publicKey: number[]) => {
      localStorage.setItem(
        MESHCORE_IDENTITY_STORAGE_KEY,
        JSON.stringify({ public_key: publicKey }),
      );
      await setSecureSecret(
        MESHCORE_IDENTITY_SECRET_KEY,
        JSON.stringify(new Array<number>(64).fill(1)),
      );
    };
    localStorage.setItem(
      'mesh-client:mqttFeeds:meshcore',
      JSON.stringify({
        version: 1,
        feeds: [
          {
            id: 'waev-feed',
            name: 'Waev',
            preset: 'waev',
            enabled: true,
            settings: {
              server: WAEV_HOST,
              port: 443,
              username: '',
              topicPrefix: 'meshcore/DEN',
              useWebSocket: true,
              tlsEnabled: true,
              wsPath: '/mqtt',
            },
          },
        ],
      }),
    );
    const connect = vi.mocked(window.electronAPI.mqtt.connect);
    const disconnect = vi.mocked(window.electronAPI.mqtt.disconnect);
    connect.mockReset().mockResolvedValue(undefined);
    disconnect.mockReset().mockResolvedValue(undefined);

    await useRadio(first);
    await tryAutoLaunchMqtt('meshcore');
    expect(connect.mock.calls.at(-1)?.[0].username).toBe(`v1_${'AB'.repeat(32)}`);
    useMeshcoreMqttFeedStatusStore.getState().setStatus('waev-feed', 'connected');

    // Same radio again: the live session stays.
    await tryAutoLaunchMqtt('meshcore');
    expect(connect).toHaveBeenCalledTimes(1);

    await useRadio(second);
    await tryAutoLaunchMqtt('meshcore');
    expect(disconnect).toHaveBeenCalledWith('meshcore', 'waev-feed');
    expect(connect).toHaveBeenCalledTimes(2);
    expect(connect.mock.calls.at(-1)?.[0].username).toBe(`v1_${'CD'.repeat(32)}`);
  });

  it('starts feeds when chat preparation fails', async () => {
    seedCustomFeed();
    localStorage.setItem('mesh-client:mqttPreset:meshcore', 'meshmapper');
    localStorage.setItem(
      'mesh-client:mqttSettings:meshcore',
      JSON.stringify({
        server: 'mqtt.meshmapper.net',
        port: 443,
        topicPrefix: 'meshcore/DEN',
        autoLaunch: true,
        useWebSocket: true,
        tlsEnabled: true,
        wsPath: '/ws',
      }),
    );
    const connect = vi.mocked(window.electronAPI.mqtt.connect);
    connect.mockReset().mockResolvedValue(undefined);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await tryAutoLaunchMqtt('meshcore');

    expect(connect).toHaveBeenCalledOnce();
    expect(connect.mock.calls[0][0]).toMatchObject({ connectionId: 'feed-1', role: 'feed' });
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('auto-launch skipped'));
  });

  it('starts feeds when the chat connection is rejected', async () => {
    seedCustomFeed();
    localStorage.setItem('mesh-client:mqttPreset:meshcore', 'custom');
    localStorage.setItem(
      'mesh-client:mqttSettings:meshcore',
      JSON.stringify({
        server: 'chat.local',
        port: 1883,
        topicPrefix: 'meshcore/DEN',
        autoLaunch: true,
        useWebSocket: false,
        tlsEnabled: false,
      }),
    );
    const connect = vi.mocked(window.electronAPI.mqtt.connect);
    connect.mockReset().mockImplementation((settings) => {
      if (settings.connectionId) return Promise.resolve();
      return Promise.reject(new Error('chat down'));
    });
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(tryAutoLaunchMqtt('meshcore')).resolves.toBeUndefined();

    expect(connect).toHaveBeenCalledTimes(2);
    expect(connect.mock.calls[1][0]).toMatchObject({ connectionId: 'feed-1', role: 'feed' });
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('auto-launch connect failed'));
  });

  it('defers MeshCore Colorado auto-launch until region ack', async () => {
    localStorage.setItem('mesh-client:mqttPreset:meshcore', 'coloradomesh');
    localStorage.setItem(
      'mesh-client:mqttSettings:meshcore',
      JSON.stringify({
        server: 'mqtt.meshcore.coloradomesh.org',
        port: 443,
        topicPrefix: 'meshcore/DEN',
        autoLaunch: true,
        useWebSocket: true,
        tlsEnabled: true,
      }),
    );
    const connect = vi.mocked(window.electronAPI.mqtt.connect);
    connect.mockReset().mockResolvedValue(undefined);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await tryAutoLaunchMqtt('meshcore');

    expect(connect).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('Colorado Mesh region confirmation pending'),
    );
  });

  it('skips chat auto-launch when the chat server is cleared, while still starting enabled feeds', async () => {
    seedCustomFeed();
    localStorage.setItem('mesh-client:mqttPreset:meshcore', 'custom');
    localStorage.setItem(
      'mesh-client:mqttSettings:meshcore',
      JSON.stringify({
        server: '',
        port: 443,
        topicPrefix: 'meshcore/DEN',
        autoLaunch: true,
      }),
    );
    const connect = vi.mocked(window.electronAPI.mqtt.connect);
    connect.mockReset().mockResolvedValue(undefined);

    await tryAutoLaunchMqtt('meshcore');

    expect(connect).toHaveBeenCalledOnce();
    expect(connect.mock.calls[0][0]).toMatchObject({ connectionId: 'feed-1', role: 'feed' });
  });

  it('cancels an in-flight chat auto-launch when the chat broker is deleted during preparation', async () => {
    seedCustomFeed();
    localStorage.setItem('mesh-client:mqttPreset:meshcore', 'letsmesh');
    localStorage.setItem(
      'mesh-client:mqttSettings:meshcore',
      JSON.stringify({
        server: 'mqtt-us-v1.letsmesh.net',
        port: 443,
        topicPrefix: 'meshcore/DEN',
        autoLaunch: true,
        useWebSocket: true,
        tlsEnabled: true,
        wsPath: '/ws',
      }),
    );
    localStorage.setItem(MESHCORE_IDENTITY_STORAGE_KEY, JSON.stringify({ public_key: [1, 2] }));
    await setSecureSecret(MESHCORE_IDENTITY_SECRET_KEY, JSON.stringify([3, 4]));

    const connect = vi.mocked(window.electronAPI.mqtt.connect);
    connect.mockReset().mockResolvedValue(undefined);
    const mqttConnectMod = await import('./meshcoreMqttConnect');
    const prepareSpy = vi
      .spyOn(mqttConnectMod, 'prepareMeshcoreMqttConnect')
      .mockImplementationOnce(() => {
        // Simulate deleting the chat broker while auto-launch preparation is awaiting.
        bumpMeshcoreChatRevision();
        return Promise.resolve({
          ok: true as const,
          settings: {
            server: 'mqtt-us-v1.letsmesh.net',
            port: 443,
            username: 'v1_test',
            password: 'jwt',
            topicPrefix: 'meshcore/DEN',
            autoLaunch: true,
            useWebSocket: true,
            tlsEnabled: true,
            wsPath: '/ws',
            mqttTransportProtocol: 'meshcore' as const,
          },
        });
      });

    await tryAutoLaunchMqtt('meshcore');

    expect(prepareSpy).toHaveBeenCalledOnce();
    expect(connect).toHaveBeenCalledOnce();
    expect(connect.mock.calls[0][0]).toMatchObject({ connectionId: 'feed-1', role: 'feed' });
  });

  it('skips chat auto-launch while chat broker deletion is in flight', async () => {
    seedCustomFeed();
    localStorage.setItem('mesh-client:mqttPreset:meshcore', 'custom');
    localStorage.setItem(
      'mesh-client:mqttSettings:meshcore',
      JSON.stringify({
        server: 'chat.local',
        port: 1883,
        topicPrefix: 'meshcore/DEN',
        autoLaunch: true,
      }),
    );
    const connect = vi.mocked(window.electronAPI.mqtt.connect);
    connect.mockReset().mockResolvedValue(undefined);

    beginMeshcoreChatClear();
    try {
      await tryAutoLaunchMqtt('meshcore');
    } finally {
      endMeshcoreChatClear();
    }

    expect(connect).toHaveBeenCalledOnce();
    expect(connect.mock.calls[0][0]).toMatchObject({ connectionId: 'feed-1', role: 'feed' });
  });
});

describe('shouldAutoLaunchMeshcoreMqttAtStartup', () => {
  const MESHCORE_KEY = 'mesh-client:mqttSettings:meshcore';

  it('returns true when an analyzer feed is enabled even if chat auto-launch is off', async () => {
    localStorage.setItem(
      'mesh-client:mqttFeeds:meshcore',
      JSON.stringify({
        version: 1,
        feeds: [
          {
            id: 'feed-1',
            name: 'Feed',
            preset: 'custom',
            enabled: true,
            settings: { server: 'analyzer.local', port: 1883, topicPrefix: 'meshcore/DEN' },
          },
        ],
      }),
    );
    const { shouldAutoLaunchMeshcoreMqttAtStartup } = await import('./mqttAutoLaunch');
    expect(shouldAutoLaunchMeshcoreMqttAtStartup()).toBe(true);
    localStorage.removeItem('mesh-client:mqttFeeds:meshcore');
  });

  afterEach(() => {
    localStorage.removeItem(MESHCORE_KEY);
    localStorage.removeItem('mesh-client:mqttPreset:meshcore');
    localStorage.removeItem(COLORADO_MQTT_REGION_ACK_KEY);
    localStorage.removeItem(MESHCORE_IDENTITY_STORAGE_KEY);
  });

  it('defers JWT broker auto-launch until private key is cached', async () => {
    const { shouldAutoLaunchMeshcoreMqttAtStartup } = await import('./mqttAutoLaunch');
    localStorage.setItem(COLORADO_MQTT_REGION_ACK_KEY, '1');
    localStorage.setItem('mesh-client:mqttPreset:meshcore', 'coloradomesh');
    localStorage.setItem(
      MESHCORE_KEY,
      JSON.stringify({
        server: 'mqtt.meshcore.coloradomesh.org',
        port: 443,
        autoLaunch: true,
        useWebSocket: true,
      }),
    );
    expect(shouldAutoLaunchMeshcoreMqttAtStartup()).toBe(false);

    localStorage.setItem(MESHCORE_IDENTITY_STORAGE_KEY, JSON.stringify({ public_key: [1, 2] }));
    await setSecureSecret(MESHCORE_IDENTITY_SECRET_KEY, JSON.stringify([3, 4]));
    expect(shouldAutoLaunchMeshcoreMqttAtStartup()).toBe(true);
  });

  it('returns false when Colorado region ack is pending even with identity keys', async () => {
    const { shouldAutoLaunchMeshcoreMqttAtStartup } = await import('./mqttAutoLaunch');
    localStorage.setItem('mesh-client:mqttPreset:meshcore', 'coloradomesh');
    localStorage.setItem(
      MESHCORE_KEY,
      JSON.stringify({
        server: 'mqtt.meshcore.coloradomesh.org',
        port: 443,
        autoLaunch: true,
        useWebSocket: true,
      }),
    );
    localStorage.setItem(MESHCORE_IDENTITY_STORAGE_KEY, JSON.stringify({ public_key: [1, 2] }));
    await setSecureSecret(MESHCORE_IDENTITY_SECRET_KEY, JSON.stringify([3, 4]));
    expect(shouldAutoLaunchMeshcoreMqttAtStartup()).toBe(false);
  });

  it('returns false when autoLaunch is disabled even if identity keys are present', async () => {
    const { shouldAutoLaunchMeshcoreMqttAtStartup } = await import('./mqttAutoLaunch');
    localStorage.setItem(COLORADO_MQTT_REGION_ACK_KEY, '1');
    localStorage.setItem(
      MESHCORE_KEY,
      JSON.stringify({
        server: 'mqtt.meshcore.coloradomesh.org',
        port: 443,
        autoLaunch: false,
        useWebSocket: true,
      }),
    );
    localStorage.setItem(MESHCORE_IDENTITY_STORAGE_KEY, JSON.stringify({ public_key: [1, 2] }));
    await setSecureSecret(MESHCORE_IDENTITY_SECRET_KEY, JSON.stringify([3, 4]));
    expect(shouldAutoLaunchMeshcoreMqttAtStartup()).toBe(false);
  });

  it('returns false when meshcore MQTT settings are absent', async () => {
    const { shouldAutoLaunchMeshcoreMqttAtStartup } = await import('./mqttAutoLaunch');
    expect(shouldAutoLaunchMeshcoreMqttAtStartup()).toBe(false);
  });

  it('defers a Waev preset on the imported key (device-signing via preset)', async () => {
    const { shouldAutoLaunchMeshcoreMqttAtStartup } = await import('./mqttAutoLaunch');
    localStorage.setItem(COLORADO_MQTT_REGION_ACK_KEY, '1');
    localStorage.setItem('mesh-client:mqttPreset:meshcore', 'waev');
    localStorage.setItem(
      MESHCORE_KEY,
      JSON.stringify({
        server: WAEV_HOST,
        port: 443,
        autoLaunch: true,
        useWebSocket: true,
        tlsEnabled: true,
        wsPath: '/mqtt',
      }),
    );
    // No password and no identity key → deferred, not treated as manual-password broker.
    expect(shouldAutoLaunchMeshcoreMqttAtStartup()).toBe(false);

    localStorage.setItem(MESHCORE_IDENTITY_STORAGE_KEY, JSON.stringify({ public_key: [1, 2] }));
    await setSecureSecret(MESHCORE_IDENTITY_SECRET_KEY, JSON.stringify([3, 4]));
    expect(shouldAutoLaunchMeshcoreMqttAtStartup()).toBe(true);
  });

  it('defers Custom settings pointed at a device-signing host on the imported key', async () => {
    const { shouldAutoLaunchMeshcoreMqttAtStartup } = await import('./mqttAutoLaunch');
    localStorage.setItem(COLORADO_MQTT_REGION_ACK_KEY, '1');
    localStorage.setItem('mesh-client:mqttPreset:meshcore', 'custom');
    localStorage.setItem(
      MESHCORE_KEY,
      JSON.stringify({
        server: WAEV_HOST,
        port: 443,
        autoLaunch: true,
        useWebSocket: true,
        tlsEnabled: true,
        wsPath: '/mqtt',
      }),
    );
    // Host is device-signing → gate on the imported key, not a password.
    expect(shouldAutoLaunchMeshcoreMqttAtStartup()).toBe(false);

    localStorage.setItem(MESHCORE_IDENTITY_STORAGE_KEY, JSON.stringify({ public_key: [1, 2] }));
    await setSecureSecret(MESHCORE_IDENTITY_SECRET_KEY, JSON.stringify([3, 4]));
    expect(shouldAutoLaunchMeshcoreMqttAtStartup()).toBe(true);
  });
});
