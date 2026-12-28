import type { MeshCoreSelfInfo } from '@/renderer/lib/meshcore/meshcoreHookTypes';
import type { MeshNode } from '@/renderer/lib/types';
import type { RegionalRadioProfile } from '@/shared/regionalProfiles/types';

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

/** Extract a restorable MeshCore radio snapshot from self-info, or null when incomplete. */
export function meshcoreScanSnapshotFromSelfInfo(
  selfInfo:
    | Pick<MeshCoreSelfInfo, 'radioFreq' | 'radioBw' | 'radioSf' | 'radioCr' | 'txPower'>
    | null
    | undefined,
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
    const details: string[] = [];
    if (node.hops_away != null)
      details.push(`${node.hops_away} hop${node.hops_away === 1 ? '' : 's'}`);
    if (node.hw_model) details.push(node.hw_model);
    hits.push({
      id: String(nodeId),
      name,
      ...(details.length > 0 ? { detail: details.join(' · ') } : {}),
      ...(Number.isFinite(node.snr) ? { snr: node.snr } : {}),
      ...(Number.isFinite(node.rssi) ? { rssi: node.rssi } : {}),
    });
  }
  return hits.sort((a, b) => a.name.localeCompare(b.name));
}

export interface CreateMeshcoreScanDriverOptions {
  selfInfo: Pick<
    MeshCoreSelfInfo,
    'radioFreq' | 'radioBw' | 'radioSf' | 'radioCr' | 'txPower'
  > | null;
  applyRadioParams: (params: MeshcoreRadioParams) => Promise<void>;
  getNodes: () => ReadonlyMap<number, MeshNode>;
}

/**
 * MeshCore scanner adapter: setRadioParams is live (no reboot); snapshot/restore the
 * original freq/BW/SF/CR/TX and detect nodes whose advert/last-heard changes during dwell.
 */
export function createMeshcoreScanDriver(
  opts: CreateMeshcoreScanDriverOptions,
): SteppedProfileScanDriver {
  let snapshot: MeshcoreScanSnapshot | null = null;
  let baseline: ReadonlyMap<number, MeshNode> = new Map();

  return {
    prepare: () => {
      snapshot = meshcoreScanSnapshotFromSelfInfo(opts.selfInfo);
      if (!snapshot) {
        throw new Error('MeshCore radio parameters are not available yet');
      }
    },
    applyProfile: async (profile: RegionalRadioProfile) => {
      if (!snapshot) throw new Error('MeshCore scan was not prepared');
      baseline = opts.getNodes();
      await opts.applyRadioParams({
        freq: profile.frequencyHz,
        bw: profile.bandwidthHz,
        sf: profile.spreadingFactor,
        cr: profile.codingRate,
        txPower: snapshot.txPower,
      });
    },
    collectHits: () => diffMeshcoreNodesHeard(baseline, opts.getNodes()),
    restore: async () => {
      if (!snapshot) return;
      await opts.applyRadioParams({ ...snapshot });
    },
  };
}
