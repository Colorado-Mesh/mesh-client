import { getAppSettingsRaw } from './appSettingsStorage';
import { getCoiMemorySnapshot } from './coiMemorySampler';
import { errLikeToLogString } from './errLikeToLogString';
import { clearNomadImageCache } from './nomad/nomadImageCache';
import { clearNomadPageCache } from './nomad/nomadPageCache';
import { parseStoredJson } from './parseStoredJson';

export type MemoryProfile = 'default' | 'constrained';

/** Working-set / COI sample at or above this suggests constrained mode (soft). */
export const CONSTRAINED_MEMORY_WORKING_SET_BYTES = 2_000_000_000;

export type MemoryReliefStep = () => void | Promise<void>;

const reliefSteps: MemoryReliefStep[] = [];

function registerBuiltinMemoryReliefSteps(): void {
  reliefSteps.push(() => {
    clearNomadPageCache();
    clearNomadImageCache();
  });
  reliefSteps.push(async () => {
    await window.electronAPI.weather.clearMemoryCache();
  });
}

registerBuiltinMemoryReliefSteps();

/** Optional extension hook — must not touch SQLite / prune APIs. */
export function registerMemoryRelief(step: MemoryReliefStep): () => void {
  reliefSteps.push(step);
  return () => {
    const index = reliefSteps.indexOf(step);
    if (index >= 0) reliefSteps.splice(index, 1);
  };
}

/** @internal Test helper — restore built-in steps only. */
export function resetMemoryReliefStepsForTests(): void {
  reliefSteps.length = 0;
  registerBuiltinMemoryReliefSteps();
}

export function getMemoryProfileOverride(): MemoryProfile | null {
  const parsed = parseStoredJson<{ memoryProfileOverride?: unknown }>(
    getAppSettingsRaw(),
    'getMemoryProfileOverride',
  );
  const value = parsed?.memoryProfileOverride;
  if (value === 'default' || value === 'constrained') return value;
  return null;
}

export interface ResolveMemoryProfileInput {
  latestWorkingSetBytes?: number | null;
  deviceMemoryGb?: number;
  override?: MemoryProfile | null;
}

export function resolveMemoryProfile(input: ResolveMemoryProfileInput = {}): MemoryProfile {
  const override = input.override ?? getMemoryProfileOverride();
  if (override) return override;

  const latestBytes =
    input.latestWorkingSetBytes ?? getCoiMemorySnapshot().samples.at(-1)?.bytes ?? null;
  if (
    latestBytes != null &&
    Number.isFinite(latestBytes) &&
    latestBytes >= CONSTRAINED_MEMORY_WORKING_SET_BYTES
  ) {
    return 'constrained';
  }

  const deviceMemoryGb =
    input.deviceMemoryGb ??
    (typeof navigator !== 'undefined' &&
    typeof (navigator as Navigator & { deviceMemory?: number }).deviceMemory === 'number'
      ? (navigator as Navigator & { deviceMemory?: number }).deviceMemory
      : undefined);

  if (
    latestBytes == null &&
    deviceMemoryGb != null &&
    Number.isFinite(deviceMemoryGb) &&
    deviceMemoryGb <= 4
  ) {
    return 'constrained';
  }

  return 'default';
}

/** Soft relief: in-memory caches only — never SQLite / WAL / migrations. */
export async function memoryRelief(): Promise<void> {
  for (const step of [...reliefSteps]) {
    try {
      await step();
    } catch (e: unknown) {
      console.debug('[memoryProfile] memoryRelief step failed ' + errLikeToLogString(e));
    }
  }
}
