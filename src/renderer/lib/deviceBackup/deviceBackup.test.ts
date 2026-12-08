import { describe, expect, it } from 'vitest';

import {
  buildMeshcoreCompanionJson,
  buildMeshcoreDeviceBackupEnvelope,
  serializeDeviceBackupEnvelope,
} from './buildDeviceBackup';
import { jsonToByteArray, parseMeshcorePublicKey, secretToJson } from './bytesJson';
import { planMeshcoreChannelImport, planMeshcoreContactImport } from './meshcoreConflict';
import { parseDeviceBackupJson } from './parseDeviceBackup';

const channelSecret = Uint8Array.from({ length: 16 }, (_, i) => i + 1);
const pubA = Uint8Array.from({ length: 32 }, (_, i) => i);
const pubB = Uint8Array.from({ length: 32 }, (_, i) => i + 32);

describe('deviceBackup round-trip', () => {
  it('serializes and parses meshcore envelope', () => {
    const companion = buildMeshcoreCompanionJson({
      name: 'TestNode',
      radioSettings: { frequency: 915000, bandwidth: 62500, spreading_factor: 10, coding_rate: 5 },
      channels: [{ index: 0, name: 'Public', secret: channelSecret }],
      contacts: [
        {
          publicKey: pubA,
          type: 1,
          flags: 0,
          outPathLen: 0,
          outPath: new Uint8Array(0),
          advName: 'Peer',
          lastAdvert: 100,
          advLat: 0,
          advLon: 0,
        },
      ],
      publicKey: pubB,
    });
    const envelope = buildMeshcoreDeviceBackupEnvelope(companion);
    const raw = serializeDeviceBackupEnvelope(envelope);
    const parsed = parseDeviceBackupJson(raw);
    expect(parsed.protocol).toBe('meshcore');
    expect(parsed.companion?.name).toBe('TestNode');
    expect(parsed.companion?.private_key).toBeUndefined();
  });

  it('omits unused all-zero PSK channel slots from MeshCore export', () => {
    const companion = buildMeshcoreCompanionJson({
      name: 'Heltec',
      channels: [
        { index: 0, name: 'Public', secret: channelSecret },
        { index: 1, name: '#testing', secret: Uint8Array.from({ length: 16 }, () => 2) },
        { index: 2, name: '#test', secret: Uint8Array.from({ length: 16 }, () => 3) },
        ...Array.from({ length: 37 }, (_, i) => ({
          index: i + 3,
          name: '',
          secret: new Uint8Array(16),
        })),
      ],
      contacts: [],
    });
    expect(companion.channels?.map((c) => c.index)).toEqual([0, 1, 2]);
    expect(
      companion.channels?.every((c) => typeof c.name === 'string' && c.name.trim() !== ''),
    ).toBe(true);
  });
});

describe('deviceBackup byte fields', () => {
  const toHex = (bytes: Uint8Array) =>
    Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

  it('reads a 64-character hex public key as 32 bytes', () => {
    const parsed = parseMeshcorePublicKey(toHex(pubB));
    expect(parsed).toEqual(pubB);
  });

  it('still reads a 32-character hex secret as 16 bytes', () => {
    expect(jsonToByteArray(toHex(channelSecret))).toEqual(channelSecret);
  });

  it('still reads a base64 public key and secret', () => {
    expect(parseMeshcorePublicKey(secretToJson(pubB))).toEqual(pubB);
    expect(jsonToByteArray(secretToJson(channelSecret))).toEqual(channelSecret);
  });
});

describe('meshcore conflict rules', () => {
  const existingChannels = [
    { index: 0, name: 'Public', secret: channelSecret },
    { index: 1, name: 'Team', secret: Uint8Array.from({ length: 16 }, () => 9) },
  ];

  it('replace drops unstated secondary channels', () => {
    const plan = planMeshcoreChannelImport(
      existingChannels,
      [{ index: 0, name: 'Public', secret: Array.from(channelSecret) }],
      'replace',
    );
    expect(plan.toDelete).toEqual([1]);
  });

  it('replace ignores legacy unused zero-PSK slots without counting them as skipped', () => {
    const plan = planMeshcoreChannelImport(
      existingChannels,
      [
        { index: 0, name: 'Public', secret: Array.from(channelSecret) },
        { index: 1, name: '', secret: Array.from({ length: 16 }, () => 0) },
        { index: 2, name: '', secret: Array.from({ length: 16 }, () => 0) },
      ],
      'replace',
    );
    expect(plan.toApply.map((c) => c.index)).toEqual([0]);
    expect(plan.toDelete).toEqual([1]);
    expect(plan.skipped).toBe(0);
  });

  it('replace counts empty-name with a real PSK as invalid', () => {
    const plan = planMeshcoreChannelImport(
      existingChannels,
      [{ index: 2, name: '', secret: Array.from(channelSecret) }],
      'replace',
    );
    expect(plan.toApply).toEqual([]);
    expect(plan.skipped).toBe(1);
  });

  it('merge fills only empty slots', () => {
    const plan = planMeshcoreChannelImport(
      existingChannels,
      [
        { index: 2, name: 'New', secret: Array.from(channelSecret) },
        { index: 1, name: 'Other', secret: Array.from(channelSecret) },
      ],
      'merge',
    );
    expect(plan.toApply.map((c) => c.index)).toEqual([2]);
  });

  it('merge keeps out_path_len 64 for a zero-filled path buffer as a zero-hop route', () => {
    const plan = planMeshcoreContactImport(
      [],
      [
        {
          public_key: Array.from(pubA),
          adv_name: 'Repeater',
          out_path_len: 64,
          out_path: Array.from({ length: 64 }, () => 0),
        },
      ],
      'merge',
    );
    expect(plan.toApply[0]?.outPathLen).toBe(64);
    expect(plan.skipped).toBe(0);
  });

  it('merge updates matching contacts', () => {
    const existingContacts = [
      {
        publicKey: pubA,
        type: 1,
        flags: 0,
        outPathLen: 0,
        outPath: new Uint8Array(0),
        advName: 'Old',
        lastAdvert: 1,
        advLat: 0,
        advLon: 0,
      },
    ];
    const plan = planMeshcoreContactImport(
      existingContacts,
      [{ public_key: Array.from(pubA), adv_name: 'Renamed' }],
      'merge',
    );
    expect(plan.toApply[0]?.advName).toBe('Renamed');
  });
});
