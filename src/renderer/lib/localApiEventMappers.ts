/** Renderer-side projections from live domain records to documented Local API event DTOs. */
import type {
  LocalApiConnectionEventData,
  LocalApiIdentityDescriptor,
  LocalApiMessageEventData,
  LocalApiNodeEventData,
} from '@/shared/hobbyistGapsContracts';
import { serializeMeshBeaconMessageMeta } from '@/shared/meshBeaconMessage';
import { isMeshProtocol } from '@/shared/meshProtocol';

import type { ConnectionRecord } from '../stores/connectionStore';
import type { IdentityRecord } from '../stores/identityStore';
import type { MessageRecord } from '../stores/messageStore';
import type { NodeRecord } from '../stores/nodeStore';
import type { IdentityId } from './types';

export function toLocalApiMessageEventData(
  record: MessageRecord,
  replacesMessageId: string | null = null,
): LocalApiMessageEventData {
  return {
    messageId: record.id,
    replacesMessageId,
    senderId: record.from >>> 0,
    senderName: record.senderName ?? null,
    to: record.to >>> 0,
    payload: record.payload,
    channelIndex: record.channelIndex,
    timestamp: record.timestamp,
    receivedAt: record.receivedAt ?? null,
    packetId: record.packetId ?? null,
    status: record.status ?? null,
    mqttStatus: record.mqttStatus ?? null,
    receivedVia: record.receivedVia ?? null,
    rxHops: record.rxHops ?? null,
    rxSnr: record.rxSnr ?? null,
    rxRssi: record.rxRssi ?? null,
    replyTo: record.replyTo ?? null,
    replyPreviewText: record.replyPreviewText ?? null,
    replyPreviewSender: record.replyPreviewSender ?? null,
    roomServerId: record.roomServerId ?? null,
    localOutbound: record.localOutbound === true,
    viaStoreForward: record.viaStoreForward === true,
    error: record.error ?? null,
    meshBeacon: record.meshBeacon ? serializeMeshBeaconMessageMeta(record.meshBeacon) : null,
  };
}

export function toLocalApiNodeEventData(record: NodeRecord): LocalApiNodeEventData {
  const viaMqtt =
    typeof record.viaMqtt === 'boolean'
      ? record.viaMqtt
      : typeof record.viaMqtt === 'number'
        ? record.viaMqtt !== 0
        : null;
  return {
    nodeId: record.nodeId >>> 0,
    longName: record.longName ?? null,
    shortName: record.shortName ?? null,
    hwModel: record.hwModel ?? null,
    role: record.role ?? null,
    lastHeardAt: record.lastHeardAt ?? null,
    latitude: record.latitude ?? null,
    longitude: record.longitude ?? null,
    altitude: record.altitude ?? null,
    batteryLevel: record.batteryLevel ?? null,
    voltage: record.voltage ?? null,
    snr: record.snr ?? null,
    rssi: record.rssi ?? null,
    hopsAway: record.hopsAway ?? null,
    viaMqtt,
    source: record.source === 'rf' || record.source === 'mqtt' ? record.source : null,
    favorited: record.favorited === true,
    onRadio: typeof record.onRadio === 'boolean' ? record.onRadio : null,
    reticulumDestinationHash: record.reticulumDestinationHash ?? null,
  };
}

export function toLocalApiConnectionEventData(
  record: ConnectionRecord,
): LocalApiConnectionEventData {
  return {
    status: record.status,
    mqttStatus: record.mqttStatus,
    connectionType: record.connectionType ?? null,
    connectionLoss: record.connectionLoss === true,
    reconnectAttempt: record.reconnectAttempt,
  };
}

export function sameLocalApiConnectionEventData(
  a: LocalApiConnectionEventData | null,
  b: LocalApiConnectionEventData | null,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.status === b.status &&
    a.mqttStatus === b.mqttStatus &&
    a.connectionType === b.connectionType &&
    a.connectionLoss === b.connectionLoss &&
    a.reconnectAttempt === b.reconnectAttempt
  );
}

/** Build the `/identities` directory from the renderer stores. */
export function buildLocalApiIdentityDescriptors(
  identities: Record<IdentityId, IdentityRecord>,
  connections: Record<IdentityId, ConnectionRecord | undefined>,
  focusedIdentityId: IdentityId | null,
): LocalApiIdentityDescriptor[] {
  const out: LocalApiIdentityDescriptor[] = [];
  for (const identity of Object.values(identities)) {
    if (!isMeshProtocol(identity.protocol.type)) continue;
    const connection = connections[identity.id];
    out.push({
      identityId: identity.id,
      protocol: identity.protocol.type,
      displayName: identity.displayName?.trim() || null,
      selfNodeNum: typeof identity.selfNodeNum === 'number' ? identity.selfNodeNum : null,
      focused: identity.id === focusedIdentityId,
      connection: {
        status: connection?.status ?? 'disconnected',
        mqttStatus: connection?.mqttStatus ?? 'disconnected',
        connectionType: connection?.connectionType ?? null,
      },
    });
  }
  out.sort((a, b) => a.identityId.localeCompare(b.identityId));
  return out;
}

export function serializedLocalApiIdentities(identities: LocalApiIdentityDescriptor[]): string {
  return JSON.stringify(identities);
}
