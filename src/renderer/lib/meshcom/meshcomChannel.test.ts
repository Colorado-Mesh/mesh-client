import { describe, expect, it } from 'vitest';

import {
  isMeshcomGroupDest,
  meshcomDestinationIsForNode,
  meshcomOutboundDest,
  resolveMeshcomDestination,
} from './meshcomChannel';

describe('meshcomChannel', () => {
  it('resolves ALL, group, and DM destinations', () => {
    expect(resolveMeshcomDestination('*')).toMatchObject({ channelIndex: 0, wireDest: '*' });
    expect(resolveMeshcomDestination('232')).toMatchObject({
      channelIndex: 232,
      wireDest: '232',
    });
    expect(resolveMeshcomDestination('oe1abc-1').channelIndex).toBe(-1);
    expect(resolveMeshcomDestination('oe1abc-1').wireDest).toBe('OE1ABC-1');
  });

  it('picks outbound dest from channelIndex over callsign', () => {
    expect(meshcomOutboundDest({ channelIndex: 20, destinationCallsign: 'OE1ABC-1' })).toBe('20');
    expect(meshcomOutboundDest({ destinationCallsign: '*' })).toBe('*');
    expect(isMeshcomGroupDest('100001')).toBe(false);
    expect(isMeshcomGroupDest('99999')).toBe(true);
  });

  it('meshcomDestinationIsForNode matches display/BLE gating', () => {
    expect(
      meshcomDestinationIsForNode('*', { operatorCallsign: 'N0CALL-1', listenGroupIds: [20] }),
    ).toBe(true);
    expect(
      meshcomDestinationIsForNode('262', { operatorCallsign: 'N0CALL-1', listenGroupIds: [] }),
    ).toBe(true);
    expect(
      meshcomDestinationIsForNode('262', {
        operatorCallsign: 'N0CALL-1',
        listenGroupIds: [262, 20],
      }),
    ).toBe(true);
    expect(
      meshcomDestinationIsForNode('262', { operatorCallsign: 'N0CALL-1', listenGroupIds: [20] }),
    ).toBe(false);
    expect(
      meshcomDestinationIsForNode('DL5RAZ-14', {
        operatorCallsign: 'N0CALL-1',
        listenGroupIds: [],
      }),
    ).toBe(false);
    expect(
      meshcomDestinationIsForNode('n0call-1', {
        operatorCallsign: 'N0CALL-1',
        listenGroupIds: [],
      }),
    ).toBe(true);
    expect(
      meshcomDestinationIsForNode('N0CALL-1', { operatorCallsign: '', listenGroupIds: [] }),
    ).toBe(false);
    expect(
      meshcomDestinationIsForNode('ABCDEFG-1', {
        operatorCallsign: 'ABCDEFG-12',
        listenGroupIds: [],
      }),
    ).toBe(true);
    expect(
      meshcomDestinationIsForNode('ABCDEFG-12', {
        operatorCallsign: 'ABCDEFG-12',
        listenGroupIds: [],
      }),
    ).toBe(true);
    expect(
      meshcomDestinationIsForNode('ABCDEFG-2', {
        operatorCallsign: 'ABCDEFG-12',
        listenGroupIds: [],
      }),
    ).toBe(false);
    expect(
      meshcomDestinationIsForNode('OE1ABCDE', {
        operatorCallsign: 'OE1ABCDE-12',
        listenGroupIds: [],
      }),
    ).toBe(true);
    expect(
      meshcomDestinationIsForNode('OE1ABCDE-', {
        operatorCallsign: 'OE1ABCDE-12',
        listenGroupIds: [],
      }),
    ).toBe(true);
  });
});
