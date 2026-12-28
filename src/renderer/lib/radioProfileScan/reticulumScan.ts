import type { RegionalRadioProfile } from '@/shared/regionalProfiles/types';
import type { ReticulumPeerWireRow } from '@/shared/reticulum-types';

import type { ProfileScanHit, SteppedProfileScanDriver } from './steppedScan';

export interface ReticulumRnodeScanInterface {
  id: string;
  name: string;
  type: string;
  enabled: boolean;
  frequency?: number | null;
  bandwidth?: number | null;
  spreading_factor?: number | null;
  coding_rate?: number | null;
  txpower?: number | null;
  preset?: string | null;
}

export interface ReticulumScanSnapshot {
  frequency: number;
  bandwidth: number;
  spreading_factor: number;
  coding_rate: number;
  txpower: number;
}

export type ReticulumProxyGet = (apiPath: string) => Promise<unknown>;
export type ReticulumProxyPut = (apiPath: string, body: unknown) => Promise<unknown>;

export function normalizeReticulumInterfaceType(type: string): string {
  return type
    .trim()
    .toLowerCase()
    .replace(/interface$/, '');
}

export function isReticulumRnodeScanInterface(
  iface: Pick<ReticulumRnodeScanInterface, 'enabled' | 'type'>,
): boolean {
  return iface.enabled && normalizeReticulumInterfaceType(iface.type) === 'rnode';
}

export function reticulumScanSnapshotFromInterface(
  iface: ReticulumRnodeScanInterface | null | undefined,
): ReticulumScanSnapshot | null {
  if (!iface || !isReticulumRnodeScanInterface(iface)) return null;
  const { frequency, bandwidth, spreading_factor, coding_rate, txpower } = iface;
  if (
    !Number.isFinite(frequency) ||
    !frequency ||
    !Number.isFinite(bandwidth) ||
    !bandwidth ||
    !Number.isFinite(spreading_factor) ||
    !spreading_factor ||
    !Number.isFinite(coding_rate) ||
    !coding_rate
  ) {
    return null;
  }
  return {
    frequency: frequency,
    bandwidth: bandwidth,
    spreading_factor: spreading_factor,
    coding_rate: coding_rate,
    txpower: Number.isFinite(txpower) ? txpower! : 7,
  };
}

function parseInterfaceList(body: unknown): ReticulumRnodeScanInterface[] {
  if (typeof body !== 'object' || body === null) return [];
  const interfaces = (body as { interfaces?: unknown }).interfaces;
  return Array.isArray(interfaces) ? (interfaces as ReticulumRnodeScanInterface[]) : [];
}

export async function fetchReticulumScanInterfaces(
  proxyGet: ReticulumProxyGet,
): Promise<ReticulumRnodeScanInterface[]> {
  const body = await proxyGet('/api/v1/interfaces');
  return parseInterfaceList(body)
    .filter((iface) => isReticulumRnodeScanInterface(iface))
    .sort((a, b) => a.name.localeCompare(b.name));
}

function peerSignalTime(peer: ReticulumPeerWireRow): number {
  return peer.last_seen ?? peer.emitted ?? 0;
}

async function fetchReticulumPeerHits(
  proxyGet: ReticulumProxyGet,
  baseline: ReadonlyMap<string, number>,
): Promise<ProfileScanHit[]> {
  const body = await proxyGet('/api/v1/peers');
  const rows =
    typeof body === 'object' && body !== null && Array.isArray((body as { peers?: unknown }).peers)
      ? (body as { peers: ReticulumPeerWireRow[] }).peers
      : [];
  const hits: ProfileScanHit[] = [];
  for (const peer of rows) {
    const hash = peer.destination_hash.trim();
    if (!hash) continue;
    const seen = peerSignalTime(peer);
    const previous = baseline.get(hash);
    if (previous != null && seen <= previous) continue;
    const name = peer.display_name?.trim() || hash.slice(0, 12);
    const details: string[] = [];
    if (peer.hops != null) details.push(`${peer.hops} hop${peer.hops === 1 ? '' : 's'}`);
    hits.push({
      id: hash,
      name,
      ...(details.length > 0 ? { detail: details.join(' · ') } : {}),
    });
  }
  return hits.sort((a, b) => a.name.localeCompare(b.name));
}

function parsePeerBaseline(body: unknown): Map<string, number> {
  const map = new Map<string, number>();
  if (typeof body !== 'object' || body === null) return map;
  const rows = (body as { peers?: unknown }).peers;
  if (!Array.isArray(rows)) return map;
  for (const row of rows as ReticulumPeerWireRow[]) {
    const hash = row.destination_hash.trim();
    if (hash) map.set(hash, peerSignalTime(row));
  }
  return map;
}

export interface CreateReticulumScanDriverOptions {
  interfaceId: string;
  proxyGet: ReticulumProxyGet;
  proxyPut: ReticulumProxyPut;
}

/**
 * Reticulum RNode scanner adapter. Interface patches are applied through the sidecar
 * proxy (which reloads the live RNode); each dwell records announce/new peer timestamps.
 */
export function createReticulumScanDriver(
  opts: CreateReticulumScanDriverOptions,
): SteppedProfileScanDriver {
  let snapshot: ReticulumScanSnapshot | null = null;
  let baseline = new Map<string, number>();
  const patchPath = `/api/v1/interfaces/${encodeURIComponent(opts.interfaceId)}`;

  return {
    prepare: async () => {
      const interfaces = await fetchReticulumScanInterfaces(opts.proxyGet);
      const iface = interfaces.find((row) => row.id === opts.interfaceId);
      snapshot = reticulumScanSnapshotFromInterface(iface);
      if (!snapshot) {
        throw new Error('Selected RNode interface has no complete RF snapshot');
      }
    },
    applyProfile: async (profile: RegionalRadioProfile) => {
      if (!snapshot) throw new Error('Reticulum scan was not prepared');
      const peersBody = await opts.proxyGet('/api/v1/peers');
      baseline = parsePeerBaseline(peersBody);
      await opts.proxyPut(patchPath, {
        frequency: profile.frequencyHz,
        bandwidth: profile.bandwidthHz,
        spreading_factor: profile.spreadingFactor,
        coding_rate: profile.codingRate,
        txpower: snapshot.txpower,
      });
    },
    collectHits: async () => fetchReticulumPeerHits(opts.proxyGet, baseline),
    restore: async () => {
      if (!snapshot) return;
      await opts.proxyPut(patchPath, { ...snapshot });
    },
  };
}
