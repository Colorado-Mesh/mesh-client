// @vitest-environment jsdom
vi.mock('@/renderer/lib/i18n', () => ({
  default: {
    t: (key: string, opts?: { sender?: string }) => {
      if (key === 'chatPanel.notificationDmTitle') return `DM from ${opts?.sender ?? ''}`;
      if (key === 'chatPanel.notificationMessageTitle') return `Message from ${opts?.sender ?? ''}`;
      return key;
    },
  },
}));

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useMeshtasticMqttFeedStatusStore } from '@/renderer/stores/meshtasticMqttFeedStatusStore';

import { packetRouter } from '../drivers/PacketRouter';
import {
  attachMeshtasticRouterSideEffects,
  type MeshtasticRouterSideEffectsDeps,
} from './meshtasticRouterSideEffects';

vi.mock('../meshtasticMqttPublish', () => ({
  loadMeshtasticMqttManualChannelPsks: () => [],
  resolveMeshtasticMqttPublishFieldsForChannel: () => ({
    channelName: 'LongFast',
    pskBase64: 'AQ==',
    publishJsonMirror: false,
  }),
}));

describe('attachMeshtasticRouterSideEffects', () => {
  beforeEach(() => {
    window.electronAPI = {
      mqtt: {
        publish: vi.fn().mockResolvedValue(1),
        publishWaypoint: vi.fn().mockResolvedValue(1),
      },
    } as unknown as typeof window.electronAPI;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    useMeshtasticMqttFeedStatusStore.getState().reset();
  });

  it('requests NodeInfo and uplinks broadcast text when MQTT uplink is enabled', () => {
    const publish = window.electronAPI.mqtt.publish as ReturnType<typeof vi.fn>;
    const requestNodeInfoForNode = vi.fn();
    const deps: MeshtasticRouterSideEffectsDeps = {
      getMyNodeNum: () => 1,
      getMqttStatus: () => 'connected',
      getChannelConfigs: () => [
        {
          index: 0,
          name: 'LongFast',
          role: 1,
          psk: new Uint8Array(16),
          uplinkEnabled: true,
          downlinkEnabled: true,
          positionPrecision: 0,
        },
      ],
      hasRfDevice: () => true,
      registerMqttEchoPacketId: vi.fn(),
      requestNodeInfoForNode,
      applyForeignLoraFromLog: vi.fn(),
      applyRoutingErrorFromLog: vi.fn(),
      setFirmwareVersion: vi.fn(),
    };
    const detach = attachMeshtasticRouterSideEffects('mesh-id', deps);
    packetRouter.dispatch(
      {
        type: 'text_message',
        payload: {
          id: '7:1',
          from: 7,
          to: 0xffffffff,
          payload: 'hello mqtt',
          channelIndex: 0,
          timestamp: Date.now(),
        },
      },
      'mesh-id',
    );
    expect(requestNodeInfoForNode).toHaveBeenCalledWith(7);
    expect(publish).toHaveBeenCalledWith(expect.objectContaining({ primaryOnly: true }));
    detach();
  });

  it.each(['text_message', 'waypoint'] as const)(
    "does not relay other nodes' %s packets when only an uplink feed is connected",
    (type) => {
      useMeshtasticMqttFeedStatusStore.getState().setStatus('feed-a', 'connected');
      const publish = window.electronAPI.mqtt.publish as ReturnType<typeof vi.fn>;
      const publishWaypoint = window.electronAPI.mqtt.publishWaypoint as ReturnType<typeof vi.fn>;
      const deps: MeshtasticRouterSideEffectsDeps = {
        getMyNodeNum: () => 1,
        getMqttStatus: () => 'disconnected',
        getChannelConfigs: () => [
          {
            index: 0,
            name: 'LongFast',
            role: 1,
            psk: new Uint8Array(16),
            uplinkEnabled: true,
            downlinkEnabled: true,
            positionPrecision: 0,
          },
        ],
        hasRfDevice: () => true,
        registerMqttEchoPacketId: vi.fn(),
        requestNodeInfoForNode: vi.fn(),
        applyForeignLoraFromLog: vi.fn(),
        applyRoutingErrorFromLog: vi.fn(),
        setFirmwareVersion: vi.fn(),
      };
      const detach = attachMeshtasticRouterSideEffects('mesh-id', deps);
      if (type === 'text_message') {
        packetRouter.dispatch(
          {
            type: 'text_message',
            payload: {
              id: '7:9',
              from: 7,
              to: 0xffffffff,
              payload: 'hello feed',
              channelIndex: 0,
              timestamp: Date.now(),
            },
          },
          'mesh-id',
        );
      } else {
        packetRouter.dispatch(
          {
            type: 'waypoint',
            payload: {
              id: 43,
              from: 9,
              to: 0xffffffff,
              channelIndex: 0,
              latitude: 4,
              longitude: -10.5,
              latitudeI: 40_000_000,
              longitudeI: -105_000_000,
              name: 'Camp',
              timestamp: Date.now(),
            },
          },
          'mesh-id',
        );
      }
      expect(publish).not.toHaveBeenCalled();
      expect(publishWaypoint).not.toHaveBeenCalled();
      detach();
    },
  );

  it('forwards device_log lines to foreign LoRa and routing-error helpers', () => {
    const applyForeignLoraFromLog = vi.fn();
    const applyRoutingErrorFromLog = vi.fn();
    const deps: MeshtasticRouterSideEffectsDeps = {
      getMyNodeNum: () => 1,
      getMqttStatus: () => 'disconnected',
      getChannelConfigs: () => [],
      hasRfDevice: () => true,
      registerMqttEchoPacketId: vi.fn(),
      requestNodeInfoForNode: vi.fn(),
      applyForeignLoraFromLog,
      applyRoutingErrorFromLog,
      setFirmwareVersion: vi.fn(),
    };
    const detach = attachMeshtasticRouterSideEffects('mesh-id', deps);
    packetRouter.dispatch(
      {
        type: 'device_log',
        payload: {
          message: 'Error received for packet 9: TIMEOUT',
          time: Date.now(),
          source: 'radio',
          level: 0,
        },
      },
      'mesh-id',
    );
    expect(applyRoutingErrorFromLog).toHaveBeenCalled();
    expect(applyForeignLoraFromLog).toHaveBeenCalled();
    detach();
  });

  it('uplinks broadcast waypoints with invalid geofence boxes stripped', () => {
    const publishWaypoint = window.electronAPI.mqtt.publishWaypoint as ReturnType<typeof vi.fn>;
    const deps: MeshtasticRouterSideEffectsDeps = {
      getMyNodeNum: () => 1,
      getMqttStatus: () => 'connected',
      getChannelConfigs: () => [
        {
          index: 0,
          name: 'LongFast',
          role: 1,
          psk: new Uint8Array(16),
          uplinkEnabled: true,
          downlinkEnabled: true,
          positionPrecision: 0,
        },
      ],
      hasRfDevice: () => true,
      registerMqttEchoPacketId: vi.fn(),
      requestNodeInfoForNode: vi.fn(),
      applyForeignLoraFromLog: vi.fn(),
      applyRoutingErrorFromLog: vi.fn(),
      setFirmwareVersion: vi.fn(),
    };
    const detach = attachMeshtasticRouterSideEffects('mesh-id', deps);
    packetRouter.dispatch(
      {
        type: 'waypoint',
        payload: {
          id: 42,
          from: 9,
          to: 0xffffffff,
          channelIndex: 0,
          latitude: 4,
          longitude: -10.5,
          latitudeI: 40_000_000,
          longitudeI: -105_000_000,
          name: 'Camp',
          timestamp: Date.now(),
          boundingBox: { west: 10, south: 20, east: 5, north: 25 },
          notifyOnEnter: true,
        },
      },
      'mesh-id',
    );
    expect(publishWaypoint).toHaveBeenCalledWith(
      expect.objectContaining({
        waypoint: expect.objectContaining({
          boundingBox: undefined,
          notifyOnEnter: true,
        }),
        primaryOnly: true,
      }),
    );
    detach();
  });

  it('does not raise OS notifications itself (App inactive-chat watchers own them)', () => {
    const NotificationMock = vi.fn();
    vi.stubGlobal('Notification', NotificationMock);
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });

    const deps: MeshtasticRouterSideEffectsDeps = {
      getMyNodeNum: () => 1,
      getMqttStatus: () => 'disconnected',
      getChannelConfigs: () => [],
      hasRfDevice: () => true,
      registerMqttEchoPacketId: vi.fn(),
      requestNodeInfoForNode: vi.fn(),
      applyForeignLoraFromLog: vi.fn(),
      applyRoutingErrorFromLog: vi.fn(),
      setFirmwareVersion: vi.fn(),
    };
    const detach = attachMeshtasticRouterSideEffects('mesh-id', deps);
    packetRouter.dispatch(
      {
        type: 'text_message',
        payload: {
          id: '7:2',
          from: 7,
          to: 1,
          payload: 'secret dm',
          channelIndex: 0,
          timestamp: Date.now(),
        },
      },
      'mesh-id',
    );
    packetRouter.dispatch(
      {
        type: 'text_message',
        payload: {
          id: '7:3',
          from: 7,
          to: 0xffffffff,
          payload: 'hello channel',
          channelIndex: 0,
          timestamp: Date.now(),
        },
      },
      'mesh-id',
    );
    expect(NotificationMock).not.toHaveBeenCalled();
    detach();
  });

  it.each(['text_message', 'waypoint'] as const)(
    'does not re-uplink %s packets that arrived viaMqtt (prevents RF<->MQTT amplification loop)',
    (type) => {
      const publish = window.electronAPI.mqtt.publish as ReturnType<typeof vi.fn>;
      const publishWaypoint = window.electronAPI.mqtt.publishWaypoint as ReturnType<typeof vi.fn>;
      const deps: MeshtasticRouterSideEffectsDeps = {
        getMyNodeNum: () => 1,
        getMqttStatus: () => 'connected',
        getChannelConfigs: () => [
          {
            index: 0,
            name: 'LongFast',
            role: 1,
            psk: new Uint8Array(16),
            uplinkEnabled: true,
            downlinkEnabled: true,
            positionPrecision: 0,
          },
        ],
        hasRfDevice: () => true,
        registerMqttEchoPacketId: vi.fn(),
        requestNodeInfoForNode: vi.fn(),
        applyForeignLoraFromLog: vi.fn(),
        applyRoutingErrorFromLog: vi.fn(),
        setFirmwareVersion: vi.fn(),
      };
      const detach = attachMeshtasticRouterSideEffects('mesh-id', deps);
      if (type === 'text_message') {
        packetRouter.dispatch(
          {
            type: 'text_message',
            payload: {
              id: '7:40',
              from: 7,
              to: 0xffffffff,
              payload: 'echo from mqtt',
              channelIndex: 0,
              timestamp: Date.now(),
              viaMqtt: true,
            },
          },
          'mesh-id',
        );
      } else {
        packetRouter.dispatch(
          {
            type: 'waypoint',
            payload: {
              id: 44,
              from: 9,
              to: 0xffffffff,
              channelIndex: 0,
              latitude: 4,
              longitude: -10.5,
              latitudeI: 40_000_000,
              longitudeI: -105_000_000,
              name: 'Camp',
              timestamp: Date.now(),
              viaMqtt: true,
            },
          },
          'mesh-id',
        );
      }
      expect(publish).not.toHaveBeenCalled();
      expect(publishWaypoint).not.toHaveBeenCalled();
      detach();
    },
  );

  it.each(['text_message', 'waypoint'] as const)(
    'skips host-side %s uplink when firmware MQTT Client Proxy is active',
    (type) => {
      const publish = window.electronAPI.mqtt.publish as ReturnType<typeof vi.fn>;
      const publishWaypoint = window.electronAPI.mqtt.publishWaypoint as ReturnType<typeof vi.fn>;
      const deps: MeshtasticRouterSideEffectsDeps = {
        getMyNodeNum: () => 1,
        getMqttStatus: () => 'connected',
        getChannelConfigs: () => [
          {
            index: 0,
            name: 'LongFast',
            role: 1,
            psk: new Uint8Array(16),
            uplinkEnabled: true,
            downlinkEnabled: true,
            positionPrecision: 0,
          },
        ],
        hasRfDevice: () => true,
        isMqttProxyActive: () => true,
        registerMqttEchoPacketId: vi.fn(),
        requestNodeInfoForNode: vi.fn(),
        applyForeignLoraFromLog: vi.fn(),
        applyRoutingErrorFromLog: vi.fn(),
        setFirmwareVersion: vi.fn(),
      };
      const detach = attachMeshtasticRouterSideEffects('mesh-id', deps);
      if (type === 'text_message') {
        packetRouter.dispatch(
          {
            type: 'text_message',
            payload: {
              id: '7:41',
              from: 7,
              to: 0xffffffff,
              payload: 'proxy active',
              channelIndex: 0,
              timestamp: Date.now(),
            },
          },
          'mesh-id',
        );
      } else {
        packetRouter.dispatch(
          {
            type: 'waypoint',
            payload: {
              id: 45,
              from: 9,
              to: 0xffffffff,
              channelIndex: 0,
              latitude: 4,
              longitude: -10.5,
              latitudeI: 40_000_000,
              longitudeI: -105_000_000,
              name: 'Camp',
              timestamp: Date.now(),
            },
          },
          'mesh-id',
        );
      }
      expect(publish).not.toHaveBeenCalled();
      expect(publishWaypoint).not.toHaveBeenCalled();
      detach();
    },
  );
});
