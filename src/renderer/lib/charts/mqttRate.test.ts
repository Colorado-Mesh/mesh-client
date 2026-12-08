import { describe, expect, it } from 'vitest';

import { MS_PER_MINUTE } from '@/shared/timeConstants';

import { nextMqttRateStep } from './mqttRate';

describe('nextMqttRateStep', () => {
  const first = { rxPublishes: 10, txPublishes: 2, readAt: 1_000 };

  it('seeds on the first reading and skips a non-positive interval', () => {
    expect(nextMqttRateStep(null, first)).toEqual({ kind: 'seed' });
    expect(nextMqttRateStep(first, { ...first, readAt: first.readAt })).toEqual({ kind: 'skip' });
  });

  it('converts counter deltas into publishes per minute', () => {
    const step = nextMqttRateStep(first, {
      rxPublishes: 12,
      txPublishes: 3,
      readAt: first.readAt + 5_000,
    });
    expect(step).toEqual({
      kind: 'sample',
      point: { rxPerMin: 2 * (MS_PER_MINUTE / 5_000), txPerMin: 1 * (MS_PER_MINUTE / 5_000) },
    });
  });

  it('resets when a counter goes backwards', () => {
    expect(
      nextMqttRateStep(first, { rxPublishes: 0, txPublishes: 0, readAt: first.readAt + 5_000 }),
    ).toEqual({ kind: 'reset' });
  });
});
