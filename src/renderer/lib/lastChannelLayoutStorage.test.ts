// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';

import {
  lastChannelLayoutStorageKey,
  loadLastChannelLayout,
  normalizeLastChannelLayout,
  saveLastChannelLayout,
} from './lastChannelLayoutStorage';

const IDENTITY = 'meshcore:offline';
const KEY_PUBLIC = 'aaaaaaaaaaaaaaaa';
const KEY_OPS = 'bbbbbbbbbbbbbbbb';

describe('lastChannelLayoutStorage', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('round-trips names and channel keys without secrets', () => {
    expect(
      saveLastChannelLayout('meshcore', IDENTITY, {
        radioNodeId: 42,
        channels: [
          { index: 0, name: 'Public' },
          { index: 2, name: 'Ops' },
        ],
        keyByIndex: { 0: KEY_PUBLIC, 2: KEY_OPS },
      }),
    ).toBe(true);
    expect(loadLastChannelLayout('meshcore', IDENTITY)).toEqual({
      radioNodeId: 42,
      channels: [
        { index: 0, name: 'Public' },
        { index: 2, name: 'Ops' },
      ],
      keyByIndex: { 0: KEY_PUBLIC, 2: KEY_OPS },
    });
    const raw = localStorage.getItem(lastChannelLayoutStorageKey('meshcore', IDENTITY));
    expect(raw).toBeTruthy();
    expect(raw).not.toMatch(/secret|psk/i);
  });

  it('drops secret fields, junk slots, and invalid keys', () => {
    expect(
      normalizeLastChannelLayout('meshcore', {
        radioNodeId: 7,
        channels: [
          { index: 0, name: ' Public ', secret: 'nope' },
          { index: 99, name: 'TooHigh' },
          { index: 1, name: '' },
          { name: 'NoIndex' },
        ],
        keyByIndex: { 0: KEY_PUBLIC, 1: 'not-a-key', 99: KEY_OPS },
        psk: 'should-not-survive',
      }),
    ).toEqual({
      radioNodeId: 7,
      channels: [{ index: 0, name: 'Public' }],
      keyByIndex: { 0: KEY_PUBLIC },
    });
  });

  it('keeps Meshtastic and MeshCore snapshots on separate identity keys', () => {
    saveLastChannelLayout('meshtastic', 'mt-home', {
      radioNodeId: 1,
      channels: [{ index: 0, name: 'LongFast' }],
      keyByIndex: { 0: KEY_PUBLIC },
    });
    saveLastChannelLayout('meshcore', 'mc-home', {
      radioNodeId: 2,
      channels: [{ index: 0, name: 'Public' }],
      keyByIndex: { 0: KEY_OPS },
    });
    expect(loadLastChannelLayout('meshtastic', 'mt-home')?.channels[0]?.name).toBe('LongFast');
    expect(loadLastChannelLayout('meshcore', 'mc-home')?.channels[0]?.name).toBe('Public');
    expect(loadLastChannelLayout('meshtastic', 'mc-home')).toBeNull();
  });

  it('round-trips a completed empty table', () => {
    expect(
      saveLastChannelLayout('meshcore', IDENTITY, {
        radioNodeId: 42,
        channels: [],
        keyByIndex: {},
      }),
    ).toBe(true);
    expect(loadLastChannelLayout('meshcore', IDENTITY)).toEqual({
      radioNodeId: 42,
      channels: [],
      keyByIndex: {},
    });
  });
});
