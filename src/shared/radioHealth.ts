/** Persisted local radio health samples and Link Test run records. */
import { isMeshProtocol, type MeshProtocol } from './meshProtocol';

export const RADIO_HEALTH_SAMPLE_INTERVAL_MS = 60_000;
export const RADIO_HEALTH_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
export const RADIO_HEALTH_MAX_SAMPLES_PER_RADIO = 10_080;

export const LINK_TEST_ALLOWED_INTERVALS_MS = [20_000, 60_000, 300_000] as const;
export const LINK_TEST_MAX_SAMPLES = 60;
export const LINK_TEST_MAX_RUNS_PER_TARGET = 50;

export type LinkTestIntervalMs = (typeof LINK_TEST_ALLOWED_INTERVALS_MS)[number];

export interface RadioHealthSample {
  protocol: MeshProtocol;
  identityId: string;
  radioId: number;
  recordedAt: number;
  rxAirSecs: number | null;
  txAirSecs: number | null;
  recvPackets: number | null;
  recvErrors: number | null;
  noiseFloorDbm: number | null;
}

export interface LinkTestSample {
  at: number;
  ok: boolean;
  rttMs: number | null;
  forwardSnr: number | null;
  returnSnr: number | null;
}

export interface LinkTestRun {
  id: number;
  protocol: MeshProtocol;
  identityId: string;
  radioId: number;
  targetId: number;
  startedAt: number;
  finishedAt: number;
  intervalMs: LinkTestIntervalMs;
  maxSamples: number;
  status: 'completed' | 'cancelled';
  samples: LinkTestSample[];
}

function safeNonNegativeInteger(value: unknown, max = 0xffffffff): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= max
    ? value
    : null;
}

function safeTimestamp(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : null;
}

function safeIdentityId(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 && value.length <= 128 ? value : null;
}

function safeRadioId(value: unknown): number | null {
  const id = safeNonNegativeInteger(value);
  return id != null && id > 0 ? id : null;
}

function finiteOrNull(value: unknown, min: number, max: number): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max
    ? value
    : null;
}

/** Validate a renderer-provided health sample before SQLite insert. */
export function sanitizeRadioHealthSample(input: unknown): RadioHealthSample | null {
  if (typeof input !== 'object' || input === null) return null;
  const raw = input as Record<string, unknown>;
  if (typeof raw.protocol !== 'string' || !isMeshProtocol(raw.protocol)) return null;
  const identityId = safeIdentityId(raw.identityId);
  const radioId = safeRadioId(raw.radioId);
  const recordedAt = safeTimestamp(raw.recordedAt);
  if (identityId == null || radioId == null || recordedAt == null) return null;
  const rxAirSecs = safeNonNegativeInteger(raw.rxAirSecs);
  const txAirSecs = safeNonNegativeInteger(raw.txAirSecs);
  if (rxAirSecs == null && txAirSecs == null) return null;
  return {
    protocol: raw.protocol,
    identityId,
    radioId,
    recordedAt,
    rxAirSecs,
    txAirSecs,
    recvPackets: safeNonNegativeInteger(raw.recvPackets),
    recvErrors: safeNonNegativeInteger(raw.recvErrors),
    noiseFloorDbm: finiteOrNull(raw.noiseFloorDbm, -200, 100),
  };
}

export function isLinkTestIntervalMs(value: unknown): value is LinkTestIntervalMs {
  return (
    typeof value === 'number' &&
    (LINK_TEST_ALLOWED_INTERVALS_MS as readonly number[]).includes(value)
  );
}

/** Keep only a bounded, finite link-test sample list before persisting a run. */
export function sanitizeLinkTestSamples(input: unknown, max: number): LinkTestSample[] | null {
  if (!Array.isArray(input) || input.length > max) return null;
  const samples: LinkTestSample[] = [];
  for (const item of input) {
    if (typeof item !== 'object' || item === null) return null;
    const raw = item as Record<string, unknown>;
    const at = safeTimestamp(raw.at);
    if (at == null || typeof raw.ok !== 'boolean') return null;
    samples.push({
      at,
      ok: raw.ok,
      rttMs: raw.rttMs == null ? null : finiteOrNull(raw.rttMs, 0, 10 * 60 * 1000),
      forwardSnr: raw.forwardSnr == null ? null : finiteOrNull(raw.forwardSnr, -100, 100),
      returnSnr: raw.returnSnr == null ? null : finiteOrNull(raw.returnSnr, -100, 100),
    });
  }
  return samples;
}
