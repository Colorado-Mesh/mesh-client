import type {
  MeshcoreRadioWriteToken,
  MeshCoreSelfInfo,
} from '@/renderer/lib/meshcore/meshcoreHookTypes';
import {
  meshcoreSelfInfoBwToDisplayKhz,
  meshcoreSelfInfoFreqToDisplayHz,
} from '@/renderer/lib/meshcoreUtils';
import type { MeshNode } from '@/renderer/lib/types';
import type { RegionalRadioProfile } from '@/shared/regionalProfiles/types';

import {
  clearProfileScanRecovery,
  listProfileScanRecoveries,
  saveProfileScanRecovery,
} from './recoveryStorage';
import { isProfileScanOwned, isRadioWriteExclusive } from './scanOwnership';
import type { ProfileScanHit, SteppedProfileScanDriver } from './steppedScan';

export interface MeshcoreRadioParams {
  freq: number;
  bw: number;
  sf: number;
  cr: number;
  txPower: number;
}

export interface MeshcoreScanSnapshot {
  freq: number;
  bw: number;
  sf: number;
  cr: number;
  txPower: number;
}

export type RadioParamsSelfInfo = Pick<
  MeshCoreSelfInfo,
  'radioFreq' | 'radioBw' | 'radioSf' | 'radioCr' | 'txPower'
>;

export function meshcoreScanRecoveryKey(identityId?: string | null): string {
  return `meshcore:${identityId ?? 'local'}`;
}

/** Drop a pending MeshCore scan journal after an operator radio write owns the live RF. */
export function clearMeshcoreScanRecoveryAfterOperatorWrite(identityId?: string | null): void {
  clearProfileScanRecovery(meshcoreScanRecoveryKey(identityId));
}

/** Extract a restorable MeshCore radio snapshot from self-info, or null when incomplete. */
export function meshcoreScanSnapshotFromSelfInfo(
  selfInfo: RadioParamsSelfInfo | null | undefined,
): MeshcoreScanSnapshot | null {
  if (!selfInfo) return null;
  const { radioFreq, radioBw, radioSf, radioCr, txPower } = selfInfo;
  if (
    !Number.isFinite(radioFreq) ||
    radioFreq <= 0 ||
    !Number.isFinite(radioBw) ||
    !Number.isFinite(radioSf) ||
    !Number.isFinite(radioCr) ||
    !Number.isFinite(txPower)
  ) {
    return null;
  }
  return {
    freq: meshcoreSelfInfoFreqToDisplayHz(radioFreq),
    bw: meshcoreSelfInfoBwToDisplayKhz(radioBw!) * 1000,
    sf: radioSf!,
    cr: radioCr!,
    txPower,
  };
}

function snapshotsMatch(a: MeshcoreScanSnapshot, b: MeshcoreScanSnapshot): boolean {
  return (
    a.freq === b.freq && a.bw === b.bw && a.sf === b.sf && a.cr === b.cr && a.txPower === b.txPower
  );
}

/** Normalize a journaled MeshCore snapshot to Hz, preserving values already in Hz. */
export function normalizeMeshcoreScanSnapshot(raw: unknown): MeshcoreScanSnapshot | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const record = raw as Partial<MeshcoreScanSnapshot>;
  const { freq, bw, sf, cr, txPower } = record;
  if (
    typeof freq !== 'number' ||
    typeof bw !== 'number' ||
    typeof sf !== 'number' ||
    typeof cr !== 'number' ||
    typeof txPower !== 'number' ||
    !Number.isFinite(freq) ||
    freq <= 0 ||
    !Number.isFinite(bw) ||
    bw <= 0 ||
    !Number.isFinite(sf) ||
    !Number.isFinite(cr) ||
    !Number.isFinite(txPower)
  ) {
    return null;
  }
  return {
    freq: meshcoreSelfInfoFreqToDisplayHz(freq),
    bw: meshcoreSelfInfoBwToDisplayKhz(bw) * 1000,
    sf,
    cr,
    txPower,
  };
}

function normalizeOwnedMeshcoreSnapshots(raw: unknown): MeshcoreScanSnapshot[] | null {
  const rows = Array.isArray(raw) ? raw : [raw];
  const owned: MeshcoreScanSnapshot[] = [];
  for (const row of rows) {
    const snapshot = normalizeMeshcoreScanSnapshot(row);
    if (!snapshot) return null;
    owned.push(snapshot);
  }
  return owned;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Nodes whose last-heard changed between scan baseline and the end of a dwell. */
export function diffMeshcoreNodesHeard(
  before: ReadonlyMap<number, MeshNode>,
  after: ReadonlyMap<number, MeshNode>,
): ProfileScanHit[] {
  const hits: ProfileScanHit[] = [];
  for (const [nodeId, node] of after) {
    const previous = before.get(nodeId);
    const wasHeard = previous != null && previous.last_heard >= node.last_heard;
    if (wasHeard) continue;
    const name = node.long_name.trim() || node.short_name.trim() || nodeId.toString(16);
    hits.push({
      id: String(nodeId),
      name,
      ...(node.hops_away != null ? { hops: node.hops_away } : {}),
      ...(node.hw_model ? { model: node.hw_model } : {}),
      ...(Number.isFinite(node.snr) ? { snr: node.snr } : {}),
      ...(Number.isFinite(node.rssi) ? { rssi: node.rssi } : {}),
    });
  }
  return hits.sort((a, b) => a.name.localeCompare(b.name));
}

export interface MeshcoreScanRecoveryResult {
  recovered: boolean;
  skipped: boolean;
  errors: string[];
}

/** Restore temporary radio settings left behind by an interrupted MeshCore scan. */
export async function recoverPendingMeshcoreScan(opts: {
  key: string;
  getCurrentRadioParams: () => RadioParamsSelfInfo | null;
  applyRadioParams: (params: MeshcoreRadioParams) => Promise<void>;
  captureWriteToken?: () => MeshcoreRadioWriteToken | null;
  isWriteTokenCurrent?: (token: MeshcoreRadioWriteToken) => boolean;
  applyRadioParamsWithToken?: (
    token: MeshcoreRadioWriteToken,
    params: MeshcoreRadioParams,
    expected?: MeshcoreRadioParams,
  ) => Promise<void>;
}): Promise<MeshcoreScanRecoveryResult> {
  if (isProfileScanOwned(opts.key) || isRadioWriteExclusive('meshcore:')) {
    return { recovered: false, skipped: false, errors: [] };
  }
  const record = listProfileScanRecoveries(opts.key).find((entry) => entry.key === opts.key);
  if (!record) return { recovered: false, skipped: false, errors: [] };
  const snapshot = normalizeMeshcoreScanSnapshot(record.snapshot);
  const owned = normalizeOwnedMeshcoreSnapshots(record.applied);
  if (!snapshot || !owned) {
    return {
      recovered: false,
      skipped: false,
      errors: ['Pending MeshCore scan recovery journal could not be normalized.'],
    };
  }
  try {
    const token = opts.captureWriteToken?.() ?? null;
    if (opts.captureWriteToken && !token) throw new Error('Not connected to radio');
    const assertTokenCurrent = (): void => {
      if (token && opts.isWriteTokenCurrent && !opts.isWriteTokenCurrent(token)) {
        throw new Error(
          'MeshCore radio connection changed; original radio recovery remains queued.',
        );
      }
    };
    assertTokenCurrent();
    const current = meshcoreScanSnapshotFromSelfInfo(opts.getCurrentRadioParams());
    if (!current) throw new Error('MeshCore radio settings are not available yet');
    if (snapshotsMatch(current, snapshot)) {
      assertTokenCurrent();
      clearProfileScanRecovery(opts.key);
      return { recovered: false, skipped: false, errors: [] };
    }
    if (!owned.some((entry) => snapshotsMatch(current, entry))) {
      clearProfileScanRecovery(opts.key);
      return { recovered: false, skipped: true, errors: [] };
    }
    if (opts.applyRadioParamsWithToken && token) {
      await opts.applyRadioParamsWithToken(token, snapshot, current);
      assertTokenCurrent();
    } else {
      await opts.applyRadioParams(snapshot);
    }
    clearProfileScanRecovery(opts.key);
    return { recovered: true, skipped: false, errors: [] };
  } catch (error) {
    // catch-no-log-ok recovery errors are returned for the panel to display
    return { recovered: false, skipped: false, errors: [errorText(error)] };
  }
}

export interface CreateMeshcoreScanDriverOptions {
  selfInfo: RadioParamsSelfInfo | null;
  applyRadioParams: (params: MeshcoreRadioParams) => Promise<void>;
  getNodes: () => ReadonlyMap<number, MeshNode>;
  captureWriteToken?: () => MeshcoreRadioWriteToken | null;
  applyRadioParamsWithToken?: (
    token: MeshcoreRadioWriteToken,
    params: MeshcoreRadioParams,
    expected?: MeshcoreRadioParams,
  ) => Promise<void>;
  getCurrentRadioParams?: () => RadioParamsSelfInfo | null;
  isWriteTokenCurrent?: (token: MeshcoreRadioWriteToken) => boolean;
  recoveryKey?: string;
}

/**
 * MeshCore scanner adapter: setRadioParams is live (no reboot); snapshot/restore the
 * original freq/BW/SF/CR/TX, bind writes to the captured connection, journal recovery
 * state, and refuse to overwrite settings changed after the scan applied them.
 */
export function createMeshcoreScanDriver(
  opts: CreateMeshcoreScanDriverOptions,
): SteppedProfileScanDriver {
  let snapshot: MeshcoreScanSnapshot | null = null;
  let writeToken: MeshcoreRadioWriteToken | null = null;
  let lastApplied: MeshcoreScanSnapshot | null = null;
  let pendingApplied: MeshcoreScanSnapshot | null = null;
  let baseline: ReadonlyMap<number, MeshNode> = new Map();

  const ownedStates = (): MeshcoreScanSnapshot[] =>
    [lastApplied, pendingApplied].filter((entry): entry is MeshcoreScanSnapshot => entry != null);

  const persistRecovery = (states: MeshcoreScanSnapshot[]): void => {
    if (opts.recoveryKey && snapshot) {
      saveProfileScanRecovery(opts.recoveryKey, snapshot, states);
    }
  };

  const tokenStillCurrent = (): boolean =>
    writeToken == null || opts.isWriteTokenCurrent == null || opts.isWriteTokenCurrent(writeToken);

  const applyParams = async (
    params: MeshcoreRadioParams,
    expected?: MeshcoreRadioParams,
  ): Promise<void> => {
    if (opts.captureWriteToken) {
      if (!writeToken) throw new Error('Not connected to radio');
      if (!opts.applyRadioParamsWithToken) {
        throw new Error('Bound radio write is unavailable');
      }
      await opts.applyRadioParamsWithToken(writeToken, params, expected);
      return;
    }
    await opts.applyRadioParams(params);
  };

  return {
    prepare: () => {
      snapshot = meshcoreScanSnapshotFromSelfInfo(opts.selfInfo);
      if (!snapshot) {
        throw new Error('MeshCore radio parameters are not available yet');
      }
      if (opts.captureWriteToken) {
        writeToken = opts.captureWriteToken();
        if (!writeToken) throw new Error('Not connected to radio');
      }
    },
    applyProfile: async (profile: RegionalRadioProfile) => {
      if (!snapshot) throw new Error('MeshCore scan was not prepared');
      if (!tokenStillCurrent()) {
        throw new Error('MeshCore radio connection changed; refusing to write scan profile.');
      }
      const expected = lastApplied ?? snapshot;
      if (opts.getCurrentRadioParams) {
        const current = meshcoreScanSnapshotFromSelfInfo(opts.getCurrentRadioParams());
        if (!current || !snapshotsMatch(current, expected)) {
          throw new Error(
            'Radio settings changed during the scan; refusing to overwrite newer settings.',
          );
        }
      }
      const applied: MeshcoreScanSnapshot = {
        freq: profile.frequencyHz,
        bw: profile.bandwidthHz,
        sf: profile.spreadingFactor,
        cr: profile.codingRate,
        txPower: snapshot.txPower,
      };
      pendingApplied = applied;
      persistRecovery(ownedStates());
      await applyParams(applied, expected);
      lastApplied = applied;
      pendingApplied = null;
      persistRecovery([applied]);
      baseline = opts.getNodes();
    },
    collectHits: () => {
      if (opts.getCurrentRadioParams && lastApplied) {
        const current = meshcoreScanSnapshotFromSelfInfo(opts.getCurrentRadioParams());
        if (!current || !snapshotsMatch(current, lastApplied)) {
          throw new Error(
            'Radio settings changed during the scan; refusing to overwrite newer settings.',
          );
        }
      }
      return diffMeshcoreNodesHeard(baseline, opts.getNodes());
    },
    restore: async () => {
      if (!snapshot) return;
      const key = opts.recoveryKey;
      const states = ownedStates();
      if (!tokenStillCurrent()) {
        if (states.length > 0) {
          throw new Error(
            'MeshCore radio connection changed; original radio recovery remains queued.',
          );
        }
        return;
      }
      if (states.length === 0) {
        if (key) clearProfileScanRecovery(key);
        return;
      }
      const currentParams = opts.getCurrentRadioParams?.() ?? null;
      const current = currentParams ? meshcoreScanSnapshotFromSelfInfo(currentParams) : null;
      if (opts.getCurrentRadioParams && !current) {
        throw new Error(
          'MeshCore radio settings are unavailable; original radio recovery remains queued.',
        );
      }
      if (current && snapshotsMatch(current, snapshot)) {
        if (key) clearProfileScanRecovery(key);
        lastApplied = null;
        pendingApplied = null;
        return;
      }
      if (current && !states.some((entry) => snapshotsMatch(current, entry))) {
        if (key) clearProfileScanRecovery(key);
        lastApplied = null;
        pendingApplied = null;
        throw new Error(
          'Radio settings changed during the scan; left the newer settings in place.',
        );
      }
      await applyParams({ ...snapshot }, current ?? undefined);
      if (key) clearProfileScanRecovery(key);
      lastApplied = null;
      pendingApplied = null;
    },
  };
}
