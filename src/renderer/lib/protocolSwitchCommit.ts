import {
  APP_PANEL_INDEX,
  CHAT_PANEL_INDEX,
  GAMES_PANEL_INDEX,
  NODES_PANEL_INDEX,
  NOMAD_NETWORK_PANEL_INDEX,
  REMOTE_PANEL_INDEX,
  ROOMS_PANEL_INDEX,
  RRC_HUB_PANEL_INDEX,
  RRC_PANEL_INDEX,
} from './appTabMappings';
import type { RfConnectAutomaticFn, RfConnectFn } from './rfConnectionTypes';

/**
 * Keep-alive flags carried and armed together when a protocol switch commits.
 * Chat is intentionally omitted because App keeps a per-protocol visited set (like Map).
 * Protocol-specific and shared keep-alive panels stay mounted once visited across
 * MT/MC/CM ↔ RN switches (gated by enabledProtocols in App) so switching protocols does
 * not tear down and remount heavy Reticulum / MeshCore / App panels.
 */
export interface ProtocolVisitFlags {
  rooms: boolean;
  games: boolean;
  rrc: boolean;
  rrcHub: boolean;
  remote: boolean;
  nomad: boolean;
  peers: boolean;
  app: boolean;
}

/**
 * Visit flags for one protocol commit. Existing keep-alive flags stay armed across protocol
 * switches so previously visited panels do not unmount and remount; the destination panel is
 * armed if applicable. Peers stay off unless the destination protocol has a peers list
 * (Meshtastic/MeshCore/MeshCom nodes are not peers).
 * A null panel (cancel, or a tab that does not exist) leaves the flags as they are.
 */
export function visitFlagsForProtocolCommit(
  current: ProtocolVisitFlags,
  panel: number | null,
  _protocolChanged: boolean,
  enablePeers: boolean,
): ProtocolVisitFlags {
  const base: ProtocolVisitFlags = { ...current };
  if (panel === CHAT_PANEL_INDEX) return base;
  if (panel === ROOMS_PANEL_INDEX) return { ...base, rooms: true };
  if (panel === GAMES_PANEL_INDEX) return { ...base, games: true };
  if (panel === RRC_PANEL_INDEX) return { ...base, rrc: true };
  if (panel === RRC_HUB_PANEL_INDEX) return { ...base, rrcHub: true };
  if (panel === REMOTE_PANEL_INDEX) return { ...base, remote: true };
  if (panel === NOMAD_NETWORK_PANEL_INDEX) return { ...base, nomad: true };
  if (panel === APP_PANEL_INDEX) return { ...base, app: true };
  if (panel === NODES_PANEL_INDEX && enablePeers) return { ...base, peers: true };
  return base;
}

let protocolSwitchGeneration = 0;

/** Latest protocol change wins. A newer call makes earlier transition callbacks no-ops. */
export function beginProtocolSwitch(): number {
  protocolSwitchGeneration += 1;
  return protocolSwitchGeneration;
}

export function isCurrentProtocolSwitch(id: number): boolean {
  return id === protocolSwitchGeneration;
}

export function resetProtocolSwitchGenerationForTests(): void {
  protocolSwitchGeneration = 0;
}

/** Connect handlers ignored until the protocol switch commit finishes. */
export const ignoreProtocolSwitchConnect: RfConnectFn = () => Promise.resolve();

export const ignoreProtocolSwitchAutoConnect: RfConnectAutomaticFn = () => Promise.resolve();
