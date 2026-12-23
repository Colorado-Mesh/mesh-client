import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  publishChannelSendBlockedUntilDump,
  resetChannelSendBlockedUntilDumpForTests,
} from '../lib/liveChannelDumpGate';
import { meshcoreProtocol } from '../lib/protocols/MeshCoreProtocol';
import { meshtasticProtocol } from '../lib/protocols/MeshtasticProtocol';
import { reticulumProtocol } from '../lib/protocols/ReticulumProtocol';
import { sendChatOnIdentity } from '../lib/sendChatOnIdentity';
import { setConnection, useConnectionStore } from '../stores/connectionStore';
import { addIdentity, useIdentityStore } from '../stores/identityStore';
import { useLocalApiBridge } from './useLocalApiBridge';

vi.mock('../lib/sendChatOnIdentity', () => ({
  sendChatOnIdentity: vi.fn(() => 'msg-1'),
}));
vi.mock('../lib/reticulum/reticulumSidecarReads', () => ({
  isReticulumSidecarRunning: vi.fn(() => Promise.resolve(true)),
}));

describe('useLocalApiBridge focus report', () => {
  beforeEach(() => {
    useIdentityStore.setState({ identities: {}, activeIdentityId: null });
    vi.mocked(window.electronAPI.localApi.reportFocus).mockClear();
  });

  it('reports the focused identity and its protocol to main', () => {
    addIdentity({
      id: 'id-mc-local-api',
      protocol: meshcoreProtocol,
      signature: 'meshcore:local-api',
      transports: [],
      createdAt: 1,
      lastSeenAt: 1,
    });
    renderHook(() => {
      useLocalApiBridge('id-mc-local-api');
    });
    expect(window.electronAPI.localApi.reportFocus).toHaveBeenLastCalledWith({
      identityId: 'id-mc-local-api',
      protocol: 'meshcore',
    });
  });

  it('reports no focus when there is no identity record yet', () => {
    renderHook(() => {
      useLocalApiBridge('id-not-registered');
    });
    expect(window.electronAPI.localApi.reportFocus).toHaveBeenLastCalledWith(null);
  });
});

describe('useLocalApiBridge channel dump gate', () => {
  beforeEach(() => {
    useIdentityStore.setState({ identities: {}, activeIdentityId: null });
    useConnectionStore.setState({ connections: {} });
    resetChannelSendBlockedUntilDumpForTests();
    vi.mocked(sendChatOnIdentity).mockClear();
    vi.mocked(window.electronAPI.localApi.respondSend).mockClear();
    addIdentity({
      id: 'id-mc-local-api',
      protocol: meshcoreProtocol,
      signature: 'meshcore:local-api',
      transports: [],
      createdAt: 1,
      lastSeenAt: 1,
    });
    setConnection('id-mc-local-api', { status: 'configured' });
  });

  it('refuses channel sends while the live dump is pending and still allows DMs', async () => {
    let handler:
      | ((req: {
          id: string;
          body: { text: string; channel?: number; toNode?: number | null };
        }) => void)
      | undefined;
    vi.mocked(window.electronAPI.localApi.onSendRequest).mockImplementation((cb) => {
      handler = cb;
      return () => {};
    });
    publishChannelSendBlockedUntilDump({
      meshtastic: false,
      meshcore: true,
      meshcom: false,
    });
    renderHook(() => {
      useLocalApiBridge('id-mc-local-api');
    });
    expect(handler).toBeTypeOf('function');
    handler?.({ id: 'ch', body: { text: 'hello', channel: 0, toNode: null } });
    await vi.waitFor(() => {
      expect(window.electronAPI.localApi.respondSend).toHaveBeenCalledWith('ch', {
        ok: false,
        error: 'send_failed',
      });
    });
    expect(sendChatOnIdentity).not.toHaveBeenCalled();

    handler?.({ id: 'bcast', body: { text: 'bcast', channel: 0, toNode: 4294967295 } });
    await vi.waitFor(() => {
      expect(sendChatOnIdentity).toHaveBeenCalledWith('id-mc-local-api', {
        text: 'bcast',
        channelIndex: 0,
        destination: 4294967295,
      });
    });

    handler?.({ id: 'dm', body: { text: 'dm', toNode: 7 } });
    await vi.waitFor(() => {
      expect(sendChatOnIdentity).toHaveBeenCalledWith('id-mc-local-api', {
        text: 'dm',
        channelIndex: 0,
        destination: 7,
      });
    });
  });

  it('gates Meshtastic broadcast destinations as channel sends', async () => {
    useIdentityStore.setState({ identities: {}, activeIdentityId: null });
    addIdentity({
      id: 'id-mt-local-api',
      protocol: meshtasticProtocol,
      signature: 'meshtastic:local-api',
      transports: [],
      createdAt: 1,
      lastSeenAt: 1,
    });
    setConnection('id-mt-local-api', { status: 'configured' });
    let handler:
      | ((req: {
          id: string;
          body: { text: string; channel?: number; toNode?: number | null };
        }) => void)
      | undefined;
    vi.mocked(window.electronAPI.localApi.onSendRequest).mockImplementation((cb) => {
      handler = cb;
      return () => {};
    });
    publishChannelSendBlockedUntilDump({
      meshtastic: true,
      meshcore: false,
      meshcom: false,
    });
    renderHook(() => {
      useLocalApiBridge('id-mt-local-api');
    });
    handler?.({ id: 'bcast', body: { text: 'bcast', channel: 0, toNode: 4294967295 } });
    await vi.waitFor(() => {
      expect(window.electronAPI.localApi.respondSend).toHaveBeenCalledWith('bcast', {
        ok: false,
        error: 'send_failed',
      });
    });
    expect(sendChatOnIdentity).not.toHaveBeenCalled();
  });
});

describe('useLocalApiBridge explicit targets', () => {
  beforeEach(() => {
    useIdentityStore.setState({ identities: {}, activeIdentityId: null });
    useConnectionStore.setState({ connections: {} });
    vi.mocked(sendChatOnIdentity).mockClear();
    vi.mocked(window.electronAPI.localApi.respondSend).mockClear();
    addIdentity({
      id: 'id-mt-focused',
      protocol: meshtasticProtocol,
      signature: 'mt-focused',
      transports: [],
      createdAt: 1,
      lastSeenAt: 1,
    });
    addIdentity({
      id: 'id-mc-target',
      protocol: meshcoreProtocol,
      signature: 'mc-target',
      transports: [],
      createdAt: 2,
      lastSeenAt: 2,
    });
    addIdentity({
      id: 'id-rn-target',
      protocol: reticulumProtocol,
      signature: 'rn-target',
      transports: [],
      createdAt: 3,
      lastSeenAt: 3,
    });
    setConnection('id-mt-focused', { status: 'configured' });
    setConnection('id-mc-target', { status: 'configured' });
  });

  it('sends through a non-focused identity named in the request', async () => {
    let handler:
      | ((req: {
          id: string;
          body: {
            text: string;
            channel?: number;
            toNode?: number | null;
            identityId?: string;
            toDestination?: string;
          };
        }) => void)
      | undefined;
    vi.mocked(window.electronAPI.localApi.onSendRequest).mockImplementation((cb) => {
      handler = cb;
      return () => {};
    });
    renderHook(() => {
      useLocalApiBridge('id-mt-focused');
    });
    handler?.({
      id: 'target',
      body: { text: 'hello', identityId: 'id-mc-target', channel: 0, toNode: 9 },
    });
    await vi.waitFor(() => {
      expect(sendChatOnIdentity).toHaveBeenCalledWith('id-mc-target', {
        text: 'hello',
        channelIndex: 0,
        destination: 9,
      });
    });
  });

  it('resolves a Reticulum destination hash for direct messages', async () => {
    let handler:
      | ((req: {
          id: string;
          body: {
            text: string;
            channel?: number;
            toNode?: number | null;
            identityId?: string;
            toDestination?: string;
          };
        }) => void)
      | undefined;
    vi.mocked(window.electronAPI.localApi.onSendRequest).mockImplementation((cb) => {
      handler = cb;
      return () => {};
    });
    const hash = 'ab'.repeat(16);
    renderHook(() => {
      useLocalApiBridge('id-mt-focused');
    });
    handler?.({
      id: 'rn',
      body: { text: 'hello', identityId: 'id-rn-target', toDestination: hash },
    });
    await vi.waitFor(() => {
      expect(sendChatOnIdentity).toHaveBeenCalledWith('id-rn-target', {
        text: 'hello',
        channelIndex: 0,
        destination: undefined,
        destinationHash: hash,
      });
    });
  });
});

describe('useLocalApiBridge legacy Reticulum numeric targets', () => {
  beforeEach(() => {
    useIdentityStore.setState({ identities: {}, activeIdentityId: null });
    useConnectionStore.setState({ connections: {} });
    vi.mocked(sendChatOnIdentity).mockClear();
    vi.mocked(window.electronAPI.localApi.respondSend).mockClear();
    addIdentity({
      id: 'id-rn-legacy',
      protocol: reticulumProtocol,
      signature: 'rn-legacy',
      transports: [],
      createdAt: 1,
      lastSeenAt: 1,
    });
  });

  it('keeps accepting numeric Reticulum direct targets', async () => {
    let handler:
      | ((req: {
          id: string;
          body: { text: string; channel?: number; toNode?: number | null; identityId?: string };
        }) => void)
      | undefined;
    vi.mocked(window.electronAPI.localApi.onSendRequest).mockImplementation((cb) => {
      handler = cb;
      return () => {};
    });
    renderHook(() => {
      useLocalApiBridge('id-rn-legacy');
    });
    handler?.({
      id: 'legacy-rn',
      body: { text: 'hello', identityId: 'id-rn-legacy', toNode: 42 },
    });
    await vi.waitFor(() => {
      expect(sendChatOnIdentity).toHaveBeenCalledWith('id-rn-legacy', {
        text: 'hello',
        channelIndex: 0,
        destination: 42,
      });
    });
  });
});
