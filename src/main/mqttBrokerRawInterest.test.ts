import { afterEach, describe, expect, it } from 'vitest';

import {
  adjustMqttBrokerRawInterest,
  getMqttBrokerRawInterest,
  resetMqttBrokerRawInterestForTests,
} from './mqttBrokerRawInterest';

describe('mqttBrokerRawInterest', () => {
  afterEach(() => {
    resetMqttBrokerRawInterestForTests();
  });

  it('starts at zero and increments/decrements', () => {
    expect(getMqttBrokerRawInterest()).toBe(0);
    expect(adjustMqttBrokerRawInterest(1)).toBe(1);
    expect(adjustMqttBrokerRawInterest(1)).toBe(2);
    expect(adjustMqttBrokerRawInterest(-1)).toBe(1);
  });

  it('does not go below zero', () => {
    expect(adjustMqttBrokerRawInterest(-1)).toBe(0);
  });

  it('rejects invalid delta', () => {
    expect(() => adjustMqttBrokerRawInterest(2)).toThrow(/delta must be 1 or -1/);
  });
});
