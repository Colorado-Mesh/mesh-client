import { describe, expect, it } from 'vitest';

import {
  buildRawPacketVirtualizerKeys,
  findDuplicateVirtualizerKeys,
  MAX_RAW_PACKET_LOG_ENTRIES,
  rawPacketContentKey,
} from './rawPacketLogConstants';

describe('rawPacketLogConstants', () => {
  it('uses 2500 entry cap aligned with MeshCore and Meshtastic raw logs', () => {
    expect(MAX_RAW_PACKET_LOG_ENTRIES).toBe(2500);
  });
});

describe('rawPacket virtualizer keys', () => {
  const ts = 1_782_858_453_020;
  const raw = new Uint8Array([0x51, 0x02, 0x2e, 0x6c, ...Array(343).fill(0)]);

  it('content key collides for identical duplicate captures', () => {
    expect(rawPacketContentKey(ts, raw)).toBe('1782858453020-347-51022e6c');
    expect(rawPacketContentKey(ts, raw)).toBe(rawPacketContentKey(ts, new Uint8Array(raw)));
  });

  it('virtualizer keys stay unique when content is identical and stay stable across eviction', () => {
    const first = { ts, raw };
    const second = { ts, raw };
    const third = { ts: ts + 1000, raw };
    const keys = buildRawPacketVirtualizerKeys([first, second]);
    expect(keys[0]).not.toBe(keys[1]);
    expect(findDuplicateVirtualizerKeys([first, second], (_e, i) => keys[i])).toEqual([]);
    // Evicting the first duplicate must not change the second entry's key.
    const afterEvict = buildRawPacketVirtualizerKeys([second, third]);
    expect(afterEvict[0]).toBe(keys[1]);
  });

  it('empty raw payload still yields unique virtualizer keys for identical captures', () => {
    const empty = new Uint8Array(0);
    expect(rawPacketContentKey(ts, empty)).toBe(`${ts}-0-empty`);
    const entries = [
      { ts, raw: empty },
      { ts, raw: empty },
    ];
    const keys = buildRawPacketVirtualizerKeys(entries);
    expect(findDuplicateVirtualizerKeys(entries, (_e, i) => keys[i])).toEqual([]);
  });
});
