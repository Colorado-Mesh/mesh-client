// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';

import { useDiagnosticsStore } from '../../stores/diagnosticsStore';
import { meshcoreRecordRfNoisePorts } from './meshcoreRfRxRuntime';

function ctx(opts: { route?: string; nibble: number; inner?: Uint8Array; advert?: object | null }) {
  return {
    routeTypeString: opts.route ?? 'FLOOD',
    parsed: {
      ok: true,
      payloadTypeNibble: opts.nibble,
      innerPayload: opts.inner ?? new Uint8Array([0x11, 0xab]),
      advert: opts.advert ?? null,
    },
  } as unknown as Parameters<typeof meshcoreRecordRfNoisePorts>[0];
}

function deps() {
  return {
    myNodeNumRef: { current: 99 },
  } as unknown as Parameters<typeof meshcoreRecordRfNoisePorts>[3];
}

const REQ = 0x00;
const TXT_MSG = 0x02;
const ANON_REQ = 0x07;

function counts(nodeId: number, port: number): number {
  return (
    useDiagnosticsStore.getState().noiseRateStats.get(nodeId)?.get(port)?.timestamps.length ?? 0
  );
}

describe('meshcoreRecordRfNoisePorts', () => {
  beforeEach(() => {
    useDiagnosticsStore.setState({ noiseRateStats: new Map() });
  });

  it('counts a flood-routed REQ as FloodRequest for the resolved sender', () => {
    meshcoreRecordRfNoisePorts(ctx({ nibble: REQ }), 7, false, deps());
    expect(counts(7, 1003)).toBe(1);
    expect(counts(7, 1001)).toBe(0);
  });

  it('counts a flood-routed ANON_REQ as FloodRequest', () => {
    meshcoreRecordRfNoisePorts(ctx({ nibble: ANON_REQ }), 7, false, deps());
    expect(counts(7, 1003)).toBe(1);
  });

  it('does not attribute a REQ flood with no resolved sender', () => {
    meshcoreRecordRfNoisePorts(ctx({ nibble: REQ }), null, false, deps());
    expect(useDiagnosticsStore.getState().noiseRateStats.size).toBe(0);
  });

  it('ignores direct-routed requests, ordinary text floods, and our own node', () => {
    meshcoreRecordRfNoisePorts(ctx({ nibble: REQ, route: 'DIRECT' }), 7, false, deps());
    meshcoreRecordRfNoisePorts(ctx({ nibble: TXT_MSG }), 7, true, deps());
    meshcoreRecordRfNoisePorts(ctx({ nibble: REQ }), 99, false, deps());
    expect(useDiagnosticsStore.getState().noiseRateStats.size).toBe(0);
  });

  it('still counts non-request discovery floods and adverts separately', () => {
    meshcoreRecordRfNoisePorts(ctx({ nibble: 0x0b }), 7, false, deps());
    meshcoreRecordRfNoisePorts(ctx({ nibble: 0x04, advert: { name: 'x' } }), 7, false, deps());
    expect(counts(7, 1001)).toBe(1);
    expect(counts(7, 1002)).toBe(1);
  });
});
