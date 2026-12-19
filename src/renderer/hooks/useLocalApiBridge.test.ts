import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  publishChannelSendBlockedUntilDump,
  resetChannelSendBlockedUntilDumpForTests,
} from '../lib/liveChannelDumpGate';
import { meshcoreProtocol } from '../lib/protocols/MeshCoreProtocol';
import { meshtasticProtocol } from '../lib/protocols/MeshtasticProtocol';
import { sendChatOnIdentity } from '../lib/sendChatOnIdentity';
import { setConnection, useConnectionStore } from '../stores/connectionStore';
import { addIdentity, useIdentityStore } from '../stores/identityStore';
import { useLocalApiBridge } from './useLocalApiBridge';

vi.mock('../lib/sendChatOnIdentity', () => ({
  sendChatOnIdentity: vi.fn(() => 'msg-1'),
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
