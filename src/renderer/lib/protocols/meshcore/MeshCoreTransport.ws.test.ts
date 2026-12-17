import { Connection } from '@liamcottle/meshcore.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createMeshCoreConnection,
  resolveMeshcoreCompanionEndpoint,
  retireMeshcoreConnectionInbound,
} from './MeshCoreTransport';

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

describe('WebSocketCompanionConnection lifecycle', () => {
  const wsApi = {
    connect: vi.fn<() => Promise<void>>(),
    write: vi.fn<() => Promise<void>>(),
    disconnect: vi.fn<() => Promise<void>>(),
    onData: vi.fn<(cb: (bytes: Uint8Array) => void) => () => void>(),
    onDisconnected: vi.fn<(cb: () => void) => () => void>(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(Connection.prototype, 'onConnected').mockResolvedValue(undefined);
    vi.stubGlobal('window', {
      electronAPI: {
        meshcore: { ws: wsApi },
      },
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('registers inbound retirement so superseded opens detach listeners without closing the bridge', async () => {
    const offData = vi.fn();
    const offDisc = vi.fn();
    wsApi.onData.mockReturnValue(offData);
    wsApi.onDisconnected.mockReturnValue(offDisc);
    wsApi.connect.mockResolvedValue(undefined);
    wsApi.disconnect.mockResolvedValue(undefined);

    const conn = await createMeshCoreConnection({
      transport: 'tcp',
      host: 'ws://192.168.1.193:8765',
    });
    expect(retireMeshcoreConnectionInbound(conn)).toBe(true);
    expect(offData).toHaveBeenCalledTimes(1);
    expect(offDisc).toHaveBeenCalledTimes(1);
    await conn.close();
    expect(wsApi.disconnect).not.toHaveBeenCalled();
  });

  it('fails closed on write errors and rejects oversized frames', async () => {
    const offData = vi.fn();
    const offDisc = vi.fn();
    wsApi.onData.mockReturnValue(offData);
    wsApi.onDisconnected.mockReturnValue(offDisc);
    wsApi.connect.mockResolvedValue(undefined);
    wsApi.write.mockRejectedValueOnce(new Error('meshcore:ws-write: no active socket'));
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    try {
      const conn = (await createMeshCoreConnection({
        transport: 'tcp',
        host: 'ws://192.168.1.193:8765',
      })) as unknown as { sendToRadioFrame: (data: Uint8Array) => Promise<void> };
      await expect(conn.sendToRadioFrame(new Uint8Array(70_000))).rejects.toThrow(/too large/i);
      await expect(conn.sendToRadioFrame(new Uint8Array([1, 2, 3]))).rejects.toThrow(
        /no active socket/i,
      );
      expect(offData).toHaveBeenCalledTimes(1);
      expect(offDisc).toHaveBeenCalledTimes(1);
      await expect(conn.sendToRadioFrame(new Uint8Array([4]))).rejects.toThrow(/not connected/i);
    } finally {
      warnSpy.mockRestore();
      vi.unstubAllGlobals();
    }
  });
});
