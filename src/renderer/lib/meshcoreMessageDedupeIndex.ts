import { meshcoreMessageDedupeKey } from '../hooks/meshcore/meshcoreHookPreamble';
import { MAX_MESHCORE_DEDUPE_INDEX_PER_IDENTITY, setWithMaxSize } from './sessionMemoryCaps';
import type { ChatMessage, IdentityId } from './types';

/** identityId → dedupeKey → store message id */
const dedupeIndex = new Map<IdentityId, Map<string, string>>();
/** identityId → `channel:MQTT time` → store id of a message whose row has the radio's time. */
const mqttTimes = new Map<IdentityId, Map<string, string>>();

function bucketFor(identityId: IdentityId): Map<string, string> {
  let bucket = dedupeIndex.get(identityId);
  if (!bucket) {
    bucket = new Map();
    dedupeIndex.set(identityId, bucket);
  }
  return bucket;
}

export function lookupMeshcoreMessageIdByDedupeKey(
  identityId: IdentityId,
  dedupeKey: string,
): string | undefined {
  return dedupeIndex.get(identityId)?.get(dedupeKey);
}

export function indexMeshcoreMessageForDedupe(
  identityId: IdentityId,
  msg: ChatMessage,
  messageId: string,
): void {
  setWithMaxSize(
    bucketFor(identityId),
    meshcoreMessageDedupeKey(msg),
    messageId,
    MAX_MESHCORE_DEDUPE_INDEX_PER_IDENTITY,
  );
}

export function removeMeshcoreDedupeIndexForMessage(
  identityId: IdentityId,
  msg: ChatMessage,
): void {
  dedupeIndex.get(identityId)?.delete(meshcoreMessageDedupeKey(msg));
}

export function removeMeshcoreDedupeIndexByMessageIds(
  identityId: IdentityId,
  messageIds: readonly string[],
): void {
  const bucket = dedupeIndex.get(identityId);
  if (!bucket || messageIds.length === 0) return;
  const evicted = new Set(messageIds);
  for (const [key, id] of bucket) {
    if (evicted.has(id)) bucket.delete(key);
  }
}

export function rememberMeshcoreMqttTime(
  identityId: IdentityId,
  channel: number,
  mqttTime: number,
  messageId: string,
): void {
  let bucket = mqttTimes.get(identityId);
  if (!bucket) {
    bucket = new Map();
    mqttTimes.set(identityId, bucket);
  }
  const key = `${channel}:${mqttTime}`;
  // Of two messages with one time, nobody can tell which one is meant.
  const id = (bucket.get(key) ?? messageId) === messageId ? messageId : '';
  setWithMaxSize(bucket, key, id, MAX_MESHCORE_DEDUPE_INDEX_PER_IDENTITY);
}

export function lookupMeshcoreMessageIdByMqttTime(
  identityId: IdentityId,
  channel: number,
  mqttTime: string,
): string | undefined {
  return mqttTimes.get(identityId)?.get(`${channel}:${mqttTime}`);
}

export function clearMeshcoreDedupeIndex(identityId: IdentityId): void {
  dedupeIndex.delete(identityId);
  mqttTimes.delete(identityId);
}

export function meshcoreDedupeIndexSize(identityId: IdentityId): number {
  return dedupeIndex.get(identityId)?.size ?? 0;
}

/** Rebuild index after bulk hydration (O(n) once vs O(n) per ingest). */
export function rebuildMeshcoreDedupeIndex(
  identityId: IdentityId,
  entries: { id: string; message: ChatMessage }[],
): void {
  const bucket = new Map<string, string>();
  const slice =
    entries.length > MAX_MESHCORE_DEDUPE_INDEX_PER_IDENTITY
      ? entries.slice(entries.length - MAX_MESHCORE_DEDUPE_INDEX_PER_IDENTITY)
      : entries;
  for (const { id, message } of slice) {
    bucket.set(meshcoreMessageDedupeKey(message), id);
  }
  dedupeIndex.set(identityId, bucket);
}
