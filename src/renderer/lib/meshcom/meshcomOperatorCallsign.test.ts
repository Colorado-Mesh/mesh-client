// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';

import {
  applyStoredMeshcomOperatorCallsign,
  loadMeshcomOperatorCallsign,
  MESHCOM_OPERATOR_CALLSIGN_KEY_PREFIX,
  resetMeshcomOperatorCallsignForTests,
  saveMeshcomOperatorCallsign,
} from './meshcomOperatorCallsign';

describe('meshcomOperatorCallsign', () => {
  beforeEach(() => {
    resetMeshcomOperatorCallsignForTests();
  });

  it('persists and loads a normalized callsign per endpoint', () => {
    saveMeshcomOperatorCallsign('meshcom:udp:10.0.0.5', ' df2oo-07 ');
    expect(loadMeshcomOperatorCallsign('meshcom:udp:10.0.0.5')).toBe('DF2OO-7');
    expect(
      localStorage.getItem(`${MESHCOM_OPERATOR_CALLSIGN_KEY_PREFIX}meshcom:udp:10.0.0.5`),
    ).toBe('DF2OO-7');
  });

  it('does not leak a callsign to a different radio or endpoint', () => {
    saveMeshcomOperatorCallsign('meshcom:udp:10.0.0.5', 'DF2OO-7');
    expect(loadMeshcomOperatorCallsign('meshcom:serial:/dev/ttyUSB0')).toBe('');
  });

  it('copies the stored callsign onto an empty handle and leaves a firmware callsign', () => {
    saveMeshcomOperatorCallsign('offline-meshcom', 'N0CALL-1');
    const empty = { operatorCallsign: '' };
    applyStoredMeshcomOperatorCallsign(empty, 'offline-meshcom');
    expect(empty.operatorCallsign).toBe('N0CALL-1');
    const firmware = { operatorCallsign: 'OE1ABC' };
    applyStoredMeshcomOperatorCallsign(firmware, 'offline-meshcom');
    expect(firmware.operatorCallsign).toBe('OE1ABC');
  });

  it('clears the stored callsign for empty input', () => {
    saveMeshcomOperatorCallsign('meshcom:udp:10.0.0.5', 'DF2OO-7');
    saveMeshcomOperatorCallsign('meshcom:udp:10.0.0.5', '   ');
    expect(loadMeshcomOperatorCallsign('meshcom:udp:10.0.0.5')).toBe('');
  });
});
