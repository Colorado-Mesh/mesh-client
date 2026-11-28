import type { DeviceBackupConflictMode } from '@/shared/deviceBackupTypes';
import type { MeshtasticLoraConfig, ParsedChannelSet } from '@/shared/meshtasticUrlEncoder';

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

export interface MeshtasticDeviceBackupBridgeDeps {
  channelConfigs: readonly MeshtasticChannelConfigLike[];
  loraConfig?: MeshtasticLoraConfig | null;
  deviceOwner?: { longName: string; shortName: string; isLicensed: boolean } | null;
  nodeNum: number | null;
  publicKey?: Uint8Array;
  applyChannelSet: (
    parsed: ParsedChannelSet,
    options?: { applyLora?: boolean },
  ) => Promise<unknown>;
  setOwner?: (owner: { longName: string; shortName: string; isLicensed: boolean }) => Promise<void>;
  setConfig?: (config: unknown) => Promise<void>;
}

export function createMeshtasticDeviceBackupBridge(deps: MeshtasticDeviceBackupBridgeDeps) {
  return {
    exportToJson(): Promise<string> {
      const keys =
        deps.publicKey && deps.nodeNum != null
          ? buildDefaultKeyMaterial('meshtastic', deps.nodeNum, deps.publicKey)
          : undefined;
      const envelope = buildMeshtasticDeviceBackupEnvelope({
        channels: meshtasticChannelsToBackupJson(deps.channelConfigs),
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

    async applyImport(raw: string, mode: DeviceBackupConflictMode): Promise<void> {
      const parsed = parseDeviceBackupJson(raw);
      if (parsed.protocol !== 'meshtastic' || parsed.envelope?.payload.kind !== 'meshtastic') {
        throw new Error('deviceBackup.unrecognizedFormat');
      }
      const payload = parsed.envelope.payload;
      const channelSettings = payload.channels.map((c) => ({
        name: c.name,
        psk: keyBackupBase64ToBytes(c.pskB64),
        uplinkEnabled: c.uplinkEnabled,
        downlinkEnabled: c.downlinkEnabled,
        positionPrecision: c.positionPrecision,
      }));
      await deps.applyChannelSet(
        {
          settings: channelSettings,
          loraConfig:
            mode === 'replace' ? payload.lora : (payload.lora ?? deps.loraConfig ?? undefined),
          mode: mode === 'replace' ? 'replace' : 'add',
        },
        { applyLora: mode === 'replace' && !!payload.lora },
      );
      if (payload.user && deps.setOwner) {
        await deps.setOwner({
          longName: payload.user.longName ?? deps.deviceOwner?.longName ?? '',
          shortName: payload.user.shortName ?? deps.deviceOwner?.shortName ?? '',
          isLicensed: payload.user.isLicensed ?? deps.deviceOwner?.isLicensed ?? false,
        });
      }
      if (payload.device && deps.setConfig) {
        await deps.setConfig(payload.device);
      }
    },
  };
}
