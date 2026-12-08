import { hasMeshcoreKeyBackup } from '@/renderer/lib/meshcoreKeyBackupStorage';
import { hasMeshtasticDmKeyBackup } from '@/renderer/lib/meshtasticDmKeyBackupStorage';
import { keyBackupSecretKey } from '@/renderer/lib/secureSecretStorage';
import type {
  DeviceBackupEnvelope,
  DeviceBackupKeyMaterial,
  DeviceBackupProtocol,
  MeshcoreCompanionJson,
} from '@/shared/deviceBackupTypes';

import { keyBackupBytesToBase64 } from '../keyBackupBytes';

export function buildDefaultKeyMaterial(
  protocol: DeviceBackupProtocol,
  nodeKey: number,
  publicKey: Uint8Array,
): DeviceBackupKeyMaterial {
  const proto = protocol === 'meshcore' ? 'meshcore' : 'meshtastic';
  return {
    publicKeyB64: keyBackupBytesToBase64(publicKey),
    secureBackupRef: keyBackupSecretKey(proto, nodeKey >>> 0),
  };
}

export interface ParsedSecureBackupRef {
  protocol: 'meshtastic' | 'meshcore';
  nodeKey: number;
}

const SECURE_BACKUP_REF_RE = /^backup:(meshtastic|meshcore):(\d+)$/;

/** Parse `backup:meshtastic:<id>` / `backup:meshcore:<id>` from a device-backup keys pointer. */
export function parseSecureBackupRef(ref: string | null | undefined): ParsedSecureBackupRef | null {
  if (ref == null || typeof ref !== 'string') return null;
  const match = SECURE_BACKUP_REF_RE.exec(ref.trim());
  if (!match) return null;
  const protocol = match[1] as 'meshtastic' | 'meshcore';
  const nodeKey = Number(match[2]);
  if (!Number.isFinite(nodeKey)) return null;
  return { protocol, nodeKey: nodeKey >>> 0 };
}

export function hasKeyArchiveForRef(ref: ParsedSecureBackupRef): boolean {
  return ref.protocol === 'meshtastic'
    ? hasMeshtasticDmKeyBackup(ref.nodeKey)
    : hasMeshcoreKeyBackup(ref.nodeKey);
}

export function hasKeyArchiveForNode(
  protocol: 'meshtastic' | 'meshcore',
  nodeKey: number | null | undefined,
): boolean {
  if (nodeKey == null) return false;
  return protocol === 'meshtastic'
    ? hasMeshtasticDmKeyBackup(nodeKey)
    : hasMeshcoreKeyBackup(nodeKey);
}

/** Read `keys.secureBackupRef` from a parsed envelope or legacy MeshCore companion JSON. */
export function extractSecureBackupRef(input: {
  envelope: DeviceBackupEnvelope | null;
  companion: MeshcoreCompanionJson | null;
}): string | undefined {
  const { envelope, companion } = input;
  if (envelope?.protocol === 'meshtastic' && envelope.payload.kind === 'meshtastic') {
    const ref = envelope.payload.keys?.secureBackupRef;
    return typeof ref === 'string' ? ref : undefined;
  }
  if (envelope?.protocol === 'meshcore' && envelope.payload.kind === 'meshcore') {
    const ref = envelope.payload.companion.keys?.secureBackupRef;
    if (typeof ref === 'string') return ref;
  }
  const companionRef = companion?.keys?.secureBackupRef;
  return typeof companionRef === 'string' ? companionRef : undefined;
}
