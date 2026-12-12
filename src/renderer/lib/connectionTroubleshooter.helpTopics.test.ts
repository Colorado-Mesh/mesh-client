import { describe, expect, it } from 'vitest';

import {
  causeIdFromGattCode,
  causeIdFromPreflightCode,
  GATT_CODE_CAUSE,
  mqttCauseForError,
  PREFLIGHT_CODE_CAUSE,
  REQUIRED_HELP_CONNECTION_CAUSES,
} from '@/shared/connectionFailureCodes';

import {
  mqttCauseForError as mqttFromTroubleshooter,
  TROUBLESHOOTER_CAUSE_COPY,
} from './connectionTroubleshooter';

describe('connectionTroubleshooter ↔ helpTopics shared codes', () => {
  it('TROUBLESHOOTER_CAUSE_COPY keys match REQUIRED_HELP_CONNECTION_CAUSES', () => {
    expect(Object.keys(TROUBLESHOOTER_CAUSE_COPY).sort()).toEqual(
      [...REQUIRED_HELP_CONNECTION_CAUSES].sort(),
    );
  });

  it('mqttCauseForError matches shared helper', () => {
    const samples = [
      'not authorized',
      'TLS handshake failed',
      'ENOTFOUND broker',
      'something else',
    ];
    for (const sample of samples) {
      expect(mqttFromTroubleshooter(sample)).toBe(mqttCauseForError(sample));
    }
  });

  it('gatt and preflight maps resolve through shared helpers', () => {
    for (const [code, cause] of Object.entries(GATT_CODE_CAUSE)) {
      expect(causeIdFromGattCode(code)).toBe(cause);
    }
    for (const [code, cause] of Object.entries(PREFLIGHT_CODE_CAUSE)) {
      expect(causeIdFromPreflightCode(code)).toBe(cause);
    }
  });
});
