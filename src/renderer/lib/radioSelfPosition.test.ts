import { afterEach, describe, expect, it } from 'vitest';

import {
  clearRadioSelfPosition,
  readRadioSelfPosition,
  recordRadioSelfPosition,
} from './radioSelfPosition';

describe('radioSelfPosition', () => {
  afterEach(() => {
    clearRadioSelfPosition('meshtastic');
    clearRadioSelfPosition('meshcore');
    clearRadioSelfPosition('meshcom');
  });

  it('records a valid live fix per protocol', () => {
    recordRadioSelfPosition('meshtastic', 39.7, -104.9, 1600);
    expect(readRadioSelfPosition('meshtastic')).toMatchObject({
      lat: 39.7,
      lon: -104.9,
      altitudeMeters: 1600,
      origin: 'live',
    });
    expect(readRadioSelfPosition('meshcore')).toBeNull();
  });

  it('records MeshCore advert coords as advert origin', () => {
    recordRadioSelfPosition('meshcore', 39.7, -104.9, null, 'advert');
    expect(readRadioSelfPosition('meshcore')).toMatchObject({ origin: 'advert' });
  });

  it('keeps a live fix when an advert arrives later and lets live replace advert', () => {
    recordRadioSelfPosition('meshcore', 40.0, -105.0, null, 'live');
    recordRadioSelfPosition('meshcore', 39.7, -104.9, null, 'advert');
    expect(readRadioSelfPosition('meshcore')).toMatchObject({
      lat: 40.0,
      lon: -105.0,
      origin: 'live',
    });

    recordRadioSelfPosition('meshcore', 39.7, -104.9, null, 'advert');
    clearRadioSelfPosition('meshcore');
    recordRadioSelfPosition('meshcore', 39.7, -104.9, null, 'advert');
    recordRadioSelfPosition('meshcore', 40.0, -105.0, null, 'live');
    expect(readRadioSelfPosition('meshcore')).toMatchObject({
      lat: 40.0,
      lon: -105.0,
      origin: 'live',
    });
  });

  it.each([
    [0, 0],
    [90, 0],
    [null, -104.9],
    [95, 10],
  ])('ignores no-fix / invalid coords (%s, %s)', (lat, lon) => {
    recordRadioSelfPosition('meshtastic', lat, lon);
    expect(readRadioSelfPosition('meshtastic')).toBeNull();
  });

  it('clear drops the fix', () => {
    recordRadioSelfPosition('meshcore', 39.7, -104.9);
    clearRadioSelfPosition('meshcore');
    expect(readRadioSelfPosition('meshcore')).toBeNull();
  });
});
