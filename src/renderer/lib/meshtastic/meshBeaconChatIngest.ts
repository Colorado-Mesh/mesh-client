/**
 * Meshtastic `MESH_BEACON_APP` (port 37) → channel chat rows.
 *
 * Failure point: SQLite write failure — logged/retried by `persistDbWrite`; the
 * in-memory store row remains authoritative.
 */
import type { MeshBeaconMessageMeta } from '@/shared/meshBeaconMessage';
import { MESHTASTIC_BROADCAST_NODE_NUM } from '@/shared/nodeNameUtils';

import { type MessageRecord, upsertMessage, useMessageStore } from '../../stores/messageStore';
import { withMeshtasticChannelIdentity } from '../channelIdentity';
import { persistDbWrite } from '../dbPersistRetry';
import { attachTypedPacketListener } from '../drivers/attachTypedPacketListener';
import { resolveMeshtasticSenderName } from '../drivers/PacketRouter';
import { isLoraSenderBlocked } from '../loraBlocklist';
import { messageRecordToChatMessage } from '../storeRecordAdapters';
import type { IdentityId } from '../types';
import { decodeMeshBeacon, meshBeaconHasOffer, type MeshBeaconPayload } from './meshBeaconCodec';
import { ensureMeshtasticChatSenderInNodeStore } from './meshtasticChatSenderNode';

export interface MeshBeaconChatIngestOptions {
  /** Suppress port-37 rows replayed during the radio configure phase (matches text ingest). */
  getIsConfiguring?: () => boolean;
}

interface MeshBeaconChatInput {
  from: number;
  data: Uint8Array;
  timestamp: number;
  channel?: number;
  packetId?: number;
  rxSnr?: number;
  rxRssi?: number;
  hopCount?: number;
  receivedVia: 'rf' | 'mqtt';
}

/** Display-only metadata from a decoded beacon (never copies the offered PSK). */
function meshBeaconMetaFromPayload(beacon: MeshBeaconPayload): MeshBeaconMessageMeta {
  const offer = beacon.offerChannel;
  const offerChannelName = offer?.name.trim();
  return {
    source: 'port37',
    ...(offerChannelName ? { offerChannelName } : {}),
    ...(beacon.offerRegion !== 0 ? { offerRegion: beacon.offerRegion } : {}),
    ...(beacon.offerPreset != null ? { offerPreset: beacon.offerPreset } : {}),
    ...(beacon.offerFrequencySlot != null ? { offerFrequencySlot: beacon.offerFrequencySlot } : {}),
  };
}

function findStoredMeshBeaconRecord(identityId: IdentityId, id: string): MessageRecord | undefined {
  const buckets = useMessageStore.getState().messages as Readonly<
    Record<string, Readonly<Record<string, MessageRecord>> | undefined>
  >;
  const bucket = Object.hasOwn(buckets, identityId) ? buckets[identityId] : undefined;
  if (!bucket || !Object.hasOwn(bucket, id)) return undefined;
  return bucket[id];
}

function mergedReceivedVia(
  existing: Pick<MessageRecord, 'receivedVia'> | undefined,
  incoming: 'rf' | 'mqtt',
): NonNullable<MessageRecord['receivedVia']> {
  const current = existing?.receivedVia;
  if (current === 'both') return 'both';
  if (current === undefined) return incoming;
  if ((current === 'rf' && incoming === 'mqtt') || (current === 'mqtt' && incoming === 'rf')) {
    return 'both';
  }
  return incoming;
}

/** Insert/update one channel row for a decoded port-37 Mesh Beacon payload. */
function ingestMeshtasticMeshBeaconChat(identityId: IdentityId, input: MeshBeaconChatInput): void {
  if (!Number.isFinite(input.from) || input.from <= 0) return;
  if (isLoraSenderBlocked('meshtastic', input.from)) return;
  const beacon = decodeMeshBeacon(input.data);
  if (!beacon) return;
  if (beacon.message === '' && !meshBeaconHasOffer(beacon)) return;

  const from = input.from >>> 0;
  const packetId =
    input.packetId != null && Number.isFinite(input.packetId) && input.packetId > 0
      ? input.packetId >>> 0
      : 0;
  const channel =
    input.channel != null && Number.isFinite(input.channel) && input.channel >= 0
      ? Math.trunc(input.channel)
      : 0;
  const timestamp = Number.isFinite(input.timestamp) ? Math.trunc(input.timestamp) : Date.now();
  const id = packetId > 0 ? `mesh-beacon-${from}-${packetId}` : `mesh-beacon-${from}-${timestamp}`;
  const meta = meshBeaconMetaFromPayload(beacon);

  ensureMeshtasticChatSenderInNodeStore(identityId, from, {
    lastHeardAt: timestamp,
    source: input.receivedVia,
  });
  const existingCandidate = findStoredMeshBeaconRecord(identityId, id);
  const existing = existingCandidate?.from === from ? existingCandidate : undefined;
  const receivedVia = mergedReceivedVia(existing, input.receivedVia);
  const record: MessageRecord = {
    id,
    ...(packetId > 0 ? { packetId } : {}),
    from,
    senderName: resolveMeshtasticSenderName(identityId, from),
    to: MESHTASTIC_BROADCAST_NODE_NUM,
    payload: beacon.message,
    channelIndex: channel,
    timestamp,
    ...(input.rxSnr != null ? { rxSnr: input.rxSnr } : {}),
    ...(input.rxRssi != null ? { rxRssi: input.rxRssi } : {}),
    ...(input.hopCount != null ? { hopCount: input.hopCount } : {}),
    receivedVia,
    meshBeacon: meta,
  };

  if (
    existing?.meshBeacon &&
    existing.receivedVia === receivedVia &&
    existing.channelIndex === channel &&
    existing.payload === beacon.message &&
    existing.hopCount === input.hopCount
  ) {
    return;
  }
  upsertMessage(identityId, record);
  const merged = findStoredMeshBeaconRecord(identityId, id) ?? record;

  const chat = withMeshtasticChannelIdentity(messageRecordToChatMessage(merged));
  persistDbWrite('meshtastic mesh beacon message', () =>
    window.electronAPI.db.saveMessage({
      ...chat,
      identity_id: identityId,
    }),
  );
  if (
    existing &&
    packetId > 0 &&
    existing.receivedVia !== receivedVia &&
    (existing.receivedVia === 'rf' || existing.receivedVia === 'mqtt')
  ) {
    void window.electronAPI.db
      .updateMessageReceivedVia(identityId, packetId, input.hopCount ?? null, from)
      .catch((e: unknown) => {
        console.debug('[meshBeaconChatIngest] updateMessageReceivedVia failed', e);
      });
  }
}

/** Attach RF port-37 chat ingestion for one Meshtastic identity. */
export function attachMeshtasticMeshBeaconChatIngest(
  identityId: IdentityId,
  options?: MeshBeaconChatIngestOptions,
): () => void {
  return attachTypedPacketListener(identityId, 'meshtastic_module_port', (payload) => {
    if (options?.getIsConfiguring?.()) return;
    if (payload.portLabel !== 'meshBeacon') return;
    ingestMeshtasticMeshBeaconChat(identityId, {
      from: payload.from,
      data: payload.data instanceof Uint8Array ? payload.data : new Uint8Array(),
      timestamp: payload.timestamp,
      channel: payload.channel,
      packetId: payload.packetId,
      rxSnr: payload.rxSnr,
      rxRssi: payload.rxRssi,
      hopCount: payload.hopCount,
      receivedVia: 'rf',
    });
  });
}
