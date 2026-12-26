/* eslint-disable @typescript-eslint/require-await -- UnsupportedOperation stubs for Protocol surface not used on MeshCom yet */
import { MESHCOM_CONTACT_CAP_DEFAULT, MESHCOM_MAX_TEXT_LEN } from '@/shared/meshcomConstants';
import { MS_PER_SECOND } from '@/shared/timeConstants';

import { parseMeshcomAckPayload } from '../meshcom/meshcomAckPayload';
import { parseMeshcomAprsPhoneFrame } from '../meshcom/meshcomAprsPhone';
import {
  encodeMeshcomBleCommand,
  MESHCOM_BLE_MH_TYPE,
  parseMeshcomBleFrames,
} from '../meshcom/meshcomBleFrame';
import { meshcomCallForNodeId, registerMeshcomCallsign } from '../meshcom/meshcomCallRegistry';
import { normalizeMeshcomCallsign, parseMeshcomSrcPath } from '../meshcom/meshcomCallsign';
import {
  meshcomDestinationIsForNode,
  meshcomOutboundDest,
  resolveMeshcomDestination,
} from '../meshcom/meshcomChannel';
import {
  emptyMeshcomDeviceSettingsAccum,
  mergeMeshcomBleSettingsJson,
  type MeshcomDeviceSettingsAccum,
} from '../meshcom/meshcomDeviceSettings';
import { parseMeshcomExtUdp, serializeMeshcomExtUdp } from '../meshcom/meshcomExtUdpCodec';
import { extractMeshcomExtUdpConsoleJson } from '../meshcom/meshcomExtUdpConsole';
import {
  composeMeshcomFirmwareMsgId,
  meshcomGwPrefixFromId,
  meshcomMsgIdAdvance,
  meshcomMsgSeqFromId,
} from '../meshcom/meshcomFwMsgId';
import {
  formatMeshcomInstalledFirmware,
  meshcomFirmwareDisplay,
  meshcomHwLabel,
} from '../meshcom/meshcomHwIds';
import {
  buildMeshcomKissTxMessage,
  type MeshcomKissEvent,
  MeshcomKissSession,
  parseMeshcomInfoField,
} from '../meshcom/meshcomKissCodec';
import { getMeshcomListenGroupIds } from '../meshcom/meshcomListenGroups';
import type { MeshcomMheardStation } from '../meshcom/meshcomMheard';
import { parseMeshcomMhJson } from '../meshcom/meshcomMheard';
import {
  getMeshcomNodePasswd,
  meshcomAuthTransportFromConnectionType,
} from '../meshcom/meshcomNodePasswd';
import {
  meshcomNetConsoleSendText,
  MeshcomSerialLineBuffer,
  meshcomSerialSendText,
} from '../meshcom/meshcomSerial';
import { clampMeshcomSnifferRaw, meshcomKissFrameRawSnippet } from '../meshcom/meshcomSnifferRaw';
import { meshcomUvIndexFromAprsComment } from '../meshcom/meshcomWeatherWire';
import { meshcomBodyBudgetBytes, truncateToWireBytes } from '../meshcom/meshcomWireLimits';
import { sanitizeMeshcomWireLine } from '../meshcom/meshcomWireSanitize';
import { MESHCOM_CAPABILITIES } from '../radio/BaseRadioProvider';
import type { TransportParams } from '../types';
import {
  createMeshComConnection,
  type MeshComConnection,
  transportParamsToMeshCom,
} from './meshcom/MeshComTransport';
import { meshcomIdentitySignature } from './meshcomIdentitySignature';
import type {
  DomainEvent,
  MeshcomRxEvent,
  Protocol,
  SendMessageOptions,
  SendResult,
} from './Protocol';
import { UnsupportedOperation } from './Protocol';

const unsupported = (op: string) => {
  throw new UnsupportedOperation(`meshcom ${op}`);
};

/** How long sendMessage waits for a KISS TX_RESULT before failing the promise. */
const MESHCOM_KISS_TX_ACK_TIMEOUT_MS = 8 * MS_PER_SECOND;
/**
 * Short bounded debounce before flushing KISS DATA when no RX_META follows (e.g. `--kiss meta off`).
 * Keeps normal DATA+RX_META pairing intact while ensuring solitary frames/ACKs never stall.
 */
export const MESHCOM_KISS_PENDING_DATA_FLUSH_MS = 100;

/** Drop inbound text that matches a recent outbound inject (EXTUDP/serial/BLE/KISS TX echo). */
const MESHCOM_TX_ECHO_TTL_MS = 5 * MS_PER_SECOND;
const MESHCOM_TX_ECHO_MAX = 16;

export interface MeshcomRecentOutbound {
  /** Normalized wire dest (`*`, GRC digits, or callsign). */
  dst: string;
  msg: string;
  at: number;
}

function settleKissTxWaiter(
  handle: MeshComDeviceHandle,
  msgId: number,
  outcome: 'ack' | 'nack',
  statusByte: number,
  firmwareMsgId?: number,
): void {
  const waiter = handle.kissTxWaiters.get(msgId);
  if (!waiter) return;
  handle.kissTxWaiters.delete(msgId);
  clearTimeout(waiter.timer);
  if (outcome === 'ack') {
    waiter.resolve(firmwareMsgId);
    return;
  }
  waiter.reject(new Error(`KISS TX rejected status=0x${statusByte.toString(16)}`));
}

function clearKissTxWaiters(handle: MeshComDeviceHandle): void {
  for (const waiter of handle.kissTxWaiters.values()) {
    clearTimeout(waiter.timer);
    waiter.reject(new Error('MeshCom connection closed'));
  }
  handle.kissTxWaiters.clear();
}

/** Runtime handle returned by {@link meshcomProtocol.createDevice}. */
export interface MeshComDeviceHandle {
  connection: MeshComConnection;
  transport: 'udp' | 'tcp' | 'netconsole' | 'serial' | 'ble';
  /** Operator callsign for KISS TX src (SSID 0–15). */
  operatorCallsign: string;
  /** nodeId → callsign learned from inbound traffic. */
  callsignByNodeId: Map<number, string>;
  kissSession: MeshcomKissSession | null;
  nextMsgNumber: number;
  /** Low 10-bit seq (`meshcom_settings.node_msgid`); advanced on each RF inject. */
  firmwareMsgSeq: number;
  /** High bits of outbound msg_id when learned from traffic (`_GW_ID & 0x3FFFFF`). */
  firmwareGwIdPrefix: number | null;
  /** Pending KISS TX_RESULT waiters keyed by msg number (TCP only). */
  kissTxWaiters: Map<
    number,
    {
      resolve: (firmwareMsgId?: number) => void;
      reject: (err: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >;
  /** Serializes outbound KISS TX frames so only one TX_RESULT waiter is in flight at a time. */
  kissTxChain?: Promise<void>;
  /** Set on disconnect/destroy/ambiguous KISS TX timeout so queued sends fail fast. */
  closed?: boolean;
  /** Set when subscribe's teardown retires this handle (e.g. superseded open on a shared TCP socket). */
  retired?: boolean;
  /** BLE `{HELLO}` / `--info` settings accumulator (mutated by subscribe). */
  deviceSettings: MeshcomDeviceSettingsAccum;
  /** Resolvers waiting for BLE `CONFFIN` (or serial collect finish). */
  deviceSettingsWaiters: (() => void)[];
  /** While set, inbound TYP MH JSON is appended for on-demand `--mheard` (BLE). */
  mheardInFlight: MeshcomMheardStation[] | null;
  /** Recent outbound text for TX-echo suppression (mutated by send/subscribe). */
  recentOutbound: MeshcomRecentOutbound[];
}

function learnMeshcomGwPrefixFromMsgId(handle: MeshComDeviceHandle, msgId: number): void {
  if (!Number.isFinite(msgId) || msgId <= 0) return;
  const prefix = meshcomGwPrefixFromId(msgId);
  if (prefix !== 0) handle.firmwareGwIdPrefix = prefix;
}

/** Advance allocation only from authoritative local TX observation (never peer ACKs). */
function syncMeshcomOutboundSeqFromObserved(handle: MeshComDeviceHandle, msgId: number): void {
  if (!Number.isFinite(msgId) || msgId <= 0) return;
  const seq = meshcomMsgSeqFromId(msgId);
  if (seq > 0 && seq >= handle.firmwareMsgSeq) {
    handle.firmwareMsgSeq = meshcomMsgIdAdvance(seq);
  }
}

function noteLocalMeshcomFirmwareMsgId(handle: MeshComDeviceHandle, msgId: number): void {
  learnMeshcomGwPrefixFromMsgId(handle, msgId);
  syncMeshcomOutboundSeqFromObserved(handle, msgId);
}

function isLocalMeshcomSource(handle: MeshComDeviceHandle, sourceCall: string): boolean {
  const src = normalizeMeshcomCallsign(sourceCall);
  if (!src) return false;
  const op =
    normalizeMeshcomCallsign(handle.operatorCallsign) ||
    normalizeMeshcomCallsign(handle.deviceSettings.call ?? '');
  return op.length > 0 && src === op;
}

function normalizeMeshcomEchoDst(dst: string): string {
  const resolved = resolveMeshcomDestination(dst);
  if (resolved.channelIndex === 0) return '*';
  if (resolved.channelIndex > 0) return String(resolved.channelIndex);
  return resolved.wireDest;
}

function noteRecentOutbound(handle: MeshComDeviceHandle, dst: string, msg: string): void {
  const now = Date.now();
  const entry: MeshcomRecentOutbound = {
    dst: normalizeMeshcomEchoDst(dst),
    msg,
    at: now,
  };
  handle.recentOutbound = handle.recentOutbound.filter((e) => now - e.at <= MESHCOM_TX_ECHO_TTL_MS);
  handle.recentOutbound.push(entry);
  if (handle.recentOutbound.length > MESHCOM_TX_ECHO_MAX) {
    handle.recentOutbound.shift();
  }
}

function findRecentOutboundEchoIndex(
  handle: MeshComDeviceHandle,
  dst: string,
  msg: string,
): number {
  const now = Date.now();
  const wantDst = normalizeMeshcomEchoDst(dst);
  const idx = handle.recentOutbound.findIndex(
    (e) => now - e.at <= MESHCOM_TX_ECHO_TTL_MS && e.dst === wantDst && e.msg === msg,
  );
  if (idx < 0) {
    handle.recentOutbound = handle.recentOutbound.filter(
      (e) => now - e.at <= MESHCOM_TX_ECHO_TTL_MS,
    );
  }
  return idx;
}

function parseMeshcomInboundMsgId(raw: string | number | undefined): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return raw >>> 0;
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const asDec = Number.parseInt(raw, 10);
  if (Number.isFinite(asDec) && asDec > 0 && String(asDec) === raw.trim()) return asDec >>> 0;
  const asHex = Number.parseInt(raw, 16);
  if (Number.isFinite(asHex) && asHex > 0) return asHex >>> 0;
  return null;
}

/**
 * Drop own TX chat echoes. A matching dest+text from another station must not
 * suppress traffic or teach `operatorCallsign` — callsign comes from settings
 * or an explicit self frame. Serial/BLE `{PEER}text` and sourceless `::text`
 * inject echoes have no foreign SOURCE (the brace is the outbound destination).
 */
function shouldDropLocalMeshcomText(
  handle: MeshComDeviceHandle,
  sourceCall: string,
  dst: string,
  msg: string,
): boolean {
  const local = isLocalMeshcomSource(handle, sourceCall);
  const echoIdx = findRecentOutboundEchoIndex(handle, dst, msg);
  const echo = echoIdx >= 0;
  if (!local && !echo) return false;

  const src = normalizeMeshcomCallsign(sourceCall);
  const echoDstNorm = normalizeMeshcomEchoDst(dst);
  if (!local) {
    const injectEcho = echo && src.length > 0 && src === echoDstNorm;
    const sourcelessEcho = echo && src.length === 0;
    if (!injectEcho && !sourcelessEcho) return false;
  }

  if (echo) {
    handle.recentOutbound.splice(echoIdx, 1);
  }
  return true;
}

function allocateMeshcomOutboundPacketId(handle: MeshComDeviceHandle): number {
  const seq = handle.firmwareMsgSeq;
  if (handle.firmwareGwIdPrefix != null) {
    return composeMeshcomFirmwareMsgId(handle.firmwareGwIdPrefix, seq);
  }
  return seq;
}

function advanceMeshcomOutboundMsgSeq(handle: MeshComDeviceHandle): number {
  handle.firmwareMsgSeq = meshcomMsgIdAdvance(handle.firmwareMsgSeq);
  return handle.firmwareMsgSeq;
}

/** Rewind only if no concurrent send advanced the sequence past this send's value. */
function rollbackMeshcomOutboundMsgSeqIfUnchanged(
  handle: MeshComDeviceHandle,
  seq: number,
  advancedSeq: number,
): void {
  if (handle.firmwareMsgSeq === advancedSeq) handle.firmwareMsgSeq = seq;
}

function rememberCallsign(handle: MeshComDeviceHandle, callsign: string): number {
  const normalized = normalizeMeshcomCallsign(callsign);
  if (!normalized) return 0;
  // Keep the session map and global registry in sync before text_message emit so
  // ingest can resolve the real callsign even when node_info arrives next.
  const nodeId = registerMeshcomCallsign(normalized);
  const map = handle.callsignByNodeId;
  const isNew = !map.has(nodeId);
  if (isNew && map.size >= MESHCOM_CONTACT_CAP_DEFAULT) {
    const oldest = map.keys().next().value;
    if (oldest != null) map.delete(oldest);
  } else if (!isNew) {
    // Refresh insertion order (LRU-ish) for known callsigns.
    map.delete(nodeId);
  }
  map.set(nodeId, normalized);
  return nodeId;
}

function notifyDeviceSettingsWaiters(handle: MeshComDeviceHandle): void {
  const waiters = handle.deviceSettingsWaiters.splice(0, handle.deviceSettingsWaiters.length);
  for (const resolve of waiters) resolve();
}

function emitDeviceTelemetry(
  emit: (event: DomainEvent) => void,
  opts: {
    nodeId: number;
    batteryLevel?: number;
    voltage?: number;
    temperature?: number;
    relativeHumidity?: number;
    barometricPressure?: number;
    gasResistance?: number;
    co2?: number;
    uvIndex?: number;
    windSpeed?: number;
    windGust?: number;
  },
): void {
  const hasDevice =
    opts.batteryLevel != null ||
    opts.voltage != null ||
    opts.temperature != null ||
    opts.relativeHumidity != null ||
    opts.barometricPressure != null ||
    opts.gasResistance != null ||
    opts.co2 != null ||
    opts.uvIndex != null ||
    opts.windSpeed != null ||
    opts.windGust != null;
  if (!hasDevice) return;
  emit({
    type: 'telemetry',
    payload: {
      nodeId: opts.nodeId,
      timestamp: Date.now(),
      batteryLevel: opts.batteryLevel,
      voltage: opts.voltage,
      temperature: opts.temperature,
      relativeHumidity: opts.relativeHumidity,
      barometricPressure: opts.barometricPressure,
      gasResistance: opts.gasResistance,
      co2: opts.co2,
      uvIndex: opts.uvIndex,
      windSpeed: opts.windSpeed,
      windGust: opts.windGust,
    },
  });
}

function emitSelfFromSettings(
  handle: MeshComDeviceHandle,
  emit: (event: DomainEvent) => void,
): void {
  const call = handle.deviceSettings.call;
  if (!call) return;
  handle.operatorCallsign = call;
  const nodeId = rememberCallsign(handle, call);
  const now = Date.now();
  const freqMhz = Number.parseFloat(handle.deviceSettings.freqMhz ?? '');
  const txPower = Number.parseInt(handle.deviceSettings.txPower ?? '', 10);
  emit({
    type: 'device_self_info',
    payload: {
      name: call,
      publicKey: new Uint8Array(0),
      type: 0,
      txPower: Number.isFinite(txPower) ? txPower : 0,
      radioFreq: Number.isFinite(freqMhz) ? Math.round(freqMhz * 1_000_000) : 0,
      batteryMilliVolts:
        handle.deviceSettings.battVoltage != null
          ? Math.round(handle.deviceSettings.battVoltage * 1000)
          : undefined,
      manualAddContacts: false,
    },
  });
  const selfFw = formatMeshcomInstalledFirmware(
    handle.deviceSettings.fwver,
    handle.deviceSettings.buildDate,
  );
  emit({
    type: 'node_info',
    payload: {
      nodeId,
      longName: call,
      shortName: (handle.deviceSettings.operatorName || call).slice(0, 4),
      lastHeardAt: now,
      batteryLevel: handle.deviceSettings.battPercent,
      voltage: handle.deviceSettings.battVoltage,
      firmwareVersion: selfFw ?? undefined,
    },
  });
  emitDeviceTelemetry(emit, {
    nodeId,
    batteryLevel: handle.deviceSettings.battPercent,
    voltage: handle.deviceSettings.battVoltage,
    temperature: handle.deviceSettings.temperatureC,
    relativeHumidity: handle.deviceSettings.humidityPct,
    barometricPressure: handle.deviceSettings.pressureHpa,
    gasResistance: handle.deviceSettings.gasResistance,
    co2: handle.deviceSettings.co2Ppm,
    uvIndex: handle.deviceSettings.uvIndex,
    windSpeed: handle.deviceSettings.windSpeedMs,
    windGust: handle.deviceSettings.windGustMs,
  });
  if (selfFw) {
    emit({
      type: 'device_metadata',
      payload: { firmwareVersion: selfFw },
    });
  }
}

function tryIngestSettingsJson(
  handle: MeshComDeviceHandle,
  text: string,
  emit: (event: DomainEvent) => void,
): boolean {
  // BLE notifies may still carry trailing NULs if a caller bypassed parseMeshcomBleFrames.
  const trimmed = text.replace(/\0/g, '').trim();
  if (!trimmed.startsWith('{') || !trimmed.includes('"TYP"')) return false;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed) as unknown;
  } catch (e) {
    console.debug(
      '[MeshComProtocol] settings JSON parse failed ' +
        (e instanceof Error ? e.message : String(e)),
    );
    return false;
  }
  const { confFin } = mergeMeshcomBleSettingsJson(handle.deviceSettings, parsed);
  let typ = '';
  if (typeof parsed === 'object' && parsed !== null && 'TYP' in parsed) {
    const typVal = (parsed as Record<string, unknown>).TYP;
    if (typeof typVal === 'string' || typeof typVal === 'number') typ = String(typVal);
  }
  if (typ === 'MH') {
    const station = parseMeshcomMhJson(parsed);
    if (station) {
      handle.mheardInFlight?.push(station);
      const nodeId = rememberCallsign(handle, station.callsign);
      const now = Date.now();
      emit({
        type: 'node_info',
        payload: {
          nodeId,
          longName: station.callsign,
          shortName: station.callsign.slice(0, 4),
          lastHeardAt: now,
          snr: station.snr,
          rssi: station.rssi,
          hwModel: meshcomHwLabel(station.hwId) || undefined,
          meshcomMheard: station,
        },
      });
    }
  }
  if (typ === 'IO') {
    emit({
      type: 'device_log',
      payload: {
        message: typeof parsed === 'object' ? JSON.stringify(parsed) : 'IO',
        time: Date.now(),
        source: 'meshcom-io',
        level: 0,
      },
    });
  }
  // Emit self + telemetry as soon as call/battery/weather arrive (not only on CONFFIN).
  if (handle.deviceSettings.call && (typ === 'I' || typ === 'W' || typ === 'IS1' || confFin)) {
    emitSelfFromSettings(handle, emit);
  }
  if (confFin) {
    notifyDeviceSettingsWaiters(handle);
  }
  return true;
}

function resolveDestinationCallsign(handle: MeshComDeviceHandle, opts: SendMessageOptions): string {
  // DM peer wins over a stale positive GRC channelIndex (Chat keeps the last group pill
  // when opening a DM tab).
  if (opts.destination != null && opts.destination !== 0xffffffff) {
    // The connection's map holds only stations heard since connect. After a restart the
    // app-wide registry, filled from saved history, still knows a DM peer.
    const known =
      handle.callsignByNodeId.get(opts.destination) ?? meshcomCallForNodeId(opts.destination);
    if (known) return known;
    throw new Error(
      `meshcom sendMessage: unknown destination nodeId ${opts.destination} (no callsign mapping)`,
    );
  }
  if (opts.channelIndex != null && opts.channelIndex > 0) {
    return meshcomOutboundDest({ channelIndex: opts.channelIndex });
  }
  return '*';
}

function emitMeshcomRx(emit: (event: DomainEvent) => void, entry: MeshcomRxEvent): void {
  emit({
    type: 'meshcom_rx',
    payload: { ...entry, raw: clampMeshcomSnifferRaw(entry.raw) },
  });
}

function localMeshcomOperatorCallsign(handle: MeshComDeviceHandle): string {
  return (
    normalizeMeshcomCallsign(handle.operatorCallsign) ||
    normalizeMeshcomCallsign(handle.deviceSettings.call ?? '')
  );
}

/** True when `destRaw` is this node's operator callsign (DM delivery ACK addressed to us). */
function isLocalMeshcomDeliveryDestination(
  handle: MeshComDeviceHandle,
  destRaw: string | undefined,
): boolean {
  const dest = normalizeMeshcomCallsign(destRaw ?? '');
  if (!dest || dest === '*') return false;
  const local = localMeshcomOperatorCallsign(handle);
  return local.length > 0 && local === dest;
}

/**
 * Divert MeshCom ACK/REJ chat text (no text_message bubble).
 * `fromCall` / `fromNodeId` are the ACK sender (peer).
 * `destCall` is the frame addressee; delivery `meshtastic_routing_ack` emits only when it is us.
 */
function emitMeshcomTextAckIfPresent(
  handle: MeshComDeviceHandle,
  emit: (event: DomainEvent) => void,
  opts: {
    text: string;
    fromCall?: string;
    fromNodeId?: number;
    /** Frame / APRS addressee (who the ACK is for). */
    destCall?: string;
    transport: MeshcomRxEvent['transport'];
    digis?: string[];
    hopsAway?: number;
    snr?: number | null;
    rssi?: number | null;
    viaServer?: boolean;
    raw?: Uint8Array;
    msgId?: number | string;
    now?: number;
  },
): boolean {
  const ack = parseMeshcomAckPayload(opts.text);
  if (!ack) return false;
  const now = opts.now ?? Date.now();
  const sourceCall = opts.fromCall?.trim();
  const from =
    opts.fromNodeId != null && opts.fromNodeId > 0
      ? opts.fromNodeId
      : sourceCall
        ? rememberCallsign(handle, sourceCall)
        : undefined;
  const requestId = Number.parseInt(ack.ackNumber, 10);
  const isAck = ack.kind === 'ack';
  emit({
    type: 'device_log',
    payload: {
      message: `${opts.transport.toUpperCase()} ${ack.kind}${ack.ackNumber}`,
      time: now,
      source: 'meshcom-ack',
      level: 0,
    },
  });
  emitMeshcomRx(emit, {
    ts: now,
    snr: opts.snr ?? null,
    rssi: opts.rssi ?? null,
    kind: 'ack',
    transport: opts.transport,
    originCallsign: sourceCall ?? '',
    digis: opts.digis ? [...opts.digis] : [],
    hopsAway: opts.hopsAway ?? 0,
    fromNodeId: from ?? null,
    msgId: Number.isFinite(requestId) ? requestId : (opts.msgId ?? ack.ackNumber),
    viaServer: opts.viaServer,
    raw: opts.raw ?? new Uint8Array(),
  });
  // Delivery settle only for ACKs addressed to this operator (frame dest or body CALLPAD).
  const deliveryDest = opts.destCall ?? ack.attributionCall;
  if (isLocalMeshcomDeliveryDestination(handle, deliveryDest)) {
    emit({
      type: 'meshtastic_routing_ack',
      payload: {
        requestId: Number.isFinite(requestId) ? requestId : 0,
        // MeshCom APRS ack/rej is not Meshtastic cryptographic proof.
        ackProofStatus: 0,
        isAck,
        ...(from != null ? { from } : {}),
        ...(sourceCall ? { attributionCall: sourceCall } : {}),
      },
    });
  }
  return true;
}

function meshcomSerialOrExtUdpTransport(device: MeshComDeviceHandle): MeshcomRxEvent['transport'] {
  if (device.transport === 'serial' || device.transport === 'netconsole') return 'serial';
  if (device.transport === 'ble') return 'ble';
  return 'extudp';
}

function textMessageToFromDest(
  handle: MeshComDeviceHandle,
  destRaw: string | undefined,
): { to: number; channelIndex: number } {
  const dest = resolveMeshcomDestination(destRaw);
  if (dest.channelIndex === 0) return { to: 0xffffffff, channelIndex: 0 };
  if (dest.channelIndex > 0) return { to: 0xffffffff, channelIndex: dest.channelIndex };
  const local = localMeshcomOperatorCallsign(handle);
  // A truncated wire form (`OE1ABCDE`) is still this station. Persist the full callsign's id.
  if (
    local &&
    meshcomDestinationIsForNode(destRaw, { operatorCallsign: local, listenGroupIds: [-1] })
  ) {
    return { to: rememberCallsign(handle, local), channelIndex: -1 };
  }
  const to = dest.toNodeId || rememberCallsign(handle, dest.wireDest);
  return { to, channelIndex: -1 };
}

function emitPhoneAprsEvents(
  handle: MeshComDeviceHandle,
  bytes: Uint8Array,
  emit: (event: DomainEvent) => void,
): void {
  const parsed = parseMeshcomAprsPhoneFrame(bytes);
  const now = Date.now();
  if (parsed.kind === 'ack') {
    emit({
      type: 'device_log',
      payload: {
        message: `ACK msg=${parsed.ackMsgId.toString(16)} type=${parsed.ackType}`,
        time: now,
        source: 'meshcom-ack',
        level: 0,
      },
    });
    const attr = parsed.attributionCall?.trim();
    const from = attr != null && attr.length > 0 ? rememberCallsign(handle, attr) : undefined;
    emitMeshcomRx(emit, {
      ts: now,
      snr: null,
      rssi: null,
      kind: 'ack',
      transport: 'ble',
      originCallsign: attr ?? '',
      digis: [],
      hopsAway: 0,
      fromNodeId: from ?? null,
      msgId: parsed.ackMsgId,
      raw: bytes,
    });
    emit({
      type: 'meshtastic_routing_ack',
      payload: {
        requestId: parsed.ackMsgId,
        // Phone 0x41 has no authenticated sender — never claim Meshtastic VALID.
        ackProofStatus: 0,
        isAck: true,
        ...(from != null ? { from } : {}),
        ...(attr ? { attributionCall: attr } : {}),
      },
    });
    return;
  }
  if (parsed.kind === 'text') {
    if (shouldDropLocalMeshcomText(handle, parsed.sourceCall, parsed.destCall, parsed.text)) {
      noteLocalMeshcomFirmwareMsgId(handle, parsed.msgId);
      return;
    }
    if (
      emitMeshcomTextAckIfPresent(handle, emit, {
        text: parsed.text,
        fromCall: parsed.sourceCall,
        destCall: parsed.destCall,
        transport: 'ble',
        digis: parsed.digis,
        hopsAway: parsed.hopCount,
        viaServer: parsed.viaServer,
        raw: bytes,
        msgId: parsed.msgId,
        now,
      })
    ) {
      return;
    }
    const from = rememberCallsign(handle, parsed.sourceCall);
    const { to, channelIndex } = textMessageToFromDest(handle, parsed.destCall);
    emitMeshcomRx(emit, {
      ts: now,
      snr: null,
      rssi: null,
      kind: 'msg',
      transport: 'ble',
      originCallsign: parsed.sourceCall,
      digis: parsed.digis,
      hopsAway: parsed.hopCount,
      fromNodeId: from,
      msgId: parsed.msgId,
      viaServer: parsed.viaServer,
      raw: bytes,
    });
    emit({
      type: 'node_info',
      payload: {
        nodeId: from,
        longName: parsed.sourceCall,
        shortName: parsed.sourceCall.slice(0, 4),
        lastHeardAt: now,
        hopsAway: parsed.hopCount,
        hwModel: meshcomHwLabel(parsed.hwId) || undefined,
      },
    });
    emit({
      type: 'text_message',
      payload: {
        id: `meshcom-ble-${parsed.msgId.toString(16)}`,
        from,
        to,
        payload: parsed.text,
        channelIndex,
        timestamp: now,
        hopCount: parsed.hopCount,
        ...(parsed.digis.length > 0 ? { rxPathCallsigns: parsed.digis } : {}),
        receivedVia: parsed.viaServer ? 'network' : 'rf',
      },
    });
    return;
  }
  if (parsed.kind === 'position') {
    const from = rememberCallsign(handle, parsed.sourceCall);
    emitMeshcomRx(emit, {
      ts: now,
      snr: null,
      rssi: null,
      kind: 'pos',
      transport: 'ble',
      originCallsign: parsed.sourceCall,
      digis: parsed.digis,
      hopsAway: parsed.hopCount,
      fromNodeId: from,
      msgId: parsed.msgId,
      raw: bytes,
    });
    emit({
      type: 'node_info',
      payload: {
        nodeId: from,
        longName: parsed.sourceCall,
        shortName: parsed.sourceCall.slice(0, 4),
        lastHeardAt: now,
        latitude: parsed.latitude,
        longitude: parsed.longitude,
        altitude: parsed.altitudeM,
        batteryLevel: parsed.batteryPercent,
        hopsAway: parsed.hopCount,
        hwModel: meshcomHwLabel(parsed.hwId) || undefined,
      },
    });
    emit({
      type: 'position',
      payload: {
        nodeId: from,
        latitude: parsed.latitude,
        longitude: parsed.longitude,
        altitude: parsed.altitudeM,
        timestamp: now,
      },
    });
    const uvIndex = meshcomUvIndexFromAprsComment(parsed.comment);
    if (parsed.batteryPercent != null || uvIndex != null) {
      emitDeviceTelemetry(emit, {
        nodeId: from,
        batteryLevel: parsed.batteryPercent,
        uvIndex,
      });
    }
  }
}

function emitExtUdpEvents(
  handle: MeshComDeviceHandle,
  raw: Uint8Array,
  emit: (event: DomainEvent) => void,
  transport: MeshcomRxEvent['transport'],
): void {
  const parsed = parseMeshcomExtUdp(raw);
  if (!parsed) return;
  const now = Date.now();

  if (parsed.type === 'msg') {
    const { origin, digis, hopCount } = parseMeshcomSrcPath(parsed.src);
    const sourceCall = origin || parsed.src;
    if (shouldDropLocalMeshcomText(handle, sourceCall, parsed.dst, parsed.msg)) {
      const msgId = parseMeshcomInboundMsgId(parsed.msg_id);
      if (msgId != null) noteLocalMeshcomFirmwareMsgId(handle, msgId);
      return;
    }
    if (
      emitMeshcomTextAckIfPresent(handle, emit, {
        text: parsed.msg,
        fromCall: sourceCall,
        destCall: parsed.dst,
        transport,
        digis,
        hopsAway: hopCount,
        snr: parsed.snr ?? null,
        rssi: parsed.rssi ?? null,
        raw,
        ...(parsed.msg_id != null ? { msgId: parsed.msg_id } : {}),
        now,
      })
    ) {
      return;
    }
    const from = rememberCallsign(handle, sourceCall);
    const { to, channelIndex } = textMessageToFromDest(handle, parsed.dst);
    emitMeshcomRx(emit, {
      ts: now,
      snr: parsed.snr ?? null,
      rssi: parsed.rssi ?? null,
      kind: 'msg',
      transport,
      originCallsign: origin || sourceCall,
      digis,
      hopsAway: hopCount,
      fromNodeId: from,
      ...(parsed.msg_id != null ? { msgId: parsed.msg_id } : {}),
      raw,
    });
    if (origin) {
      emit({
        type: 'node_info',
        payload: {
          nodeId: from,
          longName: origin,
          shortName: origin.slice(0, 4),
          lastHeardAt: now,
          snr: parsed.snr,
          rssi: parsed.rssi,
          hopsAway: hopCount,
          hwModel: meshcomHwLabel(parsed.hw_id) || undefined,
          firmwareVersion: meshcomFirmwareDisplay(parsed.firmware, parsed.fw_sub) ?? undefined,
        },
      });
    }
    // ExtUDP floods all LoRa text; only create chat for ALL / listen GRC / DM to us.
    if (
      !meshcomDestinationIsForNode(parsed.dst, {
        operatorCallsign: localMeshcomOperatorCallsign(handle),
        listenGroupIds: getMeshcomListenGroupIds(),
      })
    ) {
      return;
    }
    emit({
      type: 'text_message',
      payload: {
        id: parsed.msg_id ?? `meshcom-udp-${from}-${now}`,
        from,
        to,
        payload: parsed.msg,
        channelIndex,
        timestamp: now,
        rxSnr: parsed.snr,
        rxRssi: parsed.rssi,
        hopCount,
        ...(digis.length > 0 ? { rxPathCallsigns: digis } : {}),
      },
    });
    return;
  }

  if (parsed.type === 'pos') {
    const { origin, hopCount } = parseMeshcomSrcPath(parsed.src);
    const nodeId = rememberCallsign(handle, origin || parsed.src);
    let latitude = parsed.lat;
    let longitude = parsed.long;
    if (latitude != null && parsed.lat_dir?.toUpperCase() === 'S') latitude = -latitude;
    if (longitude != null && parsed.long_dir?.toUpperCase() === 'W') longitude = -longitude;

    const { digis: posDigis } = parseMeshcomSrcPath(parsed.src);
    emitMeshcomRx(emit, {
      ts: now,
      snr: parsed.snr ?? null,
      rssi: parsed.rssi ?? null,
      kind: 'pos',
      transport,
      originCallsign: origin || parsed.src,
      digis: posDigis,
      hopsAway: hopCount,
      fromNodeId: nodeId,
      raw,
    });

    emit({
      type: 'node_info',
      payload: {
        nodeId,
        longName: origin || parsed.src,
        shortName: (origin || parsed.src).slice(0, 4),
        lastHeardAt: now,
        latitude: latitude ?? undefined,
        longitude: longitude ?? undefined,
        altitude: parsed.alt,
        batteryLevel: parsed.batt,
        snr: parsed.snr,
        rssi: parsed.rssi,
        hopsAway: hopCount,
        hwModel: meshcomHwLabel(parsed.hw_id) || undefined,
        firmwareVersion: meshcomFirmwareDisplay(parsed.firmware, parsed.fw_sub) ?? undefined,
      },
    });
    const uvIndex = meshcomUvIndexFromAprsComment(parsed.msg);
    if (parsed.batt != null || uvIndex != null) {
      emitDeviceTelemetry(emit, {
        nodeId,
        batteryLevel: parsed.batt,
        uvIndex,
      });
    }
    if (
      latitude != null &&
      longitude != null &&
      Number.isFinite(latitude) &&
      Number.isFinite(longitude)
    ) {
      emit({
        type: 'position',
        payload: {
          nodeId,
          latitude,
          longitude,
          altitude: parsed.alt,
          timestamp: now,
        },
      });
    }
    return;
  }

  // Remaining inbound variant is `tele` (msg/pos returned above).
  const { origin, digis: teleDigis, hopCount: teleHops } = parseMeshcomSrcPath(parsed.src ?? '');
  if (!origin && !parsed.src) return;
  const nodeId = rememberCallsign(handle, origin || parsed.src || '');
  emitMeshcomRx(emit, {
    ts: now,
    snr: typeof parsed.snr === 'number' ? parsed.snr : null,
    rssi: typeof parsed.rssi === 'number' ? parsed.rssi : null,
    kind: 'tele',
    transport,
    originCallsign: origin || parsed.src || '',
    digis: teleDigis,
    hopsAway: teleHops,
    fromNodeId: nodeId,
    raw,
  });
  emit({
    type: 'node_info',
    payload: {
      nodeId,
      longName: origin || parsed.src,
      shortName: (origin || parsed.src || '').slice(0, 4),
      lastHeardAt: now,
      batteryLevel: parsed.batt,
    },
  });
  emitDeviceTelemetry(emit, {
    nodeId,
    batteryLevel: parsed.batt,
    temperature: parsed.temp ?? parsed.temp2,
    relativeHumidity: parsed.hum,
    barometricPressure: parsed.press ?? parsed.qnh,
    gasResistance: parsed.gasres,
    co2: parsed.co2,
    uvIndex: parsed.uv != null && parsed.uv >= 0 ? parsed.uv : undefined,
  });
}

/**
 * Serial/BLE console line:
 * - `{CALL}text` / `::text` → chat inject
 * - other lines (e.g. `--info` replies) → device_log for the Device Commands console
 * - outbound `--cmd` echoes are ignored; firmware banners like `--MeshCom 4.40a …` are kept
 */
function emitConsoleTextLine(
  handle: MeshComDeviceHandle,
  line: string,
  emit: (event: DomainEvent) => void,
): void {
  const trimmed = line.trim();
  if (!trimmed) return;
  // Drop command echoes (`--info`, `--wx …`); keep `--MeshCom …` firmware banner.
  if (/^--(?!MeshCom\b)/i.test(trimmed)) return;

  const now = Date.now();
  const brace = /^\{([^}]+)\}(.*)$/.exec(trimmed);
  if (brace) {
    const destRaw = brace[1].trim();
    const text = brace[2].trimEnd().slice(0, MESHCOM_MAX_TEXT_LEN);
    if (!destRaw || !text) return;
    // EXTUDP JSON also starts with `{` — only treat as brace-directed when not JSON.
    if (trimmed.startsWith('{"') || trimmed.startsWith('{ ')) return;
    const dest = resolveMeshcomDestination(destRaw);
    // Inbound `{CALL}text` is from that callsign (ALL/group dest is rare on serial RX).
    const fromCall =
      dest.channelIndex === -1 ? dest.wireDest : normalizeMeshcomCallsign(destRaw) || destRaw;
    // Match send history dest: GRC index, ALL (`*`), or DM callsign (not `*` for DMs).
    const echoDst =
      dest.channelIndex > 0
        ? String(dest.channelIndex)
        : dest.channelIndex === 0
          ? '*'
          : dest.wireDest;
    if (shouldDropLocalMeshcomText(handle, fromCall, echoDst, text)) return;
    const consoleTransport =
      handle.transport === 'ble' ? 'ble' : handle.transport === 'netconsole' ? 'serial' : 'serial';
    if (
      emitMeshcomTextAckIfPresent(handle, emit, {
        text,
        fromCall,
        // Brace form is peer→us DM; delivery dest is this operator when known.
        destCall: localMeshcomOperatorCallsign(handle) || undefined,
        transport: consoleTransport,
        now,
      })
    ) {
      return;
    }
    const from = rememberCallsign(handle, fromCall);
    // DM: peer is the braced callsign (inbound attribution). ALL/group use broadcast `to`.
    const { to, channelIndex } =
      dest.channelIndex > 0
        ? { to: 0xffffffff, channelIndex: dest.channelIndex }
        : dest.channelIndex === 0
          ? { to: 0xffffffff, channelIndex: 0 }
          : { to: from > 0 ? from : 0xffffffff, channelIndex: -1 };
    emit({
      type: 'node_info',
      payload: {
        nodeId: from,
        longName: fromCall,
        shortName: fromCall.slice(0, 4),
        lastHeardAt: now,
      },
    });
    emit({
      type: 'text_message',
      payload: {
        id: `meshcom-console-${from}-${now}`,
        from,
        to,
        payload: text,
        channelIndex,
        timestamp: now,
      },
    });
    return;
  }

  // Serial ALL inject uses `::text` (two colons). Empty sourceCall: only recent-outbound
  // content match can drop (no callsign on this wire form).
  if (trimmed.startsWith('::')) {
    const text = trimmed.slice(2).trim().slice(0, MESHCOM_MAX_TEXT_LEN);
    if (!text) return;
    if (shouldDropLocalMeshcomText(handle, '', '*', text)) return;
    const consoleTransport =
      handle.transport === 'ble' ? 'ble' : handle.transport === 'netconsole' ? 'serial' : 'serial';
    if (
      emitMeshcomTextAckIfPresent(handle, emit, {
        text,
        // ALL inject — not a DM delivery ACK addressed to this operator.
        destCall: '*',
        transport: consoleTransport,
        now,
      })
    ) {
      return;
    }
    emit({
      type: 'text_message',
      payload: {
        id: `meshcom-console-all-${now}-${text.length}`,
        from: 0,
        to: 0xffffffff,
        payload: text,
        channelIndex: 0,
        timestamp: now,
      },
    });
    return;
  }

  emit({
    type: 'device_log',
    payload: {
      message: trimmed.slice(0, MESHCOM_MAX_TEXT_LEN),
      time: now,
      source: 'meshcom-console',
      level: 0,
    },
  });
}

function emitKissEvents(
  handle: MeshComDeviceHandle,
  events: MeshcomKissEvent[],
  emit: (event: DomainEvent) => void,
): void {
  const now = Date.now();
  for (const event of events) {
    if (event.type === 'tx_result') {
      const { status, msgId } = event.result;
      // Firmware: 0x01 = accepted (+ msg_id); other codes = reject / fail (msg_id often omitted).
      const isAck = status === 0x01;
      // FIFO correlation: Map preserves insertion order, so always settle the oldest pending waiter
      // (outbound KISS writes are also serialized via kissTxChain).
      const settleKey = handle.kissTxWaiters.keys().next().value;
      if (settleKey != null) {
        // Local TX accept/reject only — not peer delivery. Do not emit routing_ack
        // (that would settle DMs without an authenticated peer receipt).
        if (isAck && msgId != null && msgId > 0) {
          learnMeshcomGwPrefixFromMsgId(handle, msgId);
          syncMeshcomOutboundSeqFromObserved(handle, msgId);
        }
        settleKissTxWaiter(handle, settleKey, isAck ? 'ack' : 'nack', status, msgId);
      }
      emit({
        type: 'device_log',
        payload: {
          message: `KISS TX status=0x${status.toString(16)}${msgId != null ? ` msg=${msgId.toString(16)}` : ''}`,
          time: now,
          source: 'meshcom-kiss',
          level: 0,
        },
      });
      continue;
    }
    const { frame } = event;
    const from = rememberCallsign(handle, frame.src);
    const hopCount = frame.digis.length;
    const info = parseMeshcomInfoField(frame.info);

    if (info.kind === 'message') {
      if (
        emitMeshcomTextAckIfPresent(handle, emit, {
          text: info.text,
          fromCall: frame.src,
          fromNodeId: from,
          destCall: info.addressee,
          transport: 'kiss',
          digis: frame.digis,
          hopsAway: hopCount,
          snr: frame.meta?.snr ?? null,
          rssi: frame.meta?.rssi ?? null,
          viaServer: frame.meta?.gatewayRelay,
          raw: meshcomKissFrameRawSnippet(frame),
          now,
        })
      ) {
        continue;
      }
      if (shouldDropLocalMeshcomText(handle, frame.src, info.addressee, info.text)) {
        continue;
      }
      const { to, channelIndex } = textMessageToFromDest(handle, info.addressee);
      const snrMsg = frame.meta?.snr ?? null;
      const rssiMsg = frame.meta?.rssi ?? null;
      emitMeshcomRx(emit, {
        ts: now,
        snr: snrMsg,
        rssi: rssiMsg,
        kind: 'msg',
        transport: 'kiss',
        originCallsign: frame.src,
        digis: [...frame.digis],
        hopsAway: hopCount,
        fromNodeId: from,
        viaServer: frame.meta?.gatewayRelay,
        raw: meshcomKissFrameRawSnippet(frame),
      });
      emit({
        type: 'node_info',
        payload: {
          nodeId: from,
          longName: frame.src,
          shortName: frame.src.slice(0, 4),
          lastHeardAt: now,
          snr: frame.meta?.snr,
          rssi: frame.meta?.rssi,
          hopsAway: hopCount,
        },
      });
      // KISS floods like ExtUDP; only create chat for ALL / listen GRC / DM to us.
      if (
        !meshcomDestinationIsForNode(info.addressee, {
          operatorCallsign: localMeshcomOperatorCallsign(handle),
          listenGroupIds: getMeshcomListenGroupIds(),
        })
      ) {
        continue;
      }
      emit({
        type: 'text_message',
        payload: {
          id: `meshcom-kiss-${from}-${now}-${frame.info.length}`,
          from,
          to,
          payload: info.text,
          channelIndex,
          timestamp: now,
          rxSnr: frame.meta?.snr,
          rxRssi: frame.meta?.rssi,
          hopCount,
          ...(frame.digis.length > 0 ? { rxPathCallsigns: [...frame.digis] } : {}),
          receivedVia: frame.meta?.gatewayRelay ? 'network' : 'rf',
        },
      });
      continue;
    }

    if (info.kind === 'position') {
      const altitudeM =
        info.altitudeFt != null && Number.isFinite(info.altitudeFt)
          ? Math.round(info.altitudeFt * 0.3048)
          : undefined;
      const snrPos = frame.meta?.snr ?? null;
      const rssiPos = frame.meta?.rssi ?? null;
      emitMeshcomRx(emit, {
        ts: now,
        snr: snrPos,
        rssi: rssiPos,
        kind: 'pos',
        transport: 'kiss',
        originCallsign: frame.src,
        digis: [...frame.digis],
        hopsAway: hopCount,
        fromNodeId: from,
        viaServer: frame.meta?.gatewayRelay,
        raw: meshcomKissFrameRawSnippet(frame),
      });
      emit({
        type: 'node_info',
        payload: {
          nodeId: from,
          longName: frame.src,
          shortName: frame.src.slice(0, 4),
          lastHeardAt: now,
          latitude: info.latitude,
          longitude: info.longitude,
          altitude: altitudeM,
          batteryLevel: info.batteryPercent,
          snr: frame.meta?.snr,
          rssi: frame.meta?.rssi,
          hopsAway: hopCount,
        },
      });
      emit({
        type: 'position',
        payload: {
          nodeId: from,
          latitude: info.latitude,
          longitude: info.longitude,
          altitude: altitudeM,
          timestamp: now,
        },
      });
      const uvIndex = meshcomUvIndexFromAprsComment(info.comment);
      if (uvIndex != null) {
        emitDeviceTelemetry(emit, {
          nodeId: from,
          batteryLevel: info.batteryPercent,
          uvIndex,
        });
      }
    }
  }
}

/**
 * MeshCom protocol adapter — EXTUDP + KISS/TCP transports.
 */
export const meshcomProtocol: Protocol = {
  type: 'meshcom',
  capabilities: MESHCOM_CAPABILITIES,

  async createDevice(params: TransportParams): Promise<MeshComDeviceHandle> {
    const authTransport = meshcomAuthTransportFromConnectionType(params.type);
    const authHost =
      params.type === 'tcp' || params.type === 'http' || params.type === 'netconsole'
        ? params.host
        : '';
    const authPassword =
      authTransport && authHost ? getMeshcomNodePasswd(authTransport, authHost) : '';
    const transportParams = transportParamsToMeshCom(params, { authPassword });
    const connection = await createMeshComConnection(transportParams);
    return {
      connection,
      transport: transportParams.transport,
      operatorCallsign: '',
      callsignByNodeId: new Map(),
      kissSession: transportParams.transport === 'tcp' ? new MeshcomKissSession() : null,
      nextMsgNumber: 1,
      firmwareMsgSeq: 1,
      firmwareGwIdPrefix: null,
      kissTxWaiters: new Map(),
      closed: false,
      deviceSettings: emptyMeshcomDeviceSettingsAccum(),
      deviceSettingsWaiters: [],
      mheardInFlight: null,
      recentOutbound: [],
    };
  },

  async destroyDevice(handle: unknown): Promise<void> {
    const device = handle as MeshComDeviceHandle | null;
    if (!device) return;
    device.closed = true;
    clearKissTxWaiters(device);
    device.kissSession?.reset();
    await device.connection.close();
  },

  subscribe(handle: unknown, emit: (event: DomainEvent) => void): () => void {
    const device = handle as MeshComDeviceHandle;
    device.retired = false;
    const serialLines = new MeshcomSerialLineBuffer();
    let kissPendingFlushTimer: ReturnType<typeof setTimeout> | null = null;
    let kissPendingFlushDataId: number | null = null;
    const clearKissPendingFlushTimer = (): void => {
      if (kissPendingFlushTimer != null) {
        clearTimeout(kissPendingFlushTimer);
        kissPendingFlushTimer = null;
      }
      kissPendingFlushDataId = null;
    };
    const ingestTextOrJson = (text: string): void => {
      const trimmed = text.trim();
      if (!trimmed) return;
      const jsonCandidate = extractMeshcomExtUdpConsoleJson(trimmed) ?? trimmed;
      if (jsonCandidate.startsWith('{')) {
        if (tryIngestSettingsJson(device, jsonCandidate, emit)) return;
        const parsed = parseMeshcomExtUdp(jsonCandidate);
        if (parsed) {
          emitExtUdpEvents(
            device,
            new TextEncoder().encode(jsonCandidate),
            emit,
            meshcomSerialOrExtUdpTransport(device),
          );
          return;
        }
        emitConsoleTextLine(device, trimmed, emit);
        return;
      }
      emitConsoleTextLine(device, trimmed, emit);
    };
    const onData = (bytes: Uint8Array): void => {
      try {
        if (device.transport === 'udp') {
          emitExtUdpEvents(device, bytes, emit, 'extudp');
          return;
        }
        if (device.transport === 'tcp' && device.kissSession) {
          const events = device.kissSession.pushBytes(bytes);
          emitKissEvents(device, events, emit);
          const pendingId = device.kissSession.pendingDataId;
          if (pendingId === null) {
            clearKissPendingFlushTimer();
          } else if (pendingId !== kissPendingFlushDataId) {
            clearKissPendingFlushTimer();
            kissPendingFlushDataId = pendingId;
            kissPendingFlushTimer = setTimeout(() => {
              kissPendingFlushTimer = null;
              kissPendingFlushDataId = null;
              if (!device.kissSession) return;
              emitKissEvents(device, device.kissSession.flush(), emit);
            }, MESHCOM_KISS_PENDING_DATA_FLUSH_MS);
          }
          return;
        }
        if (device.transport === 'serial' || device.transport === 'netconsole') {
          for (const line of serialLines.push(bytes)) {
            ingestTextOrJson(line);
          }
          return;
        }
        if (device.transport === 'ble') {
          for (const frame of parseMeshcomBleFrames(bytes)) {
            if (frame.kind === 'phone_aprs') {
              emitPhoneAprsEvents(device, frame.bytes, emit);
              continue;
            }
            if (frame.kind === 'text' || frame.kind === 'json') {
              ingestTextOrJson(frame.kind === 'text' ? frame.text : frame.json);
              continue;
            }
            if (frame.kind === 'binary' && frame.type === MESHCOM_BLE_MH_TYPE) {
              // Legacy MH type byte; modern firmware sends TYP MH as D{JSON}.
              const asText = new TextDecoder('utf-8', { fatal: false }).decode(frame.payload);
              const jsonStart = asText.indexOf('{');
              if (jsonStart >= 0) ingestTextOrJson(asText.slice(jsonStart));
            }
          }
        }
      } catch (err) {
        console.error(
          'mcL0990 [MeshComProtocol] inbound parse failed:',
          err instanceof Error ? err.message : String(err),
        );
      }
    };
    const onDisconnected = (): void => {
      device.closed = true;
      clearKissPendingFlushTimer();
      if (device.kissSession) {
        emitKissEvents(device, device.kissSession.flush(), emit);
      }
      clearKissTxWaiters(device);
      serialLines.reset();
      emit({ type: 'device_status', payload: { status: 'disconnected' } });
    };
    device.connection.onData = onData;
    device.connection.onDisconnected = onDisconnected;
    return () => {
      device.retired = true;
      clearKissPendingFlushTimer();
      clearKissTxWaiters(device);
      device.connection.onData = null;
      device.connection.onDisconnected = null;
      // Drop this open's IPC subscriptions and queued bytes. close() is what
      // disconnects a socket, so a newer retry can keep the shared TCP session.
      device.connection.releaseLocal?.();
    };
  },

  identitySignature(params: TransportParams): string {
    return meshcomIdentitySignature(params);
  },

  async sendMessage(handle: unknown, opts: SendMessageOptions): Promise<SendResult> {
    const device = handle as MeshComDeviceHandle;
    const dst = resolveDestinationCallsign(device, opts);
    const bodyBudget =
      device.transport === 'udp'
        ? meshcomBodyBudgetBytes(dst, { capExtUdp: true })
        : device.transport === 'tcp'
          ? MESHCOM_MAX_TEXT_LEN
          : meshcomBodyBudgetBytes(dst);
    const text = truncateToWireBytes(opts.text, bodyBudget);

    if (device.transport === 'udp') {
      const json = serializeMeshcomExtUdp({ type: 'msg', dst, msg: text });
      const seq = device.firmwareMsgSeq;
      const advancedSeq = advanceMeshcomOutboundMsgSeq(device);
      const packetId = allocateMeshcomOutboundPacketId({ ...device, firmwareMsgSeq: seq });
      try {
        await device.connection.write(new TextEncoder().encode(json));
      } catch (err) {
        rollbackMeshcomOutboundMsgSeqIfUnchanged(device, seq, advancedSeq);
        throw err;
      }
      noteRecentOutbound(device, dst, text);
      return { packetId };
    }

    if (device.transport === 'tcp') {
      const operator = normalizeMeshcomCallsign(device.operatorCallsign);
      if (!operator) {
        throw new Error('meshcom KISS sendMessage: operatorCallsign not set');
      }
      const runSerialized = async (): Promise<SendResult> => {
        if (device.closed || device.retired) {
          throw new Error('MeshCom connection closed');
        }
        const msgNumber = device.nextMsgNumber++;
        const frame = buildMeshcomKissTxMessage({
          operatorCallsign: operator,
          destination: dst,
          text,
          msgNumber,
        });
        const ackPromise = new Promise<number>((resolve, reject) => {
          const timer = setTimeout(() => {
            device.kissTxWaiters.delete(msgNumber);
            // Ambiguous timeout: firmware may still emit a late TX_RESULT for this frame.
            // Never advance the FIFO onto queued sends on a desynchronized KISS stream —
            // close the handle and transport so reconnect establishes a clean session.
            device.closed = true;
            clearKissTxWaiters(device);
            void device.connection.close().catch((closeErr: unknown) => {
              console.debug(
                '[MeshComProtocol] KISS TX timeout close:',
                closeErr instanceof Error ? closeErr.message : String(closeErr),
              );
            });
            reject(new Error('KISS TX timeout'));
          }, MESHCOM_KISS_TX_ACK_TIMEOUT_MS);
          device.kissTxWaiters.set(msgNumber, {
            resolve: (firmwareMsgId?: number) => {
              resolve(firmwareMsgId != null && firmwareMsgId > 0 ? firmwareMsgId >>> 0 : msgNumber);
            },
            reject,
            timer,
          });
        });
        try {
          await device.connection.write(frame);
          const packetId = await ackPromise;
          if (packetId > 0) {
            noteLocalMeshcomFirmwareMsgId(device, packetId);
          }
          noteRecentOutbound(device, dst, text);
          return { packetId };
        } catch (err) {
          const pending = device.kissTxWaiters.get(msgNumber);
          if (pending) {
            device.kissTxWaiters.delete(msgNumber);
            clearTimeout(pending.timer);
          }
          throw err;
        }
      };
      const prev = device.kissTxChain;
      const resultPromise = prev ? prev.then(runSerialized, runSerialized) : runSerialized();
      const tail = resultPromise.then(
        () => undefined,
        () => undefined,
      );
      device.kissTxChain = tail;
      void tail.finally(() => {
        if (device.kissTxChain === tail) {
          device.kissTxChain = undefined;
        }
      });
      return await resultPromise;
    }

    if (device.transport === 'serial' || device.transport === 'netconsole') {
      const seq = device.firmwareMsgSeq;
      const advancedSeq = advanceMeshcomOutboundMsgSeq(device);
      const packetId = allocateMeshcomOutboundPacketId({ ...device, firmwareMsgSeq: seq });
      try {
        const bytes =
          device.transport === 'netconsole'
            ? meshcomNetConsoleSendText(dst, text)
            : meshcomSerialSendText(dst, text);
        await device.connection.write(bytes);
      } catch (err) {
        rollbackMeshcomOutboundMsgSeqIfUnchanged(device, seq, advancedSeq);
        throw err;
      }
      noteRecentOutbound(device, dst, text);
      return { packetId };
    }

    // Remaining MeshCom transport is BLE (udp/tcp/serial/netconsole handled above).
    // ICSSW HELLO/settings carry no authoritative outbound msg_id — seed seq=1 until
    // local TX_RESULT or echoed own traffic is observed (`noteLocalMeshcomFirmwareMsgId`).
    const seq = device.firmwareMsgSeq;
    const advancedSeq = advanceMeshcomOutboundMsgSeq(device);
    const packetId = allocateMeshcomOutboundPacketId({ ...device, firmwareMsgSeq: seq });
    const line = new TextDecoder('utf-8', { fatal: false }).decode(
      meshcomSerialSendText(dst, text),
    );
    try {
      await device.connection.write(encodeMeshcomBleCommand(line.replace(/\r?\n$/, '')));
    } catch (err) {
      rollbackMeshcomOutboundMsgSeqIfUnchanged(device, seq, advancedSeq);
      throw err;
    }
    noteRecentOutbound(device, dst, text);
    return { packetId };
  },

  async sendPosition(): Promise<void> {
    unsupported('sendPosition');
  },
  async sendTraceRoute(): Promise<void> {
    unsupported('sendTraceRoute');
  },
  async sendWaypoint(): Promise<void> {
    unsupported('sendWaypoint');
  },
  async deleteWaypoint(): Promise<void> {
    unsupported('deleteWaypoint');
  },
  async reboot(): Promise<void> {
    unsupported('reboot');
  },
  async shutdown(): Promise<void> {
    unsupported('shutdown');
  },
  async factoryReset(): Promise<void> {
    unsupported('factoryReset');
  },
  async resetNodeDb(): Promise<void> {
    unsupported('resetNodeDb');
  },
  async rebootOta(): Promise<void> {
    unsupported('rebootOta');
  },
  async enterDfuMode(): Promise<void> {
    unsupported('enterDfuMode');
  },
  async factoryResetConfig(): Promise<void> {
    unsupported('factoryResetConfig');
  },
  async requestRefresh(): Promise<void> {
    return Promise.resolve();
  },
  async setConfig(): Promise<void> {
    unsupported('setConfig');
  },
  async commitConfig(): Promise<void> {
    unsupported('commitConfig');
  },
  async setChannel(): Promise<void> {
    unsupported('setChannel');
  },
  async clearChannel(): Promise<void> {
    unsupported('clearChannel');
  },
  async setOwner(
    handle: unknown,
    opts: { longName: string; shortName: string; isLicensed: boolean },
  ): Promise<void> {
    const device = handle as MeshComDeviceHandle;
    const callsign = normalizeMeshcomCallsign(opts.longName);
    if (!callsign) {
      throw new Error('meshcom setOwner: callsign required (--setcall)');
    }
    device.operatorCallsign = callsign;
    // Persist on the radio only over Serial/BLE/NET Console; KISS/EXTUDP just need local TX src.
    if (
      device.transport === 'serial' ||
      device.transport === 'ble' ||
      device.transport === 'netconsole'
    ) {
      const { sendMeshcomDeviceCommand } = await import('../meshcom/meshcomDeviceCommands');
      await sendMeshcomDeviceCommand(device, `--setcall ${callsign}`);
      const operator = sanitizeMeshcomWireLine(opts.shortName).slice(0, 19);
      if (operator) {
        await sendMeshcomDeviceCommand(device, `--operatorname ${operator}`);
      }
    }
  },
  async setModuleConfig(): Promise<void> {
    unsupported('setModuleConfig');
  },
  async setCannedMessages(): Promise<void> {
    unsupported('setCannedMessages');
  },
  async setRingtone(): Promise<void> {
    unsupported('setRingtone');
  },
  async sendPositionToDevice(
    handle: unknown,
    lat: number,
    lon: number,
    alt?: number,
  ): Promise<void> {
    const device = handle as MeshComDeviceHandle;
    if (device.transport !== 'serial' && device.transport !== 'ble') {
      throw new Error('meshcom sendPositionToDevice requires Serial or BLE');
    }
    const { sendMeshcomDeviceCommand } = await import('../meshcom/meshcomDeviceCommands');
    await sendMeshcomDeviceCommand(device, `--setlat ${lat}`);
    await sendMeshcomDeviceCommand(device, `--setlon ${lon}`);
    if (typeof alt === 'number' && Number.isFinite(alt)) {
      await sendMeshcomDeviceCommand(device, `--setalt ${Math.round(alt)}`);
    }
  },
  async requestPosition(): Promise<void> {
    unsupported('requestPosition');
  },
  async deleteNode(): Promise<void> {
    unsupported('deleteNode');
  },
};
