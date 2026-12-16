// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  describeWadameshCompanionLink,
  loadOrCreateWadameshWebSettingsId,
  resolveWadameshConsoleUrl,
  saveWadameshConsoleUrl,
  wadameshConsoleUrlToCompanionWs,
} from './wadameshConsole';

beforeEach(() => {
  localStorage.clear();
});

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
    expect(wadameshConsoleUrlToCompanionWs('https://mesh.local:443')).toBe('wss://mesh.local:443/');
    expect(wadameshConsoleUrlToCompanionWs('http://mesh.local')).toBe('ws://mesh.local:8765/');
  });

  it('rejects console paths, credentials, and garbage', () => {
    expect(wadameshConsoleUrlToCompanionWs('http://host:8765/term')).toBeNull();
    expect(wadameshConsoleUrlToCompanionWs('http://u:p@host:8765')).toBeNull();
    expect(wadameshConsoleUrlToCompanionWs('')).toBeNull();
  });
});

describe('WADAMESH console storage and browser id', () => {
  it('binds saved console URLs to the stable radio key and ignores missing keys', () => {
    saveWadameshConsoleUrl('radio-key-a', 'https://mesh.local:443/');
    saveWadameshConsoleUrl(null, 'https://ignored.local:8765/');
    expect(resolveWadameshConsoleUrl('radio-key-a')).toBe('https://mesh.local:443/');
    expect(resolveWadameshConsoleUrl('radio-key-b')).toBeNull();
    expect(resolveWadameshConsoleUrl(null)).toBeNull();
  });

  it('keeps a cryptographically generated browser id in memory when storage fails', () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota exceeded');
    });
    const id = loadOrCreateWadameshWebSettingsId();
    expect(id).toMatch(/^[0-9a-f]{32}$/);
    expect(loadOrCreateWadameshWebSettingsId()).toBe(id);
    setItem.mockRestore();
  });
});
