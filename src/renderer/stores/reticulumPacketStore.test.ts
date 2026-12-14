import { beforeEach, describe, expect, it, vi } from 'vitest';

const proxyGet = vi.fn();
const proxyDelete = vi.fn();

vi.stubGlobal('window', {
  electronAPI: {
    reticulum: {
      proxyGet,
      proxyDelete,
    },
  },
});

import {
  resetReticulumPacketBatchForTests,
  RETICULUM_PACKET_RING_CAPACITY,
  useReticulumPacketStore,
} from './reticulumPacketStore';

describe('reticulumPacketStore', () => {
  beforeEach(() => {
    proxyGet.mockReset();
    proxyDelete.mockReset();
    resetReticulumPacketBatchForTests();
    useReticulumPacketStore.setState({ packets: [] });
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      cb(0);
      return 1;
    });
    vi.stubGlobal('cancelAnimationFrame', () => {});
  });

  it('trims ring buffer to capacity', () => {
    for (let i = 0; i < RETICULUM_PACKET_RING_CAPACITY + 5; i++) {
      useReticulumPacketStore.getState().appendPacket({
        ts: i,
        direction: 'rx',
        interfaceId: 1,
        interfaceName: 'tcp',
        raw: new Uint8Array([i & 0xff]),
      });
    }
    expect(useReticulumPacketStore.getState().packets).toHaveLength(RETICULUM_PACKET_RING_CAPACITY);
    expect(useReticulumPacketStore.getState().packets[0]?.ts).toBe(5);
  });

  it('hydrates from sidecar GET /api/v1/packets', async () => {
    proxyGet.mockResolvedValue({
      packets: [
        {
          ts: 1000,
          direction: 'rx',
          interface_id: 2,
          interface_name: 'rnode',
          raw_hex: '0102',
        },
      ],
    });
    await useReticulumPacketStore.getState().hydrateFromSidecar();
    expect(useReticulumPacketStore.getState().packets).toHaveLength(1);
    expect(useReticulumPacketStore.getState().packets[0]?.interfaceName).toBe('rnode');
  });

  it('replacePackets clears pending RAF batch to avoid hydrate duplicates', () => {
    const rafQueue: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });

    useReticulumPacketStore.getState().appendPacket({
      ts: 1,
      direction: 'rx',
      interfaceId: 1,
      interfaceName: 'tcp',
      raw: new Uint8Array([1]),
    });
    expect(rafQueue).toHaveLength(1);

    useReticulumPacketStore.getState().replacePackets([
      {
        ts: 2,
        direction: 'tx',
        interfaceId: 2,
        interfaceName: 'ble',
        raw: new Uint8Array([2]),
      },
    ]);
    // Flushing a stale RAF must not resurrect the pre-hydrate packet.
    rafQueue[0]?.(0);
    expect(useReticulumPacketStore.getState().packets).toHaveLength(1);
    expect(useReticulumPacketStore.getState().packets[0]?.ts).toBe(2);
  });

  it('caps pendingPackets when rAF is stalled and flushes newest ring', () => {
    const rafQueue: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });

    const total = RETICULUM_PACKET_RING_CAPACITY * 3 + 25;
    for (let i = 0; i < total; i += 1) {
      useReticulumPacketStore.getState().appendPacket({
        ts: i,
        direction: 'rx',
        interfaceId: 1,
        interfaceName: 'tcp',
        raw: new Uint8Array([i & 0xff]),
      });
    }
    expect(rafQueue).toHaveLength(1);
    rafQueue[0]?.(0);
    const packets = useReticulumPacketStore.getState().packets;
    expect(packets).toHaveLength(RETICULUM_PACKET_RING_CAPACITY);
    expect(packets[0]?.ts).toBe(total - RETICULUM_PACKET_RING_CAPACITY);
    expect(packets.at(-1)?.ts).toBe(total - 1);
  });

  it('uses setTimeout fallback when document.visibilityState is hidden', () => {
    vi.useFakeTimers();
    const rafSpy = vi.fn(() => 1);
    vi.stubGlobal('requestAnimationFrame', rafSpy);
    vi.stubGlobal('document', { visibilityState: 'hidden' });
    try {
      useReticulumPacketStore.getState().appendPacket({
        ts: 42,
        direction: 'rx',
        interfaceId: 1,
        interfaceName: 'tcp',
        raw: new Uint8Array([7]),
      });
      expect(rafSpy).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(useReticulumPacketStore.getState().packets).toHaveLength(1);
      expect(useReticulumPacketStore.getState().packets[0]?.ts).toBe(42);
    } finally {
      vi.unstubAllGlobals();
      vi.stubGlobal('window', {
        electronAPI: { reticulum: { proxyGet, proxyDelete } },
      });
      vi.useRealTimers();
    }
  });
});
