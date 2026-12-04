import { describe, expect, it } from 'vitest';

import type { MeshComDeviceHandle } from './MeshComProtocol';
import { meshcomShouldDropLocalText } from './MeshComProtocol';

function handle(transport: MeshComDeviceHandle['transport']): MeshComDeviceHandle {
  return {
    transport,
    operatorCallsign: '',
    deviceSettings: { call: '' },
    recentOutbound: [{ dst: '*', msg: 'hello mesh', at: Date.now() }],
  } as unknown as MeshComDeviceHandle;
}

describe('MeshCom own-TX echo learning', () => {
  it('drops a network echo and learns the operator callsign', () => {
    const h = handle('udp');
    const decision = meshcomShouldDropLocalText(h, 'DF2OO-7', '*', 'hello mesh');
    expect(decision).toEqual({ drop: true, learnedOperatorCall: 'DF2OO-7' });
    expect(h.operatorCallsign).toBe('DF2OO-7');
  });

  it('keeps the conservative RF behavior when settings are unavailable', () => {
    const h = handle('ble');
    const decision = meshcomShouldDropLocalText(h, 'DF2OO-7', '*', 'hello mesh');
    expect(decision).toEqual({ drop: false });
    expect(h.operatorCallsign).toBe('');
  });

  it('does not learn from a non-matching echo', () => {
    const h = handle('udp');
    const decision = meshcomShouldDropLocalText(h, 'DF2OO-7', '*', 'different text');
    expect(decision).toEqual({ drop: false });
    expect(h.operatorCallsign).toBe('');
  });
});
