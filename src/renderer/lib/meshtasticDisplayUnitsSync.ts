import {
  meshtasticConfigSlice,
  stripMeshtasticProtobufMeta,
} from '@/renderer/lib/meshtastic/meshtasticConfigApply';
import { useDisplayUnitsStore } from '@/renderer/stores/displayUnitsStore';

/** Read Meshtastic DisplayConfig.units from a config slice (null when absent). */
export function displayUnitsFromMeshtasticConfigSlice(displaySlice: unknown): number | null {
  const cfg = stripMeshtasticProtobufMeta(meshtasticConfigSlice(displaySlice));
  return typeof cfg.units === 'number' ? cfg.units : null;
}

/**
 * Apply Meshtastic Display Units to the app-wide displayUnits store.
 * Explicit user choices win; auto mode promotes to custom only when the radio
 * disagrees with the region-derived temperature/wind/precip defaults.
 */
export function syncAppUnitsFromMeshtasticDisplayUnits(units: number): void {
  useDisplayUnitsStore.getState().applyMeshtasticDisplayUnits(units);
}
