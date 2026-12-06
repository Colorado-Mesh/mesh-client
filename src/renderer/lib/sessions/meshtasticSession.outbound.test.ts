import { beforeEach, describe, expect, it } from 'vitest';

import { MAX_OUTBOUND_TEMP_ID_ENTRIES } from '../sessionMemoryCaps';
import {
  clearMeshtasticOutboundTempId,
  meshtasticOutboundTempIdCount,
  resolveMeshtasticOutboundStoreKey,
  retargetMeshtasticOutboundTempId,
  trackMeshtasticOutboundTempId,
} from './meshtasticSession';

describe('meshtasticSession outbound store key tracking', () => {
  beforeEach(() => {
    clearMeshtasticOutboundTempId(42);
    clearMeshtasticOutboundTempId(99);
  });

  it('tracks tempId through PacketRouter echo re-key before mqtt ack', () => {
    trackMeshtasticOutboundTempId(42, '42');
    retargetMeshtasticOutboundTempId(42, '706820611');
    expect(resolveMeshtasticOutboundStoreKey(42, '42')).toBe('706820611');
  });

  it('falls back when tempId was never tracked', () => {
    expect(resolveMeshtasticOutboundStoreKey(99, '99')).toBe('99');
  });

  it('bounds the table for device-only sends that never see an MQTT terminal status', () => {
    for (let i = 1000; i < 1000 + MAX_OUTBOUND_TEMP_ID_ENTRIES + 50; i += 1) {
      trackMeshtasticOutboundTempId(i, String(i));
    }
    expect(meshtasticOutboundTempIdCount()).toBeLessThanOrEqual(MAX_OUTBOUND_TEMP_ID_ENTRIES);
    // Oldest evicted, newest retained.
    expect(resolveMeshtasticOutboundStoreKey(1000, 'fallback')).toBe('fallback');
    const newest = 1000 + MAX_OUTBOUND_TEMP_ID_ENTRIES + 49;
    expect(resolveMeshtasticOutboundStoreKey(newest, 'fallback')).toBe(String(newest));
  });
});
