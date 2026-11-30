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
    expect(summary).toMatchObject({ channelsApplied: 1, skipped: 0 });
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
