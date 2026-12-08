import { describe, expect, it, vi } from 'vitest';

import { DEVICE_BACKUP_FORMAT_VERSION } from '@/shared/deviceBackupTypes';

import * as meshcoreBackup from '../meshcoreKeyBackupStorage';
import * as meshtasticBackup from '../meshtasticDmKeyBackupStorage';
import {
  buildDefaultKeyMaterial,
  extractSecureBackupRef,
  hasKeyArchiveForNode,
  hasKeyArchiveForRef,
  parseSecureBackupRef,
} from './deviceBackupKeys';

describe('deviceBackupKeys', () => {
  it('builds secureBackupRef for the protocol and node', () => {
    const keys = buildDefaultKeyMaterial('meshtastic', 42, new Uint8Array(32).fill(1));
    expect(keys.secureBackupRef).toBe('backup:meshtastic:42');
    expect(parseSecureBackupRef(keys.secureBackupRef)).toEqual({
      protocol: 'meshtastic',
      nodeKey: 42,
    });
  });

  it('parses meshcore refs and rejects junk', () => {
    expect(parseSecureBackupRef('backup:meshcore:99')).toEqual({
      protocol: 'meshcore',
      nodeKey: 99,
    });
    expect(parseSecureBackupRef('backup:reticulum:1')).toBeNull();
    expect(parseSecureBackupRef('')).toBeNull();
    expect(parseSecureBackupRef(undefined)).toBeNull();
  });

  it('reports archive presence for a parsed ref', () => {
    const mt = vi
      .spyOn(meshtasticBackup, 'hasMeshtasticDmKeyBackup')
      .mockImplementation((id) => id === 7);
    const mc = vi.spyOn(meshcoreBackup, 'hasMeshcoreKeyBackup').mockReturnValue(false);
    const ref = parseSecureBackupRef('backup:meshtastic:7');
    expect(ref).not.toBeNull();
    expect(hasKeyArchiveForRef(ref!)).toBe(true);
    expect(hasKeyArchiveForNode('meshtastic', 7)).toBe(true);
    expect(hasKeyArchiveForNode('meshtastic', 8)).toBe(false);
    expect(hasKeyArchiveForNode('meshcore', 1)).toBe(false);
    mt.mockRestore();
    mc.mockRestore();
  });

  it('extracts secureBackupRef from meshtastic and meshcore envelopes', () => {
    expect(
      extractSecureBackupRef({
        envelope: {
          meshClientDeviceBackup: true,
          version: DEVICE_BACKUP_FORMAT_VERSION,
          exportedAt: 1,
          protocol: 'meshtastic',
          payload: {
            kind: 'meshtastic',
            channels: [],
            keys: {
              publicKeyB64: 'abc',
              secureBackupRef: 'backup:meshtastic:12',
            },
          },
        },
        companion: null,
      }),
    ).toBe('backup:meshtastic:12');

    expect(
      extractSecureBackupRef({
        envelope: {
          meshClientDeviceBackup: true,
          version: DEVICE_BACKUP_FORMAT_VERSION,
          exportedAt: 1,
          protocol: 'meshcore',
          payload: {
            kind: 'meshcore',
            companion: {
              keys: {
                publicKeyB64: 'abc',
                secureBackupRef: 'backup:meshcore:55',
              },
            },
          },
        },
        companion: null,
      }),
    ).toBe('backup:meshcore:55');

    expect(
      extractSecureBackupRef({
        envelope: null,
        companion: {
          keys: { publicKeyB64: 'x', secureBackupRef: 'backup:meshcore:3' },
        },
      }),
    ).toBe('backup:meshcore:3');
  });
});
