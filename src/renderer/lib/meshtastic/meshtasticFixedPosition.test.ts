import { fromBinary } from '@bufbuild/protobuf';
import { Admin, Portnums } from '@meshtastic/protobufs';
import { describe, expect, it, vi } from 'vitest';

import {
  buildSetFixedPositionAdminBytes,
  meshtasticFirmwareSupportsSetFixedPosition,
  sendSetFixedPositionToLocalDevice,
} from './meshtasticFixedPosition';

describe('meshtasticFirmwareSupportsSetFixedPosition', () => {
  it.each([
    ['2.3.3', true],
    ['2.3.3.8187fa7', true],
    ['2.7.26', true],
    ['v2.4.0', true],
    ['3.0.0', true],
    ['2.6.11.60ec05e', true],
    ['2.3.2', false],
    ['2.3', false],
    ['2.2.99', false],
    ['', false],
    [null, false],
    [undefined, false],
    ['unknown', false],
  ])('%s → %s', (version, expected) => {
    expect(meshtasticFirmwareSupportsSetFixedPosition(version)).toBe(expected);
  });
});

describe('buildSetFixedPositionAdminBytes', () => {
  it('encodes setFixedPosition with rounded lat/lon', () => {
    const lat = 39.7392;
    const lon = -104.9903;
    const bytes = buildSetFixedPositionAdminBytes(lat, lon);
    const admin = fromBinary(Admin.AdminMessageSchema, bytes);
    expect(admin.payloadVariant.case).toBe('setFixedPosition');
    if (admin.payloadVariant.case !== 'setFixedPosition') return;
    const pos = admin.payloadVariant.value;
    expect(pos.latitudeI).toBe(Math.round(lat * 1e7));
    expect(pos.longitudeI).toBe(Math.round(lon * 1e7));
    // Altitude omitted when not provided (protobuf default / unset).
    expect(pos.altitude).toBeUndefined();
  });

  it('includes rounded altitude when finite', () => {
    const bytes = buildSetFixedPositionAdminBytes(39.7392, -104.9903, 1609.4);
    const admin = fromBinary(Admin.AdminMessageSchema, bytes);
    expect(admin.payloadVariant.case).toBe('setFixedPosition');
    if (admin.payloadVariant.case !== 'setFixedPosition') return;
    expect(admin.payloadVariant.value.altitude).toBe(1609);
  });

  it('rejects non-finite coordinates', () => {
    expect(() => buildSetFixedPositionAdminBytes(Number.NaN, 0)).toThrow(TypeError);
    expect(() => buildSetFixedPositionAdminBytes(0, Number.POSITIVE_INFINITY)).toThrow(TypeError);
  });

  it('rejects out-of-range coordinates', () => {
    expect(() => buildSetFixedPositionAdminBytes(91, 0)).toThrow(RangeError);
    expect(() => buildSetFixedPositionAdminBytes(0, 181)).toThrow(RangeError);
  });
});

describe('sendSetFixedPositionToLocalDevice', () => {
  it('sends ADMIN_APP packet to self', async () => {
    const sendPacket = vi.fn().mockResolvedValue(undefined);
    await sendSetFixedPositionToLocalDevice({ sendPacket }, 39.7392, -104.9903, 1609);
    expect(sendPacket).toHaveBeenCalledTimes(1);
    const [bytes, port, dest] = sendPacket.mock.calls[0] as [Uint8Array, number, string];
    expect(port).toBe(Portnums.PortNum.ADMIN_APP);
    expect(dest).toBe('self');
    const admin = fromBinary(Admin.AdminMessageSchema, bytes);
    expect(admin.payloadVariant.case).toBe('setFixedPosition');
  });
});
