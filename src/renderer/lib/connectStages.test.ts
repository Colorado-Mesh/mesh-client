import { describe, expect, it } from 'vitest';

import {
  buildConnectStepper,
  CONNECT_STAGE_ORDER,
  type ConnectStageId,
  connectStageIdFromKey,
} from './connectStages';

describe('connectStageIdFromKey', () => {
  it.each([
    ['connectionPanel.stageScanning', 'scanning'],
    ['connectionPanel.stageSelectDevice', 'scanning'],
    ['connectionPanel.stageConnecting', 'connecting'],
    ['connectionPanel.stageAutoConnectingBle', 'connecting'],
    ['connectionPanel.stageCheckingPairing', 'pairing'],
    ['connectionPanel.stageEnterPinWindows', 'pairing'],
    ['connectionPanel.stagePairingWindows', 'pairing'],
    ['connectionPanel.stageConfiguring', 'configuring'],
  ] as const)('maps %s to %s', (key, id) => {
    expect(connectStageIdFromKey(key)).toBe(id);
  });

  it.each([
    '',
    'connectionPanel.stagePairingFailed',
    'connectionPanel.stageRemoving',
    'connectionPanel.stageLinuxUnpaired',
    'not.a.key',
  ])('does not claim progress for %j', (key) => {
    expect(connectStageIdFromKey(key)).toBeNull();
  });
});

describe('buildConnectStepper', () => {
  it('lists every stage once, in order', () => {
    expect(buildConnectStepper(null).map((s) => s.id)).toEqual([...CONNECT_STAGE_ORDER]);
  });

  it('keeps every step pending before the first stage', () => {
    expect(buildConnectStepper(null).every((s) => s.status === 'pending')).toBe(true);
  });

  it.each(CONNECT_STAGE_ORDER.map((id, index) => [id, index] as const))(
    'marks earlier steps done and later steps pending when %s is active',
    (active: ConnectStageId, index: number) => {
      const steps = buildConnectStepper(active);
      steps.forEach((step, i) => {
        expect(step.status).toBe(i < index ? 'done' : i === index ? 'active' : 'pending');
      });
    },
  );
});
