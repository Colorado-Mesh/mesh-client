import type { MeshProtocol } from '@/shared/meshProtocol';
import { normalizeTeamDurableKey } from '@/shared/teamRosterTypes';

export interface TeamLinkCandidate {
  protocol: MeshProtocol;
  durableKey: string;
  nodeId?: number | null;
  longName?: string | null;
  identityId?: string | null;
}

/** Build a link candidate for a Meshtastic / MeshCore / MeshCom node detail row. */
/** Build a TeamLinkCandidate from a LoRa MeshNode. */
export function teamLinkFromLoraNode(opts: {
  protocol: 'meshtastic' | 'meshcore' | 'meshcom';
  nodeId: number;
  longName?: string | null;
  shortName?: string | null;
  publicKeyHex?: string | null;
  /** MeshCom wire address when known (preferred over long/short name). */
  callsign?: string | null;
  identityId?: string | null;
}): TeamLinkCandidate | null {
  const { protocol, nodeId, publicKeyHex, identityId } = opts;
  let durableKey: string | null;
  if (protocol === 'meshtastic') {
    durableKey = normalizeTeamDurableKey(protocol, String(nodeId >>> 0));
  } else if (protocol === 'meshcom') {
    const call = opts.callsign?.trim() || opts.longName?.trim() || opts.shortName?.trim() || '';
    durableKey = call ? normalizeTeamDurableKey(protocol, call) : null;
  } else {
    // MeshCore: prefer a valid pubkey; fall back to node id when key is missing/invalid.
    const pubkey = (publicKeyHex ?? '').trim();
    durableKey = pubkey ? normalizeTeamDurableKey(protocol, pubkey) : null;
    if (!durableKey) {
      durableKey = normalizeTeamDurableKey(protocol, String(nodeId >>> 0));
    }
  }
  if (!durableKey) return null;
  const longName = opts.longName?.trim() || opts.shortName?.trim() || null;
  return {
    protocol,
    durableKey,
    nodeId,
    longName,
    identityId: identityId ?? null,
  };
}

/** Build a link candidate for a Reticulum peer detail row. */
/** Build a TeamLinkCandidate from a Reticulum peer. */
export function teamLinkFromReticulumPeer(opts: {
  destinationHash: string;
  displayName?: string | null;
  nodeId?: number | null;
  identityId?: string | null;
}): TeamLinkCandidate | null {
  const durableKey = normalizeTeamDurableKey('reticulum', opts.destinationHash);
  if (!durableKey) return null;
  return {
    protocol: 'reticulum',
    durableKey,
    nodeId: opts.nodeId ?? null,
    longName: opts.displayName?.trim() || null,
    identityId: opts.identityId ?? null,
  };
}
