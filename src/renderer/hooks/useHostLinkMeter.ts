/* eslint-disable react-hooks/set-state-in-effect -- clear meter when inactive; async GATT/RTT probes update state */
import { useEffect, useState } from 'react';

import { appendHostLinkSample, type HostLinkPoint, type RingSample } from '../lib/charts';
import {
  type ConnectionLinkMeterKind,
  HOST_LINK_QUALITY_POLL_MS,
  isLiveTcpSession,
  isLiveUdpSession,
  probeHttpLinkRttMs,
  probeSessionMeter,
  probeUdpLinkMeter,
  rttToSignalLevel,
  type SignalBarLevel,
} from '../lib/hostLinkQuality';
import type { ConnectionStatus, ConnectionType, MeshProtocol } from '../lib/types';

export interface HostLinkMeterState {
  kind: ConnectionLinkMeterKind | null;
  rssi: number | null;
  rttMs: number | null;
  level: SignalBarLevel | null;
  /** Session series for the host-link chart. Empty when the meter is idle. */
  samples: RingSample<HostLinkPoint>[];
}

const IDLE: HostLinkMeterState = {
  kind: null,
  rssi: null,
  rttMs: null,
  level: null,
  samples: [],
};

function isConnectedStatus(status: ConnectionStatus): boolean {
  return (
    status === 'connected' ||
    status === 'configured' ||
    status === 'stale' ||
    status === 'reconnecting'
  );
}

/** Electron GATT session id for LoRa BLE host-link RSSI (not Reticulum). */
function gattBleRssiSessionId(
  protocol: MeshProtocol,
): 'meshtastic' | 'meshcore' | 'meshcom' | null {
  if (protocol === 'meshtastic' || protocol === 'meshcore' || protocol === 'meshcom') {
    return protocol;
  }
  return null;
}

/**
 * Host↔radio link meter state for Meshtastic / MeshCore / MeshCom Connection panels.
 * BLE (all platforms): sidecar GATT link RSSI.
 * Live TCP sessions: passive session meter. Meshtastic HTTP: `/json/report` RTT.
 */
export function useHostLinkMeter(opts: {
  protocol: MeshProtocol;
  connectionType: ConnectionType | null;
  status: ConnectionStatus;
  /** Active HTTP/TCP address (panel local state or last connection). */
  hostAddress: string | null | undefined;
  platform: NodeJS.Platform | null;
  /**
   * Last scan-time RSSI for the connected peripheral (CoreBluetooth often has no
   * live RSSI after connect — seed the meter until GATT emits).
   */
  bleSeedRssi?: number | null;
  /** Pause active RSSI / RTT polling while the panel is parked off-protocol or hidden. */
  enabled?: boolean;
}): HostLinkMeterState {
  const { protocol, connectionType, status, hostAddress, bleSeedRssi, enabled = true } = opts;
  const [rssi, setRssi] = useState<number | null>(null);
  const [rttMs, setRttMs] = useState<number | null>(null);
  const [gattRssiSeen, setGattRssiSeen] = useState(false);
  const [samples, setSamples] = useState<RingSample<HostLinkPoint>[]>([]);

  const active =
    enabled &&
    protocol !== 'reticulum' &&
    (isConnectedStatus(status) ||
      // DeviceConfiguring maps to connecting — still show BLE host RSSI while NodeDB dumps.
      (status === 'connecting' && connectionType === 'ble')) &&
    (connectionType === 'ble' ||
      connectionType === 'http' ||
      connectionType === 'tcp' ||
      connectionType === 'udp' ||
      connectionType === 'netconsole');

  const liveTcp = isLiveTcpSession(protocol, connectionType);
  const liveUdp = isLiveUdpSession(protocol, connectionType);
  const meshtasticHttp = protocol === 'meshtastic' && connectionType === 'http';
  const sampleKind: HostLinkPoint['kind'] | null = !active
    ? null
    : connectionType === 'ble'
      ? 'rssi'
      : 'rtt';

  // Drop the series when the meter goes idle or the unit changes (dBm vs ms).
  useEffect(() => {
    setSamples([]);
  }, [sampleKind]);

  // BLE RSSI via sidecar GATT
  useEffect(() => {
    if (!active || connectionType !== 'ble') {
      setRssi(null);
      setGattRssiSeen(false);
      return;
    }
    const sessionId = gattBleRssiSessionId(protocol);
    if (!sessionId) {
      setRssi(null);
      setGattRssiSeen(false);
      return;
    }
    setGattRssiSeen(false);
    if (bleSeedRssi != null && Number.isFinite(bleSeedRssi)) {
      setRssi(bleSeedRssi);
      setSamples((prev) => appendHostLinkSample(prev, { kind: 'rssi', value: bleSeedRssi }));
    }
    const unsub = window.electronAPI.onGattLinkRssi((payload) => {
      if (payload.sessionId !== sessionId) return;
      setGattRssiSeen(true);
      const next = payload.rssi != null && Number.isFinite(payload.rssi) ? payload.rssi : null;
      setRssi(next);
      if (next != null) {
        setSamples((prev) => appendHostLinkSample(prev, { kind: 'rssi', value: next }));
      }
    });
    return () => {
      unsub();
      setRssi(null);
      setGattRssiSeen(false);
    };
  }, [active, bleSeedRssi, connectionType, protocol, status]);

  // HTTP probe or live-TCP session meter
  useEffect(() => {
    if (!active || (!liveTcp && !liveUdp && !meshtasticHttp)) {
      setRttMs(null);
      return;
    }
    const httpAddress = hostAddress?.trim() ?? '';
    if (meshtasticHttp && !httpAddress) {
      setRttMs(null);
      return;
    }

    let cancelled = false;
    let probeGeneration = 0;
    let timer: ReturnType<typeof setInterval> | null = null;

    const run = async () => {
      probeGeneration += 1;
      const generation = probeGeneration;
      let next: number | null = null;
      if (
        liveTcp &&
        (protocol === 'meshtastic' || protocol === 'meshcore' || protocol === 'meshcom')
      ) {
        next = await probeSessionMeter(protocol);
      } else if (liveUdp) {
        next = await probeUdpLinkMeter();
      } else if (meshtasticHttp) {
        next = await probeHttpLinkRttMs(httpAddress);
      }
      if (!cancelled && generation === probeGeneration) {
        setRttMs(next);
        if (next != null && Number.isFinite(next)) {
          setSamples((prev) => appendHostLinkSample(prev, { kind: 'rtt', value: next }));
        }
      }
    };

    // Clear immediately on transport switch so a prior HTTP RTT cannot flash as TCP quality.
    setRttMs(null);
    void run();
    timer = setInterval(() => {
      void run();
    }, HOST_LINK_QUALITY_POLL_MS);

    return () => {
      cancelled = true;
      if (timer) clearInterval(timer);
      setRttMs(null);
    };
  }, [active, hostAddress, liveTcp, liveUdp, meshtasticHttp, protocol]);

  if (!active || !connectionType) return IDLE;

  if (connectionType === 'ble') {
    const displayRssi =
      rssi ??
      (!gattRssiSeen && bleSeedRssi != null && Number.isFinite(bleSeedRssi) ? bleSeedRssi : null);
    return { kind: 'ble-rssi', rssi: displayRssi, rttMs: null, level: null, samples };
  }

  if (
    connectionType === 'http' ||
    connectionType === 'tcp' ||
    connectionType === 'udp' ||
    connectionType === 'netconsole'
  ) {
    const level = rttMs != null ? rttToSignalLevel(rttMs) : null;
    return { kind: 'ip-rtt', rssi: null, rttMs, level, samples };
  }

  return IDLE;
}
