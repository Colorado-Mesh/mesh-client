// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';

import {
  loadMeshcomOperatorCallsign,
  MESHCOM_OPERATOR_CALLSIGN_STORAGE_KEY,
  resetMeshcomOperatorCallsignForTests,
  saveMeshcomOperatorCallsign,
} from './meshcomOperatorCallsign';

describe('meshcomOperatorCallsign', () => {
  beforeEach(() => {
    resetMeshcomOperatorCallsignForTests();
  });

  it('persists and loads a normalized callsign', () => {
    saveMeshcomOperatorCallsign(' df2oo-07 ');
    expect(loadMeshcomOperatorCallsign()).toBe('DF2OO-7');
    expect(localStorage.getItem(MESHCOM_OPERATOR_CALLSIGN_STORAGE_KEY)).toBe('DF2OO-7');
  });

  it('clears the stored callsign for empty input', () => {
    saveMeshcomOperatorCallsign('DF2OO-7');
    saveMeshcomOperatorCallsign('   ');
    expect(loadMeshcomOperatorCallsign()).toBe('');
    expect(localStorage.getItem(MESHCOM_OPERATOR_CALLSIGN_STORAGE_KEY)).toBeNull();
  });
});
