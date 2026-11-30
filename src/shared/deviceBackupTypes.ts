import type { MeshtasticLoraConfig } from './meshtasticUrlEncoder';

export const DEVICE_BACKUP_FORMAT_VERSION = 1;

export type DeviceBackupProtocol = 'meshtastic' | 'meshcore';

export type DeviceBackupConflictMode = 'replace' | 'merge';

export const DEVICE_BACKUP_MAX_BYTES = 8 * 1024 * 1024;

export const DEVICE_BACKUP_FILE_EXTENSION = 'mesh-backup.json';

export interface DeviceBackupKeyMaterial {
  publicKeyB64: string;
  secureBackupRef?: string;
  includePrivateKeys?: false;
}

export interface MeshcoreRadioSettingsJson {
  frequency?: number;
  bandwidth?: number;
  spreading_factor?: number;
  coding_rate?: number;
  tx_power?: number;
}

export interface MeshcoreAdvertJson {
  lat?: number;
  lon?: number;
}

export interface MeshcoreBackupChannelJson {
  index: number;
  name: string;
  secret: string | number[];
}

export interface MeshcoreBackupContactJson {
  public_key: number[] | string;
  type?: number;
  flags?: number;
  out_path_len?: number;
  out_path?: number[];
  adv_name?: string;
  last_advert?: number;
  adv_lat?: number;
  adv_lon?: number;
}

export interface MeshcoreCompanionJson {
  name?: string;
  radio_settings?: MeshcoreRadioSettingsJson;
  advert?: MeshcoreAdvertJson;
  channels?: MeshcoreBackupChannelJson[];
  contacts?: MeshcoreBackupContactJson[];
  public_key?: number[] | string;
  private_key?: number[] | string;
  keys?: DeviceBackupKeyMaterial;
}

export interface MeshtasticBackupChannelJson {
  index: number;
  role: number;
  name: string;
  pskB64: string;
  uplinkEnabled: boolean;
  downlinkEnabled: boolean;
  positionPrecision: number;
}

export interface MeshtasticUserConfigSlice {
  longName?: string;
  shortName?: string;
  isLicensed?: boolean;
}

export type MeshtasticDeviceConfigSlice = Record<string, unknown>;

export interface MeshtasticDeviceBackupPayload {
  kind: 'meshtastic';
  channels: MeshtasticBackupChannelJson[];
  user?: MeshtasticUserConfigSlice;
  lora?: MeshtasticLoraConfig;
  device?: MeshtasticDeviceConfigSlice;
  keys?: DeviceBackupKeyMaterial;
}

export interface MeshcoreDeviceBackupPayload {
  kind: 'meshcore';
  companion: MeshcoreCompanionJson;
}

export interface DeviceBackupEnvelope {
  meshClientDeviceBackup: true;
  version: number;
  exportedAt: number;
  protocol: DeviceBackupProtocol;
  payload: MeshcoreDeviceBackupPayload | MeshtasticDeviceBackupPayload;
}

export interface DeviceBackupExportRequest {
  content: string;
  defaultFileName?: string;
}

export interface DeviceBackupExportDialogResult {
  cancelled: boolean;
  path?: string;
  error?: 'write_failed' | 'payload_too_large' | 'invalid_payload';
}

export interface DeviceBackupImportDialogResult {
  cancelled: boolean;
  path?: string;
  content?: string;
  error?: 'read_failed' | 'file_too_large' | 'parse_failed';
}

export interface MeshcoreChannelImportPlan {
  toApply: { index: number; name: string; secret: Uint8Array }[];
  toDelete: number[];
  skipped: number;
}

export interface MeshcoreContactImportPlan {
  toApply: {
    publicKey: Uint8Array;
    type: number;
    flags: number;
    outPathLen: number;
    outPath: Uint8Array;
    advName: string;
    lastAdvert: number;
    advLat: number;
    advLon: number;
  }[];
  skipped: number;
}

export interface DeviceBackupApplySummary {
  channelsApplied: number;
  contactsApplied: number;
  radioApplied: boolean;
  /** The node name (MeshCore) or owner names (Meshtastic) from the file were written. */
  ownerApplied: boolean;
  advertApplied: boolean;
  keysApplied: boolean;
  skipped: number;
}
