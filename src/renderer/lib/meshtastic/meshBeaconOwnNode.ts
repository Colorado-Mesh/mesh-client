/**
 * Own-node Mesh Beacon detection.
 *
 * Port-37 beacons are real beacons on the wire. Text-only beacons are sent by
 * firmware as plain `TEXT_MESSAGE_APP`, so for our own node we match the live
 * (or last saved) MeshBeacon broadcast config instead of guessing from text.
 */
import type { MeshBeaconMessageMeta } from '@/shared/meshBeaconMessage';

import type { ChatMessage } from '../types';
import {
  MESH_BEACON_MIN_INTERVAL_SECS,
  meshBeaconTargetsFromConfig,
  MESHTASTIC_MAX_CHANNELS,
  unpackMeshBeaconFlags,
} from './meshBeaconConfig';

export interface MeshBeaconOwnNodeFingerprint {
  nodeNum: number;
  message: string;
  channelIndices: number[];
  intervalSecs: number;
  updatedAt: number;
}

/** Runtime-safe lookup for an index-signature fingerprint map. */
export function getMeshBeaconOwnNodeFingerprint(
  fingerprints: Readonly<Record<number, MeshBeaconOwnNodeFingerprint>>,
  nodeNum: number,
): MeshBeaconOwnNodeFingerprint | undefined {
  return Object.hasOwn(fingerprints, nodeNum) ? fingerprints[nodeNum] : undefined;
}

const MAX_FINGERPRINT_MESSAGE_CHARS = 256;

/** Build the own-node matcher from a radio's `moduleConfigs.meshBeacon` value. */
export function buildMeshBeaconOwnNodeFingerprint(
  nodeNum: number,
  rawConfig: unknown,
): MeshBeaconOwnNodeFingerprint | null {
  if (!Number.isFinite(nodeNum) || nodeNum <= 0) return null;
  if (typeof rawConfig !== 'object' || rawConfig === null) return null;
  const cfg = rawConfig as Record<string, unknown>;
  if (!unpackMeshBeaconFlags(cfg.flags).broadcast) return null;
  const message = typeof cfg.broadcastMessage === 'string' ? cfg.broadcastMessage : '';
  if (message === '') return null;

  const targets = meshBeaconTargetsFromConfig(cfg.broadcastTargets);
  const channels = new Set<number>();
  if (targets.length === 0) {
    channels.add(0);
  } else {
    for (const target of targets) {
      if (target.channelIndex == null) {
        channels.add(0);
      } else if (target.channelIndex >= 0 && target.channelIndex < MESHTASTIC_MAX_CHANNELS) {
        channels.add(target.channelIndex);
      }
    }
    if (channels.size === 0) return null;
  }

  const intervalRaw = Number(cfg.broadcastIntervalSecs);
  const intervalSecs =
    Number.isFinite(intervalRaw) && intervalRaw > 0
      ? Math.max(MESH_BEACON_MIN_INTERVAL_SECS, Math.trunc(intervalRaw))
      : MESH_BEACON_MIN_INTERVAL_SECS;

  return {
    nodeNum: nodeNum >>> 0,
    message,
    channelIndices: [...channels].sort((a, b) => a - b),
    intervalSecs,
    updatedAt: Date.now(),
  };
}

/** Validate a fingerprint loaded from local storage. */
export function normalizeMeshBeaconOwnNodeFingerprint(
  raw: unknown,
): MeshBeaconOwnNodeFingerprint | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const nodeNum = Number(r.nodeNum);
  if (!Number.isSafeInteger(nodeNum) || nodeNum <= 0 || nodeNum > 0xffffffff) return null;
  const message = typeof r.message === 'string' ? r.message : '';
  if (message === '' || message.length > MAX_FINGERPRINT_MESSAGE_CHARS) return null;
  if (!Array.isArray(r.channelIndices) || r.channelIndices.length === 0) return null;
  const channels = [
    ...new Set(
      r.channelIndices.filter(
        (v): v is number =>
          typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < MESHTASTIC_MAX_CHANNELS,
      ),
    ),
  ];
  if (channels.length === 0) return null;
  const intervalRaw = Number(r.intervalSecs);
  if (!Number.isFinite(intervalRaw) || intervalRaw <= 0) return null;
  const updatedRaw = Number(r.updatedAt);
  return {
    nodeNum: nodeNum >>> 0,
    message,
    channelIndices: channels.sort((a, b) => a - b),
    intervalSecs: Math.trunc(intervalRaw),
    updatedAt: Number.isFinite(updatedRaw) && updatedRaw > 0 ? Math.trunc(updatedRaw) : Date.now(),
  };
}

/**
 * True when a channel text row matches our own configured MeshBeacon broadcast.
 * Excludes rows this app sent itself and non-broadcast destinations.
 */
export function ownNodeMeshBeaconTextMeta(
  msg: Pick<
    ChatMessage,
    | 'sender_id'
    | 'to'
    | 'channel'
    | 'payload'
    | 'status'
    | 'mqttStatus'
    | 'receivedVia'
    | 'localOutbound'
    | 'meshBeacon'
  >,
  fingerprint: MeshBeaconOwnNodeFingerprint,
): MeshBeaconMessageMeta | null {
  if (msg.meshBeacon) return null;
  if (msg.sender_id !== fingerprint.nodeNum) return null;
  if (msg.to != null && msg.to !== 0 && msg.to !== 0xffffffff) return null;
  if (!fingerprint.channelIndices.includes(msg.channel)) return null;
  if (msg.payload !== fingerprint.message) return null;
  // Outbound origin survives RF/MQTT transport upgrades; status/MQTT/RF checks cover old rows.
  if (
    msg.localOutbound ||
    msg.status === 'sending' ||
    msg.status === 'failed' ||
    msg.mqttStatus != null ||
    msg.receivedVia === 'rf'
  ) {
    return null;
  }
  return { source: 'own-text', ownBroadcastIntervalSecs: fingerprint.intervalSecs };
}

export function annotateOwnMeshBeaconTextMessages(
  messages: ChatMessage[],
  fingerprints: Readonly<Record<number, MeshBeaconOwnNodeFingerprint>>,
): ChatMessage[] {
  const out: ChatMessage[] = [];
  let changed = false;
  for (const msg of messages) {
    if (msg.meshBeacon) {
      out.push(msg);
      continue;
    }
    const fingerprint = getMeshBeaconOwnNodeFingerprint(fingerprints, msg.sender_id);
    if (!fingerprint) {
      out.push(msg);
      continue;
    }
    const meta = ownNodeMeshBeaconTextMeta(msg, fingerprint);
    if (!meta) {
      out.push(msg);
      continue;
    }
    changed = true;
    out.push({ ...msg, meshBeacon: meta });
  }
  return changed ? out : messages;
}
