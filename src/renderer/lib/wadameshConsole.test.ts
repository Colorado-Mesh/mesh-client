import { describe, expect, it } from 'vitest';

import { describeWadameshCompanionLink, wadameshConsoleUrlToCompanionWs } from './wadameshConsole';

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

describe('wadameshConsoleUrlToCompanionWs', () => {
  it('converts console addresses to root WebSocket companion URLs', () => {
    expect(wadameshConsoleUrlToCompanionWs('http://192.168.1.193:8765/#settings')).toBe(
      'ws://192.168.1.193:8765/',
    );
    expect(wadameshConsoleUrlToCompanionWs('192.168.1.193:8765')).toBe('ws://192.168.1.193:8765/');
    expect(wadameshConsoleUrlToCompanionWs('https://mesh.local')).toBe('wss://mesh.local:8765/');
  });

  it('rejects console paths, credentials, and garbage', () => {
    expect(wadameshConsoleUrlToCompanionWs('http://host:8765/term')).toBeNull();
    expect(wadameshConsoleUrlToCompanionWs('http://u:p@host:8765')).toBeNull();
    expect(wadameshConsoleUrlToCompanionWs('')).toBeNull();
  });
});
