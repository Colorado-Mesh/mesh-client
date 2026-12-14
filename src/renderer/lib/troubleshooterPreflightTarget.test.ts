// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

import { PREFLIGHT_DEFAULT_UDP_PORT } from '@/shared/connectionPreflight';

vi.mock('./lastConnectionStorage', () => ({
  loadLastConnection: vi.fn(),
}));

import { loadLastConnection } from './lastConnectionStorage';
import { resolveTroubleshooterPreflightTarget } from './troubleshooterPreflightTarget';

describe('resolveTroubleshooterPreflightTarget', () => {
  it('includes saved MeshCom UDP host with EXTUDP default port', () => {
    vi.mocked(loadLastConnection).mockReturnValue({
      type: 'udp',
      httpAddress: '192.168.4.8',
    } as never);
    expect(resolveTroubleshooterPreflightTarget('meshcom')).toEqual({
      transport: 'udp',
      host: '192.168.4.8',
      port: PREFLIGHT_DEFAULT_UDP_PORT,
    });
  });

  it('preserves an explicit port on saved UDP addresses', () => {
    vi.mocked(loadLastConnection).mockReturnValue({
      type: 'udp',
      httpAddress: '192.168.4.8:1800',
    } as never);
    expect(resolveTroubleshooterPreflightTarget('meshcom')).toEqual({
      transport: 'udp',
      host: '192.168.4.8',
      port: 1800,
    });
  });
});
