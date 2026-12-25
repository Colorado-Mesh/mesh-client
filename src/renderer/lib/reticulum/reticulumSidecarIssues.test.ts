import { describe, expect, it } from 'vitest';

import type { ReticulumInterfaceIssueAlert } from '@/shared/reticulum-types';

import {
  countSidecarInterfaceIssues,
  reticulumSidecarProblemNeedsAttention,
} from './reticulumSidecarIssues';

function alert(
  overrides: Partial<ReticulumInterfaceIssueAlert> = {},
): ReticulumInterfaceIssueAlert {
  return {
    tcpConnectFailed: [],
    txQueueDrops: [],
    linkDeliveryTimeouts: [],
    bleBondRemoved: [],
    blePairingTimedOut: [],
    transportSaturatedCount: 0,
    slowTransportQueryCount: 0,
    suppressedCount: 0,
    lastAtMs: 0,
    ...overrides,
  };
}

describe('countSidecarInterfaceIssues', () => {
  it('is zero for an empty alert', () => {
    expect(countSidecarInterfaceIssues(alert())).toBe(0);
  });

  it('counts every stack-health issue but not per-peer link timeouts', () => {
    expect(
      countSidecarInterfaceIssues(
        alert({
          tcpConnectFailed: ['hub-a'],
          tcpResetByPeer: ['hub-b'],
          tcpReadEof: ['hub-c'],
          txQueueDrops: [{ name: 'rnode', dropCount: 4 }],
          bleBondRemoved: ['ble-1'],
          blePairingTimedOut: ['ble-2'],
          transportSaturatedCount: 3,
          slowTransportQueryCount: 2,
          linkDeliveryTimeouts: [{ destinationHash: 'a'.repeat(32), count: 9 }],
        }),
      ),
    ).toBe(8);
  });

  it('skips issues named after interfaces outside the enabled scope', () => {
    const a = alert({
      tcpConnectFailed: ['hub-a', 'disabled-hub'],
      txQueueDrops: [{ name: 'disabled-rnode', dropCount: 1 }],
      transportSaturatedCount: 1,
    });
    expect(countSidecarInterfaceIssues(a, new Set(['hub-a']))).toBe(2);
  });
});

describe('reticulumSidecarProblemNeedsAttention', () => {
  const interfaces = [
    { name: 'hub-a', enabled: true },
    { name: 'hub-off', enabled: false },
  ];

  it('is false with no alert and no conflict', () => {
    expect(
      reticulumSidecarProblemNeedsAttention({
        alert: null,
        interfaces,
        sharedInstanceConflict: null,
      }),
    ).toBe(false);
  });

  it('is true for a shared-instance conflict, even with no sidecar alert', () => {
    expect(
      reticulumSidecarProblemNeedsAttention({
        alert: undefined,
        interfaces,
        sharedInstanceConflict: '127.0.0.1:37428',
      }),
    ).toBe(true);
  });

  it('is true for a sidecar issue on an enabled interface and clears when it is gone', () => {
    const withIssue = alert({ tcpConnectFailed: ['hub-a'] });
    expect(
      reticulumSidecarProblemNeedsAttention({
        alert: withIssue,
        interfaces,
        sharedInstanceConflict: null,
      }),
    ).toBe(true);
    expect(
      reticulumSidecarProblemNeedsAttention({
        alert: alert(),
        interfaces,
        sharedInstanceConflict: null,
      }),
    ).toBe(false);
  });

  it('ignores a sidecar issue that only names a disabled interface', () => {
    expect(
      reticulumSidecarProblemNeedsAttention({
        alert: alert({ tcpConnectFailed: ['hub-off'] }),
        interfaces,
        sharedInstanceConflict: null,
      }),
    ).toBe(false);
  });

  it('ignores transient TCP latches when the online observation is at least as recent as the fault', () => {
    expect(
      reticulumSidecarProblemNeedsAttention({
        alert: alert({
          tcpConnectFailed: ['hub-a'],
          tcpResetByPeer: ['hub-a'],
          tcpReadEof: ['hub-a'],
          lastAtMs: 1_000,
        }),
        interfaces: [{ name: 'hub-a', enabled: true, status: 'up' }],
        observedAtMs: 1_000,
        sharedInstanceConflict: null,
      }),
    ).toBe(false);
  });

  it('keeps TCP latches when the online observation is older than the fault', () => {
    expect(
      reticulumSidecarProblemNeedsAttention({
        alert: alert({
          tcpConnectFailed: ['hub-a'],
          tcpResetByPeer: ['hub-a'],
          tcpReadEof: ['hub-a'],
          lastAtMs: 2_000,
        }),
        interfaces: [{ name: 'hub-a', enabled: true, status: 'up' }],
        observedAtMs: 1_500,
        sharedInstanceConflict: null,
      }),
    ).toBe(true);
  });

  it('keeps TCP latches when observation freshness is unavailable', () => {
    expect(
      reticulumSidecarProblemNeedsAttention({
        alert: alert({
          tcpConnectFailed: ['hub-a'],
          lastAtMs: 1_000,
        }),
        interfaces: [{ name: 'hub-a', enabled: true, status: 'up' }],
        observedAtMs: null,
        sharedInstanceConflict: null,
      }),
    ).toBe(true);
  });

  it('keeps TCP latches for an enabled interface that is still down', () => {
    expect(
      reticulumSidecarProblemNeedsAttention({
        alert: alert({ tcpReadEof: ['hub-a'] }),
        interfaces: [{ name: 'hub-a', enabled: true, status: 'down' }],
        sharedInstanceConflict: null,
      }),
    ).toBe(true);
  });

  it('still counts non-TCP issues while a hub is online', () => {
    expect(
      reticulumSidecarProblemNeedsAttention({
        alert: alert({
          tcpReadEof: ['hub-a'],
          txQueueDrops: [{ name: 'hub-a', dropCount: 2 }],
        }),
        interfaces: [{ name: 'hub-a', enabled: true, status: 'connected' }],
        sharedInstanceConflict: null,
      }),
    ).toBe(true);
  });

  it('applies no scoping before interface config has hydrated', () => {
    expect(
      reticulumSidecarProblemNeedsAttention({
        alert: alert({ tcpConnectFailed: ['hub-off'] }),
        interfaces: [],
        sharedInstanceConflict: null,
      }),
    ).toBe(true);
  });
});
