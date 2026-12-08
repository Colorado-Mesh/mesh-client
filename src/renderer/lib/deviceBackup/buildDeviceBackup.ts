import {
  DEVICE_BACKUP_FORMAT_VERSION,
  type DeviceBackupEnvelope,
  type DeviceBackupKeyMaterial,
  type MeshcoreCompanionJson,
  type MeshcoreDeviceBackupPayload,
  type MeshtasticBackupChannelJson,
  type MeshtasticDeviceBackupPayload,
  type MeshtasticUserConfigSlice,
} from '@/shared/deviceBackupTypes';
import type { MeshtasticLoraConfig } from '@/shared/meshtasticUrlEncoder';

import { keyBackupBytesToBase64 } from '../keyBackupBytes';
import { isMeshcoreChannelSecretConfigured } from '../meshcoreConfiguredChatChannels';
import { byteArrayToJson, secretToJson } from './bytesJson';
import type { MeshcoreChannelSlot, MeshcoreContactSlot } from './meshcoreConflict';

export interface BuildMeshcoreBackupInput {
  name?: string;
  radioSettings?: MeshcoreCompanionJson['radio_settings'];
  advert?: MeshcoreCompanionJson['advert'];
  channels: readonly MeshcoreChannelSlot[];
  contacts: readonly MeshcoreContactSlot[];
  publicKey?: Uint8Array;
  secureBackupRef?: string;
}

export function buildMeshcoreCompanionJson(input: BuildMeshcoreBackupInput): MeshcoreCompanionJson {
  const keys: DeviceBackupKeyMaterial | undefined = input.publicKey
    ? {
        publicKeyB64: keyBackupBytesToBase64(input.publicKey),
        secureBackupRef: input.secureBackupRef,
      }
    : undefined;

  const companion: MeshcoreCompanionJson = {
    name: input.name,
    radio_settings: input.radioSettings,
    advert: input.advert,
    // Omit unused slots (all-zero PSK / empty name). Import cannot setChannel("") and those
    // secrets are not real channel keys — same idea as Meshtastic dropping DISABLED.
    channels: input.channels
      .filter((c) => isMeshcoreChannelSecretConfigured(c.secret) && c.name.trim() !== '')
      .map((c) => ({
        index: c.index,
        name: c.name,
        secret: secretToJson(c.secret),
      })),
    contacts: input.contacts.map((c) => ({
      public_key: byteArrayToJson(c.publicKey),
      type: c.type,
      flags: c.flags,
      out_path_len: c.outPathLen,
      out_path: byteArrayToJson(c.outPath),
      adv_name: c.advName,
      last_advert: c.lastAdvert,
      adv_lat: c.advLat,
      adv_lon: c.advLon,
    })),
    keys,
  };

  if (input.publicKey) {
    companion.public_key = byteArrayToJson(input.publicKey);
  }

  return companion;
}

export function buildMeshcoreDeviceBackupEnvelope(
  companion: MeshcoreCompanionJson,
  exportedAt = Date.now(),
): DeviceBackupEnvelope {
  const payload: MeshcoreDeviceBackupPayload = { kind: 'meshcore', companion };
  return {
    meshClientDeviceBackup: true,
    version: DEVICE_BACKUP_FORMAT_VERSION,
    exportedAt,
    protocol: 'meshcore',
    payload,
  };
}

export interface BuildMeshtasticBackupInput {
  channels: MeshtasticBackupChannelJson[];
  user?: MeshtasticUserConfigSlice;
  lora?: MeshtasticLoraConfig;
  device?: Record<string, unknown>;
  keys?: DeviceBackupKeyMaterial;
}

export function buildMeshtasticDeviceBackupEnvelope(
  input: BuildMeshtasticBackupInput,
  exportedAt = Date.now(),
): DeviceBackupEnvelope {
  const payload: MeshtasticDeviceBackupPayload = {
    kind: 'meshtastic',
    channels: input.channels,
    user: input.user,
    lora: input.lora,
    device: input.device,
    keys: input.keys,
  };
  return {
    meshClientDeviceBackup: true,
    version: DEVICE_BACKUP_FORMAT_VERSION,
    exportedAt,
    protocol: 'meshtastic',
    payload,
  };
}

export function serializeDeviceBackupEnvelope(envelope: DeviceBackupEnvelope): string {
  return JSON.stringify(envelope, null, 2);
}
