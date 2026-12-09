// @vitest-environment jsdom
/**
 * Behavioral regression tests for RET-02 (top-level propagation_sync dispatch),
 * RET-03 (live selfLxmfHash/identityId refs in WS event & contact slice handling),
 * and RET-24 (clearGattBondRecoveryExclusive on disconnect, stop, and stale bond recovery).
 */
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Protocol } from '@/renderer/lib/protocols/Protocol';
import { reticulumHashToNodeId } from '@/renderer/lib/reticulum/destHash';
import * as fetchRecentInboundLxmf from '@/renderer/lib/reticulum/fetchRecentInboundLxmf';
import { resetReticulumManualStackStopSuppressForTests } from '@/renderer/lib/reticulum/reticulumManualStackStopSuppress';
import { useReticulumRuntime } from '@/renderer/runtime/useReticulumRuntime';
import { useIdentityStore } from '@/renderer/stores/identityStore';
import { useMessageStore } from '@/renderer/stores/messageStore';
import { useNodeStore } from '@/renderer/stores/nodeStore';
import { useReticulumIdentityStore } from '@/renderer/stores/reticulumIdentityStore';
import { useReticulumPeerStore } from '@/renderer/stores/reticulumPeerStore';
import { useReticulumPropagationStore } from '@/renderer/stores/reticulumPropagationStore';
import type { ReticulumSidecarEvent, ReticulumSidecarStatus } from '@/shared/reticulum-types';

vi.mock('@/renderer/lib/chatNotifications', () => ({
  playMessageNotification: vi.fn(),
}));

vi.mock('@/renderer/lib/reticulum/fetchRecentInboundLxmf', () => ({
  fetchRecentInboundLxmfDetailed: vi.fn().mockResolvedValue({ messages: [], ringLen: 0 }),
}));

vi.mock('@/renderer/lib/reticulum/useReticulumPropagationAutoSync', () => ({
  useReticulumPropagationAutoSync: () => {},
}));

vi.mock('@/renderer/components/Toast', () => ({
  pushAppToast: vi.fn(),
  useToast: () => ({ addToast: vi.fn() }),
}));

const SELF_HASH = '11'.repeat(16);
const PEER_HASH = '22'.repeat(16);

describe('useReticulumRuntime audit regressions (RET-02, RET-03, RET-24)', () => {
  let eventHandler: ((evt: ReticulumSidecarEvent) => void) | null = null;
  let statusHandler: ((status: ReticulumSidecarStatus) => void) | null = null;

  beforeEach(() => {
    resetReticulumManualStackStopSuppressForTests();
    eventHandler = null;
    statusHandler = null;
    useReticulumIdentityStore.getState().setIdentity(null);
    useReticulumPeerStore.getState().clearPeers();
    useReticulumPropagationStore.setState({
      sync: { active: false, progress: 0, message: null },
      lastSyncError: null,
    });
    const reticulumProtocol = { type: 'reticulum' } as unknown as Protocol;
    useIdentityStore.setState({
      identities: {
        'reticulum-slot-a': {
          id: 'reticulum-slot-a',
          protocol: reticulumProtocol,
          signature: 'slot-a',
          transports: [],
          displayName: 'Slot A',
          createdAt: 1,
          lastSeenAt: 1,
        },
        'reticulum-slot-b': {
          id: 'reticulum-slot-b',
          protocol: reticulumProtocol,
          signature: 'slot-b',
          transports: [],
          displayName: 'Slot B',
          createdAt: 2,
          lastSeenAt: 2,
        },
      },
      activeIdentityId: 'reticulum-slot-a',
    });
    useNodeStore.setState({ nodes: {} });
    useMessageStore.setState({ messages: {} });

    vi.mocked(fetchRecentInboundLxmf.fetchRecentInboundLxmfDetailed).mockClear();
    vi.mocked(window.electronAPI.clearGattBondRecoveryExclusive).mockClear();
    vi.mocked(window.electronAPI.releaseGattBleCentral).mockReset();
    vi.mocked(window.electronAPI.releaseGattBleCentral).mockResolvedValue(undefined);
    vi.mocked(window.electronAPI.reticulum.onEvent).mockImplementation((cb) => {
      eventHandler = cb;
      return () => {
        if (eventHandler === cb) eventHandler = null;
      };
    });
    vi.mocked(window.electronAPI.reticulum.onStatus).mockImplementation((cb) => {
      statusHandler = cb;
      return () => {
        if (statusHandler === cb) statusHandler = null;
      };
    });
    vi.mocked(window.electronAPI.reticulum.onVoiceAudio).mockImplementation(() => () => {});
    vi.mocked(window.electronAPI.reticulum.start).mockResolvedValue({
      running: true,
      port: 19437,
      pid: 1,
    });
    vi.mocked(window.electronAPI.reticulum.stop).mockResolvedValue(undefined);
    vi.mocked(window.electronAPI.reticulum.getStatus).mockResolvedValue({
      running: true,
      port: 19437,
      pid: 1,
      healthy: true,
    });
    vi.mocked(window.electronAPI.reticulum.proxyGet).mockImplementation((path: string) => {
      if (path === '/api/v1/identity/status') {
        return Promise.resolve({
          configured: true,
          identity_hash: 'aa'.repeat(16),
          lxmf_hash: SELF_HASH,
          display_name: 'SelfNode',
        });
      }
      if (path === '/api/v1/contacts') return Promise.resolve({ contacts: [] });
      if (path === '/api/v1/peers' || path.startsWith('/api/v1/peers?')) {
        return Promise.resolve({ peers: [] });
      }
      if (path === '/api/v1/nomadnetwork/nodes') return Promise.resolve({ nodes: [] });
      if (path === '/api/v1/interfaces') return Promise.resolve({ interfaces: [] });
      if (path === '/api/v1/packets') return Promise.resolve({ packets: [] });
      if (path === '/api/v1/diagnostics') return Promise.resolve({ interfaces: [] });
      if (path === '/api/v1/stack/settings') return Promise.resolve({ share_instance: false });
      return Promise.resolve({});
    });
  });

  afterEach(() => {
    vi.mocked(window.electronAPI.reticulum.onEvent).mockReset();
    vi.mocked(window.electronAPI.reticulum.onEvent).mockReturnValue(() => {});
    vi.mocked(window.electronAPI.reticulum.onStatus).mockReset();
    vi.mocked(window.electronAPI.reticulum.onStatus).mockReturnValue(() => {});
    vi.mocked(window.electronAPI.reticulum.onVoiceAudio).mockReset();
    vi.mocked(window.electronAPI.reticulum.onVoiceAudio).mockReturnValue(() => {});
    vi.mocked(window.electronAPI.reticulum.proxyGet).mockReset();
  });

  it('RET-02: top-level propagation_sync and propagation.sync_progress events update progress and trigger inbound catch-up', async () => {
    const { result, unmount } = renderHook(() => useReticulumRuntime());
    await act(async () => {
      await result.current.connect();
    });
    expect(eventHandler).toBeTruthy();

    vi.mocked(fetchRecentInboundLxmf.fetchRecentInboundLxmfDetailed).mockClear();

    act(() => {
      eventHandler!({
        type: 'propagation.sync_progress',
        payload: { active: true, progress: 50, message: null },
      });
    });
    expect(useReticulumPropagationStore.getState().sync).toMatchObject({
      active: true,
      progress: 50,
    });

    await act(async () => {
      eventHandler!({
        type: 'propagation_sync',
        payload: { active: false, progress: 100, message: null },
      });
      await Promise.resolve();
    });
    expect(useReticulumPropagationStore.getState().sync.active).toBe(false);
    expect(fetchRecentInboundLxmf.fetchRecentInboundLxmfDetailed).toHaveBeenCalled();
    unmount();
  });

  it('RET-03: preserves self node in nodeStore and routes WS LXMF events to the live identity after identity switch', async () => {
    const { result, unmount } = renderHook(() => useReticulumRuntime());
    await act(async () => {
      await result.current.connect();
    });
    expect(eventHandler).toBeTruthy();

    // Wait for background connect refreshContactsFromSidecar to finish and verify self node stays in nodeStore.
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    const selfNodeId = reticulumHashToNodeId(SELF_HASH);
    expect(useNodeStore.getState().nodes['reticulum-slot-a']?.[selfNodeId]).toBeDefined();

    // Switch active Reticulum identity slot WITHOUT reconnecting — WS handler must route to slot B.
    act(() => {
      useIdentityStore.setState({ activeIdentityId: 'reticulum-slot-b' });
    });

    await act(async () => {
      eventHandler!({
        type: 'lxmf_message',
        payload: {
          message_hash: 'aa'.repeat(16),
          sender_hash: PEER_HASH,
          destination_hash: SELF_HASH,
          text: 'hello slot b',
          timestamp: Date.now(),
          direction: 'inbound',
        },
      });
      await Promise.resolve();
    });

    expect(
      useMessageStore.getState().messages['reticulum-slot-b']?.['aa'.repeat(16)],
    ).toBeDefined();
    expect(
      useMessageStore.getState().messages['reticulum-slot-a']?.['aa'.repeat(16)],
    ).toBeUndefined();
    unmount();
  });

  it('RET-24: clears GATT bond recovery exclusive latch on disconnect and on stale releaseGattBleCentral completion', async () => {
    let resolveRelease!: () => void;
    vi.mocked(window.electronAPI.releaseGattBleCentral).mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveRelease = resolve;
        }),
    );

    const { result, unmount } = renderHook(() => useReticulumRuntime());
    await act(async () => {
      await result.current.connect();
    });
    expect(statusHandler).toBeTruthy();

    // Trigger bond recovery episode so releaseGattBleCentral is in flight.
    act(() => {
      statusHandler!({
        running: true,
        port: 19437,
        pid: 1,
        interfaceIssueAlert: {
          tcpConnectFailed: [],
          txQueueDrops: [],
          linkDeliveryTimeouts: [],
          bleBondRemoved: ['RNode BLE'],
          blePairingTimedOut: [],
          transportSaturatedCount: 0,
          slowTransportQueryCount: 0,
          suppressedCount: 0,
          lastAtMs: Date.now(),
        },
      });
    });
    expect(window.electronAPI.releaseGattBleCentral).toHaveBeenCalledTimes(1);

    // Disconnect while releaseGattBleCentral is still in flight.
    vi.mocked(window.electronAPI.clearGattBondRecoveryExclusive).mockClear();
    await act(async () => {
      await result.current.disconnect();
    });
    expect(window.electronAPI.clearGattBondRecoveryExclusive).toHaveBeenCalledTimes(1);

    // Late resolution of releaseGattBleCentral must ALSO call clearGattBondRecoveryExclusive.
    await act(async () => {
      resolveRelease();
      await Promise.resolve();
    });
    expect(window.electronAPI.clearGattBondRecoveryExclusive).toHaveBeenCalledTimes(2);
    unmount();
  });

  it('RET-24: stale bond-recovery completion does not clear exclusivity owned by a newer recovery episode', async () => {
    let resolveFirstRelease!: () => void;
    vi.mocked(window.electronAPI.releaseGattBleCentral)
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            resolveFirstRelease = resolve;
          }),
      )
      .mockImplementationOnce(() => new Promise<void>(() => {}));

    const { result, unmount } = renderHook(() => useReticulumRuntime());
    await act(async () => {
      await result.current.connect();
    });

    const bondRemovedStatus = {
      running: true,
      port: 19437,
      pid: 1,
      interfaceIssueAlert: {
        tcpConnectFailed: [],
        txQueueDrops: [],
        linkDeliveryTimeouts: [],
        bleBondRemoved: ['RNode BLE'],
        blePairingTimedOut: [],
        transportSaturatedCount: 0,
        slowTransportQueryCount: 0,
        suppressedCount: 0,
        lastAtMs: Date.now(),
      },
    };

    // Start recovery episode A.
    act(() => {
      statusHandler!(bondRemovedStatus);
    });
    // Clear alert so episode A is invalidated, then immediately start recovery episode B.
    act(() => {
      statusHandler!({ running: true, port: 19437, pid: 1 });
    });
    vi.mocked(window.electronAPI.clearGattBondRecoveryExclusive).mockClear();
    act(() => {
      statusHandler!(bondRemovedStatus);
    });
    expect(window.electronAPI.releaseGattBleCentral).toHaveBeenCalledTimes(2);

    // Episode A's release resolves late while Episode B owns the hold — must NOT clear B's exclusivity.
    await act(async () => {
      resolveFirstRelease();
      await Promise.resolve();
    });
    expect(window.electronAPI.clearGattBondRecoveryExclusive).not.toHaveBeenCalled();
    unmount();
  });

  it('discards inbound catch-up rows if the active identity changes while catch-up fetch is in flight', async () => {
    let resolveCatchUpFetch:
      | ((res: {
          messages: {
            message_hash: string;
            sender_hash: string;
            destination_hash: string;
            text: string;
            timestamp: number;
            direction: string;
          }[];
          ringLen: number;
        }) => void)
      | null = null;
    vi.mocked(fetchRecentInboundLxmf.fetchRecentInboundLxmfDetailed).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveCatchUpFetch = resolve;
        }),
    );

    const { result, unmount } = renderHook(() => useReticulumRuntime());
    await act(async () => {
      await result.current.connect();
    });
    expect(eventHandler).toBeTruthy();

    // Trigger propagation_sync completion which starts catchUpRecentInboundLxmf under slot A.
    act(() => {
      eventHandler!({
        type: 'propagation_sync',
        payload: { active: false, progress: 100, message: null },
      });
    });

    await waitFor(() => {
      expect(resolveCatchUpFetch).toBeTypeOf('function');
    });

    // Switch active identity to slot B while catch-up fetch is still in flight.
    act(() => {
      useIdentityStore.setState({ activeIdentityId: 'reticulum-slot-b' });
    });

    await act(async () => {
      resolveCatchUpFetch!({
        messages: [
          {
            message_hash: 'bb'.repeat(16),
            sender_hash: PEER_HASH,
            destination_hash: SELF_HASH,
            text: 'stale slot a row',
            timestamp: Date.now(),
            direction: 'inbound',
          },
        ],
        ringLen: 1,
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    // Row fetched for slot A must NEVER be stored under slot B.
    expect(
      useMessageStore.getState().messages['reticulum-slot-b']?.['bb'.repeat(16)],
    ).toBeUndefined();
    unmount();
  });
});
