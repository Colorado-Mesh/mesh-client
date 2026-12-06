import { describe, expect, it } from 'vitest';

import { REGISTERED_MESH_PROTOCOLS } from '@/shared/meshProtocol';

import {
  type ConnectionDiagnosticsState,
  createEmptyProtocolDiagnostics,
} from '../stores/connectionDiagnosticsStore';
import {
  latestConnectionFailureAt,
  shouldPromptForConnectionCapture,
} from './connectionCapturePrompt';

function emptyByProtocol(): ConnectionDiagnosticsState['byProtocol'] {
  return Object.fromEntries(
    REGISTERED_MESH_PROTOCOLS.map((p) => [p, createEmptyProtocolDiagnostics()]),
  ) as ConnectionDiagnosticsState['byProtocol'];
}

describe('latestConnectionFailureAt', () => {
  it('returns null with no failures', () => {
    expect(latestConnectionFailureAt(emptyByProtocol())).toBeNull();
  });

  it.each([...REGISTERED_MESH_PROTOCOLS])('sees a failure recorded on %s', (protocol) => {
    const by = emptyByProtocol();
    by[protocol] = {
      ...by[protocol],
      lastFailure: { code: 'x', message: 'm', at: 1234 },
    };
    expect(latestConnectionFailureAt(by)).toBe(1234);
  });
});

describe('shouldPromptForConnectionCapture', () => {
  const closed = (startedAtMs: number, untilMs: number) => ({
    active: false,
    startedAtMs,
    untilMs,
    linesCaptured: 5,
  });

  it('never prompts without a recorded failure', () => {
    expect(shouldPromptForConnectionCapture(null, null, 10_000)).toBe(false);
  });

  it('prompts when a failure exists and no capture was ever started', () => {
    expect(
      shouldPromptForConnectionCapture(
        5_000,
        { active: false, startedAtMs: null, untilMs: null, linesCaptured: 0 },
        10_000,
      ),
    ).toBe(true);
  });

  it('does not prompt when a closed window covers the failure', () => {
    expect(shouldPromptForConnectionCapture(5_000, closed(4_000, 9_000), 20_000)).toBe(false);
  });

  it('prompts when the failure was before the window or after it ended', () => {
    expect(shouldPromptForConnectionCapture(1_000, closed(4_000, 9_000), 20_000)).toBe(true);
    expect(shouldPromptForConnectionCapture(15_000, closed(4_000, 9_000), 20_000)).toBe(true);
  });

  it('treats an open window as covering everything since it started', () => {
    expect(
      shouldPromptForConnectionCapture(
        8_000,
        { active: true, startedAtMs: 4_000, untilMs: 600_000, linesCaptured: 2 },
        9_000,
      ),
    ).toBe(false);
  });
});
