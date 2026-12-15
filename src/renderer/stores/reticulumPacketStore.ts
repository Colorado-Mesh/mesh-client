import { create } from 'zustand';

import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';
import type { ReticulumRawPacketEntry } from '@/renderer/lib/rawPacketLogConstants';
import { reticulumWireRowToEntry } from '@/renderer/lib/reticulum/reticulumRawPacketLog';
import type { ReticulumWirePacketRow } from '@/shared/reticulum-types';

export const RETICULUM_PACKET_RING_CAPACITY = 500;

export interface ReticulumPacketStoreState {
  packets: ReticulumRawPacketEntry[];
  appendPacket: (entry: ReticulumRawPacketEntry) => void;
  replacePackets: (entries: ReticulumRawPacketEntry[]) => void;
  clearPackets: () => void;
  hydrateFromSidecar: () => Promise<void>;
  clearSidecarBuffer: () => Promise<void>;
}

function trimRingBuffer(entries: ReticulumRawPacketEntry[]): ReticulumRawPacketEntry[] {
  if (entries.length <= RETICULUM_PACKET_RING_CAPACITY) return entries;
  return entries.slice(-RETICULUM_PACKET_RING_CAPACITY);
}

let pendingPackets: ReticulumRawPacketEntry[] = [];
let packetFlushScheduled = false;
let packetRafId: number | null = null;
let packetTimerId: ReturnType<typeof setTimeout> | null = null;

function cancelScheduledPacketFlush(): void {
  packetFlushScheduled = false;
  if (packetRafId != null && typeof cancelAnimationFrame === 'function') {
    cancelAnimationFrame(packetRafId);
  }
  packetRafId = null;
  if (packetTimerId != null) {
    clearTimeout(packetTimerId);
    packetTimerId = null;
  }
}

function flushPendingPackets(): void {
  packetFlushScheduled = false;
  packetRafId = null;
  packetTimerId = null;
  if (pendingPackets.length === 0) return;
  const batch = pendingPackets;
  pendingPackets = [];
  useReticulumPacketStore.setState((s) => ({
    packets: trimRingBuffer([...s.packets, ...batch]),
  }));
}

/** Count-only pending batch sizes for memory gauges. */
export function getReticulumPacketPendingSnapshot(): {
  pendingPackets: number;
  pendingPacketBytes: number;
} {
  let pendingPacketBytes = 0;
  for (const entry of pendingPackets) pendingPacketBytes += entry.raw.byteLength;
  return { pendingPackets: pendingPackets.length, pendingPacketBytes };
}

export function resetReticulumPacketBatchForTests(): void {
  pendingPackets = [];
  cancelScheduledPacketFlush();
}

export const useReticulumPacketStore = create<ReticulumPacketStoreState>((set, get) => ({
  packets: [],

  appendPacket: (entry) => {
    pendingPackets.push(entry);
    // Bound pending queue even if rAF or timers stall (e.g. minimized/occluded Windows tray window).
    if (pendingPackets.length > RETICULUM_PACKET_RING_CAPACITY * 2) {
      pendingPackets = pendingPackets.slice(-RETICULUM_PACKET_RING_CAPACITY);
    }
    if (packetFlushScheduled) return;
    packetFlushScheduled = true;
    const isHidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
    if (!isHidden && typeof requestAnimationFrame === 'function') {
      packetRafId = requestAnimationFrame(() => {
        flushPendingPackets();
      });
    } else if (typeof setTimeout === 'function') {
      packetTimerId = setTimeout(() => {
        flushPendingPackets();
      }, 0);
    } else {
      flushPendingPackets();
    }
  },

  replacePackets: (entries) => {
    // Drop RAF-batched WS packets so hydration does not duplicate snapshot rows.
    pendingPackets = [];
    cancelScheduledPacketFlush();
    set({ packets: trimRingBuffer(entries) });
  },

  clearPackets: () => {
    pendingPackets = [];
    cancelScheduledPacketFlush();
    set({ packets: [] });
  },

  hydrateFromSidecar: async () => {
    try {
      const body = (await window.electronAPI.reticulum.proxyGet('/api/v1/packets?limit=500')) as {
        packets?: ReticulumWirePacketRow[];
      };
      const entries = (body.packets ?? []).map(reticulumWireRowToEntry);
      get().replacePackets(entries);
    } catch (e) {
      console.debug('[reticulumPacketStore] hydrate ' + errLikeToLogString(e));
    }
  },

  clearSidecarBuffer: async () => {
    get().clearPackets();
    try {
      await window.electronAPI.reticulum.proxyDelete('/api/v1/packets');
    } catch (e) {
      console.debug('[reticulumPacketStore] clear sidecar ' + errLikeToLogString(e));
    }
  },
}));
