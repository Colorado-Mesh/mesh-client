/* eslint-disable react-hooks/refs, @typescript-eslint/require-await, @typescript-eslint/no-unnecessary-type-assertion -- Runtime session pattern matches useMeshtasticRuntime (ref latch + ProtocolRuntime casts). */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useToast } from '../components/Toast';
import {
  type MeshcomDeviceCommandsActions,
  useMeshcomDeviceCommands,
} from '../hooks/meshcom/useMeshcomDeviceCommands';
import { getAppSettingsRaw } from '../lib/appSettingsStorage';
import {
  createBleReconnectExhaustLatch,
  shouldSkipBleReconnectAfterExhaustion,
} from '../lib/bleReconnectExhaustLatch';
import { reconnectBleWithScan } from '../lib/bleReconnectHelper';
import { attachTypedPacketListener } from '../lib/drivers/attachTypedPacketListener';
import { connectionDriver } from '../lib/drivers/ConnectionDriver';
import { errLikeToLogString } from '../lib/errLikeToLogString';
import {
  isLowAccuracyPosition,
  type OurPosition,
  readStoredStaticGps,
  resolveOurPosition,
} from '../lib/gpsSource';
import { hydrateIdentityStoresFromDb } from '../lib/hydrateIdentityStoresFromDb';
import { getIdentityNodeMap } from '../lib/identityStoreReads';
import {
  rehydrateMeshcomConnectionParamsFromStorage,
  resolveLastSerialPortId,
  saveLastConnection,
} from '../lib/lastConnectionStorage';
import { canTransmitLocation } from '../lib/locationTransmit';
import { runLoraRfReconnectAttempt } from '../lib/loraRfReconnectAttempt';
import { applyMeshcomMheardStations } from '../lib/meshcom/applyMeshcomMheardStations';
import { meshcomCallForNodeId, registerMeshcomCallsign } from '../lib/meshcom/meshcomCallRegistry';
import { normalizeMeshcomCallsign } from '../lib/meshcom/meshcomCallsign';
import { resolveMeshcomContactIdentity } from '../lib/meshcom/meshcomContactIdentity';
import { parseMeshcomContactsImport } from '../lib/meshcom/meshcomContactImport';
import type { MeshcomDeviceSettingsSnapshot } from '../lib/meshcom/meshcomDeviceSettings';
import { meshcomHwLabel } from '../lib/meshcom/meshcomHwIds';
import { isMeshcomLinkUsable } from '../lib/meshcom/meshcomLinkUsable';
import {
  clearMeshcomLocallyDeletedContact,
  markMeshcomLocallyDeletedContact,
} from '../lib/meshcom/meshcomLocallyDeletedContacts';
import {
  loadMeshcomOperatorCallsign,
  saveMeshcomOperatorCallsign,
} from '../lib/meshcom/meshcomOperatorCallsign';
import { meshcomPersistIdentityId } from '../lib/meshcom/meshcomPersistIdentity';
import {
  attachMeshcomRawPacketSideEffects,
  clearMeshcomRawPacketPending,
} from '../lib/meshcom/meshcomRawPacketSideEffects';
import { attachMeshcomRoutingAckSideEffects } from '../lib/meshcom/meshcomRoutingAckSideEffects';
import {
  applyMeshcomSelfCallsign,
  meshcomCallsignFromDeviceHandle,
} from '../lib/meshcom/meshcomSelfCallsign';
import { openedMeshcomSerialPort, releaseMeshcomOpen } from '../lib/meshcom/meshcomSupersededOpen';
import { consumeMqttUserDisconnect } from '../lib/mqttDisconnectIntent';
import { lastHeardToUnixSeconds } from '../lib/nodeStatus';
import { getOfflineIdentityIdForProtocol } from '../lib/offlineProtocolIdentities';
import { publishOurPositionReference } from '../lib/ourPositionReference';
import { parseStoredJson } from '../lib/parseStoredJson';
import {
  consumeProtocolSerialAutoConnectOpenGuard,
  isProtocolSerialAutoConnectOpenRejected,
} from '../lib/protocolRfAutoConnectGate';
import {
  closeMeshcomSerialConnection,
  isMeshcomSerialNeedsReselectError,
} from '../lib/protocols/meshcom/MeshComTransport';
import type { MeshComDeviceHandle } from '../lib/protocols/MeshComProtocol';
import { ensureMeshcomProtocolLoaded } from '../lib/protocols/meshcomProtocolLoader';
import { readRadioSelfPosition } from '../lib/radioSelfPosition';
import type { MeshcomRawPacketEntry } from '../lib/rawPacketLogConstants';
import { createRfReconnectController } from '../lib/rfReconnectController';
import { shouldPreferStaticOverDeviceGps } from '../lib/savedLocations';
import { isSerialPostWakeUntrusted, noteSerialDeliveryFailure } from '../lib/serialDeliveryHealth';
import {
  beginSerialPostWakeUntrustedWindow,
  runSerialDeliveryProbe,
  serialDeadThresholdMs,
} from '../lib/serialDeliveryProbe';
import { registerMeshcomSerialDisconnectTarget } from '../lib/serialDisconnectRouter';
import {
  captureSerialIdentityForRediscovery,
  startSerialBackoffNudge,
  startSerialRediscovery,
} from '../lib/serialPortAutoRediscovery';
import {
  forgetLentPort,
  forgetLostSerialPort,
  getSerialOpenHold,
  noteConnectFailed,
  noteDisconnected,
  releasePublishedSerialOpenHold,
  releasePublishedSerialOpenHoldIfMatch,
} from '../lib/serialPortClaim';
import {
  escalateSerialReconnectExhaustion,
  SERIAL_STALE_THRESHOLD_MS,
  SERIAL_WATCHDOG_INTERVAL_MS,
} from '../lib/serialPortRecovery';
import { persistSerialPortIdentity } from '../lib/serialPortSignature';
import { MAX_TELEMETRY_POINTS } from '../lib/sessionMemoryCaps';
import {
  type MeshcomRfTransportType,
  registerMeshcomSession,
} from '../lib/sessions/meshcomSession';
import { getStoredMeshProtocol } from '../lib/storedMeshProtocol';
import {
  messageRecordsToChatMessages,
  nodeRecordBucketToMeshNodeMap,
} from '../lib/storeRecordAdapters';
import { MESHCOM_SERIAL_POST_WAKE_PROBE_TIMEOUT_MS } from '../lib/timeConstants';
import type {
  ConnectionType,
  DeviceState,
  EnvironmentTelemetryPoint,
  IdentityId,
  MQTTStatus,
  TelemetryPoint,
} from '../lib/types';
import { getConnection, setConnection } from '../stores/connectionStore';
import {
  recordEnvironmentReading,
  subscribeEnvironmentHistoryCleared,
} from '../stores/environmentTelemetryStore';
import { useMessageStore } from '../stores/messageStore';
import { mirrorMqttStatusForProtocol } from '../stores/mqttConnectionMirror';
import {
  type NodeRecord,
  patchNodeFavorited,
  removeNode,
  upsertNodeRecord,
  useNodeStore,
} from '../stores/nodeStore';
import type { ProtocolRuntime } from './protocolRuntime';

function meshcomFavoriteSeedName(existing: NodeRecord | undefined, callsign?: string): string {
  return (
    normalizeMeshcomCallsign(existing?.longName ?? '') ||
    callsign ||
    normalizeMeshcomCallsign(existing?.shortName ?? '')
  );
}

function seedMeshcomFavoriteNode(
  identityId: IdentityId,
  nodeId: number,
  favorited: boolean,
  existing: NodeRecord | undefined,
  seedName: string,
): void {
  upsertNodeRecord(identityId, {
    nodeId,
    longName: existing?.longName || seedName || undefined,
    shortName: existing?.shortName || (seedName ? seedName.slice(0, 4) : undefined),
    lastHeardAt: existing?.lastHeardAt,
    latitude: existing?.latitude,
    longitude: existing?.longitude,
    batteryLevel: existing?.batteryLevel,
    favorited,
  });
}

function isMeshcomAutoSettimeEnabled(): boolean {
  const parsed = parseStoredJson<{ meshcomAutoSettime?: unknown }>(
    getAppSettingsRaw(),
    'useMeshcomRuntime autoSettime',
  );
  return parsed?.meshcomAutoSettime === true;
}

const INITIAL_STATE: DeviceState = {
  status: 'disconnected',
  myNodeNum: 0,
  connectionType: null,
  serialNeedsReselect: false,
};

/** RF connection params the MeshCom reconnect runner reads (rehydrated from storage on loss). */
interface MeshcomRfConnectionParams {
  rfType: MeshcomRfTransportType;
  httpAddress?: string;
  blePeripheralId?: string;
  serialPortId?: string | null;
}

const asyncNoop = async (): Promise<void> => {};

/** MeshCom has no tapback/reaction payload on the wire; the UI disables React with this reason. */
const unsupportedMeshcomReaction = async (): Promise<void> => {
  throw new Error('chatPanel.sendErrors.meshcomReactionUnsupported');
};

function toUiConnectionType(type: MeshcomRfTransportType): ConnectionType {
  return type;
}

function resolveHost(httpAddress?: string): string {
  const trimmed = httpAddress?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : '127.0.0.1';
}

/** Persist the opened Web Serial port as MeshCom last-connection; return its id for reconnect. */
function persistOpenedMeshcomSerialPort(
  handle: unknown,
  fallbackPortId?: string | null,
): string | undefined {
  const port = openedMeshcomSerialPort(handle);
  const openedId = (port as (SerialPort & { portId?: string }) | null)?.portId?.trim() || null;
  if (openedId) {
    saveLastConnection('meshcom', { type: 'serial', serialPortId: openedId });
    return openedId;
  }
  return resolveLastSerialPortId('meshcom') ?? fallbackPortId ?? undefined;
}

/**
 * MeshCom runtime — session registration, transport open, ingest, reconnect, power resume.
 * Transport createDevice / EXTUDP decode wiring continues with the parallel transport agent.
 */
export function useMeshcomRuntime(): ProtocolRuntime & {
  deviceCommands: MeshcomDeviceCommandsActions;
  refreshOurPosition: () => Promise<OurPosition | null>;
  setOwner: (opts: { longName: string; shortName: string; isLicensed: boolean }) => Promise<void>;
  sendPositionToDevice: (lat: number, lon: number, alt?: number) => Promise<void>;
  importContacts: () => Promise<{ imported: number; skipped: number; errors: string[] }>;
  /** On-demand `--mheard` for node detail / peer graph (Serial/BLE/NET Console). */
  requestMeshcomMheard: (_nodeId: number) => Promise<void>;
} {
  const { t } = useTranslation();
  const { addToast } = useToast();
  const offlineIdentityId = getOfflineIdentityIdForProtocol('meshcom');

  useEffect(() => {
    void window.electronAPI.db.getMeshcomDbDegraded().then((status) => {
      if (status.degraded) {
        addToast(t('meshcom.dbStorageDegraded'), 'warning');
      }
    });
  }, [addToast, t]);
  const [state, setState] = useState<DeviceState>(INITIAL_STATE);
  const [ourPosition, setOurPosition] = useState<OurPosition | null>(null);
  const [gpsLoading, setGpsLoading] = useState(false);
  const [deviceOwner, setDeviceOwner] = useState<{
    longName: string;
    shortName: string;
    isLicensed: boolean;
  } | null>(null);
  const [telemetry, setTelemetry] = useState<TelemetryPoint[]>([]);
  const [signalTelemetry, setSignalTelemetry] = useState<TelemetryPoint[]>([]);
  const [environmentTelemetry, setEnvironmentTelemetry] = useState<EnvironmentTelemetryPoint[]>([]);
  useEffect(
    () =>
      subscribeEnvironmentHistoryCleared(() => {
        setEnvironmentTelemetry([]);
      }),
    [],
  );
  const [rawPackets, setRawPackets] = useState<MeshcomRawPacketEntry[]>([]);
  const rawPacketsRef = useRef<MeshcomRawPacketEntry[]>([]);
  const [mqttStatus, setMqttStatus] = useState<MQTTStatus>('disconnected');
  const [mqttConnectionLoss, setMqttConnectionLoss] = useState(false);
  const mqttStatusRef = useRef<MQTTStatus>('disconnected');
  const identityIdRef = useRef<IdentityId>(offlineIdentityId);
  const driverIdentityIdRef = useRef<IdentityId | null>(null);
  const ingestDetachRef = useRef<(() => void) | null>(null);
  const ingestAttachGenerationRef = useRef(0);
  const telemetryDetachRef = useRef<(() => void) | null>(null);
  const explicitDisconnectRef = useRef(false);
  const connectionParamsRef = useRef<MeshcomRfConnectionParams | null>(null);
  const reconnectAttemptRef = useRef(0);
  const isReconnectingRef = useRef(false);
  /**
   * The generation of the reconnect attempt that is inside openMeshComTransport / attach (shared
   * connectInFlight), else null. A newer connect can replace that attempt while it still scans.
   */
  const reconnectOpeningGenerationRef = useRef<number | null>(null);
  /** Reconnect attempt was requested while an open was in flight; flushed when it settles. */
  const deferredReconnectRef = useRef(false);
  /** BLE exhaust latch: cleared by user connect, power resume, or a successful reconnect. */
  const meshcomBleReconnectExhaustedRef = useRef(createBleReconnectExhaustLatch());
  const serialRediscoveryStopRef = useRef<(() => void) | null>(null);
  /** Serial port of the live session (connect, auto-connect, or reconnect); exhaustion captures it. */
  const lastOpenedSerialPortRef = useRef<SerialPort | null>(null);
  const attemptMeshcomReconnectRef = useRef<() => Promise<void>>(async () => {});
  const scheduleMeshcomReconnectAttemptRef = useRef<() => void>(() => {});
  /** Live RF transport slot to retire on BLE reconnect before opening a replacement. */
  const lastRfTransportIdRef = useRef<string | null>(null);
  /** The generation of the connect the user or the app started, until its link is open. */
  const connectOpeningGenerationRef = useRef<number | null>(null);
  const serialNeedsReselectRef = useRef(false);
  /** Bumped to invalidate in-flight opens so a failed open cannot tear down a newer session. */
  const rfOpenGenerationRef = useRef(0);
  const rfReconnectRef = useRef(
    createRfReconnectController({ logTag: 'useMeshcomRuntime', protocol: 'meshcom' }),
  );
  const handleConnectionLostRef = useRef<() => void>(() => {});
  const refreshOurPositionGenerationRef = useRef(0);
  const refreshOurPositionRef = useRef<() => Promise<OurPosition | null>>(async () => null);

  const resolveIdentityId = useCallback(
    (): IdentityId => identityIdRef.current || offlineIdentityId,
    [offlineIdentityId],
  );

  /** The radio in use. Its identity can still list a replaced or lost link, and lists it first. */
  const currentHandle = useCallback((): MeshComDeviceHandle | null => {
    const transportId = lastRfTransportIdRef.current;
    const slot = transportId ? connectionDriver.getSlot(transportId) : undefined;
    const handle = slot?.handle ?? connectionDriver.getHandle(resolveIdentityId());
    return handle as MeshComDeviceHandle | null;
  }, [resolveIdentityId]);

  /**
   * Lets go of the older link, whose place a newer one of type `next` takes, if any.
   *
   * Its USB port is closed at once: the driver can be busy with another protocol's connect, and
   * that connect may be waiting for this very port.
   */
  const letGoOfRfTransport = useCallback(
    (transportId: string, next: MeshcomRfTransportType | null): void => {
      // A serial link that dropped no longer knows its port, but MeshCom still holds it.
      const port =
        openedMeshcomSerialPort(connectionDriver.getSlot(transportId)?.handle) ??
        (next === 'serial' ? null : getSerialOpenHold('meshcom'));
      void (async () => {
        if (port) await closeMeshcomSerialConnection(port);
        await releasePublishedSerialOpenHoldIfMatch('meshcom', port);
      })().catch((e: unknown) => {
        console.debug('[useMeshcomRuntime] replaced port release ' + errLikeToLogString(e));
      });
      void releaseMeshcomOpen(transportId);
    },
    [],
  );

  /** The open of connect `openGen` succeeded or failed. */
  const endConnectOpening = (openGen: number): void => {
    if (connectOpeningGenerationRef.current === openGen) connectOpeningGenerationRef.current = null;
  };

  /** The user has left the USB radio, or is leaving it, for one that is not on a USB port. */
  const hasLeftSerial = (): boolean => {
    const rfType = connectionParamsRef.current?.rfType;
    return rfType !== undefined && rfType !== 'serial';
  };

  /**
   * Makes a newly opened link the radio in use and lets go of the one it replaces. Chat and other
   * senders outside this hook would take the older one, which the driver lists first.
   *
   * Attach the new link right after this, without waiting for the older one to close: another
   * protocol's connect can hold the driver for long, and until then nobody hears the new link drop.
   */
  const takeOverRfTransport = useCallback(
    (transportId: string, type: MeshcomRfTransportType): void => {
      const replaced = lastRfTransportIdRef.current;
      lastRfTransportIdRef.current = transportId;
      if (replaced) letGoOfRfTransport(replaced, type);
    },
    [letGoOfRfTransport],
  );

  const detachIngest = useCallback(() => {
    ingestAttachGenerationRef.current += 1;
    ingestDetachRef.current?.();
    ingestDetachRef.current = null;
    telemetryDetachRef.current?.();
    telemetryDetachRef.current = null;
  }, []);

  const clearRawPackets = useCallback(() => {
    clearMeshcomRawPacketPending(setRawPackets);
    setRawPackets([]);
    rawPacketsRef.current = [];
  }, []);

  useLayoutEffect(() => {
    rawPacketsRef.current = rawPackets;
  }, [rawPackets]);

  const pushLocalTelemetry = useCallback((point: TelemetryPoint) => {
    setTelemetry((prev) => [...prev, point].slice(-MAX_TELEMETRY_POINTS));
  }, []);

  const pushEnvTelemetry = useCallback((point: EnvironmentTelemetryPoint) => {
    setEnvironmentTelemetry((prev) => [...prev, point].slice(-MAX_TELEMETRY_POINTS));
  }, []);

  const attachIngestForIdentity = useCallback(
    (identityId: IdentityId) => {
      detachIngest();
      const attachGen = ingestAttachGenerationRef.current;
      void import('../lib/ingest/meshcomIngest')
        .then(({ attachMeshcomIngest }) => {
          if (
            ingestAttachGenerationRef.current !== attachGen ||
            identityIdRef.current !== identityId
          ) {
            return;
          }
          ingestDetachRef.current?.();
          ingestDetachRef.current = attachMeshcomIngest(identityId, {
            getMyNodeNum: () => getConnection(identityId)?.myNodeNum ?? state.myNodeNum ?? 0,
          });
        })
        .catch((e: unknown) => {
          console.warn('mcL1178 [useMeshcomRuntime] ingest attach failed ' + errLikeToLogString(e));
        });
      telemetryDetachRef.current = attachTypedPacketListener(identityId, 'telemetry', (payload) => {
        const my = getConnection(identityId)?.myNodeNum ?? 0;
        const isSelf = my === 0 || payload.nodeId === my;
        if (isSelf && (payload.batteryLevel != null || payload.voltage != null)) {
          pushLocalTelemetry({
            timestamp: payload.timestamp || Date.now(),
            batteryLevel: payload.batteryLevel,
            voltage: payload.voltage,
          });
        }
        if (
          payload.temperature != null ||
          payload.relativeHumidity != null ||
          payload.barometricPressure != null ||
          payload.gasResistance != null ||
          payload.co2 != null ||
          payload.uvIndex != null ||
          payload.windSpeed != null ||
          payload.windGust != null
        ) {
          pushEnvTelemetry({
            timestamp: payload.timestamp || Date.now(),
            nodeNum: payload.nodeId,
            temperature: payload.temperature,
            relativeHumidity: payload.relativeHumidity,
            barometricPressure: payload.barometricPressure,
            gasResistance: payload.gasResistance,
            co2: payload.co2,
            uvIndex: payload.uvIndex,
            windSpeed: payload.windSpeed,
            windGust: payload.windGust,
          });
        }
      });
      const detachSignal = attachTypedPacketListener(identityId, 'node_info', (payload) => {
        if (payload.snr == null && payload.rssi == null) return;
        setSignalTelemetry((prev) =>
          [
            ...prev,
            {
              timestamp: payload.lastHeardAt ?? Date.now(),
              snr: payload.snr,
              rssi: payload.rssi,
            },
          ].slice(-MAX_TELEMETRY_POINTS),
        );
      });
      // Learned NODE callsign from own TX echo / settings emits device_self_info.
      const detachSelfInfo = attachTypedPacketListener(
        identityId,
        'device_self_info',
        (payload) => {
          const name = payload.name?.trim();
          if (!name) return;
          // Persist self-reported callsigns per endpoint so a network-only reconnect keeps self known.
          saveMeshcomOperatorCallsign(identityId, name);
          applyMeshcomSelfCallsign(identityId, name, {
            setDeviceOwner,
            setMyNodeNum: (id) => {
              setState((prev) => (prev.myNodeNum === id ? prev : { ...prev, myNodeNum: id }));
            },
          });
        },
      );
      // Sync attach so routing ACKs are registered before session becomes configured.
      const detachRoutingAck = attachMeshcomRoutingAckSideEffects(identityId);
      const detachRawPackets = attachMeshcomRawPacketSideEffects(identityId, {
        setRawPackets,
        rawPacketsRef,
      });
      // Unexpected transport drop (BLE/TCP/UDP/serial) emits device_status disconnected —
      // bridge to rfReconnect (MeshCore meshcoreConnSideEffects parity).
      const detachDeviceStatus = attachTypedPacketListener(
        identityId,
        'device_status',
        (payload) => {
          if (payload.status !== 'disconnected') return;
          if (explicitDisconnectRef.current) {
            console.debug(
              '[useMeshcomRuntime] device_status disconnected — skip reconnect (user disconnect)',
            );
            return;
          }
          // Match GATT listener: mid-open / HELLO cleanup must not restart the reconnect cycle.
          if (reconnectOpeningGenerationRef.current === rfOpenGenerationRef.current) {
            console.debug(
              '[useMeshcomRuntime] device_status disconnected — skip (reconnect open in flight)',
            );
            return;
          }
          handleConnectionLostRef.current();
        },
      );
      const prevTelemetryDetach = telemetryDetachRef.current;
      telemetryDetachRef.current = () => {
        prevTelemetryDetach?.();
        detachSignal();
        detachSelfInfo();
        detachRoutingAck();
        detachRawPackets();
        detachDeviceStatus();
      };
    },
    [detachIngest, pushEnvTelemetry, pushLocalTelemetry, state.myNodeNum],
  );

  const stopSerialRediscovery = useCallback(() => {
    serialRediscoveryStopRef.current?.();
    serialRediscoveryStopRef.current = null;
  }, []);

  const prepareRfConnect = useCallback(
    async (type: MeshcomRfTransportType, opts?: { preserveReconnectState?: boolean }) => {
      explicitDisconnectRef.current = false;
      if (!opts?.preserveReconnectState) {
        forgetLentPort('meshcom');
        rfReconnectRef.current.cancel();
        reconnectAttemptRef.current = 0;
        isReconnectingRef.current = false;
        serialNeedsReselectRef.current = false;
        deferredReconnectRef.current = false;
        meshcomBleReconnectExhaustedRef.current.clear();
        stopSerialRediscovery();
        lastOpenedSerialPortRef.current = null;
      }
      // Reconnect preserve keeps ZapOff armed (`reconnecting` + connectionLoss); fresh connect clears.
      const status = opts?.preserveReconnectState ? 'reconnecting' : 'connecting';
      const connectionLoss = opts?.preserveReconnectState === true;
      setState((prev) => ({
        ...prev,
        status,
        connectionType: toUiConnectionType(type),
        connectionLoss,
        // Manual / fresh connect clears reselect; reconnect preserve keeps the latch until success.
        serialNeedsReselect: opts?.preserveReconnectState ? prev.serialNeedsReselect : false,
      }));
      setConnection(resolveIdentityId(), {
        status,
        connectionType: toUiConnectionType(type),
        connectionLoss,
        ...(opts?.preserveReconnectState ? {} : { serialNeedsReselect: false }),
      });
    },
    [resolveIdentityId, stopSerialRediscovery],
  );

  const finalizeDriverDisconnect = useCallback(
    async (opts?: { disconnectDriver?: boolean; isLent?: boolean }) => {
      explicitDisconnectRef.current = true;
      const openGen = ++rfOpenGenerationRef.current;
      rfReconnectRef.current.cancel();
      reconnectAttemptRef.current = 0;
      stopSerialRediscovery();
      lastOpenedSerialPortRef.current = null;
      detachIngest();
      setDeviceOwner(null);
      setTelemetry([]);
      setSignalTelemetry([]);
      setEnvironmentTelemetry([]);
      const driverId = driverIdentityIdRef.current;
      driverIdentityIdRef.current = null;
      connectionParamsRef.current = null;
      lastRfTransportIdRef.current = null;
      noteDisconnected('meshcom', opts);
      if (opts?.disconnectDriver !== false && driverId) {
        await connectionDriver.disconnect(driverId).catch((e: unknown) => {
          console.debug('[useMeshcomRuntime] disconnect ' + errLikeToLogString(e));
        });
      }
      // Closing can take long. A radio picked since then owns the session.
      if (rfOpenGenerationRef.current !== openGen) return;
      isReconnectingRef.current = false;
      serialNeedsReselectRef.current = false;
      setState({
        status: 'disconnected',
        myNodeNum: 0,
        connectionType: null,
        firmwareVersion: undefined,
        serialNeedsReselect: false,
        connectionLoss: false,
      });
      setConnection(resolveIdentityId(), {
        status: 'disconnected',
        connectionType: null,
        firmwareVersion: undefined,
        serialNeedsReselect: false,
        connectionLoss: false,
      });
    },
    [detachIngest, resolveIdentityId, stopSerialRediscovery],
  );

  const serialWatchdogRef = useRef<ReturnType<typeof setInterval> | null>(null);

  /** Stops the MeshCom serial link watchdog. */
  const stopMeshcomSerialWatchdog = useCallback(() => {
    if (serialWatchdogRef.current != null) {
      clearInterval(serialWatchdogRef.current);
      serialWatchdogRef.current = null;
    }
  }, []);

  const handleRfConnectFailure = useCallback(
    async (
      type: MeshcomRfTransportType,
      failedDriverIdentityId?: string,
      failedTransportId?: string,
    ) => {
      const openGen = rfOpenGenerationRef.current;
      // Prefer slot-scoped teardown so a failed open cannot kill a concurrent live session
      // that reuses the same MeshCom identity.
      if (failedTransportId) {
        await connectionDriver.disconnectTransport(failedTransportId).catch((e: unknown) => {
          console.debug('[useMeshcomRuntime] connect failure teardown ' + errLikeToLogString(e));
        });
      } else if (failedDriverIdentityId) {
        await connectionDriver.disconnect(failedDriverIdentityId).catch((e: unknown) => {
          console.debug('[useMeshcomRuntime] connect failure teardown ' + errLikeToLogString(e));
        });
      }
      // Closing can take long. A connect made since then owns the session.
      if (rfOpenGenerationRef.current !== openGen) return;
      // The user has left the older radio for this one. The other protocols close it before they
      // open the next one. Here it is still open, or main has already given its socket away.
      const older = lastRfTransportIdRef.current;
      lastRfTransportIdRef.current = null;
      if (older) letGoOfRfTransport(older, null);
      // It would take the silence of the closed radio for a lost link, and open it again.
      stopMeshcomSerialWatchdog();
      noteConnectFailed('meshcom');
      driverIdentityIdRef.current = null;
      detachIngest();
      setState((prev) => ({
        ...prev,
        status: 'disconnected',
        connectionType: toUiConnectionType(type),
        connectionLoss: true,
      }));
      setConnection(resolveIdentityId(), {
        status: 'disconnected',
        connectionType: toUiConnectionType(type),
        connectionLoss: true,
      });
    },
    [detachIngest, letGoOfRfTransport, resolveIdentityId, stopMeshcomSerialWatchdog],
  );

  const maybeAutoSettime = useCallback(
    async (type: MeshcomRfTransportType) => {
      if ((type !== 'serial' && type !== 'ble') || !isMeshcomAutoSettimeEnabled()) return;
      const handle = currentHandle();
      if (!handle) return;
      if (!isMeshcomLinkUsable(identityIdRef.current)) {
        console.debug('[useMeshcomRuntime] auto settime skipped — link not connected');
        return;
      }
      try {
        const { buildMeshcomSettimeCommand, sendMeshcomDeviceCommand } =
          await import('../lib/meshcom/meshcomDeviceCommands');
        const result = await sendMeshcomDeviceCommand(handle, buildMeshcomSettimeCommand());
        console.debug('[useMeshcomRuntime] auto settime ' + result.command);
      } catch (e) {
        if (!isMeshcomLinkUsable(identityIdRef.current)) {
          console.debug(
            '[useMeshcomRuntime] auto settime aborted by link loss ' + errLikeToLogString(e),
          );
          return;
        }
        console.warn('mcL1179 [useMeshcomRuntime] auto settime failed ' + errLikeToLogString(e));
      }
    },
    [currentHandle],
  );

  const markMeshcomReconnectSuccessRef = useRef<() => void>(() => {});
  const onDeviceSettings = useCallback(
    (snap: MeshcomDeviceSettingsSnapshot) => {
      const identityId = identityIdRef.current;
      let nodeId = getConnection(identityId)?.myNodeNum ?? 0;
      const fw = snap.firmwareVersion?.trim();
      if (fw) {
        setState((prev) => (prev.firmwareVersion === fw ? prev : { ...prev, firmwareVersion: fw }));
        setConnection(identityId, { firmwareVersion: fw });
      }
      if (snap.callsign) {
        const resolved = applyMeshcomSelfCallsign(identityId, snap.callsign, {
          operatorName: snap.operatorName,
          batteryLevel: snap.batteryLevel,
          voltage: snap.voltage,
          setDeviceOwner,
          setMyNodeNum: (id) => {
            setState((prev) => (prev.myNodeNum === id ? prev : { ...prev, myNodeNum: id }));
          },
        });
        if (resolved) nodeId = resolved;
        // Serial reconnect success is gated on board response (callsign), not USB open.
        markMeshcomReconnectSuccessRef.current();
      }
      if (snap.batteryLevel != null || snap.voltage != null) {
        pushLocalTelemetry({
          timestamp: snap.updatedAt,
          batteryLevel: snap.batteryLevel,
          voltage: snap.voltage,
        });
      }
      if (
        snap.temperatureC != null ||
        snap.humidityPct != null ||
        snap.pressureHpa != null ||
        snap.gasResistance != null ||
        snap.co2Ppm != null ||
        snap.uvIndex != null ||
        snap.windSpeedMs != null ||
        snap.windGustMs != null
      ) {
        const reading = {
          temperature: snap.temperatureC,
          relativeHumidity: snap.humidityPct,
          barometricPressure: snap.pressureHpa,
          gasResistance: snap.gasResistance,
          co2: snap.co2Ppm,
          uvIndex: snap.uvIndex,
          windSpeed: snap.windSpeedMs,
          windGust: snap.windGustMs,
        };
        pushEnvTelemetry({
          timestamp: snap.updatedAt,
          nodeNum: nodeId,
          ...reading,
        });
        if (nodeId > 0) {
          recordEnvironmentReading('meshcom', identityId, nodeId, reading, 'rf', snap.updatedAt);
        }
      }
      if (snap.mheard?.length) {
        applyMeshcomMheardStations(identityId, snap.mheard, snap.updatedAt);
      }
    },
    [pushEnvTelemetry, pushLocalTelemetry],
  );

  const deviceCommands = useMeshcomDeviceCommands({
    resolveIdentityId,
    resolveHandle: currentHandle,
    connectionType: state.connectionType,
    onSettings: onDeviceSettings,
  });
  const refreshSettingsRef = useRef(deviceCommands.refreshSettings);
  refreshSettingsRef.current = deviceCommands.refreshSettings;

  const requestMeshcomMheard = useCallback(
    // nodeId kept for NodeDetailModal callback shape; MHEARD refreshes the full heard list.
    // eslint-disable-next-line @typescript-eslint/no-unused-vars -- see above
    async (_nodeId: number): Promise<void> => {
      const identityId = resolveIdentityId();
      const handle = connectionDriver.getHandle(identityId) as MeshComDeviceHandle | null;
      if (!handle) {
        throw new Error('Not connected to MeshCom radio');
      }
      const { collectMeshcomMheardStations } =
        await import('../lib/meshcom/meshcomCollectMheardStations');
      const stations = await collectMeshcomMheardStations(handle, identityId);
      if (stations.length > 0) {
        applyMeshcomMheardStations(identityId, stations, Date.now());
      }
    },
    [resolveIdentityId],
  );
  const serialLastDataRef = useRef(0);

  const markSerialNeedsReselectExhausted = useCallback(() => {
    isReconnectingRef.current = false;
    serialNeedsReselectRef.current = true;
    rfReconnectRef.current.markExhausted();
    stopMeshcomSerialWatchdog();
    setState((prev) => ({
      ...prev,
      status: 'disconnected',
      connectionType: 'serial',
      connectionLoss: true,
      serialNeedsReselect: true,
    }));
    setConnection(resolveIdentityId(), {
      status: 'disconnected',
      connectionType: 'serial',
      connectionLoss: true,
      serialNeedsReselect: true,
    });
  }, [resolveIdentityId, stopMeshcomSerialWatchdog]);

  /**
   * Board-proven reconnect success. Serial must not call this on USB open alone — wait for
   * callsign/settings (or BLE HELLO path) so a silent board preserves the attempt budget.
   */
  const markMeshcomReconnectSuccess = useCallback(() => {
    rfReconnectRef.current.markSuccess();
    reconnectAttemptRef.current = 0;
    isReconnectingRef.current = false;
    serialNeedsReselectRef.current = false;
    meshcomBleReconnectExhaustedRef.current.clear();
  }, []);
  markMeshcomReconnectSuccessRef.current = markMeshcomReconnectSuccess;

  /** Release reconnect owner after a provisional serial attach without wiping attempt count. */
  const releaseSerialReconnectOwnerProvisional = useCallback(() => {
    isReconnectingRef.current = false;
    if (rfReconnectRef.current.isReconnecting || rfReconnectRef.current.attemptActive) {
      rfReconnectRef.current.endAttempt({ keepReconnecting: false });
    }
  }, []);

  const startMeshcomSerialWatchdog = useCallback(
    (driverIdentityId: string) => {
      if (connectionParamsRef.current?.rfType !== 'serial') return;
      stopMeshcomSerialWatchdog();
      serialLastDataRef.current = Date.now();
      serialWatchdogRef.current = setInterval(() => {
        if (isReconnectingRef.current) return;
        if (connectionParamsRef.current?.rfType !== 'serial') return;
        const driverLast = connectionDriver.getLastDataAtForIdentity(driverIdentityId);
        const lastAt = Math.max(serialLastDataRef.current, driverLast ?? 0);
        const elapsed = Date.now() - lastAt;
        const deadMs = serialDeadThresholdMs(isSerialPostWakeUntrusted());
        if (elapsed > deadMs) {
          console.warn(
            `mcL1180 [useMeshcomRuntime] watchdog: serial dead for ${elapsed}ms, triggering reconnect`,
          );
          noteSerialDeliveryFailure({
            reason: 'watchdog-dead',
            connectionType: 'serial',
            identityId: driverIdentityId,
          });
          handleConnectionLostRef.current();
        } else if (elapsed > SERIAL_STALE_THRESHOLD_MS) {
          console.warn(`mcL1181 [useMeshcomRuntime] watchdog: serial stale for ${elapsed}ms`);
          setState((s) => {
            if (s.status === 'configured' || s.status === 'connected') {
              return { ...s, status: 'stale' };
            }
            return s;
          });
        } else {
          setState((s) => {
            if (s.status === 'stale') {
              return { ...s, status: 'configured' };
            }
            return s;
          });
        }
      }, SERIAL_WATCHDOG_INTERVAL_MS);
    },
    [stopMeshcomSerialWatchdog],
  );

  const attachRfSession = useCallback(
    async (driverIdentityId: string, type: MeshcomRfTransportType) => {
      driverIdentityIdRef.current = driverIdentityId;
      identityIdRef.current = driverIdentityId;
      // Network transports (EXTUDP/KISS) never read firmware settings; seed the applied callsign
      // so self is known before the first send (own bubbles right, own echoes filtered).
      const storedOperatorCall = loadMeshcomOperatorCallsign(driverIdentityId);
      const sessionHandle = currentHandle();
      const handleCall = meshcomCallsignFromDeviceHandle(sessionHandle).callsign;
      const effectiveCall = handleCall || storedOperatorCall;
      if (effectiveCall) {
        if (sessionHandle && !handleCall) {
          sessionHandle.operatorCallsign = effectiveCall;
        }
        applyMeshcomSelfCallsign(driverIdentityId, effectiveCall, {
          setDeviceOwner,
          setMyNodeNum: (id) => {
            setState((prev) => (prev.myNodeNum === id ? prev : { ...prev, myNodeNum: id }));
          },
        });
      }
      attachIngestForIdentity(driverIdentityId);
      setState({
        status: 'configured',
        myNodeNum: getConnection(driverIdentityId)?.myNodeNum ?? 0,
        connectionType: toUiConnectionType(type),
        serialNeedsReselect: false,
        connectionLoss: false,
      });
      setConnection(driverIdentityId, {
        status: 'configured',
        connectionType: toUiConnectionType(type),
        serialNeedsReselect: false,
        connectionLoss: false,
      });
      if (type === 'serial') {
        // USB open alone is not board-proven — keep attempt budget until callsign/settings.
        releaseSerialReconnectOwnerProvisional();
        serialNeedsReselectRef.current = false;
      } else {
        markMeshcomReconnectSuccess();
      }
      // Recover orphaned id-* SQLite rows from older builds into the stable offline slot,
      // then hydrate into the live driver identity (Zustand merge is not enough).
      const persistId = meshcomPersistIdentityId();
      void (async () => {
        try {
          if (driverIdentityId !== persistId) {
            await window.electronAPI.db.rebindMeshcomIdentity(driverIdentityId, persistId);
          }
          await window.electronAPI.db.rebindMeshcomIdentity('*', persistId);
        } catch (e: unknown) {
          console.warn(
            'mcL1504 [useMeshcomRuntime] rebindMeshcomIdentity ' + errLikeToLogString(e),
          );
        }
        await hydrateIdentityStoresFromDb('meshcom', driverIdentityId);
      })().catch((e: unknown) => {
        console.warn('mcL1182 [useMeshcomRuntime] hydrate after attach ' + errLikeToLogString(e));
      });
      if (type === 'serial' || type === 'ble' || type === 'netconsole') {
        // `--info`/`{HELLO}` + `--wx` land battery/weather into Telemetry via onDeviceSettings.
        // NET Console shares the serial `--info` path in refreshMeshcomDeviceSettings.
        // Await refresh before `--settime` so WiFi/boot console noise is not racing settime.
        const attachIdentityId = driverIdentityId;
        const attachGen = rfOpenGenerationRef.current;
        void (async () => {
          try {
            const snap = await refreshSettingsRef.current();
            if (
              rfOpenGenerationRef.current === attachGen &&
              driverIdentityIdRef.current === attachIdentityId &&
              type === 'serial' &&
              snap?.callsign?.trim()
            ) {
              markMeshcomReconnectSuccess();
            }
          } catch (e: unknown) {
            console.warn('mcL1183 [useMeshcomRuntime] settings refresh ' + errLikeToLogString(e));
          }
          // Same-session refresh failure still runs settime; a superseded attach must not.
          if (
            rfOpenGenerationRef.current !== attachGen ||
            driverIdentityIdRef.current !== attachIdentityId
          ) {
            return;
          }
          await maybeAutoSettime(type);
        })();
      } else {
        void maybeAutoSettime(type);
      }
      if (type === 'serial') {
        startMeshcomSerialWatchdog(driverIdentityId);
        if (isSerialPostWakeUntrusted()) {
          // Not by the identity: all radios of a mesh profile have the same one.
          const probedTransportId = lastRfTransportIdRef.current;
          const isProbedLink = () =>
            lastRfTransportIdRef.current === probedTransportId &&
            connectionParamsRef.current?.rfType === 'serial';
          // Probe timeout must cover settle + --info collects + --wx + --mheard, including each command write.
          void runSerialDeliveryProbe(
            'meshcom',
            async () => {
              const snap = await refreshSettingsRef.current();
              if (!snap) throw new Error('settings refresh returned no snapshot');
            },
            {
              timeoutMs: MESHCOM_SERIAL_POST_WAKE_PROBE_TIMEOUT_MS,
              isCurrent: isProbedLink,
            },
          ).then((result) => {
            if (result === 'failed' && isProbedLink()) handleConnectionLostRef.current();
          });
        }
      } else {
        // No inbound-silence watchdog off serial: a quiet mesh is normal. BLE has GATT disconnect
        // events, KISS/NET console ride the TCP bridge's OS keepalive, and a UDP reopen cannot
        // tell a dead peer from a quiet one.
        stopMeshcomSerialWatchdog();
      }
    },
    [
      attachIngestForIdentity,
      currentHandle,
      markMeshcomReconnectSuccess,
      maybeAutoSettime,
      releaseSerialReconnectOwnerProvisional,
      startMeshcomSerialWatchdog,
      stopMeshcomSerialWatchdog,
    ],
  );

  const requestRefresh = useCallback(async () => {
    const type = state.connectionType;
    if (type !== 'serial' && type !== 'ble' && type !== 'netconsole') return;
    await refreshSettingsRef.current();
  }, [state.connectionType]);

  /**
   * The steps of a connect before it opens its link. The radio counts as picked from the first one
   * on. Null when a newer connect, a disconnect or a wake came in between.
   */
  const prepareOpen = useCallback(
    async (type: MeshcomRfTransportType, openGen: number, onPrepared?: () => void) => {
      connectOpeningGenerationRef.current = openGen;
      let ready = false;
      try {
        await prepareRfConnect(type);
        onPrepared?.();
        if (openGen !== rfOpenGenerationRef.current) return null;
        const { openMeshComTransport } = await import('../hooks/openMeshComTransport');
        if (openGen !== rfOpenGenerationRef.current) return null;
        ready = true;
        return openMeshComTransport;
      } finally {
        if (!ready) endConnectOpening(openGen);
      }
    },
    [prepareRfConnect],
  );

  const connect = useCallback(
    async (type: MeshcomRfTransportType, httpAddress?: string, blePeripheralId?: string) => {
      // Capture before any await so power-resume can supersede during prepareRfConnect / import.
      // prepareRfConnect does not bump rfOpenGenerationRef.
      const openGen = ++rfOpenGenerationRef.current;
      // Provisional reconnect target before open/attach — MeshCore parity. Without this, a
      // failed first BLE open leaves connectionLoss=true (banner Reconnect) but no peripheral
      // id in connectionParamsRef, and banner reconnect then depends solely on localStorage.
      const meshcomSerialPortId =
        type === 'serial' ? (resolveLastSerialPortId('meshcom') ?? undefined) : undefined;
      const resolvedHttp =
        type === 'udp' || type === 'tcp' || type === 'http' || type === 'netconsole'
          ? resolveHost(httpAddress)
          : undefined;
      const openMeshComTransport = await prepareOpen(type, openGen, () => {
        if (type === 'ble' && blePeripheralId) {
          saveLastConnection('meshcom', { type: 'ble', bleDeviceId: blePeripheralId });
        }
        connectionParamsRef.current = {
          rfType: type,
          httpAddress: resolvedHttp,
          blePeripheralId: type === 'ble' ? blePeripheralId : undefined,
          serialPortId: type === 'serial' ? meshcomSerialPortId : undefined,
        };
      });
      if (!openMeshComTransport) return;
      let opened: Awaited<ReturnType<typeof openMeshComTransport>> | undefined;
      try {
        opened = await openMeshComTransport(type, {
          blePeripheralId,
          host: resolvedHttp,
          portSignature: meshcomSerialPortId,
        }).finally(() => {
          endConnectOpening(openGen);
        });
        if (openGen !== rfOpenGenerationRef.current) {
          await releaseMeshcomOpen(opened.transportId);
          return;
        }
        // Persist the port actually opened (chooser / reconnect) as MeshCom last
        // connection so resolveLastSerialPortId does not keep a stale MeshCom id.
        const selectedSerialPortId =
          type === 'serial'
            ? persistOpenedMeshcomSerialPort(opened.handle, meshcomSerialPortId)
            : undefined;
        connectionParamsRef.current = {
          rfType: type,
          httpAddress: resolvedHttp,
          blePeripheralId: type === 'ble' ? blePeripheralId : undefined,
          serialPortId: selectedSerialPortId,
        };
        lastOpenedSerialPortRef.current =
          type === 'serial' ? openedMeshcomSerialPort(opened.handle) : null;
        takeOverRfTransport(opened.transportId, type);
        await attachRfSession(opened.driverIdentityId, type);
      } catch (err) {
        if (openGen !== rfOpenGenerationRef.current) {
          if (opened) {
            await releaseMeshcomOpen(opened.transportId);
          }
          throw err;
        }
        console.warn('mcL1184 [useMeshcomRuntime] connect failed ' + errLikeToLogString(err));
        if (opened?.transportId && lastRfTransportIdRef.current === opened.transportId) {
          lastRfTransportIdRef.current = null;
        }
        await handleRfConnectFailure(type, opened?.driverIdentityId, opened?.transportId);
        throw err;
      }
    },
    [attachRfSession, handleRfConnectFailure, prepareOpen, takeOverRfTransport],
  );

  const connectAutomatic = useCallback(
    async (
      type: 'ble' | 'serial' | 'http' | 'udp' | 'tcp' | 'netconsole',
      httpAddress?: string,
      lastSerialPortId?: string | null,
      blePeripheralId?: string,
    ) => {
      if (type === 'ble') {
        if (!blePeripheralId) throw new Error('No BLE device remembered for MeshCom auto-connect');
        // connect() provisionally latches blePeripheralId + lastConnection before open.
        await connect('ble', undefined, blePeripheralId);
        return;
      }
      if (type === 'serial') {
        // Take the armed guard before prepareRfConnect, which clears explicitDisconnect.
        const serialOpenGuard = consumeProtocolSerialAutoConnectOpenGuard('meshcom');
        const openGen = ++rfOpenGenerationRef.current;
        const openMeshComTransport = await prepareOpen('serial', openGen, () => {
          // As in connect(): if this open fails, closing the older radio is not a link loss.
          connectionParamsRef.current = {
            rfType: 'serial',
            serialPortId: lastSerialPortId ?? undefined,
          };
        });
        if (!openMeshComTransport) return;
        let opened: Awaited<ReturnType<typeof openMeshComTransport>> | undefined;
        try {
          // Auto-connect has no user gesture — never fall back to requestPort().
          opened = await openMeshComTransport('serial', {
            portSignature: lastSerialPortId,
            allowPortPicker: false,
          }).finally(() => {
            endConnectOpening(openGen);
          });
          // 30s abort or a newer connect rejects this guard while open() is in flight.
          // explicitDisconnectRef is cleared by other connect paths; the guard is not.
          if (
            openGen !== rfOpenGenerationRef.current ||
            explicitDisconnectRef.current ||
            isProtocolSerialAutoConnectOpenRejected(serialOpenGuard)
          ) {
            await releaseMeshcomOpen(opened.transportId);
            return;
          }
          connectionParamsRef.current = {
            rfType: 'serial',
            serialPortId: persistOpenedMeshcomSerialPort(opened.handle, lastSerialPortId),
          };
          lastOpenedSerialPortRef.current = openedMeshcomSerialPort(opened.handle);
          takeOverRfTransport(opened.transportId, 'serial');
          await attachRfSession(opened.driverIdentityId, 'serial');
        } catch (err) {
          if (openGen !== rfOpenGenerationRef.current) {
            if (opened) {
              await releaseMeshcomOpen(opened.transportId);
            }
            throw err;
          }
          if (opened?.transportId && lastRfTransportIdRef.current === opened.transportId) {
            lastRfTransportIdRef.current = null;
          }
          await handleRfConnectFailure('serial', opened?.driverIdentityId, opened?.transportId);
          if (isMeshcomSerialNeedsReselectError(err)) {
            markSerialNeedsReselectExhausted();
          }
          throw err;
        }
        return;
      }
      const rfType: MeshcomRfTransportType = type;
      await connect(rfType, httpAddress);
    },
    [
      attachRfSession,
      connect,
      handleRfConnectFailure,
      markSerialNeedsReselectExhausted,
      prepareOpen,
      takeOverRfTransport,
    ],
  );

  /**
   * One MeshCom reconnect attempt through the shared runner (backoff → open → settle). Only the
   * open/attach body and the exhaustion side effects are MeshCom-specific: serial needs-reselect,
   * serial rediscovery, BLE exhaust latch, and the configure-gated success in attachRfSession.
   */
  const attemptMeshcomReconnect = useCallback(async () => {
    /** Slot-scoped transport opened by the current attempt; torn down on failure or supersede. */
    let openedTransportId: string | undefined;
    await runLoraRfReconnectAttempt({
      logTag: 'useMeshcomRuntime',
      protocol: 'meshcom',
      controller: rfReconnectRef.current,
      getParams: () => connectionParamsRef.current,
      getTransportType: (p) => p.rfType,
      isBle: (p) => p.rfType === 'ble',
      getBlePeripheralId: (p) => (p.rfType === 'ble' ? p.blePeripheralId : undefined),
      isExplicitDisconnect: () => explicitDisconnectRef.current,
      isReconnecting: {
        get: () => isReconnectingRef.current,
        set: (v) => {
          isReconnectingRef.current = v;
        },
      },
      generation: {
        get: () => rfOpenGenerationRef.current,
        set: (v) => {
          rfOpenGenerationRef.current = v;
        },
      },
      attemptCounter: {
        get: () => reconnectAttemptRef.current,
        set: (v) => {
          reconnectAttemptRef.current = v;
        },
      },
      deferredReconnect: {
        get: () => deferredReconnectRef.current,
        set: (v) => {
          deferredReconnectRef.current = v;
        },
      },
      connectInFlight: {
        get: () => reconnectOpeningGenerationRef.current !== null,
        set: (v) => {
          reconnectOpeningGenerationRef.current = v ? rfOpenGenerationRef.current : null;
        },
      },
      scheduleAttempt: () => {
        scheduleMeshcomReconnectAttemptRef.current();
      },
      setReconnectingUi: (attempt) => {
        setState((s) => ({ ...s, status: 'reconnecting', connectionLoss: true }));
        setConnection(resolveIdentityId(), {
          status: 'reconnecting',
          connectionLoss: true,
          reconnectAttempt: attempt,
        });
      },
      setDisconnectedUi: () => {
        setState((s) =>
          s.status === 'reconnecting' ? { ...s, status: 'disconnected', connectionLoss: true } : s,
        );
        const id = resolveIdentityId();
        if (getConnection(id)?.status === 'reconnecting') {
          setConnection(id, { status: 'disconnected', connectionLoss: true });
        }
      },
      // USB radio re-enumerated mid-backoff: run the attempt now instead of waiting it out.
      onBackoffStart: ({ params, wake }) =>
        params.rfType === 'serial'
          ? startSerialBackoffNudge({
              port: lastOpenedSerialPortRef.current,
              portId: params.serialPortId,
              onReappeared: wake,
            })
          : undefined,
      overlapCheck: 'beforeOpening',
      disconnectIdentity: (identityId) => connectionDriver.disconnect(identityId),
      onExhausted: async (params) => {
        stopMeshcomSerialWatchdog();
        if (params.rfType === 'serial') {
          const exhaustedSerialPort = lastOpenedSerialPortRef.current;
          const captured = captureSerialIdentityForRediscovery(exhaustedSerialPort);
          await escalateSerialReconnectExhaustion(exhaustedSerialPort, { forgetPort: false });
          // Latch serial needs-reselect before rediscovery starts so the owner stays parked
          // until onFound re-enters the controller.
          markSerialNeedsReselectExhausted();
          stopSerialRediscovery();
          serialRediscoveryStopRef.current = startSerialRediscovery({
            signature: captured.signature,
            portId: captured.portId,
            lostPort: exhaustedSerialPort,
            onFound: (port) => {
              serialRediscoveryStopRef.current = null;
              // A disconnect or a connect on another transport since exhaustion owns the session now.
              if (
                explicitDisconnectRef.current ||
                connectionParamsRef.current?.rfType !== 'serial'
              ) {
                return;
              }
              persistSerialPortIdentity(port);
              lastOpenedSerialPortRef.current = port;
              const current = connectionParamsRef.current;
              if (current?.rfType === 'serial') {
                current.serialPortId =
                  (port as SerialPort & { portId?: string }).portId ?? current.serialPortId;
              }
              serialNeedsReselectRef.current = false;
              setState((s) => ({
                ...s,
                serialNeedsReselect: false,
                connectionLoss: true,
                status: 'reconnecting',
              }));
              isReconnectingRef.current = true;
              reconnectAttemptRef.current = 0;
              // Re-enter through the controller after markExhausted (idle → owner).
              const linkLost = rfReconnectRef.current.onLinkLost();
              if (linkLost.shouldStartOwner) {
                scheduleMeshcomReconnectAttemptRef.current();
              } else {
                deferredReconnectRef.current = true;
              }
            },
            onTimeout: () => {
              void forgetLostSerialPort('meshcom', exhaustedSerialPort);
            },
          });
          return;
        }
        if (params.rfType === 'ble') {
          meshcomBleReconnectExhaustedRef.current.markExhausted();
          console.debug(
            '[useMeshcomRuntime] BLE reconnect budget exhausted — latch until user reconnect',
          );
        }
        isReconnectingRef.current = false;
        setState((s) => ({
          ...s,
          status: 'disconnected',
          connectionLoss: true,
          connectionType: toUiConnectionType(params.rfType),
        }));
        setConnection(resolveIdentityId(), {
          status: 'disconnected',
          connectionLoss: true,
          connectionType: toUiConnectionType(params.rfType),
        });
      },
      runOpenAndAttach: async (ctx, params) => {
        const { generation, attemptActive, lateTransport } = ctx;
        openedTransportId = undefined;
        // Preserve attempt budget — prepareRfConnect without this resets to 0 and cancels the
        // reconnect controller (reconnect storm on Windows Web Serial).
        await prepareRfConnect(params.rfType, { preserveReconnectState: true });
        if (rfOpenGenerationRef.current !== generation || !attemptActive()) {
          throw new Error('MeshCom reconnect superseded before open');
        }
        // Retire the lost slot before opening a replacement: BLE so HELLO/connectGatt is not racing
        // a zombie GATT session; network transports so the old connection's data listener does not
        // stay registered beside the new one (UDP swaps the socket without a disconnected event);
        // USB because the radio to open can be another one. Scope to that transport id only.
        const lostTransportId = lastRfTransportIdRef.current;
        lastRfTransportIdRef.current = null;
        if (lostTransportId) {
          await connectionDriver.disconnectTransport(lostTransportId).catch((e: unknown) => {
            console.debug('[useMeshcomRuntime] lost RF slot retire ' + errLikeToLogString(e));
          });
        }
        if (rfOpenGenerationRef.current !== generation || !attemptActive()) {
          throw new Error('MeshCom reconnect superseded before open');
        }
        const { openMeshComTransport } = await import('../hooks/openMeshComTransport');
        if (rfOpenGenerationRef.current !== generation || !attemptActive()) {
          throw new Error('MeshCom reconnect superseded before open');
        }
        const openTransport = (blePeripheralId?: string) =>
          openMeshComTransport(params.rfType, {
            blePeripheralId,
            host:
              params.rfType === 'udp' ||
              params.rfType === 'tcp' ||
              params.rfType === 'http' ||
              params.rfType === 'netconsole'
                ? resolveHost(params.httpAddress)
                : undefined,
            portSignature: params.rfType === 'serial' ? params.serialPortId : undefined,
            allowPortPicker: params.rfType === 'serial' ? false : undefined,
            reopen: true,
          });
        let opened: Awaited<ReturnType<typeof openTransport>>;
        const storedBleId = params.blePeripheralId;
        if (params.rfType === 'ble' && storedBleId) {
          // Same BLE reconnect path as MeshCore/Meshtastic: discovery-first scan, then rescan when
          // the peripheral is "not found - scan first" instead of burning the attempt budget.
          const bleResult: { opened?: Awaited<ReturnType<typeof openTransport>> } = {};
          await reconnectBleWithScan('meshcom', storedBleId, async (resolvedId) => {
            // Main has one Bluetooth session: opening now would end a radio picked during the scan.
            if (rfOpenGenerationRef.current !== generation || !attemptActive()) {
              throw new DOMException('MeshCom reconnect superseded during scan', 'AbortError');
            }
            bleResult.opened = await openTransport(resolvedId ?? storedBleId);
          });
          if (!bleResult.opened) throw new Error('MeshCom BLE reconnect produced no transport');
          opened = bleResult.opened;
        } else {
          opened = await openTransport(params.blePeripheralId);
        }
        openedTransportId = opened.transportId;
        if (rfOpenGenerationRef.current !== generation || !attemptActive()) {
          await releaseMeshcomOpen(opened.transportId);
          throw new Error('MeshCom reconnect superseded after open');
        }
        if (params.rfType === 'serial') {
          connectionParamsRef.current = {
            ...params,
            serialPortId: persistOpenedMeshcomSerialPort(opened.handle, params.serialPortId),
          };
          lastOpenedSerialPortRef.current = openedMeshcomSerialPort(opened.handle);
        }
        takeOverRfTransport(opened.transportId, params.rfType);
        await attachRfSession(opened.driverIdentityId, params.rfType);
        if (rfOpenGenerationRef.current !== generation || !attemptActive()) {
          await lateTransport.cleanup(opened.driverIdentityId);
          throw new Error('MeshCom reconnect superseded during attach');
        }
        console.debug(
          `[useMeshcomRuntime] reconnect attach complete attempt=${reconnectAttemptRef.current}`,
        );
      },
      onAttemptError: async (err, ctx) => {
        if (rfOpenGenerationRef.current !== ctx.generation) {
          // Superseded by a newer connect or power resume: tear down only what this attempt opened.
          if (openedTransportId) {
            await connectionDriver.disconnectTransport(openedTransportId).catch((e: unknown) => {
              console.debug(
                '[useMeshcomRuntime] superseded reconnect failure disconnect ' +
                  errLikeToLogString(e),
              );
            });
          }
          return 'done';
        }
        console.warn(
          `mcL1185 [useMeshcomRuntime] reconnect attempt=${reconnectAttemptRef.current} ${errLikeToLogString(err)}`,
        );
        if (openedTransportId) {
          if (lastRfTransportIdRef.current === openedTransportId) {
            lastRfTransportIdRef.current = null;
          }
          await connectionDriver.disconnectTransport(openedTransportId).catch((e: unknown) => {
            console.debug('[useMeshcomRuntime] reconnect teardown ' + errLikeToLogString(e));
          });
          openedTransportId = undefined;
        }
        if (ctx.params.rfType === 'serial' && isMeshcomSerialNeedsReselectError(err)) {
          markSerialNeedsReselectExhausted();
          return 'done';
        }
        // The runner schedules the next attempt only while this generation is still current.
        return 'retry';
      },
    });
  }, [
    attachRfSession,
    markSerialNeedsReselectExhausted,
    prepareRfConnect,
    resolveIdentityId,
    stopMeshcomSerialWatchdog,
    stopSerialRediscovery,
    takeOverRfTransport,
  ]);
  attemptMeshcomReconnectRef.current = attemptMeshcomReconnect;

  /** Owner-scheduled attempt. Coalesced by the controller; only one attempt runs at a time. */
  const scheduleMeshcomReconnectAttempt = useCallback(() => {
    rfReconnectRef.current.scheduleOwner(() => {
      if (explicitDisconnectRef.current || !isReconnectingRef.current) return;
      if (connectionParamsRef.current?.rfType === 'serial' && serialNeedsReselectRef.current) {
        return;
      }
      void attemptMeshcomReconnectRef.current();
    });
  }, []);
  scheduleMeshcomReconnectAttemptRef.current = scheduleMeshcomReconnectAttempt;

  const attemptReconnect = useCallback(() => {
    const params = connectionParamsRef.current;
    if (!params || explicitDisconnectRef.current) return;
    if (params.rfType === 'serial' && serialNeedsReselectRef.current) return;
    // A lost-link call during an active cycle only marks dirty; the owner's finally flushes it.
    const lost = rfReconnectRef.current.onLinkLost();
    if (!lost.shouldStartOwner) return;
    scheduleMeshcomReconnectAttemptRef.current();
  }, []);

  const handleConnectionLost = useCallback(() => {
    if (explicitDisconnectRef.current) {
      console.debug('[useMeshcomRuntime] skip reconnect (user disconnect)');
      return;
    }
    // The older link ended, or this open did, which then fails by itself.
    if (connectOpeningGenerationRef.current === rfOpenGenerationRef.current) {
      console.debug('[useMeshcomRuntime] skip reconnect (connect open in flight)');
      return;
    }
    if (!connectionParamsRef.current) {
      const rehydrated = rehydrateMeshcomConnectionParamsFromStorage();
      if (!rehydrated) {
        console.debug('[useMeshcomRuntime] skip reconnect (no stored session)');
        return;
      }
      connectionParamsRef.current = rehydrated;
      console.debug('[useMeshcomRuntime] rehydrated reconnect params from storage');
    }
    const params = connectionParamsRef.current;
    if (!params) return;
    if (params.rfType === 'serial' && serialNeedsReselectRef.current) return;

    const wasReconnecting = isReconnectingRef.current;
    if (!wasReconnecting) {
      console.warn('mcL1570 [useMeshcomRuntime] Connection lost — initiating reconnect');
    } else {
      console.warn(
        'mcL1571 [useMeshcomRuntime] Connection lost during reconnect — restarting reconnect cycle',
      );
    }
    isReconnectingRef.current = true;
    setState((prev) => ({
      ...prev,
      status: 'reconnecting',
      connectionLoss: true,
      connectionType: toUiConnectionType(params.rfType),
    }));
    setConnection(resolveIdentityId(), {
      status: 'reconnecting',
      connectionLoss: true,
      connectionType: toUiConnectionType(params.rfType),
      reconnectAttempt: reconnectAttemptRef.current,
    });
    attemptReconnect();
  }, [attemptReconnect, resolveIdentityId]);

  handleConnectionLostRef.current = handleConnectionLost;

  const onPowerSuspend = useCallback(() => {
    rfReconnectRef.current.cancel();
    // The recovery after the wake looks for the radio itself.
    stopSerialRediscovery();
  }, [stopSerialRediscovery]);

  const onPowerResume = useCallback(() => {
    if (!connectionParamsRef.current) {
      if (explicitDisconnectRef.current) {
        console.debug('[useMeshcomRuntime] power resume — skip reconnect (user disconnect)');
        return;
      }
      console.debug('[useMeshcomRuntime] power resume — skip reconnect (no stored session)');
      return;
    }
    if (connectionParamsRef.current.rfType === 'serial') {
      beginSerialPostWakeUntrustedWindow();
    }
    console.debug('[useMeshcomRuntime] power resume — resetting reconnect budget');
    // Also one that has started since the sleep.
    stopSerialRediscovery();
    // Invalidate any pending first BLE/serial open so its failure cannot disconnect wake reconnect.
    rfOpenGenerationRef.current += 1;
    reconnectAttemptRef.current = 0;
    meshcomBleReconnectExhaustedRef.current.clear();
    explicitDisconnectRef.current = false;
    serialNeedsReselectRef.current = false;
    isReconnectingRef.current = true;
    setState((prev) => (prev.serialNeedsReselect ? { ...prev, serialNeedsReselect: false } : prev));
    // Wake stagger is owned by usePowerRecovery (~12s); reconnect immediately when scheduled.
    handleConnectionLostRef.current();
  }, [stopSerialRediscovery]);

  const releaseSerialHoldRef = useRef<() => Promise<void>>(async () => {});
  releaseSerialHoldRef.current = async () => {
    // Another protocol takes the port. If only an older radio is on it, that is no reason to give up
    // the one in use, or the one the user has just picked.
    const closedOlder = await connectionDriver.runQueuedDisconnects('meshcom');
    const pickedAnother = (): boolean =>
      connectOpeningGenerationRef.current !== null || hasLeftSerial();
    const port = getSerialOpenHold('meshcom');
    if (!closedOlder && !pickedAnother()) {
      explicitDisconnectRef.current = true;
      await releasePublishedSerialOpenHold('meshcom');
      // The port can take a while, and the user can pick another radio meanwhile.
      if (!pickedAnother()) {
        await finalizeDriverDisconnect({ disconnectDriver: true, isLent: true });
        return;
      }
    }
    if (port) await closeMeshcomSerialConnection(port);
    await releasePublishedSerialOpenHoldIfMatch('meshcom', port);
  };

  useEffect(() => {
    registerMeshcomSerialDisconnectTarget({
      isSerialConnected: () =>
        getSerialOpenHold('meshcom') != null ||
        (connectionParamsRef.current?.rfType === 'serial' && driverIdentityIdRef.current != null),
      getOpenSerialPort: () => {
        const identityId = driverIdentityIdRef.current ?? identityIdRef.current;
        if (!identityId) return getSerialOpenHold('meshcom');
        const handle = connectionDriver.getHandle(identityId) as MeshComDeviceHandle | null;
        return handle?.connection.getSerialPort?.() ?? getSerialOpenHold('meshcom');
      },
      onDisconnected: () => {
        noteSerialDeliveryFailure({
          reason: 'transport-loss',
          connectionType: 'serial',
          protocol: 'meshcom',
        });
        handleConnectionLostRef.current();
      },
      releaseHold: () => releaseSerialHoldRef.current(),
      rememberLink: () => {
        const params = connectionParamsRef.current;
        return () => {
          connectionParamsRef.current = params;
          explicitDisconnectRef.current = false;
          handleConnectionLostRef.current();
        };
      },
      keepsLastPort: () =>
        connectionParamsRef.current?.rfType === 'serial' && !explicitDisconnectRef.current,
    });
    return () => {
      registerMeshcomSerialDisconnectTarget(null);
      stopMeshcomSerialWatchdog();
    };
  }, [stopMeshcomSerialWatchdog]);

  // Noble/sidecar GATT drop — Meshtastic/MeshCore parity. Transport also emits device_status;
  // rfReconnectController coalesces double entry via onLinkLost dirty.
  useEffect(() => {
    return window.electronAPI.onGattDisconnected((sessionId) => {
      if (sessionId !== 'meshcom') return;
      const liveRfType = connectionParamsRef.current?.rfType;
      if (liveRfType != null && liveRfType !== 'ble') {
        console.debug(
          `[useMeshcomRuntime] Noble BLE disconnected — skip (connectType=${liveRfType})`,
        );
        return;
      }
      // Reconnect owner tearing down / backing off: this GATT drop is its own disconnectGatt,
      // not a new link loss — re-entering would restart the cycle (Meshtastic #1142 parity).
      const reconnectOpening = reconnectOpeningGenerationRef.current !== null;
      if (isReconnectingRef.current && !reconnectOpening) {
        console.debug(
          '[useMeshcomRuntime] Noble BLE disconnected — skip (reconnect owner teardown in progress)',
        );
        return;
      }
      // Mid-open drop or owner HELLO/connectGatt cleanup: the open failure path owns retry
      // backoff. Calling handleConnectionLost here would markDirty and restart the cycle.
      if (reconnectOpening) {
        console.debug(
          '[useMeshcomRuntime] Noble BLE disconnected — skip (reconnect open in flight)',
        );
        return;
      }
      if (!connectionParamsRef.current) {
        if (explicitDisconnectRef.current) {
          console.debug(
            '[useMeshcomRuntime] Noble BLE disconnected — skip reconnect (user disconnect)',
          );
          return;
        }
        const rehydrated = rehydrateMeshcomConnectionParamsFromStorage();
        if (rehydrated?.rfType !== 'ble') {
          console.debug(
            '[useMeshcomRuntime] Noble BLE disconnected — skip reconnect (no stored session)',
          );
          return;
        }
        connectionParamsRef.current = rehydrated;
        console.debug(
          '[useMeshcomRuntime] Noble BLE disconnected — rehydrated reconnect params from storage',
        );
      }
      if (
        shouldSkipBleReconnectAfterExhaustion({
          bleExhausted: meshcomBleReconnectExhaustedRef.current.isExhausted(),
          isReconnecting: isReconnectingRef.current,
        })
      ) {
        console.debug(
          '[useMeshcomRuntime] Noble BLE disconnected — skip reconnect (BLE budget exhausted)',
        );
        return;
      }
      console.warn('mcL1572 [useMeshcomRuntime] Noble BLE disconnected');
      handleConnectionLostRef.current();
    });
  }, []);

  useLayoutEffect(() => {
    registerMeshcomSession({
      connect,
      prepareRfConnect,
      attachRfSession,
      handleRfConnectFailure,
      finalizeDriverDisconnect,
      latchExplicitDisconnect: () => {
        if (explicitDisconnectRef.current) return false;
        explicitDisconnectRef.current = true;
        return true;
      },
      clearExplicitDisconnectLatch: () => {
        explicitDisconnectRef.current = false;
      },
      connectAutomatic,
    });
    return () => {
      registerMeshcomSession(null);
    };
  }, [
    attachRfSession,
    connect,
    connectAutomatic,
    finalizeDriverDisconnect,
    handleRfConnectFailure,
    prepareRfConnect,
  ]);

  useEffect(() => {
    attachIngestForIdentity(resolveIdentityId());
    return () => {
      detachIngest();
    };
  }, [attachIngestForIdentity, detachIngest, resolveIdentityId]);

  useEffect(() => stopSerialRediscovery, [stopSerialRediscovery]);

  const getNodes = useCallback(() => {
    const map = getIdentityNodeMap(resolveIdentityId());
    return Array.from(map.values());
  }, [resolveIdentityId]);

  const getFullNodeLabel = useCallback(
    (nodeId: number) => {
      const node = getIdentityNodeMap(resolveIdentityId()).get(nodeId);
      return node?.long_name?.trim() || node?.short_name?.trim() || String(nodeId);
    },
    [resolveIdentityId],
  );
  const getPickerStyleNodeLabel = useCallback(
    (nodeId: number) => getFullNodeLabel(nodeId),
    [getFullNodeLabel],
  );

  const syncMeshcomFavoriteBuckets = useCallback(
    (
      nodeId: number,
      favorited: boolean,
      existing: ReturnType<typeof resolveMeshcomContactIdentity>['existing'],
      syncIdentityIds: readonly IdentityId[],
      callsign?: string,
    ) => {
      for (const id of syncIdentityIds) {
        const hasRow = Boolean(useNodeStore.getState().nodes[id]?.[nodeId]);
        if (hasRow) {
          patchNodeFavorited(id, nodeId, favorited);
          continue;
        }
        // Seed every sync slot (UI / session / offline) so Contacts sees the star even when
        // the only prior copy was a history stub or a divergent identity bucket.
        const seedName = meshcomFavoriteSeedName(existing, callsign);
        if (!seedName && !existing) continue;
        seedMeshcomFavoriteNode(id, nodeId, favorited, existing, seedName);
      }
    },
    [],
  );

  const setNodeFavorited = useCallback(
    async (nodeId: number, favorited: boolean) => {
      const sessionId = resolveIdentityId();
      const { existing, syncIdentityIds } = resolveMeshcomContactIdentity(nodeId, sessionId);
      const callsign = meshcomFavoriteSeedName(existing, meshcomCallForNodeId(nodeId));
      if (!callsign) {
        // Still patch when the row exists so Contacts does not look inert; DB needs a callsign.
        if (existing) {
          syncMeshcomFavoriteBuckets(nodeId, favorited, existing, syncIdentityIds);
        }
        console.warn(
          `mcL1186 [useMeshcomRuntime] setNodeFavorited: no callsign for node ${nodeId}`,
        );
        return;
      }
      registerMeshcomCallsign(callsign);
      const prevFav = existing?.favorited ?? false;
      syncMeshcomFavoriteBuckets(nodeId, favorited, existing, syncIdentityIds, callsign);
      try {
        await window.electronAPI.db.saveMeshcomContact({
          callsign,
          identity_id: meshcomPersistIdentityId(),
          node_id: nodeId >>> 0,
          favorited: favorited ? 1 : 0,
          lat: existing?.latitude ?? null,
          lon: existing?.longitude ?? null,
          batt: existing?.batteryLevel ?? null,
          last_heard: existing?.lastHeardAt ?? null,
        });
      } catch (e) {
        console.warn('mcL1187 [useMeshcomRuntime] setNodeFavorited ' + errLikeToLogString(e));
        syncMeshcomFavoriteBuckets(nodeId, prevFav, existing, syncIdentityIds, callsign);
      }
    },
    [resolveIdentityId, syncMeshcomFavoriteBuckets],
  );

  const deleteNode = useCallback(
    async (nodeId: number) => {
      const sessionId = resolveIdentityId();
      const { existing, syncIdentityIds } = resolveMeshcomContactIdentity(nodeId, sessionId);
      const callsign = meshcomFavoriteSeedName(existing, meshcomCallForNodeId(nodeId));
      if (!callsign) {
        console.warn(`mcL1188 [useMeshcomRuntime] deleteNode: no callsign for node ${nodeId}`);
        return;
      }
      // Tombstone first so concurrent MHEARD/ingest cannot resurrect during the DB await.
      markMeshcomLocallyDeletedContact(callsign);
      let result: { changes: number } | undefined;
      try {
        result = await window.electronAPI.db.deleteMeshcomContact(
          meshcomPersistIdentityId(),
          callsign,
        );
      } catch (e: unknown) {
        clearMeshcomLocallyDeletedContact(callsign);
        console.warn('mcL1189 [useMeshcomRuntime] deleteMeshcomContact ' + errLikeToLogString(e));
        throw e;
      }
      if (result == null || typeof result.changes !== 'number') {
        clearMeshcomLocallyDeletedContact(callsign);
        throw new Error('db:deleteMeshcomContact: database unavailable');
      }
      for (const id of syncIdentityIds) {
        removeNode(id, nodeId);
      }
    },
    [resolveIdentityId],
  );

  const mapMeshcomImportParseError = useCallback(
    (message: string): string => {
      if (message === 'Invalid JSON') return t('meshcom.importInvalidJson');
      if (message === 'JSON contains no array of contacts') return t('meshcom.importNoContactRows');
      if (message === 'CSV has no data rows') return t('meshcom.importCsvEmpty');
      return message;
    },
    [t],
  );

  const importContacts = useCallback(async (): Promise<{
    imported: number;
    skipped: number;
    errors: string[];
  }> => {
    let raw: string | null;
    try {
      raw = await window.electronAPI.meshcom.openContactsImportFile();
    } catch (e: unknown) {
      console.warn('mcL1517 [useMeshcomRuntime] importContacts open file ' + errLikeToLogString(e));
      return {
        imported: 0,
        skipped: 0,
        errors: [e instanceof Error ? e.message : String(e)],
      };
    }
    if (raw == null) {
      return { imported: 0, skipped: 0, errors: [] };
    }

    const parsed = parseMeshcomContactsImport(raw);
    const errors = parsed.errors.map(mapMeshcomImportParseError);
    if (parsed.rows.length === 0) {
      return { imported: 0, skipped: parsed.skipped, errors };
    }

    const sessionId = resolveIdentityId();
    const persistId = meshcomPersistIdentityId();
    let imported = 0;
    let skipped = parsed.skipped;

    for (const row of parsed.rows) {
      const nodeId = registerMeshcomCallsign(row.callsign);
      if (!nodeId) {
        skipped++;
        errors.push(t('meshcom.importSkippedCallsign', { callsign: row.callsign }));
        continue;
      }
      const { existing, syncIdentityIds } = resolveMeshcomContactIdentity(nodeId, sessionId);
      const favorited = row.favorited ?? existing?.favorited ?? false;
      const latitude = row.lat ?? existing?.latitude ?? null;
      const longitude = row.lon ?? existing?.longitude ?? null;
      const lastHeardAt =
        row.last_heard ??
        (existing?.lastHeardAt && existing.lastHeardAt > 0 ? existing.lastHeardAt : undefined);
      const hwModel =
        row.hw_id != null ? meshcomHwLabel(row.hw_id) || undefined : existing?.hwModel;

      try {
        await window.electronAPI.db.saveMeshcomContact({
          callsign: row.callsign,
          identity_id: persistId,
          node_id: nodeId >>> 0,
          lat: latitude,
          lon: longitude,
          favorited: favorited ? 1 : 0,
          hw_id: row.hw_id ?? null,
          last_heard:
            lastHeardAt != null && lastHeardAt > 0 ? lastHeardToUnixSeconds(lastHeardAt) : null,
        });
      } catch (e: unknown) {
        skipped++;
        errors.push(t('meshcom.importSaveFailed', { callsign: row.callsign }));
        console.warn('mcL1516 [useMeshcomRuntime] importContacts save ' + errLikeToLogString(e));
        continue;
      }

      // Commit in-memory / tombstone clear only after durable save succeeds.
      clearMeshcomLocallyDeletedContact(row.callsign);
      for (const id of syncIdentityIds) {
        upsertNodeRecord(id, {
          nodeId,
          longName: row.callsign,
          shortName: row.callsign.slice(0, 4),
          latitude: latitude ?? undefined,
          longitude: longitude ?? undefined,
          favorited,
          lastHeardAt,
          hwModel,
        });
      }
      imported++;
    }

    return { imported, skipped, errors };
  }, [mapMeshcomImportParseError, resolveIdentityId, t]);

  const refreshMessagesFromDb = useCallback(async () => {
    await hydrateIdentityStoresFromDb('meshcom', resolveIdentityId(), { nodes: false });
  }, [resolveIdentityId]);

  const refreshNodesFromDb = useCallback(async () => {
    await hydrateIdentityStoresFromDb('meshcom', resolveIdentityId(), { messages: false });
  }, [resolveIdentityId]);

  const sendMessage = useCallback(
    async (text: string, channelIdx: number, destNodeId?: number) => {
      const identityId = resolveIdentityId();
      const handle = connectionDriver.getHandle(identityId);
      if (!handle) {
        throw new Error('Not connected to MeshCom radio');
      }
      const protocol = await ensureMeshcomProtocolLoaded();
      await protocol.sendMessage(handle, {
        text,
        channelIndex: channelIdx,
        destination: destNodeId,
      });
    },
    [resolveIdentityId],
  );

  const setOwner = useCallback(
    async (opts: { longName: string; shortName: string; isLicensed: boolean }) => {
      const identityId = resolveIdentityId();
      const handle = connectionDriver.getHandle(identityId);
      if (!handle) {
        throw new Error('Not connected to MeshCom radio');
      }
      const protocol = await ensureMeshcomProtocolLoaded();
      await protocol.setOwner(handle, opts);
      // Drop sync if the session was replaced/disconnected during the protocol call.
      if (connectionDriver.getHandle(identityId) !== handle) return;
      // Survive EXTUDP/KISS reconnects, which have no firmware settings to re-read.
      saveMeshcomOperatorCallsign(identityId, opts.longName);
      // protocol.setOwner updates handle.operatorCallsign; also sync UI myNodeNum (UDP/KISS).
      applyMeshcomSelfCallsign(identityId, opts.longName, {
        operatorName: opts.shortName,
        setDeviceOwner,
        setMyNodeNum: (id) => {
          setState((prev) => (prev.myNodeNum === id ? prev : { ...prev, myNodeNum: id }));
        },
      });
    },
    [resolveIdentityId],
  );

  const sendPositionToDevice = useCallback(
    async (lat: number, lon: number, alt?: number) => {
      const identityId = resolveIdentityId();
      const handle = connectionDriver.getHandle(identityId);
      if (!handle) {
        throw new Error('Not connected to MeshCom radio');
      }
      const protocol = await ensureMeshcomProtocolLoaded();
      await protocol.sendPositionToDevice(handle, lat, lon, alt);
    },
    [resolveIdentityId],
  );

  const pushStaticPositionToDevice = useCallback(async (lat: number, lon: number) => {
    const handle = connectionDriver.getHandle(identityIdRef.current) as MeshComDeviceHandle | null;
    if (!handle || (handle.transport !== 'serial' && handle.transport !== 'ble')) return;
    if (!canTransmitLocation({ protocol: 'meshcom' })) return;
    try {
      const { sendMeshcomDeviceCommand } = await import('../lib/meshcom/meshcomDeviceCommands');
      await sendMeshcomDeviceCommand(handle, `--setlat ${lat}`);
      await sendMeshcomDeviceCommand(handle, `--setlon ${lon}`);
    } catch (e) {
      console.debug(
        '[useMeshcomRuntime] pushStaticPositionToDevice non-fatal ' + errLikeToLogString(e),
      );
    }
  }, []);

  const refreshOurPosition = useCallback(async (): Promise<OurPosition | null> => {
    // Dual-protocol: this hook stays mounted on other tabs; skip OS geolocation unless CM is active.
    if (getStoredMeshProtocol() !== 'meshcom') {
      return null;
    }
    const generation = ++refreshOurPositionGenerationRef.current;
    setGpsLoading(true);
    try {
      const storedStatic = readStoredStaticGps();
      const staticLat = storedStatic?.lat;
      const staticLon = storedStatic?.lon;
      // Device GPS wins over static unless the active saved location opts into preferOverDevice.
      const radioSelf = shouldPreferStaticOverDeviceGps() ? null : readRadioSelfPosition('meshcom');
      const pos = await resolveOurPosition(
        radioSelf?.lat,
        radioSelf?.lon,
        staticLat,
        staticLon,
        radioSelf?.altitudeMeters,
      );
      if (generation !== refreshOurPositionGenerationRef.current) {
        return null;
      }
      setOurPosition(pos);
      if (getStoredMeshProtocol() === 'meshcom') {
        publishOurPositionReference(pos);
      }

      if (pos && !isLowAccuracyPosition(pos.source)) {
        const selfNodeId = state.myNodeNum;
        if (selfNodeId > 0) {
          const existing = getIdentityNodeMap(identityIdRef.current).get(selfNodeId);
          upsertNodeRecord(identityIdRef.current, {
            nodeId: selfNodeId,
            longName: existing?.long_name,
            shortName: existing?.short_name,
            latitude: pos.lat,
            longitude: pos.lon,
            lastHeardAt: Math.floor(Date.now() / 1000),
          });
        }
        if (pos.source === 'static') {
          void pushStaticPositionToDevice(pos.lat, pos.lon);
        }
      }
      return pos;
    } finally {
      if (generation === refreshOurPositionGenerationRef.current) {
        setGpsLoading(false);
      }
    }
  }, [pushStaticPositionToDevice, state.myNodeNum]);

  refreshOurPositionRef.current = refreshOurPosition;

  useEffect(() => {
    void refreshOurPositionRef.current().catch((e: unknown) => {
      console.debug('[useMeshcomRuntime] refreshOurPosition on mount ' + errLikeToLogString(e));
    });
  }, [refreshOurPosition]);

  useEffect(() => {
    mqttStatusRef.current = mqttStatus;
  }, [mqttStatus]);

  useEffect(() => {
    return window.electronAPI.mqtt.onStatus(({ status: s, protocol }) => {
      if (protocol !== 'meshcom') return;
      const prev = mqttStatusRef.current;
      mqttStatusRef.current = s;
      setMqttStatus(s);
      mirrorMqttStatusForProtocol('meshcom', s);
      if (s === 'connected') {
        setMqttConnectionLoss(false);
      } else if (consumeMqttUserDisconnect()) {
        setMqttConnectionLoss(false);
      } else if (prev === 'connected') {
        setMqttConnectionLoss(true);
      }
    });
  }, []);

  const identityIdForStore = resolveIdentityId();
  const messagesFromStore = useMessageStore((s) => s.messages[identityIdForStore]);
  const nodesFromStore = useNodeStore((s) => s.nodes[identityIdForStore]);
  const messages = useMemo(
    () => messageRecordsToChatMessages(Object.values(messagesFromStore ?? {})),
    [messagesFromStore],
  );
  const nodes = useMemo(() => nodeRecordBucketToMeshNodeMap(nodesFromStore), [nodesFromStore]);

  return useMemo(() => {
    const runtimeConnect = async (
      type: ConnectionType,
      httpAddress?: string,
      blePeripheralId?: string,
    ) => {
      const rfType: MeshcomRfTransportType =
        type === 'tcp' ||
        type === 'udp' ||
        type === 'ble' ||
        type === 'serial' ||
        type === 'http' ||
        type === 'netconsole'
          ? type
          : 'udp';
      await connect(rfType, httpAddress, blePeripheralId);
    };
    const base: ProtocolRuntime = {
      state,
      identityId: identityIdForStore,
      selfNodeId: state.myNodeNum || null,
      mqttStatus,
      mqttConnectionLoss,
      messages,
      nodes,
      deviceOwner,
      deviceLogs: [],
      rawPackets,
      queueStatus: null,
      ourPosition,
      gpsLoading,
      telemetry,
      signalTelemetry,
      environmentTelemetry,
      traceRouteResults: new Map(),
      neighborInfo: new Map(),
      channels: [],
      channelConfigs: [],
      moduleConfigs: {},
      waypoints: [],
      telemetryEnabled: null,
      telemetryDeviceUpdateInterval: undefined,

      connect: runtimeConnect as ProtocolRuntime['connect'],
      connectAutomatic: connectAutomatic as ProtocolRuntime['connectAutomatic'],
      disconnect: () => finalizeDriverDisconnect({ disconnectDriver: true }),
      onPowerSuspend,
      onPowerResume,
      prepareRfConnect: ((type: ConnectionType) => {
        const rfType: MeshcomRfTransportType =
          type === 'tcp' ||
          type === 'udp' ||
          type === 'ble' ||
          type === 'serial' ||
          type === 'http' ||
          type === 'netconsole'
            ? type
            : 'udp';
        return prepareRfConnect(rfType);
      }) as ProtocolRuntime['prepareRfConnect'],
      attachRfSession: ((driverIdentityId: string, type: ConnectionType) => {
        const rfType: MeshcomRfTransportType =
          type === 'tcp' ||
          type === 'udp' ||
          type === 'ble' ||
          type === 'serial' ||
          type === 'http' ||
          type === 'netconsole'
            ? type
            : 'udp';
        return attachRfSession(driverIdentityId, rfType);
      }) as ProtocolRuntime['attachRfSession'],
      handleRfConnectFailure: ((type: ConnectionType, driverIdentityId?: string) => {
        const rfType: MeshcomRfTransportType =
          type === 'tcp' ||
          type === 'udp' ||
          type === 'ble' ||
          type === 'serial' ||
          type === 'http' ||
          type === 'netconsole'
            ? type
            : 'udp';
        return handleRfConnectFailure(rfType, driverIdentityId);
      }) as ProtocolRuntime['handleRfConnectFailure'],
      finalizeDriverDisconnect: (() =>
        finalizeDriverDisconnect({
          disconnectDriver: true,
        })) as ProtocolRuntime['finalizeDriverDisconnect'],

      sendMessage: sendMessage as ProtocolRuntime['sendMessage'],
      setNodeFavorited,
      deleteNode,
      refreshNodesFromDb,
      refreshMessagesFromDb,
      requestRefresh,
      getNodes,
      getFullNodeLabel,
      getPickerStyleNodeLabel,
      clearRawPackets,
      hydrateRawPackets: asyncNoop,
      sendReaction: unsupportedMeshcomReaction as ProtocolRuntime['sendReaction'],
    };
    return {
      ...base,
      // Re-narrow: ProtocolRuntime marks these optional; panel actions require them.
      setNodeFavorited,
      deleteNode,
      deviceCommands,
      refreshOurPosition,
      requestMeshcomMheard,
      setOwner,
      sendPositionToDevice,
      importContacts,
    };
  }, [
    attachRfSession,
    clearRawPackets,
    connect,
    connectAutomatic,
    deviceCommands,
    deviceOwner,
    environmentTelemetry,
    finalizeDriverDisconnect,
    getFullNodeLabel,
    getNodes,
    getPickerStyleNodeLabel,
    gpsLoading,
    handleRfConnectFailure,
    importContacts,
    setNodeFavorited,
    deleteNode,
    identityIdForStore,
    messages,
    nodes,
    onPowerResume,
    onPowerSuspend,
    mqttConnectionLoss,
    mqttStatus,
    ourPosition,
    prepareRfConnect,
    rawPackets,
    refreshMessagesFromDb,
    refreshNodesFromDb,
    refreshOurPosition,
    requestMeshcomMheard,
    requestRefresh,
    sendMessage,
    sendPositionToDevice,
    setOwner,
    signalTelemetry,
    state,
    telemetry,
  ]);
}

export type MeshcomRuntime = ReturnType<typeof useMeshcomRuntime>;
