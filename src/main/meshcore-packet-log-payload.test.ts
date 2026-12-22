// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { buildMeshcorePacketLogPayload } from './meshcore-mqtt-adapter';

const KEY = 'AB'.repeat(32);
/** 2026-12-22T03:04:05Z is still 21 December in the Americas, so a local date would differ. */
const NOW = new Date('2026-12-22T03:04:05.678Z');

function build(rawHex: string): Record<string, unknown> | null {
  const json = buildMeshcorePacketLogPayload(
    { origin: 'Base', snr: 6.25, rssi: -91, rawHex },
    KEY,
    NOW,
  );
  return json == null ? null : (JSON.parse(json) as Record<string, unknown>);
}

describe('buildMeshcorePacketLogPayload', () => {
  it('matches the record the reference observers publish', () => {
    expect(build('09023a4baabbccddeeff0102')).toEqual({
      origin: 'Base',
      origin_id: KEY,
      timestamp: '2026-12-22T03:04:05.678Z',
      type: 'PACKET',
      direction: 'rx',
      time: '03:04:05',
      date: '22/12/2026',
      len: '12',
      packet_type: '2',
      route: 'F',
      payload_len: '8',
      raw: '09023A4BAABBCCDDEEFF0102',
      SNR: '6.25',
      RSSI: '-91',
      hash: '5F5DB182B2F8C503',
    });
  });

  // Hashes computed outside this codebase from the firmware's calculatePacketHash description.
  it.each([
    ['text, no hops', '0900aabbccddeeff0102', '5F5DB182B2F8C503'],
    ['channel text over a scoped flood', '14010002000099aabb', 'D46D9F3305FD16DD'],
    ['advert over a scoped direct route', '1301000200017f0102030405', '151AC49D158AA866'],
    ['trace, which also hashes the path length', '26023a4b11223344', 'A1912AE54E4D8EEA'],
  ])('uses the firmware packet hash: %s', (_name, raw, hash) => {
    expect(build(raw)?.hash).toBe(hash);
  });

  it('adds the path for a direct packet', () => {
    expect(build('0a423a4bc0deaabbccddeeff0102')).toMatchObject({ route: 'D', path: '3a4b,c0de' });
  });

  it('builds nothing for a frame it cannot decode', () => {
    expect(build('ff')).toBeNull();
    expect(build('093faabb')).toBeNull();
  });
});
