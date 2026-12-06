import { describe, expect, it } from 'vitest';

import {
  clampConnectionDebugCaptureMs,
  CONNECTION_DEBUG_CAPTURE_DEFAULT_MS,
  CONNECTION_DEBUG_CAPTURE_MAX_MS,
  CONNECTION_DEBUG_CAPTURE_MIN_MS,
  isConnectionDebugCaptureActive,
  isConnectionLogLine,
} from './connectionDebugCapture';
import { REGISTERED_MESH_PROTOCOLS } from './meshProtocol';

describe('clampConnectionDebugCaptureMs', () => {
  it('defaults to 10 minutes when no duration is given', () => {
    expect(clampConnectionDebugCaptureMs(undefined)).toBe(10 * 60_000);
    expect(CONNECTION_DEBUG_CAPTURE_DEFAULT_MS).toBe(10 * 60_000);
  });

  it('clamps to the allowed range', () => {
    expect(clampConnectionDebugCaptureMs(1)).toBe(CONNECTION_DEBUG_CAPTURE_MIN_MS);
    expect(clampConnectionDebugCaptureMs(999_999_999)).toBe(CONNECTION_DEBUG_CAPTURE_MAX_MS);
    expect(clampConnectionDebugCaptureMs(90_000.4)).toBe(90_000);
  });

  it('rejects non-numeric input', () => {
    expect(clampConnectionDebugCaptureMs('600000')).toBeNull();
    expect(clampConnectionDebugCaptureMs(Number.NaN)).toBeNull();
    expect(clampConnectionDebugCaptureMs(Infinity)).toBeNull();
    expect(clampConnectionDebugCaptureMs(null)).toBeNull();
  });
});

describe('isConnectionDebugCaptureActive', () => {
  it('is active strictly before the deadline', () => {
    expect(isConnectionDebugCaptureActive(1_000, 999)).toBe(true);
    expect(isConnectionDebugCaptureActive(1_000, 1_000)).toBe(false);
    expect(isConnectionDebugCaptureActive(0, 5)).toBe(false);
  });
});

describe('isConnectionLogLine', () => {
  it.each(REGISTERED_MESH_PROTOCOLS)('keeps connection lines tagged for %s', (protocol) => {
    expect(isConnectionLogLine(`${protocol}-connect`, 'opened')).toBe(true);
  });

  it.each([
    ['[GATT]', 'scan started'],
    ['serialPort', 'device listed'],
    ['mqtt', 'publish queued'],
    ['rfReconnect', 'attempt 2'],
    ['ui', 'reconnect button shown'],
  ])('matches %s / %s', (source, message) => {
    expect(isConnectionLogLine(source, message)).toBe(true);
  });

  it.each([
    ['chat', 'rendered 40 messages'],
    ['nodes', 'sorted by last heard'],
    ['theme', 'applied dark'],
  ])('drops unrelated %s / %s', (source, message) => {
    expect(isConnectionLogLine(source, message)).toBe(false);
  });
});
