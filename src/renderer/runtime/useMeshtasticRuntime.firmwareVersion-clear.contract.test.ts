// @vitest-environment jsdom
/**
 * Session supersede: prior-radio firmware must not gate sends on a replacement radio
 * (e.g. set_fixed_position vs setPosition) until the new device's metadata arrives.
 */
import { describe, expect, it } from 'vitest';

import { extractUseCallbackBody, loadRuntimeSource } from '../lib/sourceContractTestHelpers';

const SOURCE = loadRuntimeSource('useMeshtasticRuntime.ts');

describe('useMeshtasticRuntime prepareRfConnect firmware clear (contract)', () => {
  it('clears firmwareVersion state and ref when replacing the radio', () => {
    const body = extractUseCallbackBody(SOURCE, 'prepareRfConnect');
    expect(body.length).toBeGreaterThan(0);
    expect(body).toContain('firmwareVersionRef.current = undefined');
    expect(body).toMatch(/firmwareVersion:\s*undefined/);
    // Same connect-prep wipe as battery — do not leave prior-radio metadata sticky.
    expect(body).toMatch(/batteryPercent:\s*undefined/);
  });
});
