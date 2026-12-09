import type { MeshProtocol } from '@/shared/meshProtocol';

import { useReticulumPeerStore } from '../../stores/reticulumPeerStore';
import {
  registerReticulumDestinationHash,
  resolveReticulumDestinationHash,
  reticulumHashToNodeId,
} from '../reticulum/destHash';
import {
  findLxmfDeliveryHashForIdentity,
  resolveReticulumChatLxmfDestination,
} from '../reticulum/resolveReticulumChatLxmfDest';
import type { EmergencyIncident } from './incidentTypes';
import { composeBeaconAck, composeGeneralAck } from './mecpAck';

/** Same predicate as `AckIncidentButton` so the button label and wire payload always agree. */
export function incidentNeedsBeaconAck(
  incident: Pick<EmergencyIncident, 'beaconActive' | 'beaconAcked'>,
): boolean {
  return incident.beaconActive && !incident.beaconAcked;
}

/** B02 for an unacknowledged active beacon, otherwise a general R01 ACK echoing the codes. */
export function composeIncidentAck(
  incident: Pick<EmergencyIncident, 'severity' | 'codes' | 'beaconActive' | 'beaconAcked'> & {
    isDrill?: boolean;
  },
  opts?: { callsign?: string },
): string {
  if (incidentNeedsBeaconAck(incident)) {
    const drillCodes = incident.codes.filter((c) => c === 'D01' || c === 'D02');
    if (drillCodes.length === 0 && incident.isDrill) drillCodes.push('D01');
    return composeBeaconAck(incident.severity, drillCodes.length > 0 ? { drillCodes } : undefined);
  }
  return composeGeneralAck(incident.severity, incident.codes, { callsign: opts?.callsign });
}

export interface IncidentAckRoute {
  protocol: MeshProtocol;
  channel: number;
  /** Set for DM-only protocols (Reticulum): the ACK goes straight back to the sender. */
  toNode: number | null;
  /** True when the ACK can go out live on the active protocol's send path. */
  viaActiveProtocol: boolean;
}

function parseChannel(channel: string | null): number {
  if (channel == null) return 0;
  const n = Number(channel);
  return Number.isInteger(n) && n >= 0 ? n : 0;
}

const UINT32_DECIMAL_RE = /^\d+$/;
const RETICULUM_HASH_32_HEX_RE = /^[0-9a-f]{32}$/i;

/** True when `value` is a finite uint32 node ID eligible for DM routing and chat_outbox retries. */
export function isFiniteUint32NodeId(value: unknown): value is number {
  return (
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff
  );
}

/** Parse a strict decimal uint32 node ID (rejects 32-hex hashes, floats, and out-of-range ids). */
function parseFiniteUint32NodeId(raw: string | undefined): number | null {
  if (raw == null) return null;
  const trimmed = raw.trim();
  if (!UINT32_DECIMAL_RE.test(trimmed)) return null;
  const n = Number(trimmed);
  return isFiniteUint32NodeId(n) ? n : null;
}

/**
 * Resolve a DM-only Reticulum sender ID to a finite uint32 node ID.
 * For 32-hex Reticulum hashes (e.g. RRC sender identities), only bind a finite uint32 when a
 * known LXMF delivery destination exists so callers can route over Reticulum direct/propagation
 * without enqueueing an immortal `toNode: null` row into `chat_outbox`.
 */
function resolveReticulumDmToNode(rawSenderId: string | undefined): number | null {
  const numeric = parseFiniteUint32NodeId(rawSenderId);
  if (numeric != null) return numeric;
  if (rawSenderId == null) return null;
  const trimmed = rawSenderId.trim().toLowerCase();
  if (!RETICULUM_HASH_32_HEX_RE.test(trimmed)) return null;
  const lxmfFromIdentity = findLxmfDeliveryHashForIdentity(trimmed);
  let resolvedHash: string | null = lxmfFromIdentity;
  if (resolvedHash == null && useReticulumPeerStore.getState().getPeer(trimmed) != null) {
    const resolved = resolveReticulumChatLxmfDestination(trimmed);
    resolvedHash = resolved.status === 'ok' ? resolved.hash : null;
  }
  if (resolvedHash == null) {
    const existing = resolveReticulumDestinationHash(reticulumHashToNodeId(trimmed));
    if (existing?.toLowerCase() === trimmed) resolvedHash = trimmed;
  }
  if (!resolvedHash) return null;
  const nodeId = reticulumHashToNodeId(resolvedHash);
  registerReticulumDestinationHash(nodeId, resolvedHash);
  return nodeId;
}

/** Last relay sender id that parses as a finite uint32 node number (or known Reticulum LXMF hash). */
function pickRelayDmToNode(relaySenderIds: readonly string[] | undefined): number | null {
  if (relaySenderIds == null || relaySenderIds.length === 0) return null;
  for (let i = relaySenderIds.length - 1; i >= 0; i--) {
    const n = resolveReticulumDmToNode(relaySenderIds[i]);
    if (n != null) return n;
  }
  return null;
}

/**
 * Prefer the active protocol when the incident was heard on it (live send); otherwise target the
 * victim's *original* protocol (`protocolsSeen[0]`), not the latest relay protocol stamped on
 * `incident.protocol`.
 *
 * On a DM-only protocol that is not the origin, the victim's `senderId` is from another protocol —
 * DM the latest numeric relay id for that protocol, or fall back to the origin protocol.
 */
export function resolveIncidentAckRoute(
  incident: Pick<
    EmergencyIncident,
    'protocol' | 'protocolsSeen' | 'channel' | 'senderId' | 'relaySenderIds'
  >,
  activeProtocol: MeshProtocol,
  isDmOnly: (protocol: MeshProtocol) => boolean,
): IncidentAckRoute {
  const originProtocol = incident.protocolsSeen[0] ?? incident.protocol;
  const viaActiveProtocol = incident.protocolsSeen.includes(activeProtocol);
  let protocol = viaActiveProtocol ? activeProtocol : originProtocol;

  if (isDmOnly(protocol) && protocol !== originProtocol) {
    const relayNode = pickRelayDmToNode(incident.relaySenderIds);
    if (relayNode != null) {
      return { protocol, channel: 0, toNode: relayNode, viaActiveProtocol };
    }
    protocol = originProtocol;
  }

  const channel = protocol === originProtocol ? parseChannel(incident.channel) : 0;
  let toNode: number | null = null;
  if (isDmOnly(protocol)) {
    toNode = resolveReticulumDmToNode(incident.senderId);
  }
  return { protocol, channel, toNode, viaActiveProtocol };
}

/** Prefix for Incident Command ACK outbox rows (`ackIncident:<id>:…`). */
const INCIDENT_ACK_VIEW_KEY_PREFIX = 'ackIncident:';

/** Build a viewKey that tags the row as an incident ACK for App-level drain + recordAck. */
export function incidentAckViewKey(
  incidentId: string,
  route: { toNode: number | null; channel: number },
): string {
  const dest = route.toNode != null ? `dm:${route.toNode}` : `ch:${route.channel}`;
  return `${INCIDENT_ACK_VIEW_KEY_PREFIX}${incidentId}:${dest}`;
}

/** Extract the incident id from an ACK outbox viewKey, or null when not an ACK row. */
export function parseIncidentAckViewKey(viewKey: string): string | null {
  if (!viewKey.startsWith(INCIDENT_ACK_VIEW_KEY_PREFIX)) return null;
  const rest = viewKey.slice(INCIDENT_ACK_VIEW_KEY_PREFIX.length);
  const colon = rest.indexOf(':');
  const id = colon < 0 ? rest : rest.slice(0, colon);
  return id.length > 0 ? id : null;
}
