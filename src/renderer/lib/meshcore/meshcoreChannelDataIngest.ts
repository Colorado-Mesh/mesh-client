import { decodeMeshcoreGroupDataForChannels } from '@/shared/meshcoreGroupData';

import {
  buildMeshcoreChannelDataEntry,
  type MeshcoreChannelDataCandidate,
  useMeshcoreChannelDataStore,
} from '../../stores/meshcoreChannelDataStore';

export interface MeshcoreChannelDataCompanionInput {
  snr?: number | null;
  channelIdx: number;
  pathLen?: number;
  dataType: number;
  data: Uint8Array;
}

export interface MeshcoreChannelDataRfInput {
  innerPayload: Uint8Array;
  channelSecrets: ReadonlyMap<number, Uint8Array>;
  snr?: number | null;
  rssi?: number | null;
  hopCount?: number | null;
  pathHashSizeBytes?: number | null;
  pathBytes?: readonly number[];
}

function ingestCandidate(identityId: string, candidate: MeshcoreChannelDataCandidate): void {
  useMeshcoreChannelDataStore
    .getState()
    .ingest(identityId, buildMeshcoreChannelDataEntry(identityId, candidate));
}

export function ingestMeshcoreCompanionChannelData(
  identityId: string,
  input: MeshcoreChannelDataCompanionInput,
): void {
  ingestCandidate(identityId, {
    source: 'companion',
    channelIdx: input.channelIdx,
    dataType: input.dataType,
    data: input.data,
    snr: input.snr ?? null,
    rssi: null,
    hopCount: null,
    pathHashSizeBytes: null,
    pathBytes: [],
  });
}

export function ingestMeshcoreRfGroupData(
  identityId: string,
  input: MeshcoreChannelDataRfInput,
): boolean {
  const decoded = decodeMeshcoreGroupDataForChannels(input.innerPayload, input.channelSecrets);
  if (!decoded) return false;
  ingestCandidate(identityId, {
    source: 'rf',
    channelIdx: decoded.channelIndex,
    channelHash: input.innerPayload.at(0) ?? null,
    dataType: decoded.decoded.dataType,
    data: decoded.decoded.data,
    snr: input.snr ?? null,
    rssi: input.rssi ?? null,
    hopCount: input.hopCount ?? null,
    pathHashSizeBytes: input.pathHashSizeBytes ?? null,
    pathBytes: input.pathBytes ?? [],
  });
  return true;
}
