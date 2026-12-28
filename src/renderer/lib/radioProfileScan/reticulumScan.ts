import type { RegionalRadioProfile } from '@/shared/regionalProfiles/types';
import type { ReticulumPeerWireRow } from '@/shared/reticulum-types';

import {
  clearProfileScanRecovery,
  listProfileScanRecoveries,
  saveProfileScanRecovery,
} from './recoveryStorage';
import { isProfileScanOwned } from './scanOwnership';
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
  interfaceName: string;
  frequency: number;
  bandwidth: number;
  spreading_factor: number;
  coding_rate: number;
  txpower: number;
}

interface ReticulumAppliedRf {
  frequency: number;
  bandwidth: number;
  spreading_factor: number;
  coding_rate: number;
  txpower: number;
}

export type ReticulumProxyGet = (apiPath: string) => Promise<unknown>;
export type ReticulumProxyPut = (apiPath: string, body: unknown) => Promise<unknown>;
export type ReticulumScanActivate = (opts?: { suppressAnnounces?: boolean }) => Promise<void>;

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

function reticulumRfSnapshotFromInterface(
  iface: ReticulumRnodeScanInterface | null | undefined,
): ReticulumScanSnapshot | null {
  if (!iface || normalizeReticulumInterfaceType(iface.type) !== 'rnode') return null;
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
    interfaceName: iface.name,
    frequency: frequency,
    bandwidth: bandwidth,
    spreading_factor: spreading_factor,
    coding_rate: coding_rate,
    txpower: Number.isFinite(txpower) ? txpower! : 7,
  };
}

export function reticulumScanSnapshotFromInterface(
  iface: ReticulumRnodeScanInterface | null | undefined,
): ReticulumScanSnapshot | null {
  if (!iface || !isReticulumRnodeScanInterface(iface)) return null;
  return reticulumRfSnapshotFromInterface(iface);
}

function parseInterfaceList(body: unknown): ReticulumRnodeScanInterface[] {
  if (typeof body !== 'object' || body === null) return [];
  const interfaces = (body as { interfaces?: unknown }).interfaces;
  return Array.isArray(interfaces) ? (interfaces as ReticulumRnodeScanInterface[]) : [];
}

async function fetchReticulumInterfaces(
  proxyGet: ReticulumProxyGet,
): Promise<ReticulumRnodeScanInterface[]> {
  const body = await proxyGet('/api/v1/interfaces');
  return parseInterfaceList(body);
}

export async function fetchReticulumScanInterfaces(
  proxyGet: ReticulumProxyGet,
): Promise<ReticulumRnodeScanInterface[]> {
  return (await fetchReticulumInterfaces(proxyGet))
    .filter((iface) => isReticulumRnodeScanInterface(iface))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Sidecar PUT returns HTTP 200 with `{ ok: false, error }` on application-level rejection. */
export function assertReticulumProxyOk(result: unknown, fallbackMessage: string): void {
  if (typeof result !== 'object' || result === null) return;
  const record = result as { ok?: unknown; error?: unknown };
  if (record.ok !== false) return;
  const detail =
    typeof record.error === 'string' && record.error.trim() ? record.error.trim() : fallbackMessage;
  throw new Error(detail);
}

function peerSignalTime(peer: ReticulumPeerWireRow): number {
  return peer.last_seen ?? peer.emitted ?? 0;
}

function peerMatchesInterface(peer: ReticulumPeerWireRow, interfaceName: string): boolean {
  return peer.interface?.trim() === interfaceName.trim();
}

async function fetchReticulumPeerHits(
  proxyGet: ReticulumProxyGet,
  baseline: ReadonlyMap<string, number>,
  interfaceName: string,
): Promise<ProfileScanHit[]> {
  const body = await proxyGet('/api/v1/peers');
  const rows =
    typeof body === 'object' && body !== null && Array.isArray((body as { peers?: unknown }).peers)
      ? (body as { peers: ReticulumPeerWireRow[] }).peers
      : [];
  const hits: ProfileScanHit[] = [];
  for (const peer of rows) {
    if (!peerMatchesInterface(peer, interfaceName)) continue;
    const hash = peer.destination_hash.trim();
    if (!hash) continue;
    const seen = peerSignalTime(peer);
    const previous = baseline.get(hash);
    if (previous != null && seen <= previous) continue;
    const name = peer.display_name?.trim() || hash.slice(0, 12);
    hits.push({
      id: hash,
      name,
      ...(peer.hops != null ? { hops: peer.hops } : {}),
    });
  }
  return hits.sort((a, b) => a.name.localeCompare(b.name));
}

function parsePeerBaseline(body: unknown, interfaceName: string): Map<string, number> {
  const map = new Map<string, number>();
  if (typeof body !== 'object' || body === null) return map;
  const rows = (body as { peers?: unknown }).peers;
  if (!Array.isArray(rows)) return map;
  for (const row of rows as ReticulumPeerWireRow[]) {
    if (!peerMatchesInterface(row, interfaceName)) continue;
    const hash = row.destination_hash.trim();
    if (hash) map.set(hash, peerSignalTime(row));
  }
  return map;
}

function interfacePatchPath(interfaceId: string): string {
  return `/api/v1/interfaces/${encodeURIComponent(interfaceId)}`;
}

function rfPatch(rf: ReticulumAppliedRf | ReticulumScanSnapshot): Record<string, number> {
  return {
    frequency: rf.frequency,
    bandwidth: rf.bandwidth,
    spreading_factor: rf.spreading_factor,
    coding_rate: rf.coding_rate,
    txpower: rf.txpower,
  };
}

function ownedReticulumApplied(applied: unknown): ReticulumAppliedRf[] {
  const rows = Array.isArray(applied) ? applied : [applied];
  return rows.filter((row): row is ReticulumAppliedRf => {
    if (typeof row !== 'object' || row === null) return false;
    const rf = row as Partial<ReticulumAppliedRf>;
    return (
      Number.isFinite(rf.frequency) &&
      Number.isFinite(rf.bandwidth) &&
      Number.isFinite(rf.spreading_factor) &&
      Number.isFinite(rf.coding_rate) &&
      Number.isFinite(rf.txpower)
    );
  });
}

function rfMatches(
  current: Pick<
    ReticulumScanSnapshot,
    'frequency' | 'bandwidth' | 'spreading_factor' | 'coding_rate' | 'txpower'
  >,
  target: ReticulumAppliedRf | ReticulumScanSnapshot,
): boolean {
  return (
    current.frequency === target.frequency &&
    current.bandwidth === target.bandwidth &&
    current.spreading_factor === target.spreading_factor &&
    current.coding_rate === target.coding_rate &&
    current.txpower === target.txpower
  );
}

function recoveryKey(interfaceId: string): string {
  return `reticulum:${interfaceId}`;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export interface ReticulumScanRecoveryResult {
  recovered: string[];
  skipped: string[];
  errors: string[];
}

/** Restore temporary settings left behind by an interrupted Reticulum scan. */
export async function recoverPendingReticulumScans(opts: {
  proxyGet: ReticulumProxyGet;
  proxyPut: ReticulumProxyPut;
  activate: ReticulumScanActivate;
}): Promise<ReticulumScanRecoveryResult> {
  const records = listProfileScanRecoveries('reticulum:').map((record) => ({
    key: record.key,
    snapshot: record.snapshot as ReticulumScanSnapshot,
    applied: ownedReticulumApplied(record.applied),
  }));
  const result: ReticulumScanRecoveryResult = { recovered: [], skipped: [], errors: [] };
  if (records.length === 0) return result;
  let interfaces: ReticulumRnodeScanInterface[];
  try {
    interfaces = await fetchReticulumInterfaces(opts.proxyGet);
  } catch (error) {
    // catch-no-log-ok recovery errors are returned for the panel to display
    result.errors.push(errorText(error));
    return result;
  }
  for (const record of records) {
    if (isProfileScanOwned(record.key)) continue;
    const interfaceId = record.key.slice('reticulum:'.length);
    const key = recoveryKey(interfaceId);
    try {
      const iface = interfaces.find((row) => row.id === interfaceId);
      if (!iface) {
        continue;
      }
      const current = reticulumRfSnapshotFromInterface(iface);
      const ownedMatch = current
        ? record.applied.find((entry) => rfMatches(current, entry))
        : undefined;
      if (current && !rfMatches(current, record.snapshot) && !ownedMatch) {
        clearProfileScanRecovery(key);
        result.skipped.push(iface.name);
        continue;
      }
      if (!current || !rfMatches(current, record.snapshot)) {
        const expected = ownedMatch ?? record.applied.at(-1);
        if (expected == null) {
          result.errors.push('Pending Reticulum scan recovery journal is incomplete.');
          continue;
        }
        const putResult = await opts.proxyPut(interfacePatchPath(interfaceId), {
          ...rfPatch(record.snapshot),
          expected_rf: rfPatch(expected),
        });
        assertReticulumProxyOk(putResult, 'Could not restore pending Reticulum scan settings');
      }
      await opts.activate();
      clearProfileScanRecovery(key);
      result.recovered.push(iface.name);
    } catch (error) {
      // catch-no-log-ok recovery errors are returned for the panel to display
      result.errors.push(errorText(error));
    }
  }
  return result;
}

export interface CreateReticulumScanDriverOptions {
  interfaceId: string;
  proxyGet: ReticulumProxyGet;
  proxyPut: ReticulumProxyPut;
  activate: ReticulumScanActivate;
}

/**
 * Reticulum RNode scanner adapter. Interface patches are persisted through the sidecar
 * proxy, then the stack is restarted so the live RNode actually tunes before the dwell.
 * Temporary settings are journaled for crash recovery and restored only if the interface
 * still holds the scan-applied profile.
 */
export function createReticulumScanDriver(
  opts: CreateReticulumScanDriverOptions,
): SteppedProfileScanDriver {
  let snapshot: ReticulumScanSnapshot | null = null;
  let baseline = new Map<string, number>();
  let lastApplied: ReticulumAppliedRf | null = null;
  let pendingApplied: ReticulumAppliedRf | null = null;
  const ownedStates = (): ReticulumAppliedRf[] =>
    [lastApplied, pendingApplied].filter((entry): entry is ReticulumAppliedRf => entry != null);
  const patchPath = interfacePatchPath(opts.interfaceId);
  const key = recoveryKey(opts.interfaceId);
  const assertReticulumCurrentRf = async (
    expected: ReticulumAppliedRf,
    message: string,
  ): Promise<void> => {
    const interfaces = await fetchReticulumScanInterfaces(opts.proxyGet);
    const current = reticulumScanSnapshotFromInterface(
      interfaces.find((row) => row.id === opts.interfaceId),
    );
    if (!current || !rfMatches(current, expected)) {
      throw new Error(`Interface settings changed during the scan; ${message}`);
    }
  };

  return {
    prepare: async () => {
      const interfaces = await fetchReticulumScanInterfaces(opts.proxyGet);
      const iface = interfaces.find((row) => row.id === opts.interfaceId);
      snapshot = reticulumScanSnapshotFromInterface(iface);
      if (!snapshot) {
        throw new Error('Selected RNode interface has no complete RF snapshot');
      }
      lastApplied = null;
      pendingApplied = null;
    },
    applyProfile: async (profile: RegionalRadioProfile) => {
      if (!snapshot) throw new Error('Reticulum scan was not prepared');
      const currentInterfaces = await fetchReticulumScanInterfaces(opts.proxyGet);
      const current = reticulumScanSnapshotFromInterface(
        currentInterfaces.find((row) => row.id === opts.interfaceId),
      );
      const expected = lastApplied ?? snapshot;
      if (!current) throw new Error('Selected RNode interface is no longer available');
      if (!rfMatches(current, expected)) {
        throw new Error(
          'Interface settings changed during the scan; refusing to overwrite newer settings.',
        );
      }
      const nextRf: ReticulumAppliedRf = {
        frequency: profile.frequencyHz,
        bandwidth: profile.bandwidthHz,
        spreading_factor: profile.spreadingFactor,
        coding_rate: profile.codingRate,
        txpower: snapshot.txpower,
      };
      pendingApplied = nextRf;
      saveProfileScanRecovery(key, snapshot, ownedStates());
      try {
        const putResult = await opts.proxyPut(patchPath, {
          ...rfPatch(nextRf),
          expected_rf: rfPatch(expected),
        });
        assertReticulumProxyOk(putResult, 'Could not apply Reticulum scan profile');
      } catch (error) {
        try {
          const rollbackInterfaces = await fetchReticulumScanInterfaces(opts.proxyGet);
          const rollback = reticulumScanSnapshotFromInterface(
            rollbackInterfaces.find((row) => row.id === opts.interfaceId),
          );
          if (rollback && rfMatches(rollback, expected)) {
            pendingApplied = null;
            if (lastApplied) saveProfileScanRecovery(key, snapshot, [lastApplied]);
            else clearProfileScanRecovery(key);
          }
        } catch {
          // catch-no-log-ok PUT outcome is unknown; keep acknowledged + pending journal
        }
        throw error;
      }
      lastApplied = nextRf;
      pendingApplied = null;
      saveProfileScanRecovery(key, snapshot, [nextRf]);
      await opts.activate({ suppressAnnounces: true });
      await assertReticulumCurrentRf(nextRf, 'refusing to continue with a different profile.');
      const peersBody = await opts.proxyGet('/api/v1/peers');
      baseline = parsePeerBaseline(peersBody, snapshot.interfaceName);
    },
    collectHits: async () => {
      if (!snapshot) return [];
      const expected = pendingApplied ?? lastApplied;
      if (expected) {
        await assertReticulumCurrentRf(expected, 'refusing to overwrite newer settings.');
      }
      return fetchReticulumPeerHits(opts.proxyGet, baseline, snapshot.interfaceName);
    },
    restore: async () => {
      const owned = ownedStates();
      if (!snapshot || owned.length === 0) {
        clearProfileScanRecovery(key);
        lastApplied = null;
        pendingApplied = null;
        return;
      }
      const interfaces = await fetchReticulumScanInterfaces(opts.proxyGet);
      const iface = interfaces.find((row) => row.id === opts.interfaceId);
      const current = reticulumScanSnapshotFromInterface(iface);
      if (current && rfMatches(current, snapshot)) {
        await opts.activate();
        clearProfileScanRecovery(key);
        lastApplied = null;
        pendingApplied = null;
        return;
      }
      const ownedMatch = current ? owned.find((entry) => rfMatches(current, entry)) : undefined;
      if (current && !ownedMatch) {
        clearProfileScanRecovery(key);
        lastApplied = null;
        pendingApplied = null;
        throw new Error(
          'Interface settings changed during the scan; left the newer settings in place.',
        );
      }
      const expected = ownedMatch ?? owned[owned.length - 1];
      const putResult = await opts.proxyPut(patchPath, {
        ...rfPatch(snapshot),
        expected_rf: rfPatch(expected),
      });
      assertReticulumProxyOk(putResult, 'Could not restore Reticulum interface settings');
      await opts.activate();
      clearProfileScanRecovery(key);
      lastApplied = null;
      pendingApplied = null;
    },
  };
}
