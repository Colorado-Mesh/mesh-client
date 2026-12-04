import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { RawPacketEntry } from '@/renderer/lib/protocols/Protocol';
import type { IdentityId } from '@/renderer/lib/types';
import { appendRawPacket, useDeviceStore } from '@/renderer/stores/deviceStore';
import { useWardriveStore } from '@/renderer/stores/wardriveStore';
import type { WardriveSessionSummary } from '@/shared/hobbyistGapsContracts';

import { useWardriveIngest } from './useWardriveIngest';

const SESSION: WardriveSessionSummary = {
  id: 'wd-test',
  identityId: 'id-a',
  label: 'Drive',
  startedAt: 1,
  endedAt: null,
  packetCount: 0,
  nodeCount: 0,
  rfCount: 0,
  mqttCount: 0,
};

const ID_A = 'id-a' as IdentityId;
const ID_B = 'id-b' as IdentityId;
const RAW_BUFFER_MAX = 2500;

let seq = 0;
function packet(fromNodeId: number): RawPacketEntry {
  seq += 1;
  return {
    ts: 1_000_000 + seq,
    snr: 5,
    rssi: -90,
    raw: new Uint8Array([seq & 0xff]),
    fromNodeId,
    portLabel: 'TEXT',
    viaMqtt: false,
    packetId: seq,
  };
}

function recordedFromIds(): (number | null | undefined)[] {
  return vi.mocked(window.electronAPI.wardrive.recordPacket).mock.calls.map((c) => c[0].fromNodeId);
}

async function mountIngest(identityId: IdentityId = ID_A) {
  const hook = renderHook(
    (props: { identityId: IdentityId }) => {
      useWardriveIngest({
        identityId: props.identityId,
        protocol: 'meshtastic',
        ourPosition: null,
      });
    },
    { initialProps: { identityId } },
  );
  // Let the mount-time getActive resolve before the test appends packets.
  await act(async () => {
    await Promise.resolve();
  });
  return hook;
}

describe('useWardriveIngest packet logging', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    seq = 0;
    useDeviceStore.setState({ devices: {} });
    useWardriveStore.setState({ activeSession: SESSION });
    vi.mocked(window.electronAPI.wardrive.getActive).mockResolvedValue(SESSION);
    vi.mocked(window.electronAPI.wardrive.recordPacket).mockClear();
    vi.mocked(window.electronAPI.wardrive.recordPacket).mockResolvedValue({ ok: true });
  });

  afterEach(() => {
    vi.useRealTimers();
    useWardriveStore.setState({ activeSession: null });
  });

  it('keeps logging once the raw packet buffer is full', async () => {
    for (let i = 0; i < RAW_BUFFER_MAX; i += 1) appendRawPacket(ID_A, packet(1));
    await mountIngest();
    act(() => {
      appendRawPacket(ID_A, packet(42));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(useDeviceStore.getState().devices[ID_A]?.rawPackets).toHaveLength(RAW_BUFFER_MAX);
    expect(recordedFromIds()).toEqual([42]);
    act(() => {
      appendRawPacket(ID_A, packet(43));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(recordedFromIds()).toEqual([42, 43]);
  });

  it('does not backfill packets heard before the session was being logged', async () => {
    appendRawPacket(ID_A, packet(1));
    appendRawPacket(ID_A, packet(2));
    await mountIngest();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(recordedFromIds()).toEqual([]);
  });

  it('records every packet of a burst inside the throttle window', async () => {
    await mountIngest();
    act(() => {
      appendRawPacket(ID_A, packet(10));
    });
    act(() => {
      appendRawPacket(ID_A, packet(11));
      appendRawPacket(ID_A, packet(12));
    });
    act(() => {
      appendRawPacket(ID_A, packet(13));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(recordedFromIds()).toEqual([10, 11, 12, 13]);
  });

  it('keeps logging after the buffer is cleared', async () => {
    appendRawPacket(ID_A, packet(1));
    await mountIngest();
    act(() => {
      useDeviceStore.setState((s) => ({
        devices: { ...s.devices, [ID_A]: { ...s.devices[ID_A], rawPackets: [] } },
      }));
    });
    act(() => {
      appendRawPacket(ID_A, packet(20));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(recordedFromIds()).toEqual([20]);
  });

  it('does not record a focused radio that is not the session identity', async () => {
    appendRawPacket(ID_B, packet(30));
    const hook = await mountIngest(ID_A);
    hook.rerender({ identityId: ID_B });
    act(() => {
      appendRawPacket(ID_A, packet(33));
      appendRawPacket(ID_B, packet(31));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(recordedFromIds()).toEqual([]);
    hook.rerender({ identityId: ID_A });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(recordedFromIds()).toEqual([]);
    act(() => {
      appendRawPacket(ID_A, packet(32));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(recordedFromIds()).toEqual([32]);
  });

  it('does not re-render on packets while no session is active', async () => {
    useWardriveStore.setState({ activeSession: null });
    vi.mocked(window.electronAPI.wardrive.getActive).mockResolvedValue(null);
    let renders = 0;
    renderHook(() => {
      renders += 1;
      useWardriveIngest({ identityId: ID_A, protocol: 'meshtastic', ourPosition: null });
    });
    await act(async () => {
      await Promise.resolve();
    });
    const before = renders;
    act(() => {
      appendRawPacket(ID_A, packet(60));
      appendRawPacket(ID_A, packet(61));
    });
    expect(renders).toBe(before);
  });

  it('does not record after the focused protocol leaves the one captured at session start', async () => {
    const hook = renderHook(
      (props: { protocol: 'meshtastic' | 'meshcore' }) => {
        useWardriveIngest({ identityId: ID_A, protocol: props.protocol, ourPosition: null });
      },
      { initialProps: { protocol: 'meshtastic' as 'meshtastic' | 'meshcore' } },
    );
    await act(async () => {
      await Promise.resolve();
    });
    hook.rerender({ protocol: 'meshcore' });
    act(() => {
      appendRawPacket(ID_A, packet(70));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(recordedFromIds()).toEqual([]);
    hook.rerender({ protocol: 'meshtastic' });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(recordedFromIds()).toEqual([]);
    act(() => {
      appendRawPacket(ID_A, packet(71));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(recordedFromIds()).toEqual([71]);
  });

  it('stops logging when the session ends', async () => {
    await mountIngest();
    act(() => {
      useWardriveStore.setState({ activeSession: null });
    });
    act(() => {
      appendRawPacket(ID_A, packet(50));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(recordedFromIds()).toEqual([]);
  });
});
