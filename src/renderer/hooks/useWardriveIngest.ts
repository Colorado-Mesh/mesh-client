import { useCallback, useEffect, useRef } from 'react';

import { logCaughtDebug } from '@/renderer/lib/caughtErrorPolicy';
import type { OurPosition } from '@/renderer/lib/gpsSource';
import type { RawPacketEntry } from '@/renderer/lib/protocols/Protocol';
import type { IdentityId } from '@/renderer/lib/types';
import { useDeviceStore } from '@/renderer/stores/deviceStore';
import { useWardriveStore } from '@/renderer/stores/wardriveStore';
import type { MeshProtocol } from '@/shared/meshProtocol';

const EMPTY_RAW_PACKETS: RawPacketEntry[] = [];

const POINT_MIN_INTERVAL_MS = 5_000;
const PACKET_MIN_INTERVAL_MS = 250;
/** recordPacket IPC calls per flush; the rest wait for the next flush. */
const PACKET_BATCH_MAX = 100;
/** Same cap as the raw packet buffer: older unsent packets are dropped past it. */
const PACKET_QUEUE_MAX = 2_500;

interface PacketMarker {
  identityId: IdentityId;
  sessionId: string;
  /** Newest buffer entry already queued (or present when logging began). */
  last: RawPacketEntry | null;
}

interface PendingPacket {
  sessionId: string;
  protocol: MeshProtocol;
  entry: RawPacketEntry;
  lat: number | null;
  lon: number | null;
}

export interface WardriveIngestProps {
  identityId: IdentityId | null;
  protocol: MeshProtocol;
  ourPosition: OurPosition | null;
}

/**
 * Records GPS track points and sniffer packets into the active wardrive session (IPC → SQLite).
 */
export function useWardriveIngest({
  identityId,
  protocol,
  ourPosition,
}: WardriveIngestProps): void {
  const activeSessionId = useWardriveStore((s) => s.activeSession?.id ?? null);
  const sessionIdentityId = useWardriveStore((s) => s.activeSession?.identityId ?? null);
  const sessionProtocol = useRef<{ sessionId: string; protocol: MeshProtocol } | null>(null);
  const lastPointAt = useRef(0);
  const lastPacketFlushAt = useRef(0);
  const packetFlushTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const packetMarker = useRef<PacketMarker | null>(null);
  const pendingPackets = useRef<PendingPacket[]>([]);
  const ourPositionRef = useRef(ourPosition);
  // The array reference changes on every append and clear, even once its length is capped.
  // Without an active session the stable empty array keeps App from re-rendering per packet.
  const rawPackets = useDeviceStore((s) =>
    identityId && activeSessionId
      ? (s.devices[identityId]?.rawPackets ?? EMPTY_RAW_PACKETS)
      : EMPTY_RAW_PACKETS,
  );

  useEffect(() => {
    ourPositionRef.current = ourPosition;
  }, [ourPosition]);

  const schedulePacketFlush = useCallback(() => {
    if (packetFlushTimer.current != null) return;
    const flush = (): void => {
      packetFlushTimer.current = null;
      const now = Date.now();
      lastPacketFlushAt.current = now;
      const batch = pendingPackets.current.splice(0, PACKET_BATCH_MAX);
      for (const pending of batch) recordPendingPacket(pending, now);
      if (pendingPackets.current.length > 0) {
        packetFlushTimer.current = setTimeout(flush, PACKET_MIN_INTERVAL_MS);
      }
    };
    const wait = PACKET_MIN_INTERVAL_MS - (Date.now() - lastPacketFlushAt.current);
    if (wait <= 0) flush();
    else packetFlushTimer.current = setTimeout(flush, wait);
  }, []);

  useEffect(() => {
    let cancelled = false;
    void window.electronAPI?.wardrive
      ?.getActive?.()
      .then((session) => {
        if (!cancelled) useWardriveStore.getState().setActiveSession(session);
      })
      .catch((e: unknown) => {
        logCaughtDebug('[useWardriveIngest] getActive', e);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!activeSessionId || !ourPosition) return;
    const now = Date.now();
    if (now - lastPointAt.current < POINT_MIN_INTERVAL_MS) return;
    if (!Number.isFinite(ourPosition.lat) || !Number.isFinite(ourPosition.lon)) return;
    lastPointAt.current = now;
    void window.electronAPI.wardrive
      .recordPoint({
        sessionId: activeSessionId,
        point: {
          recordedAt: now,
          lat: ourPosition.lat,
          lon: ourPosition.lon,
          altM: ourPosition.altitudeMeters ?? null,
          accuracyM: null,
        },
      })
      .catch((e: unknown) => {
        logCaughtDebug('[useWardriveIngest] recordPoint', e);
      });
  }, [activeSessionId, ourPosition]);

  // Packets: the raw buffer is capped (appendRawPacket keeps the newest 2,500), so its length stops
  // growing. Progress is tracked by the last entry seen instead, and every entry after it is
  // queued. The queue flushes at most every PACKET_MIN_INTERVAL_MS with a trailing timer, so a
  // burst is batched rather than dropped.
  useEffect(() => {
    if (!activeSessionId || !identityId) {
      packetMarker.current = null;
      pendingPackets.current = [];
      sessionProtocol.current = null;
      return;
    }
    // The session is bound to the radio that started it. Focused traffic from another
    // identity or protocol is not part of this drive.
    if (identityId !== sessionIdentityId) {
      // Drop the marker so returning to this radio does not backfill packets
      // heard while another identity was focused.
      packetMarker.current = null;
      return;
    }
    if (sessionProtocol.current?.sessionId !== activeSessionId) {
      sessionProtocol.current = { sessionId: activeSessionId, protocol };
    }
    if (protocol !== sessionProtocol.current.protocol) {
      packetMarker.current = null;
      return;
    }
    const marker = packetMarker.current;
    const tail = rawPackets.length > 0 ? rawPackets[rawPackets.length - 1] : null;
    if (marker?.identityId !== identityId || marker.sessionId !== activeSessionId) {
      // Session start or identity change: log only packets heard from now on.
      packetMarker.current = { identityId, sessionId: activeSessionId, last: tail };
      return;
    }
    if (tail === marker.last) return;
    // Not found means the buffer was cleared or rolled past the marker: everything is unseen.
    const seenAt = marker.last ? rawPackets.lastIndexOf(marker.last) : -1;
    const unseen = rawPackets.slice(seenAt + 1);
    marker.last = tail;
    if (unseen.length === 0) return;
    const lat = ourPositionRef.current?.lat;
    const lon = ourPositionRef.current?.lon;
    const queue = pendingPackets.current;
    for (const entry of unseen) {
      queue.push({
        sessionId: activeSessionId,
        protocol,
        entry,
        lat: Number.isFinite(lat) ? (lat ?? null) : null,
        lon: Number.isFinite(lon) ? (lon ?? null) : null,
      });
    }
    if (queue.length > PACKET_QUEUE_MAX) queue.splice(0, queue.length - PACKET_QUEUE_MAX);
    schedulePacketFlush();
  }, [activeSessionId, identityId, protocol, rawPackets, schedulePacketFlush, sessionIdentityId]);

  useEffect(
    () => () => {
      if (packetFlushTimer.current != null) clearTimeout(packetFlushTimer.current);
      packetFlushTimer.current = null;
    },
    [],
  );
}

function recordPendingPacket(pending: PendingPacket, now: number): void {
  const { entry } = pending;
  void window.electronAPI.wardrive
    .recordPacket({
      sessionId: pending.sessionId,
      recordedAt: entry.ts || now,
      protocol: pending.protocol,
      source: entry.viaMqtt ? 'mqtt' : 'rf',
      lat: pending.lat,
      lon: pending.lon,
      portLabel: entry.portLabel,
      fromNodeId: entry.fromNodeId,
      snr: entry.snr,
      rssi: entry.rssi,
      packetId: entry.packetId,
      hopsAway: entry.hopsAway,
      payloadPreview:
        entry.raw.length > 0
          ? Array.from(entry.raw.slice(0, 16))
              .map((b) => b.toString(16).padStart(2, '0'))
              .join('')
          : undefined,
    })
    .catch((e: unknown) => {
      logCaughtDebug('[useWardriveIngest] recordPacket', e);
    });
}
