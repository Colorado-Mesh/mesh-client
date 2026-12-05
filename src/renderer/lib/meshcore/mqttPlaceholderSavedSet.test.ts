import { describe, expect, it } from 'vitest';

import {
  MQTT_PLACEHOLDER_SAVED_MAX,
  rememberMqttPlaceholderSaved,
} from './mqttPlaceholderSavedSet';

describe('rememberMqttPlaceholderSaved', () => {
  it('adds a new id and reports it as newly remembered', () => {
    const set = new Set<number>();
    expect(rememberMqttPlaceholderSaved(set, 42)).toBe(true);
    expect(set.has(42)).toBe(true);
  });

  it('returns false for an id already remembered', () => {
    const set = new Set<number>([7]);
    expect(rememberMqttPlaceholderSaved(set, 7)).toBe(false);
    expect(set.size).toBe(1);
  });

  it('evicts the oldest id when at capacity', () => {
    const set = new Set<number>();
    expect(rememberMqttPlaceholderSaved(set, 1, 2)).toBe(true);
    expect(rememberMqttPlaceholderSaved(set, 2, 2)).toBe(true);
    expect(rememberMqttPlaceholderSaved(set, 3, 2)).toBe(true);
    expect(set.has(1)).toBe(false);
    expect(set.has(2)).toBe(true);
    expect(set.has(3)).toBe(true);
    expect(set.size).toBe(2);
  });

  it('defaults the capacity to MQTT_PLACEHOLDER_SAVED_MAX', () => {
    expect(MQTT_PLACEHOLDER_SAVED_MAX).toBe(2_000);
    const set = new Set<number>();
    for (let i = 0; i < MQTT_PLACEHOLDER_SAVED_MAX; i++) {
      rememberMqttPlaceholderSaved(set, i);
    }
    expect(set.size).toBe(MQTT_PLACEHOLDER_SAVED_MAX);
    expect(rememberMqttPlaceholderSaved(set, MQTT_PLACEHOLDER_SAVED_MAX)).toBe(true);
    expect(set.size).toBe(MQTT_PLACEHOLDER_SAVED_MAX);
    expect(set.has(0)).toBe(false);
    expect(set.has(MQTT_PLACEHOLDER_SAVED_MAX)).toBe(true);
  });
});
