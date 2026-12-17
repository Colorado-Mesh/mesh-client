import { describe, expect, it } from 'vitest';

import {
  composeCompanionWsHostAddress,
  normalizeCompanionWsUrl,
  normalizeConsoleHttpUrl,
  splitCompanionWsForForm,
} from './wsEndpoint';

describe('wsEndpoint normalization', () => {
  it('preserves explicit standard ports and defaults only when omitted', () => {
    expect(normalizeCompanionWsUrl('wss://radio.example:443')).toBe('wss://radio.example:443/');
    expect(normalizeCompanionWsUrl('wss://radio.example')).toBe('wss://radio.example:8765/');
    expect(normalizeCompanionWsUrl('ws://192.168.1.193:443')).toBe('ws://192.168.1.193:443/');
    expect(normalizeConsoleHttpUrl('https://mesh.local:443')).toBe('https://mesh.local:443/');
    expect(normalizeConsoleHttpUrl('https://mesh.local')).toBe('https://mesh.local:8765/');
  });

  it('splits saved companion URLs without dropping explicit standard ports', () => {
    expect(splitCompanionWsForForm('wss://mesh.local:443/')).toEqual({
      host: 'wss://mesh.local',
      port: '443',
    });
    expect(splitCompanionWsForForm('ws://192.168.1.193')).toEqual({
      host: 'ws://192.168.1.193',
      port: '8765',
    });
  });

  it('composes MeshCore form fields without applying the raw TCP 5000 default to WebSockets', () => {
    expect(composeCompanionWsHostAddress('192.168.1.193', '5000', false, 5000)).toBe(
      '192.168.1.193:5000',
    );
    expect(composeCompanionWsHostAddress('ws://radio.local', '5000', false, 5000)).toBe(
      'ws://radio.local:8765',
    );
    expect(composeCompanionWsHostAddress('wss://radio.local:443', '5000', false, 5000)).toBe(
      'wss://radio.local:443',
    );
    expect(composeCompanionWsHostAddress('ws://radio.local', '8443', true, 5000)).toBe(
      'ws://radio.local:8443',
    );
    expect(composeCompanionWsHostAddress('ws://radio.local:443', '8443', true, 5000)).toBe(
      'ws://radio.local:443',
    );
  });

  it('rejects invalid explicit ports instead of silently rewriting to 8765', () => {
    expect(normalizeCompanionWsUrl('ws://192.168.1.193:0')).toBeNull();
    expect(normalizeCompanionWsUrl('ws://192.168.1.193:000080')).toBeNull();
    expect(normalizeConsoleHttpUrl('https://mesh.local:0')).toBeNull();
    expect(normalizeConsoleHttpUrl('https://mesh.local:000443')).toBeNull();
    expect(splitCompanionWsForForm('ws://192.168.1.193:0')).toBeNull();
  });
});
