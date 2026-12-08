import { describe, expect, it } from 'vitest';

import { wardriveRfMqttRows } from './wardriveSourceBars';

describe('wardriveRfMqttRows', () => {
  it('keeps session order and skips empty counts', () => {
    expect(
      wardriveRfMqttRows([
        { label: 'Morning', rfCount: 4, mqttCount: 1 },
        { label: 'Quiet', rfCount: 0, mqttCount: 0 },
        { label: '  ', rfCount: 9, mqttCount: 9 },
        { label: 'MQTT only', rfCount: undefined, mqttCount: 3 },
      ]),
    ).toEqual([
      { label: 'Morning', rf: 4, mqtt: 1 },
      { label: 'MQTT only', rf: 0, mqtt: 3 },
    ]);
  });

  it('honors the limit', () => {
    const rows = wardriveRfMqttRows(
      [
        { label: 'A', rfCount: 1, mqttCount: 0 },
        { label: 'B', rfCount: 2, mqttCount: 0 },
      ],
      1,
    );
    expect(rows.map((row) => row.label)).toEqual(['A']);
  });
});
