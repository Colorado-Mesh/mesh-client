import { describe, expect, it } from 'vitest';

import { helpTopicFromConnectionErrorInput } from './connectionPanelHelpTopic';

describe('helpTopicFromConnectionErrorInput', () => {
  it('prefers gatt over preflight over mqtt', () => {
    expect(
      helpTopicFromConnectionErrorInput({
        gattCode: 'pairing_required',
        preflightCode: 'serial_device_not_accessible',
        mqttMessage: 'ENOTFOUND',
      }),
    ).toBe('ble_pairing_required');
    expect(
      helpTopicFromConnectionErrorInput({
        preflightCode: 'serial_device_not_accessible',
        mqttMessage: 'ENOTFOUND',
      }),
    ).toBe('serial_permission');
    expect(helpTopicFromConnectionErrorInput({ mqttMessage: 'ENOTFOUND broker' })).toBe(
      'mqtt_broker_unreachable',
    );
  });

  it('returns null when nothing classifies', () => {
    expect(helpTopicFromConnectionErrorInput({})).toBeNull();
    expect(helpTopicFromConnectionErrorInput({ gattCode: 'not_a_real_code' })).toBeNull();
  });
});
