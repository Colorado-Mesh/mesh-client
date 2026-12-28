import type {
  MeshcoreRadioWriteToken,
  MeshCoreSelfInfo,
} from '@/renderer/lib/meshcore/meshcoreHookTypes';
import type { MeshNode } from '@/renderer/lib/types';
import type { RegionalRadioProfile } from '@/shared/regionalProfiles/types';

import {
  clearProfileScanRecovery,
  listProfileScanRecoveries,
  saveProfileScanRecovery,
} from './recoveryStorage';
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
    freq: radioFreq,
    bw: radioBw!,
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
  errors: string[];
}

/** Restore temporary radio settings left behind by an interrupted MeshCore scan. */
export async function recoverPendingMeshcoreScan(opts: {
  key: string;
  getCurrentRadioParams: () => RadioParamsSelfInfo | null;
  applyRadioParams: (params: MeshcoreRadioParams) => Promise<void>;
  captureWriteToken?: () => MeshcoreRadioWriteToken | null;
  applyRadioParamsWithToken?: (
    token: MeshcoreRadioWriteToken,
    params: MeshcoreRadioParams,
  ) => Promise<void>;
}): Promise<MeshcoreScanRecoveryResult> {
  const record = listProfileScanRecoveries(opts.key).find((entry) => entry.key === opts.key);
  if (!record) return { recovered: false, errors: [] };
  const snapshot = record.snapshot as MeshcoreScanSnapshot;
  const applied = record.applied as MeshcoreScanSnapshot;
  try {
    const current = meshcoreScanSnapshotFromSelfInfo(opts.getCurrentRadioParams());
    if (current && snapshotsMatch(current, snapshot)) {
      clearProfileScanRecovery(opts.key);
      return { recovered: false, errors: [] };
    }
    if (current && !snapshotsMatch(current, applied)) {
      clearProfileScanRecovery(opts.key);
      return {
        recovered: false,
        errors: ['Pending MeshCore scan recovery skipped: radio settings changed.'],
      };
    }
    const token = opts.captureWriteToken?.() ?? null;
    if (opts.captureWriteToken && !token) throw new Error('Not connected to radio');
    if (opts.applyRadioParamsWithToken && token) {
      await opts.applyRadioParamsWithToken(token, snapshot);
    } else {
      await opts.applyRadioParams(snapshot);
    }
    clearProfileScanRecovery(opts.key);
    return { recovered: true, errors: [] };
  } catch (error) {
    // catch-no-log-ok recovery errors are returned for the panel to display
    return { recovered: false, errors: [errorText(error)] };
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
  ) => Promise<void>;
  getCurrentRadioParams?: () => RadioParamsSelfInfo | null;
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
  let baseline: ReadonlyMap<number, MeshNode> = new Map();

  const applyParams = async (params: MeshcoreRadioParams): Promise<void> => {
    if (opts.captureWriteToken) {
      if (!writeToken) throw new Error('Not connected to radio');
      if (!opts.applyRadioParamsWithToken) {
        throw new Error('Bound radio write is unavailable');
      }
      await opts.applyRadioParamsWithToken(writeToken, params);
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
      baseline = opts.getNodes();
      const applied: MeshcoreScanSnapshot = {
        freq: profile.frequencyHz,
        bw: profile.bandwidthHz,
        sf: profile.spreadingFactor,
        cr: profile.codingRate,
        txPower: snapshot.txPower,
      };
      lastApplied = applied;
      if (opts.recoveryKey) {
        saveProfileScanRecovery(opts.recoveryKey, snapshot, applied);
      }
      await applyParams(applied);
    },
    collectHits: () => diffMeshcoreNodesHeard(baseline, opts.getNodes()),
    restore: async () => {
      if (!snapshot) return;
      const key = opts.recoveryKey;
      if (!lastApplied) {
        if (key) clearProfileScanRecovery(key);
        return;
      }
      const currentParams = opts.getCurrentRadioParams?.() ?? null;
      const current = currentParams ? meshcoreScanSnapshotFromSelfInfo(currentParams) : null;
      if (current && snapshotsMatch(current, snapshot)) {
        if (key) clearProfileScanRecovery(key);
        lastApplied = null;
        return;
      }
      if (current && !snapshotsMatch(current, lastApplied)) {
        if (key) clearProfileScanRecovery(key);
        throw new Error(
          'Radio settings changed during the scan; left the newer settings in place.',
        );
      }
      await applyParams({ ...snapshot });
      if (key) clearProfileScanRecovery(key);
      lastApplied = null;
    },
  };
}
