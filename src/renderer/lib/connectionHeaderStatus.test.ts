import { beforeEach, describe, expect, it } from 'vitest';

import type { TAKRemoteStatus } from '@/shared/tak-types';

import {
  buildDeviceAttentionByProtocol,
  CONNECTION_HEADER_PULSE_RED_DOT,
  CONNECTION_HEADER_PULSE_RED_ICON,
  CONNECTION_HEADER_PULSE_RED_TEXT,
  connectionSurfaceNeedsAttention,
  deviceHeaderVariant,
  headerDotClass,
  headerIconClass,
  headerTextClass,
  headerVariantDot,
  isDeviceErrorDisconnect,
  isMqttErrorDisconnect,
  isTakErrorDisconnect,
  mqttHeaderVariant,
  reconnectBannerMaxAttempts,
  takHeaderVariant,
} from './connectionHeaderStatus';
import {
  acknowledgeDeviceAttention,
  anyDeviceAttentionVisible,
  resetDeviceAttentionAckForTests,
  visibleDeviceAttentionByProtocol,
} from './deviceAttentionAck';
import {
  RF_MAX_RECONNECT_ATTEMPTS,
  RF_MAX_RECONNECT_ATTEMPTS_BLE,
  RF_MAX_RECONNECT_ATTEMPTS_SERIAL,
} from './rfReconnectShared';

describe('connectionHeaderStatus', () => {
  describe('isMqttErrorDisconnect', () => {
    it('is true for error status', () => {
      expect(isMqttErrorDisconnect('error', false)).toBe(true);
    });

    it('is true when connection loss flag is set', () => {
      expect(isMqttErrorDisconnect('disconnected', true)).toBe(true);
    });

    it('is false for manual disconnect', () => {
      expect(isMqttErrorDisconnect('disconnected', false)).toBe(false);
    });
  });

  describe('isDeviceErrorDisconnect', () => {
    it('is true when reconnecting', () => {
      expect(isDeviceErrorDisconnect('reconnecting', false)).toBe(true);
    });

    it('is true when connection loss flag is set', () => {
      expect(isDeviceErrorDisconnect('disconnected', true)).toBe(true);
    });

    it('is false for manual disconnect', () => {
      expect(isDeviceErrorDisconnect('disconnected', false)).toBe(false);
    });
  });

  describe('isTakErrorDisconnect', () => {
    it('is true when server stopped with error', () => {
      expect(isTakErrorDisconnect(false, true, false)).toBe(true);
    });

    it('is true when client lost while server running', () => {
      expect(isTakErrorDisconnect(true, false, true)).toBe(true);
    });

    it('is false when manually stopped', () => {
      expect(isTakErrorDisconnect(false, false, false)).toBe(false);
    });

    it('is true for remote TAK error, not bare remote connecting', () => {
      expect(
        isTakErrorDisconnect(true, false, false, {
          state: 'connecting',
          error: 'relay failed',
        }),
      ).toBe(true);
      expect(isTakErrorDisconnect(true, false, false, { state: 'connecting' })).toBe(false);
      expect(isTakErrorDisconnect(true, false, false, { state: 'connected' })).toBe(false);
    });
  });

  describe('variants and classes', () => {
    it('mqtt error uses red text without pulse (dot pulses)', () => {
      expect(mqttHeaderVariant('error', false)).toBe('error');
      expect(headerTextClass('error')).toBe(CONNECTION_HEADER_PULSE_RED_TEXT);
      expect(headerTextClass('error')).not.toContain('animate-pulse');
      expect(headerIconClass('error')).toBe(CONNECTION_HEADER_PULSE_RED_ICON);
      expect(headerIconClass('error')).toContain('animate-pulse');
      expect(headerDotClass('error')).toContain('animate-pulse');
    });

    it('mqtt connecting uses yellow text without pulse (dot pulses)', () => {
      expect(mqttHeaderVariant('connecting', false)).toBe('warn');
      expect(headerTextClass('warn')).toContain('text-orange-400');
      expect(headerTextClass('warn')).not.toContain('animate-pulse');
      expect(headerDotClass('warn')).toContain('animate-pulse');
    });

    it('device connecting uses yellow text without pulse (dot pulses)', () => {
      expect(deviceHeaderVariant('connecting', false)).toBe('warn');
      expect(headerTextClass('warn')).toContain('text-orange-400');
      expect(headerTextClass('warn')).not.toContain('animate-pulse');
    });

    it('device configured uses green', () => {
      expect(deviceHeaderVariant('configured', false)).toBe('ok');
      expect(headerDotClass('ok')).toContain('bg-green-500');
    });

    it('device connected without configure uses muted connected variant', () => {
      expect(deviceHeaderVariant('connected', false)).toBe('connected');
      expect(headerTextClass('connected')).toContain('text-muted');
    });

    it('device error uses pulsing red dot', () => {
      expect(deviceHeaderVariant('reconnecting', false)).toBe('error');
      expect(headerDotClass('error')).toBe(CONNECTION_HEADER_PULSE_RED_DOT);
    });

    it('device manual disconnect is idle', () => {
      expect(deviceHeaderVariant('disconnected', false)).toBe('idle');
      expect(headerDotClass('idle')).not.toContain('animate-pulse');
    });

    it('tak running ok is green', () => {
      expect(takHeaderVariant(true, false, false)).toBe('ok');
      expect(headerTextClass('ok')).toContain('text-green-400');
    });

    it.each<[boolean, TAKRemoteStatus['state'], string | undefined, string]>([
      [false, 'disconnected', undefined, 'idle'],
      [false, 'connected', undefined, 'ok'],
      [true, 'connected', undefined, 'ok'],
      [false, 'connecting', undefined, 'warn'],
      [true, 'connecting', undefined, 'warn'],
      [false, 'connecting', 'Connection refused', 'error'],
      [true, 'disconnected', 'bad certificate', 'error'],
      [true, 'disconnected', undefined, 'ok'],
    ])('tak local running %s with remote %s (error %s) is %s', (running, state, error, variant) => {
      expect(takHeaderVariant(running, false, false, { state, error })).toBe(variant);
    });

    it('tak local error wins over a connected remote', () => {
      expect(takHeaderVariant(false, true, false, { state: 'connected' })).toBe('error');
    });
  });

  describe('reconnectBannerMaxAttempts', () => {
    it.each([
      ['ble', RF_MAX_RECONNECT_ATTEMPTS_BLE],
      ['serial', RF_MAX_RECONNECT_ATTEMPTS_SERIAL],
      ['http', RF_MAX_RECONNECT_ATTEMPTS],
      ['tcp', RF_MAX_RECONNECT_ATTEMPTS],
      [null, RF_MAX_RECONNECT_ATTEMPTS],
    ] as const)('maps %s → %s', (type, expected) => {
      expect(reconnectBannerMaxAttempts(type)).toBe(expected);
    });
  });

  describe('headerVariantDot', () => {
    it.each([
      ['ok', 'ok', false],
      ['connected', 'info', false],
      ['warn', 'warn', true],
      ['error', 'error', true],
      ['idle', 'off', false],
      ['muted', 'off', false],
    ] as const)('maps %s to a %s dot (pulse %s)', (variant, tone, pulse) => {
      expect(headerVariantDot(variant)).toEqual({ tone, pulse });
    });
  });

  describe('connectionSurfaceNeedsAttention', () => {
    it('is false for healthy radio and idle MQTT', () => {
      expect(
        connectionSurfaceNeedsAttention({
          deviceStatus: 'configured',
          deviceConnectionLoss: false,
          hasMqtt: true,
          mqttStatus: 'connected',
          mqttConnectionLoss: false,
        }),
      ).toBe(false);
    });

    it('is false for normal connecting (warn)', () => {
      expect(
        connectionSurfaceNeedsAttention({
          deviceStatus: 'connecting',
          deviceConnectionLoss: false,
          hasMqtt: true,
          mqttStatus: 'connecting',
          mqttConnectionLoss: false,
        }),
      ).toBe(false);
    });

    it('is true for radio reconnecting / connection loss / stale', () => {
      expect(
        connectionSurfaceNeedsAttention({
          deviceStatus: 'reconnecting',
          deviceConnectionLoss: false,
        }),
      ).toBe(true);
      expect(
        connectionSurfaceNeedsAttention({
          deviceStatus: 'disconnected',
          deviceConnectionLoss: true,
        }),
      ).toBe(true);
      expect(
        connectionSurfaceNeedsAttention({
          deviceStatus: 'stale',
          deviceConnectionLoss: false,
        }),
      ).toBe(true);
    });

    it('is true for MQTT error / loss when MQTT panel is present', () => {
      expect(
        connectionSurfaceNeedsAttention({
          deviceStatus: 'configured',
          deviceConnectionLoss: false,
          hasMqtt: true,
          mqttStatus: 'error',
          mqttConnectionLoss: false,
        }),
      ).toBe(true);
      expect(
        connectionSurfaceNeedsAttention({
          deviceStatus: 'configured',
          deviceConnectionLoss: false,
          hasMqtt: true,
          mqttStatus: 'disconnected',
          mqttConnectionLoss: true,
        }),
      ).toBe(true);
    });

    it('ignores MQTT errors when the protocol has no MQTT panel', () => {
      expect(
        connectionSurfaceNeedsAttention({
          deviceStatus: 'configured',
          deviceConnectionLoss: false,
          hasMqtt: false,
          mqttStatus: 'error',
          mqttConnectionLoss: true,
        }),
      ).toBe(false);
    });

    it('is true for TAK failure when TAK panel is present', () => {
      expect(
        connectionSurfaceNeedsAttention({
          deviceStatus: 'configured',
          deviceConnectionLoss: false,
          hasTak: true,
          takRunning: false,
          takServerError: true,
          takClientLoss: false,
        }),
      ).toBe(true);
    });

    it('is true for remote TAK error, but not bare remote connecting', () => {
      expect(
        connectionSurfaceNeedsAttention({
          deviceStatus: 'configured',
          deviceConnectionLoss: false,
          hasTak: true,
          takRunning: true,
          takServerError: false,
          takClientLoss: false,
          takRemoteStatus: { state: 'connecting', error: 'relay failed' },
        }),
      ).toBe(true);
      expect(
        connectionSurfaceNeedsAttention({
          deviceStatus: 'configured',
          deviceConnectionLoss: false,
          hasTak: true,
          takRunning: true,
          takServerError: false,
          takClientLoss: false,
          takRemoteStatus: { state: 'connecting' },
        }),
      ).toBe(false);
    });

    it('is true for Reticulum local/remote interface attention', () => {
      expect(
        connectionSurfaceNeedsAttention({
          deviceStatus: 'configured',
          deviceConnectionLoss: false,
          reticulumInterfaceAttention: true,
        }),
      ).toBe(true);
      expect(
        connectionSurfaceNeedsAttention({
          deviceStatus: 'configured',
          deviceConnectionLoss: false,
          reticulumInterfaceAttention: false,
        }),
      ).toBe(false);
    });
  });

  describe('buildDeviceAttentionByProtocol', () => {
    it('marks only enabled protocols that need attention', () => {
      const map = buildDeviceAttentionByProtocol({
        enabledProtocols: ['meshtastic', 'meshcom'],
        entries: [
          {
            protocol: 'meshtastic',
            deviceStatus: 'disconnected',
            deviceConnectionLoss: true,
            hasMqtt: false,
            hasTak: false,
          },
          {
            protocol: 'meshcore',
            deviceStatus: 'disconnected',
            deviceConnectionLoss: true,
            hasMqtt: false,
            hasTak: false,
          },
          {
            protocol: 'meshcom',
            deviceStatus: 'configured',
            deviceConnectionLoss: false,
            hasMqtt: false,
            hasTak: false,
          },
          {
            protocol: 'reticulum',
            deviceStatus: 'configured',
            deviceConnectionLoss: false,
            hasMqtt: false,
            hasTak: false,
            reticulumInterfaceAttention: true,
          },
        ],
        takRunning: false,
        takServerError: false,
        takClientLoss: false,
      });
      expect(map.meshtastic).toBe(true);
      expect(map.meshcom).toBe(false);
      // Disabled even though entry would need attention.
      expect(map.meshcore).toBe(false);
      expect(map.reticulum).toBe(false);
    });

    describe('Reticulum sidecar problem (issue or shared-instance conflict)', () => {
      const build = (sidecarProblem: boolean, active: 'meshtastic' | 'meshcom' = 'meshtastic') =>
        buildDeviceAttentionByProtocol({
          enabledProtocols: [active, 'reticulum'],
          entries: [
            {
              protocol: active,
              deviceStatus: 'configured',
              deviceConnectionLoss: false,
              hasMqtt: false,
              hasTak: false,
            },
            {
              protocol: 'reticulum',
              deviceStatus: 'configured',
              deviceConnectionLoss: false,
              hasMqtt: false,
              hasTak: false,
              reticulumInterfaceAttention: sidecarProblem,
            },
          ],
          takRunning: false,
          takServerError: false,
          takClientLoss: false,
        });

      beforeEach(() => {
        resetDeviceAttentionAckForTests();
      });

      it.each(['meshtastic', 'meshcom'] as const)(
        'shows on Reticulum while %s is the healthy active protocol',
        (active) => {
          const visible = visibleDeviceAttentionByProtocol(build(true, active));
          expect(visible.reticulum).toBe(true);
          expect(visible[active]).toBe(false);
          expect(anyDeviceAttentionVisible(visible)).toBe(true);
        },
      );

      it('clears when Device is opened, and re-arms when the problem returns', () => {
        expect(visibleDeviceAttentionByProtocol(build(true)).reticulum).toBe(true);
        acknowledgeDeviceAttention('reticulum');
        expect(visibleDeviceAttentionByProtocol(build(true)).reticulum).toBe(false);
        // Problem resolves, then returns: a new episode must show again.
        expect(visibleDeviceAttentionByProtocol(build(false)).reticulum).toBe(false);
        expect(visibleDeviceAttentionByProtocol(build(true)).reticulum).toBe(true);
      });
    });
  });
});
