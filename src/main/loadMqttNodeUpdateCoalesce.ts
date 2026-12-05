import { createRequire } from 'node:module';
import path from 'node:path';

import type * as CoalesceMod from './mqttNodeUpdateCoalesce';
import {
  flushMqttNodeUpdateCoalesce as flushImpl,
  forwardMqttNodeUpdateCoalesced as forwardImpl,
  isMqttLastHeardOnlyCoalescable as isCoalescableImpl,
} from './mqttNodeUpdateCoalesce';

const requireFromHere = createRequire(__filename);

interface Mod {
  isMqttLastHeardOnlyCoalescable: typeof CoalesceMod.isMqttLastHeardOnlyCoalescable;
  forwardMqttNodeUpdateCoalesced: typeof CoalesceMod.forwardMqttNodeUpdateCoalesced;
  flushMqttNodeUpdateCoalesce: typeof CoalesceMod.flushMqttNodeUpdateCoalesce;
}

let cached: Mod | undefined;

function loadMod(): Mod {
  if (cached) return cached;
  if (process.env.VITEST) {
    cached = {
      isMqttLastHeardOnlyCoalescable: isCoalescableImpl,
      forwardMqttNodeUpdateCoalesced: forwardImpl,
      flushMqttNodeUpdateCoalesce: flushImpl,
    };
    return cached;
  }
  cached = requireFromHere(path.join(__dirname, 'mqtt-node-update-coalesce.js')) as Mod;
  return cached;
}

/** @internal */
export function resetMqttNodeUpdateCoalesceCacheForTests(): void {
  cached = undefined;
}

export function isMqttLastHeardOnlyCoalescableViaSibling(
  update: Parameters<typeof isCoalescableImpl>[0],
): ReturnType<typeof isCoalescableImpl> {
  return loadMod().isMqttLastHeardOnlyCoalescable(update);
}

export function forwardMqttNodeUpdateCoalescedViaSibling(
  update: Parameters<typeof forwardImpl>[0],
  onEach: Parameters<typeof forwardImpl>[1],
): void {
  loadMod().forwardMqttNodeUpdateCoalesced(update, onEach);
}

export function flushMqttNodeUpdateCoalesceViaSibling(
  onEach: Parameters<typeof flushImpl>[0],
): void {
  loadMod().flushMqttNodeUpdateCoalesce(onEach);
}
