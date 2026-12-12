// @vitest-environment jsdom
/**
 * Session supersede: prior-radio firmware must not gate sends on a replacement radio
 * (e.g. set_fixed_position vs setPosition) until the new device's metadata arrives.
 *
 * Covers both manual prepareRfConnect and automatic reconnect runOpenAndAttach
 * (reconnect does not call prepareRfConnect).
 */
import { describe, expect, it } from 'vitest';

import {
  extractBalancedBlock,
  extractUseCallbackBody,
  loadRuntimeSource,
} from '../lib/sourceContractTestHelpers';

const SOURCE = loadRuntimeSource('useMeshtasticRuntime.ts');

function extractRunOpenAndAttachBody(source: string): string {
  const marker = 'runOpenAndAttach: async (ctx, params) => {';
  const start = source.indexOf(marker);
  if (start === -1) return '';
  const braceIndex = source.indexOf('{', start + marker.length - 1);
  if (braceIndex === -1) return '';
  return extractBalancedBlock(source, braceIndex);
}

describe('useMeshtasticRuntime firmwareVersion clear on radio replace (contract)', () => {
  it('clears firmwareVersion state and ref in prepareRfConnect', () => {
    const body = extractUseCallbackBody(SOURCE, 'prepareRfConnect');
    expect(body.length).toBeGreaterThan(0);
    expect(body).toContain('firmwareVersionRef.current = undefined');
    expect(body).toMatch(/firmwareVersion:\s*undefined/);
    // Same connect-prep wipe as battery — do not leave prior-radio metadata sticky.
    expect(body).toMatch(/batteryPercent:\s*undefined/);
  });

  it('clears firmwareVersion before wireSubscriptions in runOpenAndAttach', () => {
    const body = extractRunOpenAndAttachBody(SOURCE);
    expect(body.length).toBeGreaterThan(0);
    const clearRefIdx = body.indexOf('firmwareVersionRef.current = undefined');
    const clearStateIdx = body.search(/firmwareVersion:\s*undefined/);
    const wireIdx = body.indexOf('wireSubscriptions(');
    expect(clearRefIdx).toBeGreaterThan(-1);
    expect(clearStateIdx).toBeGreaterThan(-1);
    expect(wireIdx).toBeGreaterThan(-1);
    expect(clearRefIdx).toBeLessThan(wireIdx);
    expect(clearStateIdx).toBeLessThan(wireIdx);
    // Do not re-clear at status:'configured' — that would wipe DeviceMetadata from configure.
    const configuredIdx = body.search(/status:\s*'configured'/);
    expect(configuredIdx).toBeGreaterThan(wireIdx);
    const afterConfigured = body.slice(configuredIdx, configuredIdx + 280);
    expect(afterConfigured).not.toMatch(/firmwareVersion:\s*undefined/);
  });
});
