import { describe, expect, it } from 'vitest';

import { meshcoreUserMessageKey } from './meshcore/meshcoreMessageI18n';
import { meshcoreMqttUserFacingHint } from './meshcoreMqttUserHint';

describe('meshcoreMqttUserFacingHint', () => {
  it('returns prefixed auth hint key for Not authorized', () => {
    const out = meshcoreMqttUserFacingHint('Connection refused: Not authorized');
    expect(out).toEqual({
      type: 'prefixed',
      message: 'Connection refused: Not authorized',
      hintKey: 'meshcore.mqttHints.notAuthorized',
    });
  });

  it('returns network hint key for ECONNREFUSED', () => {
    const out = meshcoreMqttUserFacingHint('connect ECONNREFUSED');
    expect(meshcoreUserMessageKey(out)).toBe('meshcore.mqttHints.network');
  });

  it('returns transport hint key for connect-phase timeout', () => {
    const out = meshcoreMqttUserFacingHint(
      'MeshCore MQTT: timed out before MQTT session (no CONNACK within 30s). …',
    );
    expect(meshcoreUserMessageKey(out)).toBe('meshcore.mqttHints.connackTimeout');
  });

  it('returns subscribe hint key for Subscribe to … failed', () => {
    const out = meshcoreMqttUserFacingHint('Subscribe to msh/# failed: denied');
    expect(meshcoreUserMessageKey(out)).toBe('meshcore.mqttHints.subscribeFailed');
  });

  it('returns keepalive hint key for keepalive timeout', () => {
    const out = meshcoreMqttUserFacingHint('Keepalive timeout');
    expect(meshcoreUserMessageKey(out)).toBe('meshcore.mqttHints.keepalive');
  });

  it('returns tlsHandshake hint for EPROTO alone', () => {
    const out = meshcoreMqttUserFacingHint('write EPROTO');
    expect(meshcoreUserMessageKey(out)).toBe('meshcore.mqttHints.tlsHandshake');
  });

  it('returns tlsHandshake hint for TLSV1_ALERT_INTERNAL_ERROR alone', () => {
    const out = meshcoreMqttUserFacingHint('SSL alert: TLSV1_ALERT_INTERNAL_ERROR');
    expect(meshcoreUserMessageKey(out)).toBe('meshcore.mqttHints.tlsHandshake');
  });

  it('returns tlsHandshake hint for OPENSSL_internal:TLSV1_ALERT alone', () => {
    const out = meshcoreMqttUserFacingHint(
      'error:10000438:SSL routines:OPENSSL_internal:TLSV1_ALERT_PROTOCOL_VERSION',
    );
    expect(meshcoreUserMessageKey(out)).toBe('meshcore.mqttHints.tlsHandshake');
  });

  it('maps the packet size limit to a parameterized locale key', () => {
    expect(
      meshcoreMqttUserFacingHint(
        'Broker sent an MQTT packet larger than the 1048576-byte safety limit; automatic reconnect is disabled.',
      ),
    ).toEqual({
      key: 'connectionPanel.mqttPacketTooLarge',
      params: { limit: '1048576' },
    });
  });

  it('maps repeated post-CONNACK broker closes to a localized hint key', () => {
    expect(
      meshcoreMqttUserFacingHint(
        'Broker closed the connection right after connecting (repeatedly). Check Area IATA, topic prefix, or broker access.',
      ),
    ).toEqual({
      key: 'meshcore.mqttHints.brokerClosedAfterConnect',
    });
  });

  it('passes through unrelated messages unchanged', () => {
    expect(meshcoreMqttUserFacingHint('Something else')).toBe('Something else');
  });
});
