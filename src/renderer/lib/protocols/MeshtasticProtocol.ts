import { create, fromBinary, toBinary } from '@bufbuild/protobuf';
import { type MeshDevice } from '@meshtastic/core';
import { Admin, Channel as ProtobufChannel, Mesh, Portnums } from '@meshtastic/protobufs';

import { assertMeshtasticLongNameValid } from '../../../shared/meshtasticLongNameLimits';
import { assertMeshtasticShortNameValid } from '../../../shared/meshtasticShortNameLimits';
import {
  MESHTASTIC_TAPBACK_DATA_EMOJI_FLAG,
  sanitizeUnicodeReactionScalar,
} from '../../../shared/reactionEmoji';
import {
  createBleConnection,
  createConnection,
  reconnectSerial,
  safeDisconnect,
} from '../connection';
import { createPacketDedupeRegistry } from '../drivers/packetDedupeRegistry';
import { meshtasticHwModelName } from '../hardwareModels';
import { capAndDedupeMeshNeighbors, MAX_MESH_NEIGHBOR_ENTRIES } from '../meshNeighborLimits';
import {
  MESHTASTIC_PRIMARY_CHANNEL,
  toMeshtasticChannelNumber,
} from '../meshtastic/meshtasticChannelNumber';
import { meshtasticDeviceStatusForCode } from '../meshtastic/meshtasticDeviceStatus';
import { buildSetFixedPositionAdminBytes } from '../meshtastic/meshtasticFixedPosition';
import {
  normalizeWaypointGeofenceForWire,
  readWaypointGeofenceFromDecoded,
} from '../meshtastic/meshtasticWaypointGeofence';
import { meshtasticPacketRxTimeMs } from '../meshtasticLastHeard';
import { meshtasticComputedRfHopsAway } from '../meshtasticRfHops';
import type { ProtocolCapabilities } from '../radio/BaseRadioProvider';
import { MESHTASTIC_CAPABILITIES } from '../radio/BaseRadioProvider';
import type { TransportParams } from '../types';
import type {
  ChannelEvent,
  DeviceGpsStateEvent,
  DeviceLogEvent,
  DeviceMetadataEvent,
  DiscoveryInfo,
  DomainEvent,
  ModuleConfigEvent,
  NeighborInfoEvent,
  Protocol,
  QueueStatusEvent,
  RawPacketEntry,
  SecurityConfigEvent,
  SendMessageOptions,
  SendPositionOptions,
  SendResult,
  SendWaypointOptions,
  SetChannelOptions,
  SetOwnerOptions,
  TelemetryIntervalEvent,
} from './Protocol';
import { UnsupportedOperation } from './Protocol';

// eslint-disable-next-line @typescript-eslint/no-unsafe-assignment -- External SDK value is validated by surrounding boundary logic.
const { PortNum } = Portnums;

/**
 * Portnums added upstream after @meshtastic/core 2.6.6, which dispatches no typed event
 * for them. Labeled from the raw packet stream so they are not anonymous bytes.
 */
/* eslint-disable @typescript-eslint/no-unsafe-member-access -- PortNum comes from the untyped generated enum barrel. */
const UNTYPED_MODULE_PORTS = new Map<number, string>([
  [PortNum.KEY_VERIFICATION_APP, 'keyVerification'],
  [PortNum.REMOTE_SHELL_APP, 'remoteShell'],
  [PortNum.NODE_STATUS_APP, 'nodeStatus'],
  [PortNum.MESH_BEACON_APP, 'meshBeacon'],
  [PortNum.ATAK_PLUGIN_V2, 'atakPluginV2'],
  [PortNum.STORE_FORWARD_PLUSPLUS_APP, 'storeForwardPlusPlus'],
  [PortNum.PAGING_APP, 'paging'],
  [PortNum.LORAWAN_BRIDGE, 'loraWanBridge'],
  [PortNum.RETICULUM_TUNNEL_APP, 'reticulumTunnel'],
  [PortNum.CAYENNE_APP, 'cayenne'],
  [PortNum.LORA_OTA_APP, 'loraOta'],
  [PortNum.GROUPALARM_APP, 'groupAlarm'],
]);
/* eslint-enable @typescript-eslint/no-unsafe-member-access */

/**
 * The SDK dispatches `onMeshPacket` for every packet and then a second typed
 * event for the same payload, so a TRACEROUTE_APP packet reaches `subscribe`
 * twice. Correlation state in `meshtasticTraceSideEffects` is consumed on the
 * first reply, so the duplicate would land as an uncorrelated row.
 */
const TRACE_ROUTE_DEDUPE_TTL_MS = 60_000;
const TRACE_ROUTE_DEDUPE_MAX_ENTRIES = 256;

/** Guard against a malformed RouteDiscovery advertising an implausible hop list. */
const MAX_TRACE_ROUTE_HOPS = 32;

/** NeighborInfo lists are firmware-capped well below this; bound the UI cost anyway. */
const MAX_NEIGHBOR_ENTRIES = MAX_MESH_NEIGHBOR_ENTRIES;

/** Meshtastic text payloads are limited to ~237 bytes; allow slack for MQTT replays. */
const MAX_TEXT_MESSAGE_CHARS = 1024;
const MAX_RAW_PACKET_BYTES = 64 * 1024;

const MAX_LATITUDE = 90;
const MAX_LONGITUDE = 180;

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/** Node numbers are unsigned 32-bit; reject NaN / negative / out-of-range values. */
function normalizedNodeNum(value: unknown): number | undefined {
  if (!isFiniteNumber(value)) return undefined;
  const num = Math.trunc(value);
  if (num < 0 || num > 0xffffffff) return undefined;
  return num >>> 0;
}

// The type parameter is an explicit call-site assertion of the SDK surface the
// caller needs; the runtime check is the same for every handle shape.
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters
function requireHandle<T extends object>(handle: unknown, operation: string): T {
  if (handle == null || (typeof handle !== 'object' && typeof handle !== 'function')) {
    throw new TypeError(`${operation}: device handle is unavailable`);
  }
  return handle as T;
}

function assertFiniteCoordinates(operation: string, latitude: number, longitude: number): void {
  if (!isFiniteNumber(latitude) || !isFiniteNumber(longitude)) {
    throw new TypeError(`${operation}: latitude/longitude must be finite numbers`);
  }
  if (Math.abs(latitude) > MAX_LATITUDE || Math.abs(longitude) > MAX_LONGITUDE) {
    throw new RangeError(`${operation}: latitude/longitude out of range`);
  }
}

function boundedRoute(route: readonly unknown[] | undefined): number[] {
  if (!route) return [];
  const hops: number[] = [];
  for (const hop of route) {
    if (hops.length >= MAX_TRACE_ROUTE_HOPS) break;
    const num = normalizedNodeNum(hop);
    if (num !== undefined) hops.push(num);
  }
  return hops;
}

/** Finite number or undefined — used for optional MeshPacket data-layer fields. */
function finiteOptionalNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** Scaled 1e-7 lat/lon: finite + range-checked, else undefined (mirrors decodePosition). */
function boundedLatLonFromScaledI(
  latitudeI: number | undefined,
  longitudeI: number | undefined,
): { latitude: number | undefined; longitude: number | undefined } {
  if (!isFiniteNumber(latitudeI) || !isFiniteNumber(longitudeI)) {
    return { latitude: undefined, longitude: undefined };
  }
  const latitude = latitudeI / 1e7;
  const longitude = longitudeI / 1e7;
  if (Math.abs(latitude) > MAX_LATITUDE || Math.abs(longitude) > MAX_LONGITUDE) {
    return { latitude: undefined, longitude: undefined };
  }
  return { latitude, longitude };
}

interface TraceRouteMeshPacket {
  from: number;
  to?: number;
  rxTime?: Date | number;
  data?: { route?: readonly number[]; routeBack?: readonly number[] };
  payloadVariant?: {
    case?: string;
    value?: {
      portnum?: number;
      payload?: Uint8Array;
      dest?: number;
      source?: number;
      replyId?: number;
      requestId?: number;
    };
  };
}

interface DecodedTraceRouteFields {
  route: number[];
  routeBack: number[] | undefined;
  dataLayerDest: number | undefined;
  dataLayerSource: number | undefined;
  replyId: number | undefined;
  requestId: number | undefined;
}

function decodeTraceRouteFromDecodedPayload(
  value: NonNullable<NonNullable<TraceRouteMeshPacket['payloadVariant']>['value']>,
): DecodedTraceRouteFields | null {
  if (!value.payload) return null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access -- External SDK value is validated by surrounding boundary logic.
    const rd = fromBinary(Mesh.RouteDiscoverySchema, value.payload) as unknown as {
      route: readonly number[];
      routeBack: readonly number[];
    };
    return {
      route: boundedRoute(rd.route),
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Runtime guard protects external or callback-mutated state.
      routeBack: rd.routeBack ? boundedRoute(rd.routeBack) : undefined,
      dataLayerDest: finiteOptionalNumber(value.dest),
      dataLayerSource: finiteOptionalNumber(value.source),
      replyId: finiteOptionalNumber(value.replyId),
      requestId: finiteOptionalNumber(value.requestId),
    };
  } catch (e: unknown) {
    console.debug('[renderer/lib/protocols/MeshtasticProtocol] catch:', e);

    return null;
  }
}

function decodeTraceRouteFromDataLayer(
  data: NonNullable<TraceRouteMeshPacket['data']>,
): DecodedTraceRouteFields {
  return {
    route: boundedRoute(data.route),
    routeBack: data.routeBack ? boundedRoute(data.routeBack) : undefined,
    dataLayerDest: undefined,
    dataLayerSource: undefined,
    replyId: undefined,
    requestId: undefined,
  };
}

function resolveTraceRouteFields(p: TraceRouteMeshPacket): DecodedTraceRouteFields | null {
  if (p.payloadVariant?.case === 'decoded' && p.payloadVariant.value) {
    return decodeTraceRouteFromDecodedPayload(p.payloadVariant.value);
  }
  if (p.data) {
    return decodeTraceRouteFromDataLayer(p.data);
  }
  return null;
}

/**
 * Meshtastic codec + SDK adapter. Stateless: every method that needs the SDK
 * takes the handle as a parameter. Lifecycle (watchdog, reconnect) lives in
 * `ConnectionDriver`, not here.
 */
class MeshtasticProtocol implements Protocol {
  readonly type = 'meshtastic';
  readonly capabilities: ProtocolCapabilities = MESHTASTIC_CAPABILITIES;

  // --- SDK bootstrap ---

  async createDevice(params: TransportParams): Promise<MeshDevice> {
    switch (params.type) {
      case 'ble':
        return createBleConnection(params.peripheralId, 'meshtastic');
      case 'serial':
        // Use gesture-free reconnect only when a previously-granted port signature is
        // known; otherwise call requestPort() so Electron fires select-serial-port and
        // the port picker appears (mirrors MeshCoreProtocol.createDevice pattern).
        if (params.portSignature) {
          return reconnectSerial(params.portSignature, {
            reopen: params.reopen,
            retry: params.retry,
          });
        }
        return createConnection('serial');
      case 'http':
        return createConnection('http', params.host);
      case 'tcp':
        return createConnection('tcp', params.host);
      default:
        throw new UnsupportedOperation(`meshtastic transport: ${params.type}`);
    }
  }

  async destroyDevice(handle: unknown): Promise<void> {
    const device = handle as MeshDevice | null;
    if (device) await safeDisconnect(device);
  }

  subscribe(handle: unknown, emit: (event: DomainEvent) => void): () => void {
    const device = handle as MeshDevice;
    const unsubs: (() => void)[] = [];
    const push = (unsub: () => void) => unsubs.push(unsub);
    const fire = (events: DomainEvent[]) => {
      for (const e of events) emit(e);
    };
    const seenTraceRoutes = createPacketDedupeRegistry({
      ttlMs: TRACE_ROUTE_DEDUPE_TTL_MS,
      maxEntries: TRACE_ROUTE_DEDUPE_MAX_ENTRIES,
    });
    /** Emits a traceroute at most once per wire packet id (id 0 is not unique). */
    const fireTraceRoute = (packet: unknown) => {
      const events = this.decodeTraceRoute(packet);
      if (events.length === 0) return;
      const packetId = normalizedNodeNum((packet as { id?: unknown }).id);
      if (packetId && seenTraceRoutes.markSeen(packetId)) return;
      fire(events);
    };

    push(
      device.events.onDeviceStatus.subscribe((status) => {
        fire(this.decodeDeviceStatus(status));
      }),
    );
    push(
      device.events.onMeshPacket.subscribe((packet) => {
        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access -- External SDK value is validated by surrounding boundary logic.
        if (packet.payloadVariant.case === 'decoded') {
          // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access -- External SDK value is validated by surrounding boundary logic.
          const portnum = packet.payloadVariant.value.portnum;
          // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access -- External SDK value is validated by surrounding boundary logic.
          if (portnum === PortNum.TEXT_MESSAGE_APP || portnum === PortNum.ALERT_APP) {
            fire(this.decodeTextMessage(packet));
            // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access -- External SDK value is validated by surrounding boundary logic.
          } else if (portnum === PortNum.TRACEROUTE_APP) {
            fireTraceRoute(packet);
            // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access -- External SDK value is validated by surrounding boundary logic.
          } else if (portnum === PortNum.ROUTING_APP) {
            const routingAck = this.decodeRoutingAck(packet);
            if (routingAck) emit(routingAck);
          } else {
            const label = UNTYPED_MODULE_PORTS.get(portnum as number);
            if (label !== undefined) {
              const p = packet as unknown as {
                from?: number;
                channel?: number;
                id?: number;
                to?: number;
                rxTime?: Date | number;
                rxSnr?: number;
                rxRssi?: number;
                hopStart?: number;
                hopLimit?: number;
              };
              const packetId = normalizedNodeNum(p.id);
              const to = normalizedNodeNum(p.to);
              const hopCount = meshtasticComputedRfHopsAway(p);
              emit({
                type: 'meshtastic_module_port',
                payload: {
                  portLabel: label,
                  from: normalizedNodeNum(p.from) ?? 0,
                  // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access -- External SDK value is validated by surrounding boundary logic.
                  data: packet.payloadVariant.value.payload,
                  channel: isFiniteNumber(p.channel) ? Math.trunc(p.channel) : undefined,
                  timestamp: meshtasticPacketRxTimeMs(p.rxTime) || Date.now(),
                  ...(packetId !== undefined ? { packetId } : {}),
                  ...(to !== undefined ? { to } : {}),
                  ...(isFiniteNumber(p.rxSnr) ? { rxSnr: p.rxSnr } : {}),
                  ...(isFiniteNumber(p.rxRssi) ? { rxRssi: p.rxRssi } : {}),
                  ...(hopCount != null ? { hopCount } : {}),
                },
              });
            }
          }
        }
        fire(this.decodeRawPacket(packet));
      }),
    );
    push(
      device.events.onNodeInfoPacket.subscribe((p) => {
        fire(this.decodeNodeInfo(p));
      }),
    );
    push(
      device.events.onPositionPacket.subscribe((p) => {
        fire(this.decodePosition(p));
      }),
    );
    push(
      device.events.onTelemetryPacket.subscribe((p) => {
        fire(this.decodeTelemetry(p));
      }),
    );
    push(
      device.events.onWaypointPacket.subscribe((p) => {
        fire(this.decodeWaypoint(p));
      }),
    );
    push(
      device.events.onTraceRoutePacket.subscribe((p) => {
        fireTraceRoute(p);
      }),
    );
    push(
      device.events.onChannelPacket.subscribe((p) => {
        fire(this.decodeChannel(p));
      }),
    );
    push(
      device.events.onConfigPacket.subscribe((p) => {
        fire(this.decodeConfig(p));
      }),
    );
    push(
      device.events.onModuleConfigPacket.subscribe((p) => {
        fire(this.decodeModuleConfig(p));
      }),
    );
    push(
      device.events.onQueueStatus.subscribe((p) => {
        fire(this.decodeQueueStatus(p));
      }),
    );
    push(
      device.events.onLogRecord.subscribe((p) => {
        fire(this.decodeDeviceLog(p));
      }),
    );
    push(
      device.events.onDeviceMetadataPacket.subscribe((p) => {
        fire(this.decodeDeviceMetadata(p));
      }),
    );
    push(
      device.events.onNeighborInfoPacket.subscribe((p) => {
        fire(this.decodeNeighborInfo(p));
      }),
    );
    push(
      device.events.onMyNodeInfo.subscribe((info) => {
        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access -- External SDK value is validated by surrounding boundary logic.
        const nodeId = normalizedNodeNum(info.myNodeNum);
        if (nodeId) {
          emit({ type: 'node_info', payload: { nodeId } });
        }
      }),
    );
    push(
      device.events.onUserPacket.subscribe((p) => {
        fire(this.decodeUserPacket(p));
      }),
    );
    push(
      device.events.onStoreForwardPacket.subscribe((p) => {
        const packet = p as { from?: number; channel?: number };
        emit({
          type: 'meshtastic_store_forward',
          payload: {
            from: normalizedNodeNum(packet.from) ?? 0,
            channel: isFiniteNumber(packet.channel) ? Math.trunc(packet.channel) : 0,
            raw: p,
            timestamp: Date.now(),
          },
        });
      }),
    );

    const emitModulePort = (portLabel: string, packet: unknown) => {
      const p = packet as { from?: number; channel?: number; data?: unknown };
      emit({
        type: 'meshtastic_module_port',
        payload: {
          portLabel,
          from: normalizedNodeNum(p.from) ?? 0,
          data: p.data ?? packet,
          channel: isFiniteNumber(p.channel) ? Math.trunc(p.channel) : undefined,
          timestamp: Date.now(),
        },
      });
    };
    push(
      device.events.onRemoteHardwarePacket.subscribe((p) => {
        emitModulePort('remoteHardware', p);
      }),
    );
    push(
      device.events.onAudioPacket.subscribe((p) => {
        emitModulePort('audio', p);
      }),
    );
    push(
      device.events.onDetectionSensorPacket.subscribe((p) => {
        emitModulePort('detectionSensor', p);
      }),
    );
    push(
      device.events.onPingPacket.subscribe((p) => {
        emitModulePort('ping', p);
      }),
    );
    push(
      device.events.onIpTunnelPacket.subscribe((p) => {
        emitModulePort('ipTunnel', p);
      }),
    );
    push(
      device.events.onPaxcounterPacket.subscribe((p) => {
        emitModulePort('paxcounter', p);
      }),
    );
    push(
      device.events.onSerialPacket.subscribe((p) => {
        emitModulePort('serial', p);
      }),
    );
    push(
      device.events.onRangeTestPacket.subscribe((p) => {
        emitModulePort('rangeTest', p);
      }),
    );
    push(
      device.events.onZpsPacket.subscribe((p) => {
        emitModulePort('zps', p);
      }),
    );
    push(
      device.events.onSimulatorPacket.subscribe((p) => {
        emitModulePort('simulator', p);
      }),
    );
    push(
      device.events.onAtakPluginPacket.subscribe((p) => {
        emitModulePort('atakPlugin', p);
      }),
    );
    push(
      device.events.onMapReportPacket.subscribe((p) => {
        emitModulePort('mapReport', p);
      }),
    );
    push(
      device.events.onPrivatePacket.subscribe((p) => {
        emitModulePort('private', p);
      }),
    );
    push(
      device.events.onAtakForwarderPacket.subscribe((p) => {
        emitModulePort('atakForwarder', p);
      }),
    );

    return () => {
      for (const u of unsubs) {
        try {
          u();
        } catch (e) {
          console.debug('[MeshtasticProtocol] unsub error', e);
        }
      }
    };
  }

  identitySignature(params: TransportParams, info?: DiscoveryInfo): string {
    if (info?.myNodeNum != null && info.myNodeNum > 0) {
      return `meshtastic:node:${info.myNodeNum}`;
    }
    switch (params.type) {
      case 'ble':
        return `meshtastic:ble:${params.peripheralId ?? 'unknown'}`;
      case 'serial':
        return `meshtastic:serial:${params.portSignature ?? 'unknown'}`;
      case 'http':
        return `meshtastic:http:${params.host}`;
      case 'tcp':
        return `meshtastic:tcp:${params.host}`;
      default:
        throw new UnsupportedOperation(`meshtastic signature for ${params.type}`);
    }
  }

  // --- Outbound ---

  async sendMessage(handle: unknown, opts: SendMessageOptions): Promise<SendResult> {
    const device = requireHandle<MeshDevice>(handle, 'meshtastic sendMessage');
    const text = typeof opts.text === 'string' ? opts.text : '';
    if (!text || text.length > MAX_TEXT_MESSAGE_CHARS) {
      throw new TypeError(
        `meshtastic sendMessage: text must be 1-${MAX_TEXT_MESSAGE_CHARS} characters`,
      );
    }
    const destination =
      opts.destination === undefined ? undefined : normalizedNodeNum(opts.destination);
    if (opts.destination !== undefined && destination === undefined) {
      throw new TypeError('meshtastic sendMessage: destination must be a valid node number');
    }
    const dest: number | 'broadcast' = destination ?? 'broadcast';
    const channelIndex = isFiniteNumber(opts.channelIndex) ? Math.trunc(opts.channelIndex) : 0;
    const result = await device.sendText(text, dest, true, toMeshtasticChannelNumber(channelIndex));
    const packetId = typeof result === 'number' ? result : undefined;
    return { packetId };
  }

  async sendPosition(handle: unknown, opts: SendPositionOptions): Promise<void> {
    await this.setDevicePosition(
      handle,
      'meshtastic sendPosition',
      opts.latitude,
      opts.longitude,
      opts.altitude,
    );
  }

  async sendTraceRoute(handle: unknown, nodeId: number): Promise<void> {
    const device = requireHandle<MeshDevice>(handle, 'meshtastic sendTraceRoute');
    const target = normalizedNodeNum(nodeId);
    if (target === undefined || target === 0) {
      throw new TypeError('meshtastic sendTraceRoute: nodeId must be a valid node number');
    }
    await device.traceRoute(target);
  }

  async sendWaypoint(handle: unknown, opts: SendWaypointOptions): Promise<void> {
    const device = requireHandle<MeshDevice>(handle, 'meshtastic sendWaypoint');
    assertFiniteCoordinates('meshtastic sendWaypoint', opts.latitude, opts.longitude);
    const id = normalizedNodeNum(opts.id);
    if (id === undefined) {
      throw new TypeError('meshtastic sendWaypoint: id must be a valid unsigned integer');
    }
    const geo = normalizeWaypointGeofenceForWire(opts);
    await device.sendWaypoint(
      // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access -- External SDK value is validated by surrounding boundary logic.
      create(Mesh.WaypointSchema, {
        id,
        name: opts.name,
        description: opts.description ?? '',
        latitudeI: Math.round(opts.latitude * 1e7),
        longitudeI: Math.round(opts.longitude * 1e7),
        icon: opts.icon ?? 0,
        lockedTo: opts.lockedTo ?? 0,
        expire: opts.expire ?? 0,
        geofenceRadius: geo.geofenceRadius,
        ...(geo.boundingBox
          ? {
              // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access -- External SDK value is validated by surrounding boundary logic.
              boundingBox: create(Mesh.BoundingBoxSchema, {
                longitudeWestI: geo.boundingBox.longitudeWestI,
                latitudeSouthI: geo.boundingBox.latitudeSouthI,
                longitudeEastI: geo.boundingBox.longitudeEastI,
                latitudeNorthI: geo.boundingBox.latitudeNorthI,
              }),
            }
          : {}),
        notifyOnEnter: geo.notifyOnEnter,
        notifyOnExit: geo.notifyOnExit,
        notifyFavoritesOnly: geo.notifyFavoritesOnly,
      }) as Parameters<MeshDevice['sendWaypoint']>[0],
      0xffffffff,
      MESHTASTIC_PRIMARY_CHANNEL,
    );
  }

  async deleteWaypoint(handle: unknown, id: number): Promise<void> {
    const device = requireHandle<MeshDevice>(handle, 'meshtastic deleteWaypoint');
    const waypointId = normalizedNodeNum(id);
    if (waypointId === undefined) {
      throw new TypeError('meshtastic deleteWaypoint: id must be a valid unsigned integer');
    }
    await device.sendWaypoint(
      // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access -- External SDK value is validated by surrounding boundary logic.
      create(Mesh.WaypointSchema, { id: waypointId, expire: 1 }) as Parameters<
        MeshDevice['sendWaypoint']
      >[0],
      0xffffffff,
      MESHTASTIC_PRIMARY_CHANNEL,
    );
  }

  /** Meshtastic-specific extra: tapback reaction. Not part of the Protocol interface. */
  async sendReaction(
    handle: unknown,
    emoji: number,
    replyId: number,
    channelIndex: number,
  ): Promise<void> {
    const device = handle as MeshDevice;
    const safeScalar = sanitizeUnicodeReactionScalar(emoji);
    if (safeScalar === undefined) return;
    const parentId = normalizedNodeNum(replyId);
    if (!parentId) {
      throw new TypeError('meshtastic sendReaction: replyId must be a valid packet id');
    }
    await device.sendText(
      String.fromCodePoint(safeScalar),
      'broadcast',
      true,
      toMeshtasticChannelNumber(isFiniteNumber(channelIndex) ? Math.trunc(channelIndex) : 0),
      parentId,
      MESHTASTIC_TAPBACK_DATA_EMOJI_FLAG,
    );
  }

  // --- Device lifecycle ---

  async reboot(handle: unknown, delay = 2): Promise<void> {
    await (handle as MeshDevice).reboot(delay);
  }

  async shutdown(handle: unknown, delay = 2): Promise<void> {
    await (handle as MeshDevice).shutdown(delay);
  }

  async factoryReset(handle: unknown): Promise<void> {
    await (handle as MeshDevice).factoryResetDevice();
  }

  async resetNodeDb(handle: unknown): Promise<void> {
    await (handle as MeshDevice).resetNodes();
  }

  async rebootOta(handle: unknown, delay = 2): Promise<void> {
    await (handle as MeshDevice).rebootOta(delay);
  }

  async enterDfuMode(handle: unknown): Promise<void> {
    await (handle as MeshDevice).enterDfuMode();
  }

  async factoryResetConfig(handle: unknown): Promise<void> {
    await (handle as MeshDevice).factoryResetConfig();
  }

  async requestRefresh(handle: unknown): Promise<void> {
    await (handle as MeshDevice).configure();
  }

  // --- Config ---

  async setConfig(handle: unknown, config: unknown): Promise<void> {
    await requireHandle<MeshDevice>(handle, 'meshtastic setConfig').setConfig(config as never);
  }

  async commitConfig(handle: unknown): Promise<void> {
    await (handle as MeshDevice).commitEditSettings();
  }

  async setChannel(handle: unknown, opts: SetChannelOptions): Promise<void> {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access -- External SDK value is validated by surrounding boundary logic.
    const channel = create(ProtobufChannel.ChannelSchema, {
      index: opts.index,
      role: opts.role,
      // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access -- External SDK value is validated by surrounding boundary logic.
      settings: create(ProtobufChannel.ChannelSettingsSchema, {
        name: opts.settings.name,
        psk: opts.settings.psk,
        uplinkEnabled: opts.settings.uplinkEnabled,
        downlinkEnabled: opts.settings.downlinkEnabled,
        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access -- External SDK value is validated by surrounding boundary logic.
        moduleSettings: create(ProtobufChannel.ModuleSettingsSchema, {
          positionPrecision: opts.settings.positionPrecision,
        }),
      }),
    }) as Parameters<MeshDevice['setChannel']>[0];
    await (handle as MeshDevice).setChannel(channel);
  }

  async clearChannel(handle: unknown, index: number): Promise<void> {
    await (handle as MeshDevice).clearChannel(index);
  }

  async setOwner(handle: unknown, opts: SetOwnerOptions): Promise<void> {
    assertMeshtasticShortNameValid(opts.shortName);
    assertMeshtasticLongNameValid(opts.longName);
    // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access -- External SDK value is validated by surrounding boundary logic.
    const user = create(Mesh.UserSchema, {
      longName: opts.longName,
      shortName: opts.shortName,
      isLicensed: opts.isLicensed,
    }) as Parameters<MeshDevice['setOwner']>[0];
    await (handle as MeshDevice).setOwner(user);
  }

  async setModuleConfig(handle: unknown, config: unknown): Promise<void> {
    await requireHandle<{ setModuleConfig: (c: unknown) => Promise<void> }>(
      handle,
      'meshtastic setModuleConfig',
    ).setModuleConfig(config);
  }

  async setCannedMessages(handle: unknown, messages: string[]): Promise<void> {
    await (
      handle as { setCannedMessages: (m: { messages: string }) => Promise<void> }
    ).setCannedMessages({ messages: messages.join('\n') });
  }

  async setRingtone(handle: unknown, ringtone: string): Promise<void> {
    if (typeof ringtone !== 'string' || ringtone.length > 1024) {
      throw new TypeError('meshtastic setRingtone: ringtone must be at most 1024 characters');
    }
    const msg = create(Admin.AdminMessageSchema, {
      payloadVariant: { case: 'setRingtoneMessage', value: ringtone }, // eslint-disable-line @typescript-eslint/no-deprecated -- Meshtastic AdminMessage marks one payloadVariant arm deprecated; this case is not it and typescript-eslint 8.74 cannot narrow by case
    });
    await requireHandle<{
      sendPacket: (b: Uint8Array, p: number, t: string) => Promise<void>;
    }>(handle, 'meshtastic setRingtone').sendPacket(
      toBinary(Admin.AdminMessageSchema, msg),
      // eslint-disable-next-line @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-member-access -- External SDK value is validated by surrounding boundary logic.
      Portnums.PortNum.ADMIN_APP,
      'self',
    );
  }

  // --- GPS / position ---

  /** POSITION_APP body for `sendPosition` (mesh / phone share — not fixed-position admin). */
  private async setDevicePosition(
    handle: unknown,
    operation: string,
    latitude: number,
    longitude: number,
    altitude?: number,
  ): Promise<void> {
    assertFiniteCoordinates(operation, latitude, longitude);
    await requireHandle<MeshDevice>(handle, operation).setPosition(
      // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access -- External SDK value is validated by surrounding boundary logic.
      create(Mesh.PositionSchema, {
        latitudeI: Math.round(latitude * 1e7),
        longitudeI: Math.round(longitude * 1e7),
        altitude: isFiniteNumber(altitude) ? Math.round(altitude) : 0,
        time: Math.floor(Date.now() / 1000),
      }) as Parameters<MeshDevice['setPosition']>[0],
    );
  }

  /**
   * Write fixed coordinates via `AdminMessage.set_fixed_position` (firmware ≥2.3.3).
   * Always uses the admin path; runtime gates legacy `setPosition` when firmware is known-old.
   */
  async sendPositionToDevice(
    handle: unknown,
    lat: number,
    lon: number,
    alt?: number,
  ): Promise<void> {
    assertFiniteCoordinates('meshtastic sendPositionToDevice', lat, lon);
    await requireHandle<{
      sendPacket: (b: Uint8Array, p: number, t: string) => Promise<void>;
    }>(handle, 'meshtastic sendPositionToDevice').sendPacket(
      buildSetFixedPositionAdminBytes(lat, lon, alt),
      // eslint-disable-next-line @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-member-access -- External SDK value is validated by surrounding boundary logic.
      Portnums.PortNum.ADMIN_APP,
      'self',
    );
  }

  async requestPosition(handle: unknown, nodeId: number): Promise<void> {
    const target = normalizedNodeNum(nodeId);
    if (target === undefined || target === 0) {
      throw new TypeError('meshtastic requestPosition: nodeId must be a valid node number');
    }
    await (handle as MeshDevice).requestPosition(target);
  }

  deleteNode(): Promise<void> {
    return Promise.reject(new UnsupportedOperation('meshtastic deleteNode'));
  }

  // --- Decoders (pure; called from subscribe) ---

  private decodeTextMessage(raw: unknown): DomainEvent[] {
    const p = raw as {
      payloadVariant: {
        case: string;
        value: { payload: Uint8Array; replyId?: number; reply_id?: number; emoji?: number };
      };
      from: number;
      to: number;
      id: number;
      channel?: number;
      rxTime?: Date | number;
      rxSnr?: number;
      rxRssi?: number;
      hopStart?: number;
      hopLimit?: number;
      viaMqtt?: boolean;
    };
    if (p.payloadVariant.case !== 'decoded') return [];
    const data = p.payloadVariant.value;
    if (!(data.payload instanceof Uint8Array)) return [];
    const from = normalizedNodeNum(p.from);
    const to = normalizedNodeNum(p.to);
    if (from === undefined || to === undefined) return [];
    const hopCount = meshtasticComputedRfHopsAway(p);
    const rawReplyId = data.replyId ?? data.reply_id;
    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(data.payload);
    } catch (e: unknown) {
      console.debug('[renderer/lib/protocols/MeshtasticProtocol] catch:', e);

      return [];
    }
    return [
      {
        type: 'text_message',
        payload: {
          id: String(normalizedNodeNum(p.id) ?? 0),
          from,
          to,
          payload:
            text.length > MAX_TEXT_MESSAGE_CHARS ? text.slice(0, MAX_TEXT_MESSAGE_CHARS) : text,
          channelIndex: isFiniteNumber(p.channel) ? Math.trunc(p.channel) : 0,
          timestamp: meshtasticPacketRxTimeMs(p.rxTime) || Date.now(),
          rxSnr: p.rxSnr,
          rxRssi: p.rxRssi,
          ...(hopCount != null ? { hopCount } : {}),
          ...(p.viaMqtt === true ? { viaMqtt: true } : {}),
          replyTo: rawReplyId ? String(rawReplyId) : undefined,
          tapback: data.emoji != null ? data.emoji !== 0 : undefined,
        },
      },
    ];
  }

  private decodeUserPacket(raw: unknown): DomainEvent[] {
    const p = raw as {
      from: number;
      rxTime?: Date | number;
      data?: {
        longName?: string;
        shortName?: string;
        hwModel?: number;
        role?: number;
        publicKey?: Uint8Array;
        isLicensed?: boolean;
      };
    };
    const nodeId = normalizedNodeNum(p.from);
    if (!nodeId) return [];
    const user = p.data ?? {};
    return [
      {
        type: 'node_info',
        payload: {
          nodeId,
          longName: user.longName,
          shortName: user.shortName,
          hwModel: user.hwModel != null ? meshtasticHwModelName(user.hwModel) : undefined,
          role: user.role,
          publicKey: user.publicKey,
          isLicensed: user.isLicensed,
          lastHeardAt: meshtasticPacketRxTimeMs(p.rxTime) || Date.now(),
          fromUserPacket: true,
        },
      },
    ];
  }

  private decodeNodeInfo(raw: unknown): DomainEvent[] {
    const p = raw as {
      num?: number;
      user?: {
        longName?: string;
        shortName?: string;
        hwModel?: number;
        role?: number;
        publicKey?: Uint8Array;
      };
      lastHeard?: number;
      snr?: number;
      hopsAway?: number;
      viaMqtt?: boolean;
      isKeyManuallyVerified?: boolean;
      hasXeddsaSigned?: boolean;
      position?: { latitudeI?: number; longitudeI?: number; altitude?: number };
      deviceMetrics?: {
        batteryLevel?: number;
        voltage?: number;
        channelUtilization?: number;
        airUtilTx?: number;
      };
    };
    const nodeId = normalizedNodeNum(p.num);
    if (!nodeId) return [];
    const { latitude, longitude } = boundedLatLonFromScaledI(
      p.position?.latitudeI,
      p.position?.longitudeI,
    );
    return [
      {
        type: 'node_info',
        payload: {
          nodeId,
          longName: p.user?.longName,
          shortName: p.user?.shortName,
          hwModel: p.user?.hwModel != null ? meshtasticHwModelName(p.user.hwModel) : undefined,
          role: p.user?.role,
          publicKey: p.user?.publicKey,
          lastHeardAt: p.lastHeard,
          snr: p.snr,
          hopsAway: p.hopsAway,
          viaMqtt: p.viaMqtt,
          keyManuallyVerified: p.isKeyManuallyVerified === true,
          hasXeddsaSigned: p.hasXeddsaSigned === true,
          latitude,
          longitude,
          altitude: p.position?.altitude,
          batteryLevel: p.deviceMetrics?.batteryLevel,
          voltage: p.deviceMetrics?.voltage,
          channelUtilization: p.deviceMetrics?.channelUtilization,
          airUtilTx: p.deviceMetrics?.airUtilTx,
        },
      },
    ];
  }

  private decodePosition(raw: unknown): DomainEvent[] {
    const p = raw as {
      from: number;
      rxTime?: Date | number;
      data: { latitudeI?: number; longitudeI?: number; altitude?: number };
    };
    const nodeId = normalizedNodeNum(p.from);
    if (nodeId === undefined) return [];
    const latitude = (isFiniteNumber(p.data.latitudeI) ? p.data.latitudeI : 0) / 1e7;
    const longitude = (isFiniteNumber(p.data.longitudeI) ? p.data.longitudeI : 0) / 1e7;
    if (Math.abs(latitude) > MAX_LATITUDE || Math.abs(longitude) > MAX_LONGITUDE) return [];
    return [
      {
        type: 'position',
        payload: {
          nodeId,
          latitude,
          longitude,
          altitude: isFiniteNumber(p.data.altitude) ? p.data.altitude : undefined,
          timestamp: meshtasticPacketRxTimeMs(p.rxTime) || Date.now(),
        },
      },
    ];
  }

  private decodeTelemetry(raw: unknown): DomainEvent[] {
    const p = raw as {
      from: number;
      rxTime?: Date | number;
      data: {
        variant?: { case?: string; value?: Record<string, unknown> };
        deviceMetrics?: Record<string, unknown>;
      };
    };
    const m: Record<string, unknown> = p.data.variant?.value ?? p.data.deviceMetrics ?? {};
    const num = (key: string): number | undefined => m[key] as number | undefined;
    /** `adc_voltage_ch0`…`ch7` / `one_wire_temperature_ch0`…`ch7` collapse to a sparse array. */
    const channels = (prefix: string): (number | undefined)[] | undefined => {
      const values = Array.from({ length: 8 }, (_, ch) => num(`${prefix}Ch${ch}`));
      return values.some((v) => v !== undefined) ? values : undefined;
    };
    const variantCase =
      p.data.variant?.case ?? (p.data.deviceMetrics ? 'deviceMetrics' : undefined);
    return [
      {
        type: 'telemetry',
        payload: {
          nodeId: p.from,
          timestamp: meshtasticPacketRxTimeMs(p.rxTime) || Date.now(),
          variantCase,
          batteryLevel: num('batteryLevel'),
          voltage: num('voltage'),
          channelUtilization: num('channelUtilization'),
          airUtilTx: num('airUtilTx'),
          temperature: num('temperature'),
          relativeHumidity: num('relativeHumidity'),
          barometricPressure: num('barometricPressure'),
          iaq: num('iaq'),
          gasResistance: num('gasResistance'),
          lux: num('lux'),
          windSpeed: num('windSpeed'),
          windDirection: num('windDirection'),
          windGust: num('windGust'),
          windLull: num('windLull'),
          weight: num('weight'),
          rainfall1h: num('rainfall1h'),
          rainfall24h: num('rainfall24h'),
          lightningStrikeCount1h: num('lightningStrikeCount1h'),
          lightningDistanceKm: num('lightningDistanceKm'),
          adcVoltages: channels('adcVoltage'),
          // `oneWireTemperature` (tag 23) is deprecated upstream in favour of the channels.
          oneWireTemperatures: channels('oneWireTemperature'),
          pm10Standard: num('pm10Standard'),
          pm25Standard: num('pm25Standard'),
          pm40Standard: num('pm40Standard'),
          pm100Standard: num('pm100Standard'),
          co2: num('co2'),
          pmTemperature: num('pmTemperature'),
          pmHumidity: num('pmHumidity'),
          pmVocIdx: num('pmVocIdx'),
          pmNoxIdx: num('pmNoxIdx'),
          numPacketsRxBad: num('numPacketsRxBad'),
          numRxDupe: num('numRxDupe'),
          numPacketsRx: num('numPacketsRx'),
          numPacketsTx: num('numPacketsTx'),
          noiseFloor: num('noiseFloor'),
        },
      },
    ];
  }

  private decodeWaypoint(raw: unknown): DomainEvent[] {
    const p = raw as {
      from: number;
      to?: number;
      channel?: number;
      rxTime?: Date | number;
      viaMqtt?: boolean;
      data: {
        id?: number;
        name?: string;
        latitudeI?: number;
        longitudeI?: number;
        description?: string;
        icon?: number;
        lockedTo?: number;
        expire?: number;
        geofenceRadius?: number;
        boundingBox?: {
          longitudeWestI?: number;
          latitudeSouthI?: number;
          longitudeEastI?: number;
          latitudeNorthI?: number;
        } | null;
        notifyOnEnter?: boolean;
        notifyOnExit?: boolean;
        notifyFavoritesOnly?: boolean;
      };
    };
    const waypointId = normalizedNodeNum(p.data.id);
    if (!waypointId) return [];
    const latitudeI = isFiniteNumber(p.data.latitudeI) ? p.data.latitudeI : 0;
    const longitudeI = isFiniteNumber(p.data.longitudeI) ? p.data.longitudeI : 0;
    const { latitude, longitude } = boundedLatLonFromScaledI(latitudeI, longitudeI);
    if (latitude === undefined || longitude === undefined) return [];
    const geo = readWaypointGeofenceFromDecoded(p.data);
    return [
      {
        type: 'waypoint',
        payload: {
          id: waypointId,
          name: p.data.name ?? '',
          description: p.data.description,
          latitude,
          longitude,
          latitudeI,
          longitudeI,
          icon: p.data.icon,
          lockedTo: p.data.lockedTo,
          expire: p.data.expire,
          geofenceRadius: geo.geofenceRadius,
          boundingBox: geo.boundingBox,
          notifyOnEnter: geo.notifyOnEnter,
          notifyOnExit: geo.notifyOnExit,
          notifyFavoritesOnly: geo.notifyFavoritesOnly,
          from: normalizedNodeNum(p.from) ?? 0,
          to: normalizedNodeNum(p.to),
          channelIndex: isFiniteNumber(p.channel) ? Math.trunc(p.channel) : undefined,
          timestamp: meshtasticPacketRxTimeMs(p.rxTime) || Date.now(),
          ...(p.viaMqtt === true ? { viaMqtt: true } : {}),
        },
      },
    ];
  }

  private decodeTraceRoute(raw: unknown): DomainEvent[] {
    const p = raw as TraceRouteMeshPacket;
    const fields = resolveTraceRouteFields(p);
    if (!fields) return [];

    const from = normalizedNodeNum(p.from);
    if (from === undefined) return [];

    return [
      {
        type: 'trace_route',
        payload: {
          from,
          to: normalizedNodeNum(p.to) ?? fields.dataLayerDest ?? 0,
          route: fields.route,
          routeBack: fields.routeBack,
          timestamp: meshtasticPacketRxTimeMs(p.rxTime) || Date.now(),
          dataLayerDest: fields.dataLayerDest,
          dataLayerSource: fields.dataLayerSource,
          replyId: fields.replyId,
          requestId: fields.requestId,
        },
      },
    ];
  }

  private decodeChannel(raw: unknown): DomainEvent[] {
    const ch = raw as {
      index?: number;
      settings?: {
        name?: string;
        psk?: Uint8Array;
        uplinkEnabled?: boolean;
        downlinkEnabled?: boolean;
        moduleSettings?: { positionPrecision?: number };
      };
      role?: number;
    };
    const index = ch.index;
    if (!isFiniteNumber(index) || index < 0 || !Number.isInteger(index)) return [];
    const payload: ChannelEvent = {
      index,
      role: ch.role ?? 0,
      name: ch.settings?.name ?? '',
      psk: ch.settings?.psk ?? new Uint8Array([1]),
      uplinkEnabled: ch.settings?.uplinkEnabled ?? false,
      downlinkEnabled: ch.settings?.downlinkEnabled ?? false,
      positionPrecision: ch.settings?.moduleSettings?.positionPrecision ?? 0,
    };
    return [{ type: 'channel', payload }];
  }

  private decodeConfig(raw: unknown): DomainEvent[] {
    const cfg = raw as {
      payloadVariant?: {
        case?: string;
        value?: {
          gpsMode?: number;
          fixedPosition?: boolean;
          device_update_interval?: number;
          deviceUpdateInterval?: number;
          publicKey?: Uint8Array;
          privateKey?: Uint8Array;
          adminKey?: Uint8Array[];
          isManaged?: boolean;
          serialEnabled?: boolean;
          debugLogApiEnabled?: boolean;
          adminChannelEnabled?: boolean;
        };
      };
    };
    const events: DomainEvent[] = [];
    const variant = cfg.payloadVariant;
    if (!variant?.case || !variant.value) return events;

    if (variant.case === 'position' && variant.value.gpsMode != null) {
      const gpsPayload: DeviceGpsStateEvent = {
        gpsMode: variant.value.gpsMode,
        fixedPosition:
          typeof variant.value.fixedPosition === 'boolean' ? variant.value.fixedPosition : null,
      };
      events.push({ type: 'device_gps_state', payload: gpsPayload });
    }

    if (variant.case === 'telemetry') {
      const interval = variant.value.device_update_interval ?? variant.value.deviceUpdateInterval;
      if (typeof interval === 'number') {
        const tiPayload: TelemetryIntervalEvent = { interval };
        events.push({ type: 'telemetry_interval', payload: tiPayload });
      }
    }

    if (variant.case === 'security') {
      const v = variant.value;
      const secPayload: SecurityConfigEvent = {
        publicKey: v.publicKey ?? new Uint8Array(),
        privateKey: v.privateKey ?? new Uint8Array(),
        adminKey: v.adminKey ?? [],
        isManaged: v.isManaged ?? false,
        serialEnabled: v.serialEnabled ?? false,
        debugLogApiEnabled: v.debugLogApiEnabled ?? false,
        adminChannelEnabled: v.adminChannelEnabled ?? false,
      };
      events.push({ type: 'security_config', payload: secPayload });
    }

    events.push({
      type: 'meshtastic_config_slice',
      payload: { configCase: variant.case, value: variant.value },
    });

    return events;
  }

  private decodeModuleConfig(raw: unknown): DomainEvent[] {
    const cfg = raw as { payloadVariant?: { case?: string; value?: unknown } };
    if (!cfg.payloadVariant?.case) return [];
    const payload: ModuleConfigEvent = {
      configType: cfg.payloadVariant.case,
      value: cfg.payloadVariant.value,
    };
    return [{ type: 'module_config', payload }];
  }

  private decodeQueueStatus(raw: unknown): DomainEvent[] {
    const qs = raw as { free?: number; maxlen?: number };
    const payload: QueueStatusEvent = { free: qs.free ?? 0, maxlen: qs.maxlen ?? 0 };
    return [{ type: 'queue_status', payload }];
  }

  private decodeDeviceLog(raw: unknown): DomainEvent[] {
    const record = raw as { message?: string; source?: string; level?: number };
    const payload: DeviceLogEvent = {
      message: record.message ?? '',
      time: Date.now(),
      source: record.source ?? '',
      level: record.level ?? 0,
    };
    return [{ type: 'device_log', payload }];
  }

  private decodeRoutingAck(raw: unknown): DomainEvent | null {
    const packet = raw as {
      ackProofStatus?: unknown;
      payloadVariant?: {
        case?: string;
        value?: { requestId?: unknown; payload?: Uint8Array };
      };
    };
    if (packet.payloadVariant?.case !== 'decoded') return null;
    const value = packet.payloadVariant.value;
    const requestIdRaw = value?.requestId;
    const requestId =
      typeof requestIdRaw === 'number' && Number.isFinite(requestIdRaw)
        ? requestIdRaw >>> 0
        : undefined;
    if (requestId == null || requestId === 0) return null;
    // Only errorReason=NONE is a delivery ACK; routeRequest/routeReply must not stamp proof.
    let isAck: boolean;
    try {
      if (!value?.payload) return null;
      // Mesh ambient types lag runtime RoutingSchema exports; cast like StatusMessageSchema.
      const RoutingSchema = (
        Mesh as unknown as {
          RoutingSchema: Parameters<typeof fromBinary>[0];
        }
      ).RoutingSchema;
      const routing = fromBinary(RoutingSchema, value.payload) as unknown as {
        variant: { case?: string; value?: number };
      };
      if (routing.variant.case !== 'errorReason') return null;
      // Routing_Error.NONE === 0 — start false for any other path via early returns above.
      isAck = routing.variant.value === 0;
    } catch (err) {
      console.debug('[MeshtasticProtocol] malformed Routing payload on ACK', err);
      return null;
    }
    const ackProofStatus =
      typeof packet.ackProofStatus === 'number' && Number.isFinite(packet.ackProofStatus)
        ? Math.trunc(packet.ackProofStatus)
        : 0;
    return {
      type: 'meshtastic_routing_ack',
      payload: { requestId, ackProofStatus, isAck },
    };
  }

  private decodeRawPacket(raw: unknown): DomainEvent[] {
    const mp = raw as {
      id?: number;
      rxSnr?: number;
      rxRssi?: number;
      from?: number;
      hopLimit?: number;
      hopStart?: number;
      viaMqtt?: boolean;
      relayNode?: number;
      payloadVariant?: { case?: string; value?: { portnum?: number } };
    };
    const from = normalizedNodeNum(mp.from);
    if (from === undefined) return [];
    try {
      // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access -- External SDK value is validated by surrounding boundary logic.
      const serialized = toBinary(Mesh.MeshPacketSchema, raw as never);
      if (serialized.byteLength > MAX_RAW_PACKET_BYTES) return [];
      const portLabel = this.rawPacketPortLabel(raw);
      const portnum =
        mp.payloadVariant?.case === 'decoded' &&
        typeof mp.payloadVariant.value?.portnum === 'number'
          ? mp.payloadVariant.value.portnum
          : undefined;
      const hopsAway = meshtasticComputedRfHopsAway(mp);
      // Only the low byte is defined (protobuf `relay_node`); 0 means not reported.
      const relayNode = isFiniteNumber(mp.relayNode) ? mp.relayNode & 0xff : 0;
      const payload: RawPacketEntry = {
        ts: Date.now(),
        // `rx_snr` / `rx_rssi` have explicit presence in protobufs 2.8.0: absent means the
        // packet arrived without RF measurements (MQTT, local echo), not 0 dB.
        snr: mp.rxSnr ?? 0,
        rssi: mp.rxRssi ?? 0,
        raw: serialized,
        fromNodeId: from,
        portLabel,
        viaMqtt: mp.viaMqtt === true,
        isLocal: false,
        hopsAway,
        packetId: normalizedNodeNum(mp.id),
        hopLimit: mp.hopLimit,
        hopStart: mp.hopStart,
        portnum,
        ...(relayNode > 0 ? { relayNode } : {}),
      };
      return [{ type: 'raw_packet', payload }];
    } catch (e: unknown) {
      console.debug('[renderer/lib/protocols/MeshtasticProtocol] catch:', e);

      return [];
    }
  }

  private rawPacketPortLabel(packet: unknown): string {
    const p = packet as { payloadVariant?: { case?: string; value?: { portnum?: number } } };
    const variant = p.payloadVariant?.case;
    if (variant === 'decoded') {
      const portnum = p.payloadVariant?.value?.portnum;
      if (typeof portnum === 'number') {
        // eslint-disable-next-line @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-member-access -- External SDK value is validated by surrounding boundary logic.
        const found = Object.entries(Portnums.PortNum).find(([, v]) => v === portnum);
        return found ? found[0] : `PORT_${portnum}`;
      }
      return 'decoded';
    }
    if (variant === 'encrypted') return 'encrypted';
    return variant ?? '?';
  }

  private decodeDeviceStatus(raw: unknown): DomainEvent[] {
    const status = meshtasticDeviceStatusForCode(raw as number);
    return [{ type: 'device_status', payload: { status } }];
  }

  private decodeDeviceMetadata(raw: unknown): DomainEvent[] {
    const packet = raw as {
      data?: { firmwareVersion?: string; hasWifi?: boolean; hasEthernet?: boolean };
    };
    const data = packet.data;
    const payload: DeviceMetadataEvent = {
      firmwareVersion: data?.firmwareVersion,
      hasWifi: data?.hasWifi,
      hasEthernet: data?.hasEthernet,
    };
    return [{ type: 'device_metadata', payload }];
  }

  private decodeNeighborInfo(raw: unknown): DomainEvent[] {
    const packet = raw as {
      data?: {
        nodeId?: number;
        neighbors?: { nodeId?: number; snr?: number; lastRxTime?: number }[];
      };
    };
    const data = packet.data;
    const nodeId = normalizedNodeNum(data?.nodeId);
    if (!nodeId) return [];
    const payload: NeighborInfoEvent = {
      nodeId,
      neighbors: capAndDedupeMeshNeighbors(
        (data?.neighbors ?? []).map((n) => ({
          nodeId: normalizedNodeNum(n.nodeId) ?? 0,
          snr: isFiniteNumber(n.snr) ? n.snr : 0,
          lastRxTime: isFiniteNumber(n.lastRxTime) ? n.lastRxTime : 0,
        })),
        MAX_NEIGHBOR_ENTRIES,
      ),
      timestamp: Date.now(),
    };
    return [{ type: 'neighbor_info', payload }];
  }
}

/** Shared singleton — one instance per protocol type, used by every identity. */
export const meshtasticProtocol = new MeshtasticProtocol();
