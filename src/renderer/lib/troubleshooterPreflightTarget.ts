import type { ConnectionPreflightTarget } from '@/renderer/components/ConnectionTroubleshooterModal';
import { parseConnectHostPort } from '@/shared/connectHost';
import { PREFLIGHT_DEFAULT_UDP_PORT } from '@/shared/connectionPreflight';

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
      return { transport: 'serial' };
    case 'udp': {
      if (!last.httpAddress) return { transport: 'udp' };
      const { host, port } = parseConnectHostPort(last.httpAddress, PREFLIGHT_DEFAULT_UDP_PORT);
      return { transport: 'udp', host, port };
    }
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
