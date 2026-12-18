import type * as MeshcoreDecoderModuleType from '@michaelhart/meshcore-decoder';

import { bytesToHex } from '@/shared/hexBytes';

/** Lazy-loaded decoder details for expanded MeshCore Sniffer rows. */
export interface MeshcoreDecodedPacketDetails {
  valid: boolean;
  errors: string[];
  groupData?: {
    channelHash: string;
    cipherMac: string;
    ciphertextLength: number;
    decrypted?: { dataType: number; dataLength: number; dataHex: string };
  };
  multipart?: {
    remaining: number;
    partType: number;
    partData: string;
    decodedPartChecksum: string | null;
  };
  path?: {
    destinationHash: string;
    sourceHash: string;
    cipherMac: string;
    ciphertextLength: number;
  };
  advert?: {
    signatureValid: boolean | null;
    signatureError: string | null;
  };
  segments: {
    name: string;
    startByte: number;
    endByte: number;
    value: string;
  }[];
}

type DecoderModule = typeof MeshcoreDecoderModuleType;

let decoderModulePromise: Promise<DecoderModule> | null = null;

function loadDecoderModule(): Promise<DecoderModule> {
  decoderModulePromise ??= import('@michaelhart/meshcore-decoder');
  return decoderModulePromise;
}

const decoderCache = new Map<string, MeshcoreDecodedPacketDetails>();
const MAX_DECODER_CACHE = 128;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value != null && typeof value === 'object' ? (value as Record<string, unknown>) : null;
}

function asString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function asNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function normalizeDetails(
  packet: Record<string, unknown>,
  structure: Record<string, unknown> | null,
): MeshcoreDecodedPacketDetails {
  const payload = asRecord(packet.payload);
  const decoded = asRecord(payload?.decoded);
  const errors: string[] = [];
  const topErrors = Array.isArray(packet.errors) ? packet.errors : [];
  for (const error of topErrors) if (typeof error === 'string') errors.push(error);
  const payloadErrors = Array.isArray(decoded?.errors) ? decoded.errors : [];
  for (const error of payloadErrors) if (typeof error === 'string') errors.push(error);

  const out: MeshcoreDecodedPacketDetails = {
    valid: packet.isValid === true && decoded?.isValid !== false,
    errors,
    segments: [],
  };

  const groupData = asRecord(decoded);
  if (groupData && asString(groupData.channelHash) != null) {
    const decrypted = asRecord(groupData.decrypted);
    out.groupData = {
      channelHash: asString(groupData.channelHash) ?? '',
      cipherMac: asString(groupData.cipherMac) ?? '',
      ciphertextLength: asNumber(groupData.ciphertextLength) ?? 0,
      ...(decrypted
        ? {
            decrypted: {
              dataType: asNumber(decrypted.dataType) ?? 0,
              dataLength: asNumber(decrypted.dataLength) ?? 0,
              dataHex: asString(decrypted.data) ?? '',
            },
          }
        : {}),
    };
  }

  const multipart = asRecord(decoded);
  if (multipart && asNumber(multipart.remaining) != null) {
    const part = asRecord(multipart.decodedPart);
    out.multipart = {
      remaining: asNumber(multipart.remaining) ?? 0,
      partType: asNumber(multipart.partType) ?? 0,
      partData: asString(multipart.partData) ?? '',
      decodedPartChecksum: asString(part?.checksum),
    };
  }

  const path = asRecord(decoded);
  if (path && asString(path.destinationHash) != null) {
    out.path = {
      destinationHash: asString(path.destinationHash) ?? '',
      sourceHash: asString(path.sourceHash) ?? '',
      cipherMac: asString(path.cipherMac) ?? '',
      ciphertextLength: asNumber(path.ciphertextLength) ?? 0,
    };
  }

  if (decoded && 'signatureValid' in decoded) {
    out.advert = {
      signatureValid: typeof decoded.signatureValid === 'boolean' ? decoded.signatureValid : null,
      signatureError: asString(decoded.signatureError),
    };
  }

  const payloadSegmentSource = asRecord(structure?.payload);
  const segments = Array.isArray(payloadSegmentSource?.segments)
    ? payloadSegmentSource.segments
    : [];
  for (const rawSegment of segments) {
    const segment = asRecord(rawSegment);
    if (!segment) continue;
    out.segments.push({
      name: asString(segment.name) ?? 'Segment',
      startByte: asNumber(segment.startByte) ?? 0,
      endByte: asNumber(segment.endByte) ?? 0,
      value: asString(segment.value) ?? '',
    });
  }

  return out;
}

/**
 * Decode one MeshCore packet on demand for the Sniffer detail panel.
 * The official decoder is dynamically imported and cached per raw fingerprint.
 */
export async function decodeMeshcorePacketDetails(
  raw: Uint8Array,
  channelSecrets: readonly Uint8Array[],
): Promise<MeshcoreDecodedPacketDetails> {
  const hex = bytesToHex(raw);
  const hexSecrets = channelSecrets
    .filter((secret) => secret.length === 16)
    .map((secret) => bytesToHex(secret));
  const cacheKey = `${hex}:${hexSecrets.join(',')}`;
  const cached = decoderCache.get(cacheKey);
  if (cached) return cached;

  const { MeshCoreDecoder } = await loadDecoderModule();
  const options =
    hexSecrets.length > 0
      ? { keyStore: MeshCoreDecoder.createKeyStore({ channelSecrets: hexSecrets }) }
      : undefined;
  const isAdvert = (((raw.at(0) ?? 0) >> 2) & 0x0f) === 4;
  const packet = (isAdvert
    ? await MeshCoreDecoder.decodeWithVerification(hex, options)
    : MeshCoreDecoder.decode(hex, options)) as unknown as Record<string, unknown>;
  const structure = MeshCoreDecoder.analyzeStructure(hex, options) as unknown as Record<
    string,
    unknown
  >;
  const details = normalizeDetails(packet, structure);
  decoderCache.set(cacheKey, details);
  if (decoderCache.size > MAX_DECODER_CACHE) {
    const oldest = decoderCache.keys().next().value;
    if (oldest !== undefined) decoderCache.delete(oldest);
  }
  return details;
}

export function resetMeshcorePacketDecoderForTests(): void {
  decoderModulePromise = null;
  decoderCache.clear();
}
