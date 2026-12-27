// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';

import { createDevElectronApiStub } from './devElectronApiStub';

const MIN_ARGS: Record<string, unknown[]> = {
  'db.seedIncidents': [null],
  'db.saveScheduledBroadcast': [{ slot: 's', label: 'l', text: 't', enabled: true }],
  'db.upsertTeamMember': [{ unitId: '1', callsign: 'X', role: null }],
  'db.setTeamMemberLink': [
    { unitId: '1', protocol: 'meshtastic', durableKey: 'k', onRoster: true },
  ],
  'db.setTeamMemberLinkRoster': [
    { unitId: '1', protocol: 'meshtastic', durableKey: 'k', onRoster: true },
  ],
  'notificationSounds.save': [null, { name: 'beep' }],
  'chat.outbox.add': [{ id: 'x', body: 'hi', priority: 'normal' }],
};

function collectFunctions(
  value: unknown,
  path: string,
  out: [string, (...args: unknown[]) => unknown][],
) {
  if (!value || typeof value !== 'object') return;
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    const next = path ? `${path}.${key}` : key;
    if (typeof entry === 'function') out.push([next, entry as (...args: unknown[]) => unknown]);
    else if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
      collectFunctions(entry, next, out);
    }
  }
}

describe('devElectronApiStub invocation contract', () => {
  it('resolves every stub method with minimal browser-development inputs and no throws', async () => {
    const api = createDevElectronApiStub();
    const functions: [string, (...args: unknown[]) => unknown][] = [];
    collectFunctions(api, '', functions);
    expect(functions.length).toBeGreaterThan(200);

    const failures: string[] = [];
    for (const [name, fn] of functions) {
      try {
        const result = fn(...(MIN_ARGS[name] ?? []));
        if (result && typeof (result as { then?: unknown }).then === 'function') {
          await Promise.resolve(result);
        }
      } catch (error) {
        failures.push(`${name}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    expect(failures).toEqual([]);
  });
});
