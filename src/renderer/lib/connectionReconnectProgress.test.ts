import { describe, expect, it } from 'vitest';

import { REGISTERED_MESH_PROTOCOLS } from '../../shared/meshProtocol';
import { reconnectProgressForTile } from './connectionReconnectProgress';
import { RF_MAX_RECONNECT_ATTEMPTS, RF_MAX_RECONNECT_ATTEMPTS_BLE } from './rfReconnectShared';

describe('reconnectProgressForTile', () => {
  it.each([...REGISTERED_MESH_PROTOCOLS])(
    'shows attempt X of N while %s retries over BLE',
    (protocol) => {
      expect(
        reconnectProgressForTile({
          connected: false,
          status: 'reconnecting',
          reconnectAttempt: 2,
          transport: 'ble',
        }),
        protocol,
      ).toEqual({ attempt: 2, max: RF_MAX_RECONNECT_ATTEMPTS_BLE });
    },
  );

  it.each([...REGISTERED_MESH_PROTOCOLS])('hides progress when %s is connected', (protocol) => {
    expect(
      reconnectProgressForTile({
        connected: true,
        status: 'reconnecting',
        reconnectAttempt: 1,
        transport: 'tcp',
      }),
      protocol,
    ).toBeNull();
  });

  it('hides progress when not reconnecting (disconnected or connecting)', () => {
    expect(
      reconnectProgressForTile({
        connected: false,
        status: 'disconnected',
        reconnectAttempt: 3,
        transport: 'tcp',
      }),
    ).toBeNull();
    expect(
      reconnectProgressForTile({
        connected: false,
        status: 'connecting',
        reconnectAttempt: 3,
        transport: 'tcp',
      }),
    ).toBeNull();
  });

  it('hides progress before the first attempt is published', () => {
    expect(
      reconnectProgressForTile({
        connected: false,
        status: 'reconnecting',
        reconnectAttempt: 0,
        transport: 'tcp',
      }),
    ).toBeNull();
    expect(
      reconnectProgressForTile({ connected: false, status: 'reconnecting', transport: 'tcp' }),
    ).toBeNull();
  });

  it('uses the default budget for non-BLE transports', () => {
    expect(
      reconnectProgressForTile({
        connected: false,
        status: 'reconnecting',
        reconnectAttempt: 1,
        transport: 'tcp',
      }),
    ).toEqual({ attempt: 1, max: RF_MAX_RECONNECT_ATTEMPTS });
  });
});
