import {
  DEVICE_BACKUP_FORMAT_VERSION,
  type DeviceBackupEnvelope,
  type DeviceBackupProtocol,
  type MeshcoreCompanionJson,
  type MeshtasticDeviceBackupPayload,
} from '@/shared/deviceBackupTypes';

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function parseDeviceBackupJson(raw: string): {
  envelope: DeviceBackupEnvelope | null;
  companion: MeshcoreCompanionJson | null;
  protocol: DeviceBackupProtocol | null;
} {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    throw new Error('deviceBackup.parseFailed');
  }
  if (!isRecord(parsed)) {
    throw new Error('deviceBackup.parseFailed');
  }

  if (parsed.meshClientDeviceBackup === true) {
    const version = parsed.version;
    const protocol = parsed.protocol;
    if (
      version !== DEVICE_BACKUP_FORMAT_VERSION ||
      (protocol !== 'meshcore' && protocol !== 'meshtastic')
    ) {
      throw new Error('deviceBackup.unsupportedVersion');
    }
    const payload = parsed.payload;
    if (!isRecord(payload) || typeof payload.kind !== 'string') {
      throw new Error('deviceBackup.parseFailed');
    }
    const exportedAt = typeof parsed.exportedAt === 'number' ? parsed.exportedAt : Date.now();
    const envelope: DeviceBackupEnvelope = {
      meshClientDeviceBackup: true,
      version: DEVICE_BACKUP_FORMAT_VERSION,
      exportedAt,
      protocol,
      payload: payload as unknown as DeviceBackupEnvelope['payload'],
    };
    if (protocol === 'meshcore' && payload.kind === 'meshcore' && isRecord(payload.companion)) {
      return {
        envelope,
        companion: payload.companion,
        protocol: 'meshcore',
      };
    }
    if (protocol === 'meshtastic' && payload.kind === 'meshtastic') {
      return { envelope, companion: null, protocol: 'meshtastic' };
    }
    throw new Error('deviceBackup.parseFailed');
  }

  if (
    isRecord(parsed) &&
    (Array.isArray(parsed.contacts) ||
      Array.isArray(parsed.channels) ||
      isRecord(parsed.radio_settings))
  ) {
    return {
      envelope: null,
      companion: parsed,
      protocol: 'meshcore',
    };
  }

  if (isRecord(parsed) && parsed.kind === 'meshtastic' && Array.isArray(parsed.channels)) {
    return {
      envelope: null,
      companion: null,
      protocol: 'meshtastic',
    };
  }

  throw new Error('deviceBackup.unrecognizedFormat');
}

export function meshtasticPayloadFromParsed(
  parsed: Record<string, unknown>,
): MeshtasticDeviceBackupPayload {
  if (parsed.kind !== 'meshtastic' || !Array.isArray(parsed.channels)) {
    throw new Error('deviceBackup.parseFailed');
  }
  return parsed as unknown as MeshtasticDeviceBackupPayload;
}
