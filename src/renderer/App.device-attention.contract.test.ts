/**
 * Source contract: Device ZapOff ack on Device nav (Incident markAllSeen parity).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

const APP_SOURCE = readFileSync(join(import.meta.dirname, 'App.tsx'), 'utf-8');

describe('App device attention ZapOff wiring (source contract)', () => {
  it('acknowledges device attention when Device section is selected', () => {
    expect(APP_SOURCE).toContain("from './lib/deviceAttentionAck'");
    expect(APP_SOURCE).toContain('acknowledgeDeviceAttention');
    expect(APP_SOURCE).toContain('deviceAttentionVisible');
    expect(APP_SOURCE).toMatch(
      /handleNavSectionSelect[\s\S]*?id === 'device'[\s\S]*?acknowledgeDeviceAttention\(\)/,
    );
  });

  it('gates rail deviceAttention through deviceAttentionVisible', () => {
    expect(APP_SOURCE).toMatch(/return deviceAttentionVisible\(raw\)/);
    expect(APP_SOURCE).toContain('reticulumInterfaceAttention');
    expect(APP_SOURCE).toContain('localInterfaceNeedsAttention');
  });
});
