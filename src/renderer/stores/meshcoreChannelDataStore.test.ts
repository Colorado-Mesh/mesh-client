import { beforeEach, describe, expect, it } from 'vitest';

import { encodeMeshcoreGroupData } from '@/shared/meshcoreGroupData';

import {
  ingestMeshcoreCompanionChannelData,
  ingestMeshcoreRfGroupData,
} from '../lib/meshcore/meshcoreChannelDataIngest';
import {
  MAX_MESH_CORE_CHANNEL_DATA_ENTRIES,
  resetMeshcoreChannelDataStoreForTests,
  useMeshcoreChannelDataStore,
} from './meshcoreChannelDataStore';

const SECRET = Uint8Array.from(Array.from({ length: 16 }, (_, i) => i + 1));

beforeEach(() => {
  resetMeshcoreChannelDataStoreForTests();
});

describe('meshcoreChannelDataStore ingest', () => {
  it('ingests companion datagrams with application namespace data', () => {
    ingestMeshcoreCompanionChannelData('id1', {
      snr: 5.5,
      channelIdx: 1,
      dataType: 0x0100,
      data: Uint8Array.from([0x41, 0x42]),
    });
    const entries = useMeshcoreChannelDataStore.getState().byIdentity.id1 ?? [];
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      source: 'companion',
      channelIdx: 1,
      dataType: 0x0100,
      dataHex: '4142',
      dataText: 'AB',
      snr: 5.5,
    });
  });

  it('decrypts RF GroupData with configured channel secrets', () => {
    const inner = encodeMeshcoreGroupData(SECRET, 0xffff, Uint8Array.from([1, 2, 3]));
    expect(
      ingestMeshcoreRfGroupData('id1', {
        innerPayload: inner,
        channelSecrets: new Map([[4, SECRET]]),
        snr: 7,
        rssi: -50,
        hopCount: 2,
        pathHashSizeBytes: 1,
        pathBytes: [0xaa],
      }),
    ).toBe(true);
    const entry = (useMeshcoreChannelDataStore.getState().byIdentity.id1 ?? [])[0];
    expect(entry).toMatchObject({
      source: 'rf',
      channelIdx: 4,
      channelHash: inner[0],
      dataType: 0xffff,
      dataHex: '010203',
      rssi: -50,
      hopCount: 2,
    });
  });

  it('dedupes companion and RF copies of the same datagram and bounds history', () => {
    ingestMeshcoreRfGroupData('id1', {
      innerPayload: encodeMeshcoreGroupData(SECRET, 0x0100, Uint8Array.from([9])),
      channelSecrets: new Map([[2, SECRET]]),
      snr: 6,
    });
    ingestMeshcoreCompanionChannelData('id1', {
      channelIdx: 2,
      dataType: 0x0100,
      data: Uint8Array.from([9]),
      snr: 6.5,
    });
    let entries = useMeshcoreChannelDataStore.getState().byIdentity.id1 ?? [];
    expect(entries).toHaveLength(1);
    expect(entries[0]?.source).toBe('companion');

    for (let i = 0; i < MAX_MESH_CORE_CHANNEL_DATA_ENTRIES + 5; i++) {
      ingestMeshcoreCompanionChannelData('id1', {
        channelIdx: 1,
        dataType: 0x0200 + i,
        data: Uint8Array.from([i & 0xff]),
      });
    }
    entries = useMeshcoreChannelDataStore.getState().byIdentity.id1 ?? [];
    expect(entries).toHaveLength(MAX_MESH_CORE_CHANNEL_DATA_ENTRIES);
  });
});
