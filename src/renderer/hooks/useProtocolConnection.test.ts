import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { MESHTASTIC_ATTACH_SUPERSEDED_MESSAGE } from '../lib/meshtastic/meshtasticAttachSuperseded';
import { meshtasticProtocol } from '../lib/protocols/MeshtasticProtocol';
import { type MeshcoreSessionApi, registerMeshcoreSession } from '../lib/sessions/meshcoreSession';
import {
  type MeshtasticSessionApi,
  registerMeshtasticSession,
} from '../lib/sessions/meshtasticSession';
import {
  registerReticulumSession,
  type ReticulumSessionApi,
} from '../lib/sessions/reticulumSession';
import { setConnection, useConnectionStore } from '../stores/connectionStore';
import { addIdentity, useIdentityStore } from '../stores/identityStore';
import {
  useProtocolConnect,
  useProtocolConnectionActions,
  useProtocolDisconnect,
} from './useProtocolConnection';

const IDENTITY_ACTIONS = 'id-conn-actions-mt';

const mockDriverConnect = vi
  .fn()
  .mockResolvedValue({ identityId: 'id-meshtastic-driver', transportId: 't-1' });

vi.mock('./useConnect', () => ({
  useConnect: () => mockDriverConnect,
}));

function createMeshtasticSessionStub(): MeshtasticSessionApi {
  return {
    prepareRfConnect: vi.fn().mockResolvedValue(1),
    attachRfSession: vi.fn().mockResolvedValue(undefined),
    handleRfConnectFailure: vi.fn().mockResolvedValue(undefined),
    finalizeDriverDisconnect: vi.fn().mockResolvedValue(undefined),
    connectAutomatic: vi.fn(),
    sendChatMessage: vi.fn(),
  };
}

function createMeshcoreSessionStub(): MeshcoreSessionApi {
  return {
    connect: vi.fn().mockResolvedValue(undefined),
    prepareRfConnect: vi.fn().mockResolvedValue(undefined),
    attachRfSession: vi.fn().mockResolvedValue(undefined),
    handleRfConnectFailure: vi.fn().mockResolvedValue(undefined),
    finalizeDriverDisconnect: vi.fn().mockResolvedValue(undefined),
    connectAutomatic: vi.fn(),
  };
}

describe('useProtocolConnect (driver-first)', () => {
  beforeEach(() => {
    mockDriverConnect.mockClear();
    registerMeshtasticSession(null);
    registerMeshcoreSession(null);
  });

  it('prepares, driver-connects, then attaches Meshtastic session', async () => {
    const meshtastic = createMeshtasticSessionStub();
    registerMeshtasticSession(meshtastic);
    const { result } = renderHook(() => useProtocolConnect());

    await result.current('meshtastic', 'serial', undefined, undefined);

    expect(meshtastic.prepareRfConnect).toHaveBeenCalledWith('serial', undefined, undefined);
    expect(meshtastic.attachRfSession).toHaveBeenCalledWith(
      'id-meshtastic-driver',
      'serial',
      undefined,
      1,
    );
  });

  it('calls handleRfConnectFailure with driver id when attach fails', async () => {
    const meshtastic = createMeshtasticSessionStub();
    meshtastic.attachRfSession = vi.fn().mockRejectedValue(new Error('configure failed'));
    registerMeshtasticSession(meshtastic);
    const { result } = renderHook(() => useProtocolConnect());

    await expect(result.current('meshtastic', 'serial', undefined, undefined)).rejects.toThrow(
      'configure failed',
    );

    expect(meshtastic.handleRfConnectFailure).toHaveBeenCalledWith(
      'id-meshtastic-driver',
      expect.objectContaining({ message: 'configure failed' }),
      1,
    );
    expect(meshtastic.attachRfSession).toHaveBeenCalled();
  });

  it('skips handleRfConnectFailure when attach is superseded', async () => {
    const meshtastic = createMeshtasticSessionStub();
    meshtastic.attachRfSession = vi
      .fn()
      .mockRejectedValue(new Error(MESHTASTIC_ATTACH_SUPERSEDED_MESSAGE));
    registerMeshtasticSession(meshtastic);
    const { result } = renderHook(() => useProtocolConnect());

    await expect(
      result.current('meshtastic', 'serial', undefined, undefined),
    ).resolves.toBeUndefined();

    expect(meshtastic.handleRfConnectFailure).not.toHaveBeenCalled();
    expect(meshtastic.attachRfSession).toHaveBeenCalled();
  });

  it('calls handleRfConnectFailure without driver id when driver connect fails', async () => {
    mockDriverConnect.mockRejectedValueOnce(new Error('driver connect failed'));
    const meshtastic = createMeshtasticSessionStub();
    registerMeshtasticSession(meshtastic);
    const { result } = renderHook(() => useProtocolConnect());

    await expect(result.current('meshtastic', 'serial', undefined, undefined)).rejects.toThrow(
      'driver connect failed',
    );

    expect(meshtastic.handleRfConnectFailure).toHaveBeenCalledWith(
      undefined,
      expect.objectContaining({ message: 'driver connect failed' }),
      1,
    );
    expect(meshtastic.attachRfSession).not.toHaveBeenCalled();
  });

  it('maps http to tcp and delegates MeshCore connect to session.connect (not prepare/attach)', async () => {
    const meshcore = createMeshcoreSessionStub();
    registerMeshcoreSession(meshcore);
    const { result } = renderHook(() => useProtocolConnect());

    await result.current('meshcore', 'http', '10.0.0.1', undefined);

    expect(meshcore.connect).toHaveBeenCalledWith('tcp', '10.0.0.1', undefined);
    expect(meshcore.prepareRfConnect).not.toHaveBeenCalled();
    expect(meshcore.attachRfSession).not.toHaveBeenCalled();
    expect(meshcore.handleRfConnectFailure).not.toHaveBeenCalled();
    expect(mockDriverConnect).not.toHaveBeenCalled();
  });

  it('maps MeshCore tcp UI type to session.connect tcp', async () => {
    const meshcore = createMeshcoreSessionStub();
    registerMeshcoreSession(meshcore);
    const { result } = renderHook(() => useProtocolConnect());

    await result.current('meshcore', 'tcp', '192.168.88.29:5050', undefined);

    expect(meshcore.connect).toHaveBeenCalledWith('tcp', '192.168.88.29:5050', undefined);
    expect(meshcore.prepareRfConnect).not.toHaveBeenCalled();
    expect(mockDriverConnect).not.toHaveBeenCalled();
  });

  it('propagates MeshCore session.connect failures without prepare/attach failure handling', async () => {
    const meshcore = createMeshcoreSessionStub();
    meshcore.connect = vi.fn().mockRejectedValue(new Error('init failed'));
    registerMeshcoreSession(meshcore);
    const { result } = renderHook(() => useProtocolConnect());

    await expect(result.current('meshcore', 'serial', undefined, undefined)).rejects.toThrow(
      'init failed',
    );

    expect(meshcore.connect).toHaveBeenCalledWith('serial', undefined, undefined);
    expect(meshcore.handleRfConnectFailure).not.toHaveBeenCalled();
  });
});

describe('useProtocolDisconnect (driver-first)', () => {
  beforeEach(() => {
    mockDriverConnect.mockClear();
    registerMeshtasticSession(null);
    registerMeshcoreSession(null);
    addIdentity({
      id: 'id-meshtastic-test',
      protocol: meshtasticProtocol,
      signature: 'sig-mt',
      transports: [],
      createdAt: Date.now(),
      lastSeenAt: Date.now(),
    });
  });

  it('finalizes Meshtastic session with driver disconnect (Connection panel path)', async () => {
    const meshtastic = createMeshtasticSessionStub();
    registerMeshtasticSession(meshtastic);
    const { result } = renderHook(() => useProtocolDisconnect());

    await result.current('meshtastic');

    expect(meshtastic.finalizeDriverDisconnect).toHaveBeenCalledWith({ disconnectDriver: true });
  });

  it('finalizes MeshCore session with driver disconnect (Connection panel path)', async () => {
    const meshcore = createMeshcoreSessionStub();
    registerMeshcoreSession(meshcore);
    const { result } = renderHook(() => useProtocolDisconnect());

    await result.current('meshcore');

    expect(meshcore.finalizeDriverDisconnect).toHaveBeenCalledWith({ disconnectDriver: true });
  });
});

describe('useProtocolConnectionActions', () => {
  beforeEach(() => {
    mockDriverConnect.mockClear();
    registerMeshtasticSession(null);
    registerMeshcoreSession(null);
    useConnectionStore.setState({ connections: {} });
    useIdentityStore.setState({ identities: {}, activeIdentityId: null });
    addIdentity({
      id: IDENTITY_ACTIONS,
      protocol: meshtasticProtocol,
      signature: 'sig-conn',
      transports: [],
      createdAt: Date.now(),
      lastSeenAt: Date.now(),
    });
  });

  it('driver-first connect prepares and attaches Meshtastic session', async () => {
    const meshtastic = createMeshtasticSessionStub();
    registerMeshtasticSession(meshtastic);

    const { result } = renderHook(() => useProtocolConnectionActions('meshtastic'));

    await result.current.connect('serial', undefined, undefined);

    expect(meshtastic.prepareRfConnect).toHaveBeenCalledWith('serial', undefined, undefined);
    expect(meshtastic.attachRfSession).toHaveBeenCalledWith(
      'id-meshtastic-driver',
      'serial',
      undefined,
      1,
    );
  });

  it('maps http to tcp via session.connect for meshcore (UI Connect path)', async () => {
    const meshcore = createMeshcoreSessionStub();
    registerMeshcoreSession(meshcore);

    const { result } = renderHook(() => useProtocolConnectionActions('meshcore'));

    await result.current.connect('http', '192.168.1.1', undefined);

    expect(meshcore.connect).toHaveBeenCalledWith('tcp', '192.168.1.1', undefined);
    expect(meshcore.prepareRfConnect).not.toHaveBeenCalled();
    expect(meshcore.attachRfSession).not.toHaveBeenCalled();
    expect(mockDriverConnect).not.toHaveBeenCalled();
  });

  it('exposes state from the connection store for the protocol identity', () => {
    setConnection(IDENTITY_ACTIONS, {
      status: 'configured',
      connectionType: 'ble',
      myNodeNum: 42,
      mqttStatus: 'disconnected',
    });

    const { result } = renderHook(() => useProtocolConnectionActions('meshtastic'));

    expect(result.current.state.myNodeNum).toBe(42);
    expect(result.current.state.status).toBe('configured');
  });
});

function createReticulumSessionStub(): ReticulumSessionApi {
  return {
    connect: vi.fn().mockResolvedValue(undefined),
    connectAutomatic: vi.fn().mockResolvedValue(undefined),
    disconnect: vi.fn().mockResolvedValue(undefined),
    finalizeDriverDisconnect: vi.fn().mockResolvedValue(undefined),
    selfNodeId: 1,
    getFullNodeLabel: () => 'Self',
    sendMessage: vi.fn().mockResolvedValue(undefined),
  };
}

describe('useProtocolConnect (reticulum)', () => {
  beforeEach(() => {
    registerReticulumSession(null);
  });

  it('connects via reticulum session without ConnectionDriver', async () => {
    const reticulum = createReticulumSessionStub();
    registerReticulumSession(reticulum);
    const { result } = renderHook(() => useProtocolConnect());

    await result.current('reticulum', 'http', undefined, undefined);

    expect(reticulum.connect).toHaveBeenCalled();
    expect(mockDriverConnect).not.toHaveBeenCalled();
  });
});

describe('useProtocolDisconnect (reticulum)', () => {
  beforeEach(() => {
    registerReticulumSession(null);
  });

  it('finalizes Reticulum session on disconnect (Connection panel path)', async () => {
    const reticulum = createReticulumSessionStub();
    registerReticulumSession(reticulum);
    const { result } = renderHook(() => useProtocolDisconnect());

    await result.current('reticulum');

    expect(reticulum.finalizeDriverDisconnect).toHaveBeenCalled();
  });
});
