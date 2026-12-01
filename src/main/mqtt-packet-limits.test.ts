// @vitest-environment node
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

import { parser } from 'mqtt-packet';
import { describe, expect, it, vi } from 'vitest';

import {
  isMqttPacketTooLargeError,
  isPublishProxyDataWithinLimit,
  MQTT_MAX_PACKET_BYTES,
  MQTT_PACKET_TOO_LARGE_ERROR_CODE,
  MQTT_PUBLISH_PROXY_MAX_BYTES,
  MQTT_WEBSOCKET_PACKET_TOO_LARGE_ERROR_CODE,
  mqttPayloadByteLength,
} from './mqtt-packet-limits';

function encodeRemainingLength(value: number): Buffer {
  const bytes: number[] = [];
  let remaining = value;
  do {
    let encoded = remaining % 128;
    remaining = Math.floor(remaining / 128);
    if (remaining > 0) encoded |= 0x80;
    bytes.push(encoded);
  } while (remaining > 0);
  return Buffer.from(bytes);
}

describe('mqtt publish proxy payload limit', () => {
  it('rejects a numeric length without allocating', () => {
    expect(isPublishProxyDataWithinLimit(1_500_000_000)).toBe(false);
    expect(isPublishProxyDataWithinLimit({ byteLength: 1 })).toBe(false);
  });

  it('uses the view byteLength', () => {
    expect(isPublishProxyDataWithinLimit(new Uint8Array(4))).toBe(true);
    expect(isPublishProxyDataWithinLimit(new Uint8Array(MQTT_PUBLISH_PROXY_MAX_BYTES + 1))).toBe(
      false,
    );
  });
});

/**
 * The parser the app actually runs: `mqtt@5` declares `mqtt-packet ^9.0.2`, which resolves to
 * its own nested copy, not the root v10 devDependency. Patch both, and prove it here.
 */
async function loadMqttOwnedParser(): Promise<typeof parser> {
  const require = createRequire(import.meta.url);
  const mqttRequire = createRequire(require.resolve('mqtt'));
  const parserPath = mqttRequire.resolve('mqtt-packet');
  const mod = (await import(pathToFileURL(parserPath).href)) as { parser: typeof parser };
  return mod.parser;
}

describe('mqtt-packet inbound size limit', () => {
  it.each([MQTT_PACKET_TOO_LARGE_ERROR_CODE, MQTT_WEBSOCKET_PACKET_TOO_LARGE_ERROR_CODE])(
    'recognizes %s as an oversized inbound packet',
    (code) => {
      expect(
        isMqttPacketTooLargeError(Object.assign(new Error('oversized packet'), { code })),
      ).toBe(true);
    },
  );

  it('rejects an oversized packet as soon as fragmented Remaining Length completes', () => {
    const mqttParser = parser({ maximumPacketSize: MQTT_MAX_PACKET_BYTES });
    const onError = vi.fn();
    mqttParser.on('error', onError);
    const remainingLength = encodeRemainingLength(MQTT_MAX_PACKET_BYTES);

    mqttParser.parse(Buffer.from([0x30]));
    for (const byte of remainingLength) mqttParser.parse(Buffer.from([byte]));

    expect(onError).toHaveBeenCalledOnce();
    expect(onError.mock.calls[0]?.[0]).toMatchObject({
      code: MQTT_PACKET_TOO_LARGE_ERROR_CODE,
    });
  });

  it('rejects an oversized packet in the mqtt.js-owned mqtt-packet copy too', async () => {
    // Regression: patching only the root v10 devDependency left the runtime (v9) copy
    // unbuffered, so a hostile broker could exhaust main-process memory.
    const mqttParserFactory = await loadMqttOwnedParser();
    const mqttParser = mqttParserFactory({ maximumPacketSize: MQTT_MAX_PACKET_BYTES });
    const onError = vi.fn();
    mqttParser.on('error', onError);

    mqttParser.parse(Buffer.from([0x30]));
    for (const byte of encodeRemainingLength(MQTT_MAX_PACKET_BYTES)) {
      mqttParser.parse(Buffer.from([byte]));
    }

    expect(onError).toHaveBeenCalledOnce();
    expect(onError.mock.calls[0]?.[0]).toMatchObject({
      code: MQTT_PACKET_TOO_LARGE_ERROR_CODE,
    });
  });

  it('accepts a declared packet whose complete encoded size is exactly the limit', () => {
    const remainingLengthBytes = encodeRemainingLength(MQTT_MAX_PACKET_BYTES).length;
    const declaredPayloadBytes = MQTT_MAX_PACKET_BYTES - 1 - remainingLengthBytes;
    const mqttParser = parser({ maximumPacketSize: MQTT_MAX_PACKET_BYTES });
    const onError = vi.fn();
    mqttParser.on('error', onError);

    mqttParser.parse(
      Buffer.concat([Buffer.from([0x30]), encodeRemainingLength(declaredPayloadBytes)]),
    );

    expect(onError).not.toHaveBeenCalled();
  });

  it('measures string payloads without converting them to a Buffer first', () => {
    expect(mqttPayloadByteLength('é')).toBe(2);
    expect(mqttPayloadByteLength(Buffer.from([1, 2, 3]))).toBe(3);
  });
});
