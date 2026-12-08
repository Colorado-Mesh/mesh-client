import type {
  DeviceBackupApplySummary,
  DeviceBackupConflictMode,
} from '@/shared/deviceBackupTypes';
import { assertMeshtasticLongNameValid } from '@/shared/meshtasticLongNameLimits';
import { assertMeshtasticShortNameValid } from '@/shared/meshtasticShortNameLimits';
import {
  MESHTASTIC_CHANNEL_ROLE,
  type MeshtasticLoraConfig,
  type ParsedChannelSet,
} from '@/shared/meshtasticUrlEncoder';

import { keyBackupBase64ToBytes } from '../keyBackupBytes';
import {
  buildMeshtasticDeviceBackupEnvelope,
  serializeDeviceBackupEnvelope,
} from './buildDeviceBackup';
import { buildDefaultKeyMaterial } from './deviceBackupKeys';
import {
  type MeshtasticChannelConfigLike,
  meshtasticChannelsToBackupJson,
} from './meshtasticDeviceBackup';
import { parseDeviceBackupJson } from './parseDeviceBackup';

export interface MeshtasticOwner {
  longName: string;
  shortName: string;
  isLicensed: boolean;
}

export interface MeshtasticDeviceBackupBridgeDeps {
  /** Read at export time, so a bridge built before a channel edit still exports the edit. */
  getChannelConfigs: () => readonly MeshtasticChannelConfigLike[];
  loraConfig?: MeshtasticLoraConfig | null;
  deviceOwner?: MeshtasticOwner | null;
  nodeNum: number | null;
  publicKey?: Uint8Array;
  applyChannelSet: (
    parsed: ParsedChannelSet,
    options?: { applyLora?: boolean },
  ) => Promise<{ appliedCount: number; skipped: readonly unknown[] }>;
  setOwner?: (owner: MeshtasticOwner) => Promise<void>;
}

const INVALID_CONTENTS = 'deviceBackup.invalidContents';

/** PSK sizes a Meshtastic channel accepts: none, the 1-byte default shortcut, AES-128, AES-256. */
const MESHTASTIC_PSK_LENGTHS = new Set([0, 1, 16, 32]);

/** A Meshtastic radio has 8 channel slots; Replace writes the file's sparse `index` values as-is. */
const MESHTASTIC_CHANNEL_SLOTS = 8;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function decodePsk(value: unknown): Uint8Array {
  if (typeof value !== 'string') throw new Error(INVALID_CONTENTS);
  let psk: Uint8Array;
  try {
    psk = keyBackupBase64ToBytes(value);
  } catch {
    // catch-no-log-ok the file's PSK text is a secret; the caller reports the file as invalid
    throw new Error(INVALID_CONTENTS);
  }
  if (!MESHTASTIC_PSK_LENGTHS.has(psk.length)) throw new Error(INVALID_CONTENTS);
  return psk;
}

/**
 * Channel settings for every entry, or a thrown `deviceBackup.invalidContents` when the list or
 * any entry is not a channel. An empty list is refused too: Replace would clear all 8 slots.
 * Sparse `index` values from the file are kept so Replace can restore the original slots.
 * DISABLED roles are omitted (same as export) so legacy/hand-edited unused slots are ignored.
 */
function channelSettingsFromFile(value: unknown): ParsedChannelSet['settings'] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MESHTASTIC_CHANNEL_SLOTS) {
    throw new Error(INVALID_CONTENTS);
  }
  const seenIndexes = new Set<number>();
  const settings: ParsedChannelSet['settings'] = [];
  value.forEach((raw: unknown, arrayIndex: number) => {
    if (!isRecord(raw) || typeof raw.name !== 'string') throw new Error(INVALID_CONTENTS);
    if (raw.role === MESHTASTIC_CHANNEL_ROLE.DISABLED) return;
    const index =
      typeof raw.index === 'number' &&
      Number.isInteger(raw.index) &&
      raw.index >= 0 &&
      raw.index < MESHTASTIC_CHANNEL_SLOTS
        ? raw.index
        : arrayIndex;
    if (seenIndexes.has(index)) throw new Error(INVALID_CONTENTS);
    seenIndexes.add(index);
    settings.push({
      index,
      name: raw.name,
      psk: decodePsk(raw.pskB64),
      uplinkEnabled: raw.uplinkEnabled === true,
      downlinkEnabled: raw.downlinkEnabled === true,
      positionPrecision: typeof raw.positionPrecision === 'number' ? raw.positionPrecision : 0,
    });
  });
  if (settings.length === 0) throw new Error(INVALID_CONTENTS);
  return settings;
}

export function createMeshtasticDeviceBackupBridge(deps: MeshtasticDeviceBackupBridgeDeps) {
  return {
    exportToJson(): Promise<string> {
      const keys =
        deps.publicKey && deps.nodeNum != null
          ? buildDefaultKeyMaterial('meshtastic', deps.nodeNum, deps.publicKey)
          : undefined;
      const envelope = buildMeshtasticDeviceBackupEnvelope({
        channels: meshtasticChannelsToBackupJson(deps.getChannelConfigs()),
        user: deps.deviceOwner
          ? {
              longName: deps.deviceOwner.longName,
              shortName: deps.deviceOwner.shortName,
              isLicensed: deps.deviceOwner.isLicensed,
            }
          : undefined,
        lora: deps.loraConfig ?? undefined,
        keys,
      });
      return Promise.resolve(serializeDeviceBackupEnvelope(envelope));
    },

    /**
     * Merge adds the file's channels to free slots and keeps the owner and LoRa config on the
     * radio. Replace overwrites the channel table and applies the file's owner and LoRa config.
     * A `device` slice in the file is never sent to the radio: this app does not export one, and
     * a foreign Config message could carry security or admin settings.
     */
    async applyImport(
      raw: string,
      mode: DeviceBackupConflictMode,
    ): Promise<DeviceBackupApplySummary> {
      const parsed = parseDeviceBackupJson(raw);
      if (parsed.protocol !== 'meshtastic' || parsed.envelope?.payload.kind !== 'meshtastic') {
        throw new Error('deviceBackup.unrecognizedFormat');
      }
      const payload = parsed.envelope.payload;
      const channelSettings = channelSettingsFromFile(payload.channels);
      // Replace clears unused slots; without index 0 the radio would lose PRIMARY.
      if (mode === 'replace' && !channelSettings.some((entry) => entry.index === 0)) {
        throw new Error(INVALID_CONTENTS);
      }
      const lora = mode === 'replace' && isRecord(payload.lora) ? payload.lora : undefined;

      let ownerToApply: MeshtasticOwner | null = null;
      if (mode === 'replace' && isRecord(payload.user) && deps.setOwner) {
        const user = payload.user;
        ownerToApply = {
          longName:
            typeof user.longName === 'string' ? user.longName : (deps.deviceOwner?.longName ?? ''),
          shortName:
            typeof user.shortName === 'string'
              ? user.shortName
              : (deps.deviceOwner?.shortName ?? ''),
          isLicensed:
            typeof user.isLicensed === 'boolean'
              ? user.isLicensed
              : (deps.deviceOwner?.isLicensed ?? false),
        };
        // Checked before the channels are written, so a bad name changes nothing.
        assertMeshtasticLongNameValid(ownerToApply.longName);
        assertMeshtasticShortNameValid(ownerToApply.shortName);
      }

      const result = await deps.applyChannelSet(
        {
          settings: channelSettings,
          loraConfig: lora,
          mode: mode === 'replace' ? 'replace' : 'add',
        },
        { applyLora: lora != null },
      );
      if (ownerToApply && deps.setOwner) {
        await deps.setOwner(ownerToApply);
      }
      return {
        channelsApplied: result.appliedCount,
        contactsApplied: 0,
        radioApplied: lora != null,
        ownerApplied: ownerToApply != null,
        advertApplied: false,
        keysApplied: false,
        skipped: result.skipped.length,
      };
    },
  };
}
