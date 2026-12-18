import { create } from 'zustand';

export type MeshcoreChannelDataSource = 'rf' | 'companion';

export interface MeshcoreChannelDataEntry {
  id: string;
  identityId: string;
  receivedAt: number;
  source: MeshcoreChannelDataSource;
  channelIdx: number | null;
  channelHash: number | null;
  dataType: number;
  dataLength: number;
  dataHex: string;
  dataText: string | null;
  snr: number | null;
  rssi: number | null;
  hopCount: number | null;
  pathHashSizeBytes: number | null;
  pathBytes: readonly number[];
  fingerprint: string;
}

export interface MeshcoreChannelDataCandidate {
  receivedAt?: number;
  source: MeshcoreChannelDataSource;
  channelIdx?: number | null;
  channelHash?: number | null;
  dataType: number;
  data: Uint8Array;
  snr?: number | null;
  rssi?: number | null;
  hopCount?: number | null;
  pathHashSizeBytes?: number | null;
  pathBytes?: readonly number[];
  fingerprint?: string;
}

export const MAX_MESH_CORE_CHANNEL_DATA_ENTRIES = 200;
const DEDUPE_WINDOW_MS = 15_000;

let entrySequence = 0;

function printableText(bytes: Uint8Array): string | null {
  if (bytes.length === 0) return '';
  let text = '';
  for (const byte of bytes) {
    if (byte === 0x09 || byte === 0x0a || byte === 0x0d) {
      text += ' ';
    } else if (byte >= 0x20 && byte <= 0x7e) {
      text += String.fromCharCode(byte);
    } else {
      return null;
    }
  }
  return text.trim();
}

export function buildMeshcoreChannelDataEntry(
  identityId: string,
  candidate: MeshcoreChannelDataCandidate,
): MeshcoreChannelDataEntry {
  const data = new Uint8Array(candidate.data);
  const dataHex = Array.from(data)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  const fingerprint =
    candidate.fingerprint ??
    `${candidate.channelIdx ?? candidate.channelHash ?? 'ch'}:${candidate.dataType}:${dataHex}`;
  entrySequence += 1;
  return {
    id: `mcd-${Date.now()}-${entrySequence}`,
    identityId,
    receivedAt: candidate.receivedAt ?? Date.now(),
    source: candidate.source,
    channelIdx: candidate.channelIdx ?? null,
    channelHash: candidate.channelHash ?? null,
    dataType: candidate.dataType & 0xffff,
    dataLength: data.length,
    dataHex,
    dataText: printableText(data),
    snr: candidate.snr ?? null,
    rssi: candidate.rssi ?? null,
    hopCount: candidate.hopCount ?? null,
    pathHashSizeBytes: candidate.pathHashSizeBytes ?? null,
    pathBytes: candidate.pathBytes ? [...candidate.pathBytes] : [],
    fingerprint,
  };
}

export interface MeshcoreChannelDataState {
  byIdentity: Record<string, MeshcoreChannelDataEntry[]>;
  ingest: (identityId: string, entry: MeshcoreChannelDataEntry) => void;
  clear: (identityId: string) => void;
  clearAll: () => void;
}

export const useMeshcoreChannelDataStore = create<MeshcoreChannelDataState>((set) => ({
  byIdentity: {},
  ingest: (identityId, entry) => {
    set((state) => {
      const previous = state.byIdentity[identityId] ?? [];
      const duplicateIndex = previous.findIndex(
        (existing) =>
          existing.fingerprint === entry.fingerprint &&
          Math.abs(existing.receivedAt - entry.receivedAt) <= DEDUPE_WINDOW_MS,
      );
      let next: MeshcoreChannelDataEntry[];
      if (duplicateIndex >= 0) {
        const existing = previous[duplicateIndex];
        const merged: MeshcoreChannelDataEntry = {
          ...existing,
          source: entry.source === 'companion' ? 'companion' : existing.source,
          channelIdx: entry.channelIdx ?? existing.channelIdx,
          channelHash: entry.channelHash ?? existing.channelHash,
          snr: entry.snr ?? existing.snr,
          rssi: entry.rssi ?? existing.rssi,
          hopCount: entry.hopCount ?? existing.hopCount,
          pathHashSizeBytes: entry.pathHashSizeBytes ?? existing.pathHashSizeBytes,
          pathBytes: entry.pathBytes.length > 0 ? entry.pathBytes : existing.pathBytes,
        };
        next = previous.map((item, index) => (index === duplicateIndex ? merged : item));
      } else {
        next = [entry, ...previous].slice(0, MAX_MESH_CORE_CHANNEL_DATA_ENTRIES);
      }
      return { byIdentity: { ...state.byIdentity, [identityId]: next } };
    });
  },
  clear: (identityId) => {
    set((state) => ({ byIdentity: { ...state.byIdentity, [identityId]: [] } }));
  },
  clearAll: () => ({ byIdentity: {} }),
}));

export function resetMeshcoreChannelDataStoreForTests(): void {
  entrySequence = 0;
  useMeshcoreChannelDataStore.setState({ byIdentity: {} });
}
