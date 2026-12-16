import { describe, expect, it } from 'vitest';

import { describeWadameshCompanionLink } from './wadameshConsole';

describe('describeWadameshCompanionLink', () => {
  it('names the Bluetooth companion as the full link with no console host', () => {
    expect(describeWadameshCompanionLink('ble', undefined)).toEqual({
      kind: 'bluetooth',
      consoleUrl: null,
    });
  });

  it('recognizes a pasted WebSocket companion address and derives its console URL', () => {
    expect(describeWadameshCompanionLink('http', 'ws://192.168.1.193:8765')).toEqual({
      kind: 'websocket',
      consoleUrl: 'http://192.168.1.193:8765/',
    });
    expect(describeWadameshCompanionLink('http', 'http://192.168.1.193:8765/')).toEqual({
      kind: 'websocket',
      consoleUrl: 'http://192.168.1.193:8765/',
    });
  });

  it('keeps raw TCP separate from the web console', () => {
    expect(describeWadameshCompanionLink('http', '192.168.1.193:5000')).toEqual({
      kind: 'tcp',
      consoleUrl: null,
    });
  });
});
