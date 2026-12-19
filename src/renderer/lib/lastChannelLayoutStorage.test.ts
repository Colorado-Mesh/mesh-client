// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';

import {
  applyConfirmedMeshcoreChannelSlotToLastLayout,
  lastChannelLayoutStorageKey,
  loadLastChannelLayout,
  mergeReportedMeshcoreChannelsIntoLastLayout,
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

  it('patches one confirmed MeshCore slot onto an existing snapshot', () => {
    expect(
      saveLastChannelLayout('meshcore', IDENTITY, {
        radioNodeId: 42,
        channels: [{ index: 0, name: 'Public' }],
        keyByIndex: { 0: KEY_PUBLIC },
      }),
    ).toBe(true);
    expect(
      applyConfirmedMeshcoreChannelSlotToLastLayout({
        identityId: IDENTITY,
        radioNodeId: 42,
        index: 2,
        channel: { name: 'Ops', key: KEY_OPS },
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
    expect(
      applyConfirmedMeshcoreChannelSlotToLastLayout({
        identityId: IDENTITY,
        radioNodeId: 42,
        index: 2,
        channel: null,
      }),
    ).toBe(true);
    expect(loadLastChannelLayout('meshcore', IDENTITY)).toEqual({
      radioNodeId: 42,
      channels: [{ index: 0, name: 'Public' }],
      keyByIndex: { 0: KEY_PUBLIC },
    });
  });

  it('does not create a MeshCore snapshot from a single confirmed slot', () => {
    expect(
      applyConfirmedMeshcoreChannelSlotToLastLayout({
        identityId: IDENTITY,
        radioNodeId: 42,
        index: 2,
        channel: { name: 'Ops', key: KEY_OPS },
      }),
    ).toBe(false);
    expect(loadLastChannelLayout('meshcore', IDENTITY)).toBeNull();
  });

  it('does not patch a different radio MeshCore snapshot', () => {
    expect(
      saveLastChannelLayout('meshcore', IDENTITY, {
        radioNodeId: 42,
        channels: [{ index: 0, name: 'Public' }],
        keyByIndex: { 0: KEY_PUBLIC },
      }),
    ).toBe(true);
    expect(
      applyConfirmedMeshcoreChannelSlotToLastLayout({
        identityId: IDENTITY,
        radioNodeId: 99,
        index: 2,
        channel: { name: 'Ops', key: KEY_OPS },
      }),
    ).toBe(false);
    expect(loadLastChannelLayout('meshcore', IDENTITY)?.channels).toEqual([
      { index: 0, name: 'Public' },
    ]);
  });

  it('does not create a MeshCore snapshot from an incomplete dump', () => {
    expect(
      mergeReportedMeshcoreChannelsIntoLastLayout({
        identityId: IDENTITY,
        radioNodeId: 42,
        channels: [{ index: 2, name: 'Field' }],
        keyByIndex: { 2: 'cccccccccccccccc' },
      }),
    ).toBe(false);
    expect(loadLastChannelLayout('meshcore', IDENTITY)).toBeNull();
  });

  it('does not merge an incomplete dump into a different radio snapshot', () => {
    expect(
      saveLastChannelLayout('meshcore', IDENTITY, {
        radioNodeId: 42,
        channels: [{ index: 0, name: 'Public' }],
        keyByIndex: { 0: KEY_PUBLIC },
      }),
    ).toBe(true);
    expect(
      mergeReportedMeshcoreChannelsIntoLastLayout({
        identityId: IDENTITY,
        radioNodeId: 99,
        channels: [{ index: 2, name: 'Field' }],
        keyByIndex: { 2: 'cccccccccccccccc' },
      }),
    ).toBe(false);
    expect(loadLastChannelLayout('meshcore', IDENTITY)?.channels).toEqual([
      { index: 0, name: 'Public' },
    ]);
  });

  it('adds channels an incomplete MeshCore dump reported without dropping snapshot slots', () => {
    expect(
      saveLastChannelLayout('meshcore', IDENTITY, {
        radioNodeId: 42,
        channels: [
          { index: 0, name: 'Public' },
          { index: 1, name: 'Ops' },
        ],
        keyByIndex: { 0: KEY_PUBLIC, 1: KEY_OPS },
      }),
    ).toBe(true);
    expect(
      mergeReportedMeshcoreChannelsIntoLastLayout({
        identityId: IDENTITY,
        radioNodeId: 42,
        channels: [
          { index: 0, name: 'Public' },
          { index: 2, name: 'Field' },
        ],
        keyByIndex: { 0: KEY_PUBLIC, 2: 'cccccccccccccccc' },
      }),
    ).toBe(true);
    expect(loadLastChannelLayout('meshcore', IDENTITY)).toEqual({
      radioNodeId: 42,
      channels: [
        { index: 0, name: 'Public' },
        { index: 1, name: 'Ops' },
        { index: 2, name: 'Field' },
      ],
      keyByIndex: { 0: KEY_PUBLIC, 1: KEY_OPS, 2: 'cccccccccccccccc' },
    });
  });
});
