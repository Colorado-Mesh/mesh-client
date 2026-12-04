/**
 * Persisted "Max hops" filter preference for Network Topology / Peer Graph panels.
 *
 * Stored per protocol so each mesh (Meshtastic, MeshCore, MeshCom, Reticulum)
 * keeps its own hop filter across tab switches, protocol switches, and restarts.
 * Defaults to 2 hops so dense networks do not overload the graph on first open.
 */

import type { MeshProtocol } from './types';

export const DEFAULT_TOPOLOGY_MAX_HOPS = 2;

const STORAGE_KEY_PREFIX = 'mesh-client:topologyMaxHops:';
const ALL_VALUE = 'all';
const MAX_STORED_HOPS = 128;

export function topologyMaxHopsStorageKey(protocol: MeshProtocol): string {
  return `${STORAGE_KEY_PREFIX}${protocol}`;
}

/**
 * Clamp a numeric hop filter into the dropdown's available presets so `<select>`
 * never displays a mismatched option (e.g. after switching to a lower hop limit
 * or reading an unexpected persisted integer). `null` ("Show all") is always valid.
 */
export function clampTopologyMaxHops(
  value: number | null,
  hopOptions: readonly number[],
): number | null {
  if (value == null) return null;
  if (hopOptions.includes(value)) return value;
  return [...hopOptions].reverse().find((hops) => hops <= value) ?? hopOptions.at(0) ?? null;
}

export function readTopologyMaxHops(
  protocol: MeshProtocol,
  defaultValue: number | null = DEFAULT_TOPOLOGY_MAX_HOPS,
): number | null {
  try {
    const raw = localStorage.getItem(topologyMaxHopsStorageKey(protocol));
    if (raw == null) return defaultValue;
    const trimmed = raw.trim();
    if (trimmed === ALL_VALUE) return null;
    if (!/^\d+$/.test(trimmed)) return defaultValue;
    const parsed = Number.parseInt(trimmed, 10);
    if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > MAX_STORED_HOPS) {
      return defaultValue;
    }
    return parsed;
  } catch (e: unknown) {
    console.debug('[renderer/lib/topologyMaxHopsStorage] read catch:', e);
    return defaultValue;
  }
}

export function writeTopologyMaxHops(protocol: MeshProtocol, maxHops: number | null): void {
  try {
    if (maxHops == null) {
      localStorage.setItem(topologyMaxHopsStorageKey(protocol), ALL_VALUE);
      return;
    }
    if (!Number.isFinite(maxHops)) return;
    const normalized = Math.min(MAX_STORED_HOPS, Math.max(1, Math.trunc(maxHops)));
    localStorage.setItem(topologyMaxHopsStorageKey(protocol), String(normalized));
  } catch (e: unknown) {
    console.debug('[renderer/lib/topologyMaxHopsStorage] write catch:', e);
  }
}
