import { describe, expect, it } from 'vitest';

import type { MeshcoreCompanionJson } from '@/shared/deviceBackupTypes';

import { applyMeshcoreCompanionBackup, type MeshcoreBackupApplyHooks } from './applyMeshcoreBackup';
import {
  buildMeshcoreCompanionJson,
  buildMeshcoreDeviceBackupEnvelope,
  serializeDeviceBackupEnvelope,
} from './buildDeviceBackup';
import type { MeshcoreChannelSlot, MeshcoreContactSlot } from './meshcoreConflict';
import { parseDeviceBackupJson } from './parseDeviceBackup';

const secretA = Uint8Array.from({ length: 16 }, (_, i) => i + 1);
const secretB = Uint8Array.from({ length: 16 }, () => 7);
const pubA = Uint8Array.from({ length: 32 }, (_, i) => i);
const pubB = Uint8Array.from({ length: 32 }, (_, i) => i + 32);

function contactSlot(publicKey: Uint8Array, overrides: Partial<MeshcoreContactSlot> = {}) {
  return {
    publicKey,
    type: 1,
    flags: 0,
    outPathLen: -1,
    outPath: new Uint8Array(64),
    advName: 'Existing',
    lastAdvert: 5,
    advLat: 0,
    advLon: 0,
    ...overrides,
  } satisfies MeshcoreContactSlot;
}

const radioSettings = {
  frequency: 910525,
  bandwidth: 62500,
  spreading_factor: 7,
  coding_rate: 5,
  tx_power: 22,
};

function fakeRadio(
  channels: MeshcoreChannelSlot[] = [
    { index: 0, name: 'Public', secret: secretA },
    { index: 1, name: 'Team', secret: secretB },
  ],
  contacts: MeshcoreContactSlot[] = [contactSlot(pubA)],
) {
  const calls: string[] = [];
  const written: MeshcoreContactSlot[] = [];
  const hooks: MeshcoreBackupApplyHooks = {
    getChannels: () => {
      calls.push('getChannels');
      return Promise.resolve(channels);
    },
    getContacts: () => {
      calls.push('getContacts');
      return Promise.resolve(contacts);
    },
    setChannel: (index) => {
      calls.push(`setChannel:${index}`);
      return Promise.resolve();
    },
    deleteChannel: (index) => {
      calls.push(`deleteChannel:${index}`);
      return Promise.resolve();
    },
    willWriteContact: (contact) => {
      calls.push(`willWriteContact:${contact.advName}`);
    },
    addOrUpdateContact: (contact) => {
      calls.push('addOrUpdateContact');
      written.push(contact);
      return Promise.resolve();
    },
    removeContact: () => {
      calls.push('removeContact');
      return Promise.resolve();
    },
    clearStoredContacts: () => {
      calls.push('clearStoredContacts');
      return Promise.resolve();
    },
    applyRadioSettings: () => {
      calls.push('applyRadioSettings');
      return Promise.resolve();
    },
    applyOwnerName: (name) => {
      calls.push(`applyOwnerName:${name}`);
      return Promise.resolve();
    },
  };
  const writes = () => calls.filter((c) => !c.startsWith('get'));
  return { hooks, calls, writes, written };
}

function asCompanion(value: unknown): MeshcoreCompanionJson {
  return value as MeshcoreCompanionJson;
}

describe('applyMeshcoreCompanionBackup replace', () => {
  it('keeps contacts and channels when the file holds only radio settings', async () => {
    const radio = fakeRadio();
    const summary = await applyMeshcoreCompanionBackup(
      { radio_settings: radioSettings },
      'replace',
      radio.hooks,
    );
    expect(radio.writes()).toEqual(['applyRadioSettings']);
    expect(summary).toMatchObject({ channelsApplied: 0, contactsApplied: 0, radioApplied: true });
  });

  it('keeps contacts when the file has an empty contact list', async () => {
    const radio = fakeRadio();
    await applyMeshcoreCompanionBackup(
      {
        channels: [{ index: 0, name: 'Public', secret: Array.from(secretA) }],
        contacts: [],
      },
      'replace',
      radio.hooks,
    );
    expect(radio.calls).not.toContain('clearStoredContacts');
    expect(radio.calls).not.toContain('removeContact');
    expect(radio.calls).toContain('deleteChannel:1');
  });

  it('reads the radio before the first write', async () => {
    const radio = fakeRadio();
    await applyMeshcoreCompanionBackup(
      {
        channels: [{ index: 0, name: 'Public', secret: Array.from(secretA) }],
        contacts: [{ public_key: Array.from(pubB), adv_name: 'Peer' }],
      },
      'replace',
      radio.hooks,
    );
    const firstWrite = radio.calls.findIndex((c) => !c.startsWith('get'));
    expect(radio.calls.slice(0, firstWrite).sort()).toEqual(['getChannels', 'getContacts']);
    const addAt = radio.calls.indexOf('addOrUpdateContact');
    const removeAt = radio.calls.indexOf('removeContact');
    const clearAt = radio.calls.indexOf('clearStoredContacts');
    expect(addAt).toBeGreaterThanOrEqual(0);
    expect(removeAt).toBeGreaterThan(addAt);
    expect(clearAt).toBeGreaterThan(removeAt);
  });

  it('leaves stored contacts in place when a radio contact write fails', async () => {
    const radio = fakeRadio();
    radio.hooks.addOrUpdateContact = () => {
      radio.calls.push('addOrUpdateContact');
      return Promise.reject(new Error('radio write failed'));
    };
    await expect(
      applyMeshcoreCompanionBackup(
        {
          channels: [{ index: 0, name: 'Public', secret: Array.from(secretA) }],
          contacts: [{ public_key: Array.from(pubB), adv_name: 'Peer' }],
        },
        'replace',
        radio.hooks,
      ),
    ).rejects.toThrow('radio write failed');
    expect(radio.calls).not.toContain('removeContact');
    expect(radio.calls).not.toContain('clearStoredContacts');
  });

  it('names all contacts that it writes before the first one', async () => {
    const radio = fakeRadio();
    const contacts = [
      { public_key: Array.from(pubA), adv_name: 'Hill' },
      { public_key: Array.from(pubB), adv_name: 'Valley' },
    ];

    await applyMeshcoreCompanionBackup({ contacts }, 'merge', radio.hooks);

    expect(radio.writes()).toEqual([
      'willWriteContact:Hill',
      'willWriteContact:Valley',
      'addOrUpdateContact',
      'addOrUpdateContact',
    ]);
  });

  it('names no contacts when a channel write fails', async () => {
    const radio = fakeRadio();
    radio.hooks.setChannel = () => Promise.reject(new Error('channel write failed'));
    const file = {
      channels: [{ index: 0, name: 'Public', secret: Array.from(secretA) }],
      contacts: [{ public_key: Array.from(pubB), adv_name: 'Valley' }],
    };

    await expect(applyMeshcoreCompanionBackup(file, 'replace', radio.hooks)).rejects.toThrow(
      'channel write failed',
    );

    expect(radio.writes()).toEqual([]);
  });

  it('refuses a file with a bad contact entry before any write', async () => {
    const radio = fakeRadio();
    await expect(
      applyMeshcoreCompanionBackup(
        asCompanion({
          channels: [{ index: 0, name: 'Public', secret: Array.from(secretA) }],
          contacts: [null],
        }),
        'replace',
        radio.hooks,
      ),
    ).rejects.toThrow('deviceBackup.invalidContents');
    expect(radio.writes()).toEqual([]);
  });

  it('refuses a file with a bad channel entry before any write', async () => {
    const radio = fakeRadio();
    await expect(
      applyMeshcoreCompanionBackup(asCompanion({ channels: [null] }), 'replace', radio.hooks),
    ).rejects.toThrow('deviceBackup.invalidContents');
    expect(radio.writes()).toEqual([]);
  });

  it('applies the radio settings only when all five are numbers', async () => {
    const radio = fakeRadio();
    const summary = await applyMeshcoreCompanionBackup(
      { radio_settings: { frequency: 910525, bandwidth: 62500 } },
      'replace',
      radio.hooks,
    );
    expect(radio.writes()).toEqual([]);
    expect(summary.radioApplied).toBe(false);
  });
});

describe('applyMeshcoreCompanionBackup list shapes', () => {
  it.each(['replace', 'merge'] as const)(
    'refuses a contact list that is not an array (%s)',
    async (mode) => {
      const radio = fakeRadio();
      await expect(
        applyMeshcoreCompanionBackup(asCompanion({ contacts: {} }), mode, radio.hooks),
      ).rejects.toThrow('deviceBackup.invalidContents');
      expect(radio.writes()).toEqual([]);
    },
  );

  it('skips a bad contact entry in merge and applies the rest', async () => {
    const radio = fakeRadio();
    const summary = await applyMeshcoreCompanionBackup(
      asCompanion({ contacts: [null, 'x', { public_key: Array.from(pubB), adv_name: 'Peer' }] }),
      'merge',
      radio.hooks,
    );
    expect(summary).toMatchObject({ contactsApplied: 1, skipped: 2 });
  });

  it('ignores a name that is not text', async () => {
    const radio = fakeRadio();
    await expect(
      applyMeshcoreCompanionBackup(asCompanion({ name: 42 }), 'replace', radio.hooks),
    ).resolves.toMatchObject({ channelsApplied: 0 });
    expect(radio.writes()).toEqual([]);
  });

  it('pads a short out_path to the 64 bytes the radio frame needs', async () => {
    const radio = fakeRadio([], []);
    await applyMeshcoreCompanionBackup(
      { contacts: [{ public_key: Array.from(pubB), out_path: [3, 4] }] },
      'merge',
      radio.hooks,
    );
    expect(radio.written).toHaveLength(1);
    const [written] = radio.written;
    expect(written.outPath.length).toBe(64);
    expect(Array.from(written.outPath.slice(0, 3))).toEqual([3, 4, 0]);
    expect(written.outPathLen).toBe(2);
  });

  it('writes a contact without a path as flood', async () => {
    const radio = fakeRadio([], []);
    await applyMeshcoreCompanionBackup(
      { contacts: [{ public_key: Array.from(pubB) }] },
      'merge',
      radio.hooks,
    );
    expect(radio.written[0]?.outPathLen).toBe(-1);
    expect(radio.written[0]?.outPath.length).toBe(64);
  });
});

describe('applyMeshcoreCompanionBackup round trip', () => {
  it('restores its own export in replace without refusing any entry', async () => {
    const routed = Uint8Array.from({ length: 64 }, (_, i) => (i < 2 ? i + 9 : 0));
    const exported = serializeDeviceBackupEnvelope(
      buildMeshcoreDeviceBackupEnvelope(
        buildMeshcoreCompanionJson({
          name: 'Ridge Relay',
          channels: [
            { index: 0, name: 'Public', secret: secretA },
            { index: 1, name: '', secret: new Uint8Array(16) },
            { index: 2, name: 'Team', secret: secretB },
          ],
          contacts: [
            contactSlot(pubA, { flags: 0x10, outPathLen: -1 }),
            contactSlot(pubB, { outPathLen: 2, outPath: routed, type: 2 }),
          ],
          publicKey: pubB,
        }),
      ),
    );
    const parsed = parseDeviceBackupJson(exported);
    expect(parsed.companion).not.toBeNull();
    // Unused zero-PSK slot is omitted from export and must not be applied.
    expect(parsed.companion?.channels?.map((c) => c.index)).toEqual([0, 2]);
    const radio = fakeRadio([], []);
    const summary = await applyMeshcoreCompanionBackup(parsed.companion!, 'replace', radio.hooks);
    expect(summary).toMatchObject({ channelsApplied: 2, contactsApplied: 2, skipped: 0 });
    expect(radio.written[0]).toMatchObject({ flags: 0x10, outPathLen: -1 });
    expect(radio.written[1]?.outPathLen).toBe(2);
    expect(Array.from(radio.written[1]?.outPath ?? [])).toEqual(Array.from(routed));
    expect(radio.calls).toContain('applyOwnerName:Ridge Relay');
  });

  it('imports a legacy file full of unused zero-PSK slots in replace', async () => {
    const legacyChannels = [
      { index: 0, name: 'Public', secret: Array.from(secretA) },
      { index: 1, name: '#testing', secret: Array.from(secretB) },
      ...Array.from({ length: 38 }, (_, i) => ({
        index: i + 2,
        name: '',
        secret: 'AAAAAAAAAAAAAAAAAAAAAA==',
      })),
    ];
    const radio = fakeRadio(
      [
        { index: 0, name: 'Public', secret: secretA },
        { index: 5, name: 'Old', secret: secretB },
      ],
      [],
    );
    radio.hooks.setChannel = (index, name) => {
      if (name.length === 0) throw new Error('Channel name must be a non-empty string');
      radio.calls.push(`setChannel:${index}`);
      return Promise.resolve();
    };
    const summary = await applyMeshcoreCompanionBackup(
      asCompanion({ channels: legacyChannels }),
      'replace',
      radio.hooks,
    );
    expect(summary).toMatchObject({ channelsApplied: 2, skipped: 0 });
    expect(radio.calls.filter((c) => c.startsWith('setChannel:'))).toEqual([
      'setChannel:0',
      'setChannel:1',
    ]);
    expect(radio.calls).toContain('deleteChannel:5');
  });
});

describe('applyMeshcoreCompanionBackup merge', () => {
  it('keeps the radio settings and node name already on the radio', async () => {
    const radio = fakeRadio();
    const summary = await applyMeshcoreCompanionBackup(
      { name: 'FromFile', radio_settings: radioSettings },
      'merge',
      radio.hooks,
    );
    expect(radio.writes()).toEqual([]);
    expect(summary.radioApplied).toBe(false);
  });

  it('applies the node name in replace', async () => {
    const radio = fakeRadio();
    const summary = await applyMeshcoreCompanionBackup(
      { name: ' FromFile ' },
      'replace',
      radio.hooks,
    );
    expect(radio.writes()).toEqual(['applyOwnerName:FromFile']);
    expect(summary.ownerApplied).toBe(true);
  });

  it('keeps an existing contact flags byte when the file omits flags', async () => {
    const radio = fakeRadio(undefined, [contactSlot(pubA, { flags: 0x10 })]);
    await applyMeshcoreCompanionBackup(
      { contacts: [{ public_key: Array.from(pubA), adv_name: 'Renamed' }] },
      'merge',
      radio.hooks,
    );
    expect(radio.written[0]).toMatchObject({ advName: 'Renamed', flags: 0x10 });
  });
});
