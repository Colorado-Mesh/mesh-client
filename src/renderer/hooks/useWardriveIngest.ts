import { useEffect, useRef } from 'react';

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
  const lastPointAt = useRef(0);
  const lastPacketAt = useRef(0);
  const lastPacketLen = useRef(0);
  const rawPacketCount = useDeviceStore((s) =>
    identityId ? (s.devices[identityId]?.rawPackets.length ?? 0) : 0,
  );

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

  useEffect(() => {
    if (!activeSessionId || !identityId) return;
    const len = rawPacketCount;
    if (len <= lastPacketLen.current) return;
    const packets = identityId
      ? (useDeviceStore.getState().devices[identityId]?.rawPackets ?? EMPTY_RAW_PACKETS)
      : EMPTY_RAW_PACKETS;
    const entry = packets[len - 1];
    if (!entry) return;
    lastPacketLen.current = len;
    const now = Date.now();
    if (now - lastPacketAt.current < PACKET_MIN_INTERVAL_MS) return;
    lastPacketAt.current = now;
    const lat = ourPosition?.lat;
    const lon = ourPosition?.lon;
    void window.electronAPI.wardrive
      .recordPacket({
        sessionId: activeSessionId,
        recordedAt: entry.ts || now,
        protocol,
        source: entry.viaMqtt ? 'mqtt' : 'rf',
        lat: Number.isFinite(lat) ? lat : null,
        lon: Number.isFinite(lon) ? lon : null,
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
  }, [activeSessionId, identityId, protocol, rawPacketCount, ourPosition]);
}
