import { describe, expect, it } from 'vitest';

import { resolveMeshcoreCompanionEndpoint } from './MeshCoreTransport';

describe('resolveMeshcoreCompanionEndpoint', () => {
  it('keeps raw TCP addresses unchanged', () => {
    expect(resolveMeshcoreCompanionEndpoint('192.168.1.193:5000')).toEqual({
      kind: 'tcp',
      host: '192.168.1.193:5000',
    });
  });

  it('normalizes http and ws console addresses to plain WebSocket 8765', () => {
    expect(resolveMeshcoreCompanionEndpoint('ws://192.168.1.193:8765')).toEqual({
      kind: 'ws',
      url: 'ws://192.168.1.193:8765/',
    });
    expect(resolveMeshcoreCompanionEndpoint('http://192.168.1.193:8765/')).toEqual({
      kind: 'ws',
      url: 'ws://192.168.1.193:8765/',
    });
    expect(resolveMeshcoreCompanionEndpoint('wss://mesh.example')).toEqual({
      kind: 'ws',
      url: 'wss://mesh.example:8765/',
    });
    expect(resolveMeshcoreCompanionEndpoint('wss://mesh.example:443')).toEqual({
      kind: 'ws',
      url: 'wss://mesh.example:443/',
    });
  });

  it('rejects console paths and credentials', () => {
    expect(() => resolveMeshcoreCompanionEndpoint('ws://host:8765/term')).toThrow(/root WebSocket/);
    expect(() => resolveMeshcoreCompanionEndpoint('ws://user:pass@host:8765/')).toThrow(
      /credentials/,
    );
  });
});
