import { describe, expect, it, vi } from 'vitest';

import { MESHTASTIC_CHANNEL_ROLE, type ParsedChannelSet } from '@/shared/meshtasticUrlEncoder';

import { keyBackupBytesToBase64 } from '../keyBackupBytes';
import type { MeshtasticChannelConfigLike } from './meshtasticDeviceBackup';
import {
  createMeshtasticDeviceBackupBridge,
  type MeshtasticDeviceBackupBridgeDeps,
} from './meshtasticDeviceBackupBridge';

const psk = Uint8Array.from({ length: 32 }, (_, i) => i);
const owner = { longName: 'Base Station', shortName: 'BASE', isLicensed: false };

function channel(index: number, name: string): MeshtasticChannelConfigLike {
  return {
    index,
    role: index === 0 ? MESHTASTIC_CHANNEL_ROLE.PRIMARY : MESHTASTIC_CHANNEL_ROLE.SECONDARY,
    name,
    psk,
    uplinkEnabled: false,
    downlinkEnabled: false,
    positionPrecision: 0,
  };
}

function backupFile(payload: Record<string, unknown>): string {
  return JSON.stringify({
    meshClientDeviceBackup: true,
    version: 1,
    exportedAt: 1,
    protocol: 'meshtastic',
    payload: { kind: 'meshtastic', ...payload },
  });
}

const fileChannel = {
  index: 0,
  role: 1,
  name: 'Primary',
  pskB64: keyBackupBytesToBase64(psk),
  uplinkEnabled: false,
  downlinkEnabled: false,
  positionPrecision: 0,
};

function makeDeps(overrides: Partial<MeshtasticDeviceBackupBridgeDeps> = {}) {
  const applyChannelSet = vi.fn((parsed: ParsedChannelSet) =>
    Promise.resolve({ appliedCount: parsed.settings.length, skipped: [] }),
  );
  const setOwner = vi.fn(() => Promise.resolve());
  const deps: MeshtasticDeviceBackupBridgeDeps = {
    getChannelConfigs: () => [channel(0, 'Primary')],
    deviceOwner: owner,
    nodeNum: 1234,
    applyChannelSet,
    setOwner,
    ...overrides,
  };
  return { deps, applyChannelSet, setOwner };
}

describe('meshtastic device backup export', () => {
  it('exports the channels on the radio when export runs, not when the bridge was made', async () => {
    let current = [channel(0, 'Primary')];
    const { deps } = makeDeps({ getChannelConfigs: () => current });
    const bridge = createMeshtasticDeviceBackupBridge(deps);
    current = [channel(0, 'Primary'), channel(1, 'Added later')];
    const exported = JSON.parse(await bridge.exportToJson()) as {
      payload: { channels: { name: string }[] };
    };
    expect(exported.payload.channels.map((c) => c.name)).toEqual(['Primary', 'Added later']);
  });

  it('omits DISABLED unused slots from export', async () => {
    const { deps } = makeDeps({
      getChannelConfigs: () => [
        channel(0, 'Primary'),
        { ...channel(1, ''), role: MESHTASTIC_CHANNEL_ROLE.DISABLED },
        channel(2, 'Team'),
        { ...channel(3, 'Gone'), role: MESHTASTIC_CHANNEL_ROLE.DISABLED },
      ],
    });
    const bridge = createMeshtasticDeviceBackupBridge(deps);
    const exported = JSON.parse(await bridge.exportToJson()) as {
      payload: { channels: { index: number; name: string; role: number }[] };
    };
    expect(exported.payload.channels.map((c) => c.index)).toEqual([0, 2]);
    expect(
      exported.payload.channels.every((c) => c.role !== MESHTASTIC_CHANNEL_ROLE.DISABLED),
    ).toBe(true);
  });
});

describe('meshtastic device backup round trip', () => {
  const configs = (): MeshtasticChannelConfigLike[] => [
    { ...channel(0, ''), psk: Uint8Array.of(1) },
    channel(1, 'Team'),
    { ...channel(2, 'Open'), psk: new Uint8Array(0) },
  ];

  it.each(['merge', 'replace'] as const)('imports its own export in %s', async (mode) => {
    const { deps, applyChannelSet } = makeDeps({ getChannelConfigs: configs });
    const bridge = createMeshtasticDeviceBackupBridge(deps);
    const summary = await bridge.applyImport(await bridge.exportToJson(), mode);
    expect(summary.channelsApplied).toBe(3);
    expect(applyChannelSet).toHaveBeenCalledTimes(1);
    const [sent] = applyChannelSet.mock.calls[0];
    expect(sent.settings.map((s) => s.psk.length)).toEqual([1, 32, 0]);
  });

  it('preserves sparse channel indexes on Replace', async () => {
    const sparse = (): MeshtasticChannelConfigLike[] => [
      channel(0, 'Primary'),
      channel(3, 'FarAway'),
    ];
    const { deps, applyChannelSet } = makeDeps({ getChannelConfigs: sparse });
    const bridge = createMeshtasticDeviceBackupBridge(deps);
    await bridge.applyImport(await bridge.exportToJson(), 'replace');
    const [sent] = applyChannelSet.mock.calls[0];
    expect(sent.mode).toBe('replace');
    expect(sent.settings.map((s) => s.index)).toEqual([0, 3]);
    expect(sent.settings.map((s) => s.name)).toEqual(['Primary', 'FarAway']);
  });
});

describe('meshtastic device backup import', () => {
  it('keeps the owner on the radio in merge', async () => {
    const { deps, setOwner, applyChannelSet } = makeDeps();
    const bridge = createMeshtasticDeviceBackupBridge(deps);
    await bridge.applyImport(
      backupFile({ channels: [fileChannel], user: { longName: 'Other', shortName: 'OTH' } }),
      'merge',
    );
    expect(applyChannelSet).toHaveBeenCalledTimes(1);
    expect(setOwner).not.toHaveBeenCalled();
  });

  it('applies the owner in replace and reports the channels written', async () => {
    const { deps, setOwner } = makeDeps();
    const bridge = createMeshtasticDeviceBackupBridge(deps);
    const summary = await bridge.applyImport(
      backupFile({ channels: [fileChannel], user: { longName: 'Other', shortName: 'OTH' } }),
      'replace',
    );
    expect(setOwner).toHaveBeenCalledWith({
      longName: 'Other',
      shortName: 'OTH',
      isLicensed: false,
    });
    expect(summary).toMatchObject({ channelsApplied: 1, skipped: 0, ownerApplied: true });
  });

  it('ignores DISABLED unused slots in a legacy import file', async () => {
    const { deps, applyChannelSet } = makeDeps();
    const bridge = createMeshtasticDeviceBackupBridge(deps);
    const summary = await bridge.applyImport(
      backupFile({
        channels: [
          fileChannel,
          {
            index: 1,
            role: MESHTASTIC_CHANNEL_ROLE.DISABLED,
            name: '',
            pskB64: keyBackupBytesToBase64(new Uint8Array(0)),
            uplinkEnabled: false,
            downlinkEnabled: false,
            positionPrecision: 0,
          },
          {
            index: 2,
            role: MESHTASTIC_CHANNEL_ROLE.SECONDARY,
            name: 'Team',
            pskB64: keyBackupBytesToBase64(psk),
            uplinkEnabled: false,
            downlinkEnabled: false,
            positionPrecision: 0,
          },
        ],
      }),
      'replace',
    );
    expect(summary.channelsApplied).toBe(2);
    const [sent] = applyChannelSet.mock.calls[0];
    expect(sent.settings.map((s) => s.index)).toEqual([0, 2]);
    expect(sent.settings.map((s) => s.name)).toEqual(['Primary', 'Team']);
  });

  it('never sends a device config slice from the file to the radio', async () => {
    const setConfig = vi.fn(() => Promise.resolve());
    const { deps } = makeDeps();
    const bridge = createMeshtasticDeviceBackupBridge({ ...deps, setConfig } as never);
    await bridge.applyImport(
      backupFile({
        channels: [fileChannel],
        device: { payloadVariant: { case: 'security', value: { adminKey: [] } } },
      }),
      'replace',
    );
    expect(setConfig).not.toHaveBeenCalled();
  });

  it.each([
    ['a channel list that is not an array', { channels: {} }],
    ['a null channel entry', { channels: [null] }],
    ['a channel without a key', { channels: [{ ...fileChannel, pskB64: 42 }] }],
    ['a channel key of the wrong length', { channels: [{ ...fileChannel, pskB64: 'AAAA' }] }],
    ['an empty channel list', { channels: [] }],
    [
      'more channels than the 8 slots',
      { channels: Array.from({ length: 9 }, (_, i) => ({ ...fileChannel, name: `C${i}` })) },
    ],
    [
      'Replace without a PRIMARY slot 0',
      { channels: [{ ...fileChannel, index: 3, name: 'OnlySecondary' }] },
    ],
  ])('refuses %s before any write', async (_label, payload) => {
    const { deps, applyChannelSet, setOwner } = makeDeps();
    const bridge = createMeshtasticDeviceBackupBridge(deps);
    await expect(bridge.applyImport(backupFile(payload), 'replace')).rejects.toThrow(
      'deviceBackup.invalidContents',
    );
    expect(applyChannelSet).not.toHaveBeenCalled();
    expect(setOwner).not.toHaveBeenCalled();
  });
});
