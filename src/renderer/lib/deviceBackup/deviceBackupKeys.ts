import { keyBackupSecretKey } from '@/renderer/lib/secureSecretStorage';
import type { DeviceBackupKeyMaterial, DeviceBackupProtocol } from '@/shared/deviceBackupTypes';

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
