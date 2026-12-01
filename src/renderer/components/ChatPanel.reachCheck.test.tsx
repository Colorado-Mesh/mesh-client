import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { hexToBytesExactOrThrow } from '../../shared/hexBytes';
import { setMeshcoreReachCheckServerUrl } from '../lib/appSettingsStorage';
import { saveFloodScopeOverride } from '../lib/chatPanelProtocolStorage';
import { meshcoreChannelScopeKey } from '../lib/meshcoreChannelScope';
import { meshcoreDeriveChannelKeyHexFromName } from '../lib/meshcoreUtils';
import { meshcoreProtocol } from '../lib/protocols/MeshCoreProtocol';
import { setReachCheckCodePrefixes } from '../lib/reachCheck/reachCheckCodePrefix';
import { setReachCheckPreferredChannel } from '../lib/reachCheck/reachCheckPreferredChannel';
import { useReachCheckStore } from '../lib/reachCheck/reachCheckStore';
import { useIdentityStore } from '../stores/identityStore';
import {
  resetLiveChannelKeyStoreForTests,
  setLiveChannelKeys,
} from '../stores/liveChannelKeyStore';
import ChatPanel from './ChatPanel';
import { ToastProvider } from './Toast';

// jsdom has no layout, so the message list renders every row (as in the other ChatPanel tests).
vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: (opts: { count: number }) => ({
    getVirtualItems: () =>
      Array.from({ length: opts.count }, (_, index) => ({
        index,
        key: index,
        start: index * 96,
      })),
    getTotalSize: () => opts.count * 96,
    measureElement: () => {},
    resizeItem: () => {},
    isAtEnd: () => true,
    scrollToEnd: () => {},
    scrollToIndex: () => {},
    scrollDirection: 'forward',
  }),
}));

const IDENTITY = 'meshcore:aa';
const SIGNATURE = 'meshcore:pk:' + 'a'.repeat(64);

async function cmReachSecret(): Promise<Uint8Array> {
  return hexToBytesExactOrThrow(await meshcoreDeriveChannelKeyHexFromName('#cm-reach'), 16);
}

function renderPanel(overrides: Record<string, unknown> = {}) {
  const onSend = vi.fn(() => 'out:1700000000000:abc');
  const props = {
    messages: [],
    channels: [
      { index: 0, name: 'Public' },
      { index: 2, name: '#cm-reach' },
    ],
    myNodeNum: 7,
    onSend,
    onReact: vi.fn().mockResolvedValue(undefined),
    onResend: vi.fn(),
    onNodeClick: vi.fn(),
    isConnected: true,
    nodes: new Map(),
    isActive: true,
    protocol: 'meshcore' as const,
    identityId: IDENTITY,
    onSetMeshcoreChannel: vi.fn(() => Promise.resolve()),
    ...overrides,
  };
  const view = render(
    <ToastProvider>
      <ChatPanel {...(props as Parameters<typeof ChatPanel>[0])} />
    </ToastProvider>,
  );
  const rerenderWith = (more: Record<string, unknown>) => {
    view.rerender(
      <ToastProvider>
        <ChatPanel {...{ ...props, ...more }} />
      </ToastProvider>,
    );
  };
  return { onSend, rerenderWith };
}

beforeEach(() => {
  localStorage.clear();
  resetLiveChannelKeyStoreForTests();
  useReachCheckStore.setState({ entries: {} });
  useIdentityStore.setState({ identities: {}, activeIdentityId: null });
});

describe('ChatPanel reach check', () => {
  it('has no toolbar button unless reach check is available', async () => {
    renderPanel({
      meshcoreChannelSources: [
        { index: 0, name: 'Public', secret: new Uint8Array(16).fill(1) },
        { index: 2, name: '#cm-reach', secret: await cmReachSecret() },
      ],
    });
    expect(screen.queryByRole('button', { name: 'Reach check' })).toBeNull();
  });

  it('hides the toolbar button in DM when a preferred channel is set', async () => {
    setLiveChannelKeys('meshcore', {
      radioNodeId: 7,
      keyByIndex: { 2: 'mc:reach' },
    });
    setReachCheckPreferredChannel({
      identityId: IDENTITY,
      channelKey: 'mc:reach',
      channelName: '#cm-reach',
      channelIndex: 2,
    });
    renderPanel({
      reachCheckAvailable: true,
      initialDmTarget: 42,
      meshcoreChannelSources: [
        { index: 0, name: 'Public', secret: new Uint8Array(16).fill(1) },
        { index: 2, name: '#cm-reach', secret: await cmReachSecret() },
      ],
      nodes: new Map([[42, { num: 42, user: { longName: 'Peer', shortName: 'PEER' } }]]),
    });
    expect(screen.queryByRole('button', { name: 'Reach check' })).toBeNull();
  });

  it('hides the toolbar button on the wrong channel when preferred is set', async () => {
    setLiveChannelKeys('meshcore', {
      radioNodeId: 7,
      keyByIndex: { 0: 'mc:public', 2: 'mc:reach' },
    });
    setReachCheckPreferredChannel({
      identityId: IDENTITY,
      channelKey: 'mc:reach',
      channelName: '#cm-reach',
      channelIndex: 2,
    });
    renderPanel({
      reachCheckAvailable: true,
      meshcoreChannelSources: [
        { index: 0, name: 'Public', secret: new Uint8Array(16).fill(1) },
        { index: 2, name: '#cm-reach', secret: await cmReachSecret() },
      ],
    });
    expect(screen.queryByRole('button', { name: 'Reach check' })).toBeNull();
  });

  it('shows the toolbar button on the preferred channel', async () => {
    setLiveChannelKeys('meshcore', {
      radioNodeId: 7,
      keyByIndex: { 2: 'mc:reach' },
    });
    setReachCheckPreferredChannel({
      identityId: IDENTITY,
      channelKey: 'mc:reach',
      channelName: '#cm-reach',
      channelIndex: 2,
    });
    renderPanel({
      reachCheckAvailable: true,
      initialChannelTarget: 2,
      meshcoreChannelSources: [
        { index: 0, name: 'Public', secret: new Uint8Array(16).fill(1) },
        { index: 2, name: '#cm-reach', secret: await cmReachSecret() },
      ],
    });
    expect(screen.getByRole('button', { name: 'Reach check' })).toBeInTheDocument();
  });

  it('asks for a server first and is busy while the dialog is open', async () => {
    renderPanel({
      reachCheckAvailable: true,
      meshcoreChannelSources: [{ index: 0, name: 'Public', secret: new Uint8Array(16).fill(1) }],
    });
    const button = screen.getByRole('button', { name: 'Reach check' });
    fireEvent.click(button);
    expect(await screen.findByRole('dialog', { name: 'Reach check' })).toBeInTheDocument();
    expect(screen.getByLabelText('Reach check server')).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Reach check' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(screen.getByRole('button', { name: 'Reach check' })).not.toHaveAttribute(
      'aria-disabled',
    );
  });

  it('keeps focus on the busy button when a step closes, and ignores clicks while busy', async () => {
    vi.mocked(window.electronAPI.reachCheck.bootstrap).mockClear();
    vi.mocked(window.electronAPI.reachCheck.bootstrap).mockReturnValue(
      new Promise(() => undefined),
    );
    renderPanel({
      reachCheckAvailable: true,
      meshcoreChannelSources: [{ index: 0, name: 'Public', secret: new Uint8Array(16).fill(1) }],
    });
    const button = screen.getByRole('button', { name: 'Reach check' });
    button.focus();
    fireEvent.click(button);
    const field = await screen.findByLabelText('Reach check server');
    fireEvent.change(field, { target: { value: 'https://rangecheck.example.org' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save and run' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    // Focus can land a tick after the dialog unmounts when the suite is busy.
    const busyButton = await screen.findByRole('button', { name: 'Reach check' });
    await waitFor(() => {
      expect(busyButton).toHaveFocus();
    });
    expect(busyButton).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(busyButton);
    expect(window.electronAPI.reachCheck.bootstrap).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('closes an open step when App hides the panel (composer disabled)', async () => {
    const { rerenderWith } = renderPanel({
      reachCheckAvailable: true,
      meshcoreChannelSources: [{ index: 0, name: 'Public', secret: new Uint8Array(16).fill(1) }],
    });
    fireEvent.click(screen.getByRole('button', { name: 'Reach check' }));
    expect(await screen.findByRole('dialog', { name: 'Reach check' })).toBeInTheDocument();
    rerenderWith({
      reachCheckAvailable: true,
      meshcoreChannelSources: [{ index: 0, name: 'Public', secret: new Uint8Array(16).fill(1) }],
      composerDisabled: true,
    });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });

  it('sends the code on the test channel and shows the results line', async () => {
    setMeshcoreReachCheckServerUrl('https://rangecheck.example.org');
    vi.mocked(window.electronAPI.reachCheck.bootstrap).mockResolvedValue({
      ok: true,
      value: {
        origin: 'https://rangecheck.example.org',
        channelName: 'cm-reach',
        channelHash: 'd6',
        turnstileRequired: false,
        version: '1.3.8',
      },
    });
    vi.mocked(window.electronAPI.reachCheck.createSession).mockResolvedValue({
      ok: true,
      value: {
        id: 'sess-1',
        code: 'MHC-1A2B3C',
        status: 'waiting',
        expiresAt: Date.now() + 600_000,
        observedCount: 0,
        expectedCount: 10,
        repeaterCount: 0,
        distanceText: '',
        sharePath: '/share/sess-1',
      },
    });
    const sources = [
      { index: 0, name: 'Public', secret: new Uint8Array(16).fill(1) },
      { index: 2, name: '#cm-reach', secret: await cmReachSecret() },
    ];
    // The send's own row, in the store under the id the send returns. It is listed from the
    // start so the panel only has to select its channel and keep it visible.
    const codeRow = {
      storeId: 'out:1700000000000:abc',
      sender_id: 7,
      sender_name: 'Me',
      payload: 'MHC-1A2B3C',
      channel: 2,
      timestamp: Date.now(),
      status: 'sending' as const,
    };
    const { onSend } = renderPanel({
      reachCheckAvailable: true,
      meshcoreChannelSources: sources,
      messages: [codeRow],
    });
    // An old search must not hide the code's row once the check opens its channel.
    fireEvent.click(screen.getByLabelText('Search messages'));
    fireEvent.change(screen.getByLabelText('Search messages...'), {
      target: { value: 'road closure' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Reach check' }));
    await waitFor(() => {
      expect(onSend).toHaveBeenCalledWith('MHC-1A2B3C', 2, undefined, undefined);
    });
    expect(window.electronAPI.reachCheck.bootstrap).toHaveBeenCalledWith(
      'https://rangecheck.example.org',
    );
    expect(
      useReachCheckStore.getState().entryFor(IDENTITY as never, 'out:1700000000000:abc'),
    ).toMatchObject({ sessionId: 'sess-1', state: 'polling' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByLabelText('Search messages...')).toBeNull();

    // The results line renders inside the code's own row.
    const row = (await screen.findByText('MHC-1A2B3C')).closest('[data-chat-message-key]');
    expect(row).not.toBeNull();
    await waitFor(() => {
      expect(row).toHaveTextContent('Reach check: waiting for observers');
    });
  });

  it('clears a sender filter on the test channel so the code row shows', async () => {
    setMeshcoreReachCheckServerUrl('https://rangecheck.example.org');
    vi.mocked(window.electronAPI.reachCheck.bootstrap).mockResolvedValue({
      ok: true,
      value: {
        origin: 'https://rangecheck.example.org',
        channelName: 'cm-reach',
        channelHash: 'd6',
        turnstileRequired: false,
        version: '1.3.8',
      },
    });
    vi.mocked(window.electronAPI.reachCheck.createSession).mockResolvedValue({
      ok: true,
      value: {
        id: 'sess-1',
        code: 'MHC-1A2B3C',
        status: 'waiting',
        expiresAt: Date.now() + 600_000,
        observedCount: 0,
        expectedCount: 10,
        repeaterCount: 0,
        distanceText: '',
        sharePath: '/share/sess-1',
      },
    });
    const otherRow = {
      storeId: 'in:1700000000000:other',
      sender_id: 9,
      sender_name: 'Other node',
      payload: 'hello from nine',
      channel: 2,
      timestamp: Date.now() - 60_000,
      status: 'acked' as const,
    };
    const codeRow = {
      storeId: 'out:1700000000000:abc',
      sender_id: 7,
      sender_name: 'Me',
      payload: 'MHC-1A2B3C',
      channel: 2,
      timestamp: Date.now(),
      status: 'sending' as const,
    };
    const { onSend } = renderPanel({
      reachCheckAvailable: true,
      meshcoreChannelSources: [
        { index: 0, name: 'Public', secret: new Uint8Array(16).fill(1) },
        { index: 2, name: '#cm-reach', secret: await cmReachSecret() },
      ],
      messages: [otherRow, codeRow],
      // Already on the test channel, so the check selects the channel that is open.
      initialChannelTarget: 2,
      onChannelTargetConsumed: vi.fn(),
    });
    fireEvent.click(await screen.findByLabelText('Filter by sender'));
    await waitFor(() => {
      expect(screen.queryByText('MHC-1A2B3C')).toBeNull();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Reach check' }));
    await waitFor(() => {
      expect(onSend).toHaveBeenCalledWith('MHC-1A2B3C', 2, undefined, undefined);
    });
    const row = (await screen.findByText('MHC-1A2B3C')).closest('[data-chat-message-key]');
    expect(row).not.toBeNull();
    await waitFor(() => {
      expect(row).toHaveTextContent('Reach check: waiting for observers');
    });
    expect(screen.getByLabelText('Filter by sender')).toHaveAttribute('aria-pressed', 'false');
  });

  it('keeps focus in the reach check dialog when a notification picks a channel', async () => {
    const { rerenderWith } = renderPanel({
      reachCheckAvailable: true,
      meshcoreChannelSources: [{ index: 0, name: 'Public', secret: new Uint8Array(16).fill(1) }],
    });
    fireEvent.click(screen.getByRole('button', { name: 'Reach check' }));
    const field = await screen.findByLabelText('Reach check server');
    expect(field).toHaveFocus();
    rerenderWith({
      reachCheckAvailable: true,
      meshcoreChannelSources: [{ index: 0, name: 'Public', secret: new Uint8Array(16).fill(1) }],
      initialChannelTarget: 2,
      onChannelTargetConsumed: vi.fn(),
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByRole('dialog', { name: 'Reach check' })).toBeInTheDocument();
    expect(screen.getByLabelText('Reach check server')).toHaveFocus();
  });

  it('sends nothing when Chat is left while the code waits on the flood scope', async () => {
    setMeshcoreReachCheckServerUrl('https://rangecheck.example.org');
    vi.mocked(window.electronAPI.reachCheck.bootstrap).mockResolvedValue({
      ok: true,
      value: {
        origin: 'https://rangecheck.example.org',
        channelName: 'cm-reach',
        channelHash: 'd6',
        turnstileRequired: false,
        version: '1.3.8',
      },
    });
    vi.mocked(window.electronAPI.reachCheck.createSession).mockResolvedValue({
      ok: true,
      value: {
        id: 'sess-2',
        code: 'MHC-4D5E6F',
        status: 'waiting',
        expiresAt: Date.now() + 600_000,
        observedCount: 0,
        expectedCount: 10,
        repeaterCount: 0,
        distanceText: '',
        sharePath: '/share/sess-2',
      },
    });
    const reach = { index: 2, name: '#cm-reach', secret: await cmReachSecret() };
    useIdentityStore.setState({
      activeIdentityId: IDENTITY,
      identities: {
        [IDENTITY]: {
          id: IDENTITY,
          protocol: meshcoreProtocol,
          signature: SIGNATURE,
          transports: [],
          createdAt: 1,
          lastSeenAt: 1,
        },
      },
    });
    saveFloodScopeOverride('meshcore', meshcoreChannelScopeKey(SIGNATURE, reach)!, '#us-co-den');
    let releaseScope: () => void = () => undefined;
    const scopeApplied = new Promise<void>((resolve) => {
      releaseScope = resolve;
    });
    const applyScope = vi.fn((hashtag: string) =>
      hashtag === '#us-co-den' ? scopeApplied : Promise.resolve(),
    );
    const { onSend, rerenderWith } = renderPanel({
      reachCheckAvailable: true,
      meshcoreChannelSources: [
        { index: 0, name: 'Public', secret: new Uint8Array(16).fill(1) },
        reach,
      ],
      meshcoreFloodScopeHashtag: '#us-southeast',
      applyMeshcoreFloodScopeHashtag: applyScope,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Reach check' }));
    await waitFor(() => {
      expect(applyScope).toHaveBeenCalledWith('#us-co-den');
    });
    rerenderWith({ composerDisabled: true });
    await act(async () => {
      releaseScope();
      await scopeApplied;
    });
    await waitFor(() => {
      expect(applyScope.mock.calls).toEqual([['#us-co-den'], ['#us-southeast']]);
    });
    expect(onSend).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(useReachCheckStore.getState().entries).toEqual({});
  });

  it('adds the Health Check chip to an existing community-prefix code when the prefix changes', async () => {
    renderPanel({
      messages: [
        {
          storeId: 'in:cm-1',
          sender_id: 9,
          sender_name: 'Them',
          payload: 'CM-FE2FF8514BB6E5E6',
          channel: 0,
          timestamp: Date.now(),
        },
      ],
    });
    expect(screen.queryByTestId('health-check-code-chip')).toBeNull();
    await act(async () => {
      setReachCheckCodePrefixes('MHC, CM');
      await Promise.resolve();
    });
    expect(screen.getByTestId('health-check-code-chip')).toHaveAttribute(
      'data-code',
      'CM-FE2FF8514BB6E5E6',
    );
  });
});
