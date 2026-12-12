import type { ConnectionPreflightTarget } from '@/renderer/components/ConnectionTroubleshooterModal';

import { loadLastConnection } from './lastConnectionStorage';
import { parseTcpAddress } from './parseTcpAddress';
import type { MeshProtocol } from './types';

/** Target for read-only host checks, from the last saved connection for this protocol. */
export function resolveTroubleshooterPreflightTarget(
  protocol: MeshProtocol,
): ConnectionPreflightTarget | null {
  const last = loadLastConnection(protocol);
  if (!last) return null;
  switch (last.type) {
    case 'ble':
      return { transport: 'ble', ...(last.bleDeviceId ? { peripheralId: last.bleDeviceId } : {}) };
    case 'serial':
    case 'udp':
      return { transport: last.type };
    case 'http':
    case 'tcp': {
      if (!last.httpAddress) return null;
      const { host, port } = parseTcpAddress(last.httpAddress);
      return { transport: last.type, host, port };
    }
    default:
      return null;
  }
}
