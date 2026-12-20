import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

import { hydrateAxeThemeColors } from '@/renderer/lib/a11yTestHelpers';
import { draftsStorageKey, loadDraftsInitial } from '@/renderer/lib/chatPanelProtocolStorage';
import { resetLateSendOutcomesForTests } from '@/renderer/lib/lateSendOutcomes';
import { peekPendingRrcLinkJoin, setPendingRrcLinkJoin } from '@/renderer/lib/openRrcHubFromLink';
import * as pathReady from '@/renderer/lib/reticulum/reticulumRrcPathReady';
import * as transportReady from '@/renderer/lib/reticulum/reticulumRrcTransportReady';
import {
  isReticulumRnsLiveReady,
  isReticulumSidecarRunning,
} from '@/renderer/lib/reticulum/reticulumSidecarReads';
import { clearRrcActiveRoom } from '@/renderer/lib/rrcActiveRoom';
import {
  clearRrcHubAutoJoinBackoff,
  isRrcHubAutoJoinBlocked,
  recordRrcHubAutoJoinFailure,
  resetRrcHubAutoJoinBackoffForTests,
  RRC_AUTO_JOIN_GIVE_UP_AFTER,
} from '@/renderer/lib/rrcHubAutoJoinBackoff';
import {
  isRrcHubDisconnectSuppressed,
  resetRrcHubDisconnectSuppressForTests,
} from '@/renderer/lib/rrcHubDisconnectSuppress';
import { saveRrcHubAutoJoin } from '@/renderer/lib/rrcHubPrefs';
import { resetRrcNickCacheHydrationForTests } from '@/renderer/lib/rrcNickCacheHydrate';
import { clearRrcOpenDms, loadRrcOpenDms, upsertRrcOpenDm } from '@/renderer/lib/rrcOpenDms';
import { rrcReadKey, savePersistedRrcLastRead } from '@/renderer/lib/rrcReadWatermark';
import { hydrateRrcRoomMessages, resetRrcRoomHistoryForTests } from '@/renderer/lib/rrcRoomHistory';
import { applyRrcWhoInboundNotice } from '@/renderer/lib/rrcWhoInbound';
import { RRC_WHO_REPLY_TIMEOUT_MS } from '@/renderer/lib/timeConstants';
import { disposeAiSummaries, useAiSummaryStore } from '@/renderer/stores/aiSummaryStore';
import { useBlockStore } from '@/renderer/stores/blockStore';
import { useRrcHubStore } from '@/renderer/stores/rrcHubStore';
import {
  resetRrcRememberedRoomForTests,
  selectRrcActiveRoomMessages,
  useRrcSessionStore,
} from '@/renderer/stores/rrcSessionStore';

import RrcPanel from './RrcPanel';

function ActiveRoomMessageCountProbe() {
  const count = useRrcSessionStore((s) => selectRrcActiveRoomMessages(s).length);
  return <div data-testid="active-room-message-count">{count}</div>;
}

vi.mock('@/renderer/lib/reticulum/reticulumSidecarReads', () => ({
  isReticulumSidecarRunning: vi.fn(() => Promise.resolve(false)),
  isReticulumRnsLiveReady: vi.fn(() => Promise.resolve(true)),
}));

const hubA = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const hubB = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

function whoSendCalls(): unknown[][] {
  return vi.mocked(window.electronAPI.reticulum.rrc.send).mock.calls.filter((args) => {
    const body = (args[0] as { body?: string } | undefined)?.body;
    return typeof body === 'string' && body.startsWith('/who');
  });
}

describe('RrcPanel', () => {
  beforeEach(() => {
    // A leaked Reticulum block would add Block buttons to every roster row.
    useBlockStore.setState({ byProtocol: {} });
    useRrcSessionStore.getState().clearSession();
    clearRrcActiveRoom(hubA);
    clearRrcActiveRoom(hubB);
    resetRrcRememberedRoomForTests();
    useRrcHubStore.setState({ hubs: new Map() });
    setPendingRrcLinkJoin('', null);
    resetRrcHubDisconnectSuppressForTests();
    resetRrcHubAutoJoinBackoffForTests();
    resetRrcRoomHistoryForTests();
    resetRrcNickCacheHydrationForTests();
    useRrcSessionStore.setState({ nicksByHub: new Map() });
    vi.mocked(window.electronAPI.db.listRrcNicks).mockReset();
    vi.mocked(window.electronAPI.db.listRrcNicks).mockResolvedValue([]);
    vi.mocked(window.electronAPI.db.upsertRrcNick).mockReset();
    vi.mocked(window.electronAPI.db.upsertRrcNick).mockResolvedValue({ changes: 1 });
    hydrateAxeThemeColors(document.documentElement);
    vi.mocked(isReticulumSidecarRunning).mockResolvedValue(false);
    vi.spyOn(transportReady, 'probeReticulumRrcTransportReady').mockResolvedValue({ ready: true });
    vi.spyOn(pathReady, 'probeReticulumRrcPathReady').mockResolvedValue({
      ready: true,
      hops: 2,
      iface: 'Ratspeak',
      source: 'passive',
    });
    vi.mocked(window.electronAPI.reticulum.rrc.connect).mockClear();
    vi.mocked(window.electronAPI.reticulum.rrc.connect).mockResolvedValue({ ok: true });
    vi.mocked(window.electronAPI.reticulum.rrc.disconnect).mockReset();
    vi.mocked(window.electronAPI.reticulum.rrc.disconnect).mockResolvedValue({ ok: true });
    vi.mocked(window.electronAPI.reticulum.rrc.send).mockReset();
    vi.mocked(window.electronAPI.reticulum.rrc.send).mockResolvedValue({ ok: true });
    vi.mocked(window.electronAPI.reticulum.rrc.join).mockReset();
    vi.mocked(window.electronAPI.reticulum.rrc.join).mockResolvedValue({ ok: true });
    vi.mocked(window.electronAPI.reticulum.rrc.setNickname).mockReset();
    vi.mocked(window.electronAPI.reticulum.rrc.setNickname).mockResolvedValue({ ok: true });
    vi.mocked(window.electronAPI.db.deleteRrcMessagesByRoom).mockClear();
    vi.mocked(window.electronAPI.db.deleteRrcMessagesByRoom).mockResolvedValue({ changes: 1 });
    localStorage.removeItem('mesh-client:rrc:hubAutoJoin');
    localStorage.removeItem(draftsStorageKey('reticulum'));
    resetLateSendOutcomesForTests();
    clearRrcOpenDms(hubA);
    clearRrcOpenDms(hubB);
    vi.mocked(window.electronAPI.db.listRrcMessages).mockResolvedValue([]);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('clears auto-join backoff on explicit Connect', async () => {
    for (let i = 0; i < RRC_AUTO_JOIN_GIVE_UP_AFTER; i++) {
      recordRrcHubAutoJoinFailure(hubA, i * 60_000);
    }
    expect(isRrcHubAutoJoinBlocked(hubA)).toBe(true);
    vi.mocked(isReticulumSidecarRunning).mockResolvedValue(true);
    vi.mocked(window.electronAPI.reticulum.rrc.upsertHub).mockResolvedValue({
      ok: true,
      hub: {
        destination_hash: hubA,
        display_name: 'Hub A',
        source: 'manual',
        recommended: false,
      },
    });
    render(<RrcPanel isActive />);
    const hashInput = await screen.findByLabelText(/Hub destination hash/i);
    await userEvent.clear(hashInput);
    await userEvent.type(hashInput, hubA);
    await userEvent.click(screen.getByRole('button', { name: /Connect to hash/i }));
    await waitFor(() => {
      expect(window.electronAPI.reticulum.rrc.connect).toHaveBeenCalledWith({
        dest_hash: hubA,
        nickname: expect.any(String),
      });
    });
    expect(isRrcHubAutoJoinBlocked(hubA)).toBe(false);
    clearRrcHubAutoJoinBackoff(hubA);
  });

  it('opens the connect-by-hash dialog from the RRC list header', async () => {
    vi.mocked(isReticulumSidecarRunning).mockResolvedValue(true);
    vi.mocked(window.electronAPI.reticulum.rrc.upsertHub).mockResolvedValue({
      ok: true,
      hub: {
        destination_hash: hubA,
        display_name: 'Hub A',
        source: 'manual',
        recommended: false,
      },
    });
    render(<RrcPanel isActive />);
    await userEvent.click(screen.getByRole('button', { name: 'Connect by hash' }));
    const dialog = screen.getByRole('dialog');
    const input = within(dialog).getByLabelText(/Hub destination hash/i);
    await userEvent.type(input, hubA);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Connect to hash' }));
    await waitFor(() => {
      expect(window.electronAPI.reticulum.rrc.connect).toHaveBeenCalledWith({
        dest_hash: hubA,
        nickname: expect.any(String),
      });
    });
  });

  it('keeps the connect-by-hash dialog open with its draft on registration failure', async () => {
    vi.mocked(isReticulumSidecarRunning).mockResolvedValue(true);
    vi.mocked(window.electronAPI.reticulum.rrc.upsertHub).mockResolvedValue({
      ok: false,
      error: 'sidecar unavailable',
    });
    render(<RrcPanel isActive />);
    await userEvent.click(screen.getByRole('button', { name: 'Connect by hash' }));
    const dialog = screen.getByRole('dialog');
    const input = within(dialog).getByLabelText(/Hub destination hash/i);
    await userEvent.type(input, hubA);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Connect to hash' }));
    await waitFor(() => {
      expect(within(dialog).getByRole('alert')).toHaveTextContent('Could not connect to RRC hub.');
    });
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(input).toHaveValue(hubA);
    await userEvent.type(input, 'a');
    expect(within(dialog).queryByRole('alert')).toBeNull();
  });

  it('keeps the connect-by-hash dialog open with its draft when connection is rejected', async () => {
    vi.mocked(isReticulumSidecarRunning).mockResolvedValue(true);
    vi.mocked(window.electronAPI.reticulum.rrc.upsertHub).mockResolvedValue({
      ok: true,
      hub: {
        destination_hash: hubA,
        display_name: 'Hub A',
        source: 'manual',
        recommended: false,
      },
    });
    vi.mocked(window.electronAPI.reticulum.rrc.connect).mockResolvedValue({
      ok: false,
      error: 'timed out waiting for WELCOME',
    });
    render(<RrcPanel isActive />);
    await userEvent.click(screen.getByRole('button', { name: 'Connect by hash' }));
    const dialog = screen.getByRole('dialog');
    const input = within(dialog).getByLabelText(/Hub destination hash/i);
    await userEvent.type(input, hubA);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Connect to hash' }));
    await waitFor(() => {
      expect(within(dialog).getByRole('alert')).toBeInTheDocument();
    });
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(input).toHaveValue(hubA);
  });

  it('switches compact layout to the conversation pane after modal manual connect succeeds', async () => {
    const original = Object.getOwnPropertyDescriptor(window, 'matchMedia');
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: vi.fn((query: string) => ({
        media: query,
        matches: query === '(max-width: 767px)' || query === '(max-width: 1279px)',
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    });
    try {
      vi.mocked(isReticulumSidecarRunning).mockResolvedValue(true);
      vi.mocked(window.electronAPI.reticulum.rrc.upsertHub).mockResolvedValue({
        ok: true,
        hub: {
          destination_hash: hubA,
          display_name: 'Hub A',
          source: 'manual',
          recommended: false,
        },
      });
      render(<RrcPanel isActive />);
      await userEvent.click(screen.getByRole('button', { name: 'Connect by hash' }));
      const dialog = screen.getByRole('dialog');
      await userEvent.type(within(dialog).getByLabelText(/Hub destination hash/i), hubA);
      await userEvent.click(within(dialog).getByRole('button', { name: 'Connect to hash' }));
      await waitFor(() => {
        expect(screen.getByRole('button', { name: 'Back to rooms and hubs' })).toBeInTheDocument();
      });
    } finally {
      if (original) Object.defineProperty(window, 'matchMedia', original);
      else Reflect.deleteProperty(window, 'matchMedia');
    }
  });

  it('renders standard hub chrome and select-hub prompt', async () => {
    const { container } = render(<RrcPanel isActive />);
    expect(screen.getAllByText(/Select an RRC hub/i).length).toBeGreaterThan(0);
    expect(container.querySelector('[class*="border-ink-800"]')).toBeTruthy();
    // v6: one list column (Rooms | Hubs) instead of separate hub and room sidebars.
    expect(screen.getByRole('complementary', { name: 'Rooms and hubs' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Rooms' })).toBeDisabled();
    expect(screen.getByRole('radio', { name: 'Hubs' })).toHaveAttribute('aria-checked', 'true');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('shows Cancel while connecting so a stuck hub connect can be aborted', () => {
    useRrcSessionStore.getState().applyStatus('connecting', hubA, 'Slow Hub');
    render(<RrcPanel isActive />);
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
    expect(screen.getByText('Connecting…')).toBeInTheDocument();
  });

  it('defers deep-link room join until the hub session is active', async () => {
    vi.mocked(window.electronAPI.reticulum.rrc.join).mockReset();
    vi.mocked(window.electronAPI.reticulum.rrc.join).mockResolvedValue({ ok: true });
    setPendingRrcLinkJoin(hubA, 'general');
    useRrcSessionStore.getState().applyStatus('connecting', hubA, 'Hub A');
    render(<RrcPanel isActive />);

    expect(peekPendingRrcLinkJoin()).toEqual({ hubHash: hubA, room: 'general' });
    expect(window.electronAPI.reticulum.rrc.join).not.toHaveBeenCalled();

    act(() => {
      useRrcSessionStore.getState().applyStatus('active', hubA, 'Hub A');
    });

    await waitFor(() => {
      expect(window.electronAPI.reticulum.rrc.join).toHaveBeenCalledWith({
        hub_dest_hash: hubA,
        room: 'general',
        key: undefined,
      });
    });
    expect(peekPendingRrcLinkJoin()).toBeNull();
  });

  it('keeps sibling hub sessions when focusing another connected hub', () => {
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', hubA, 'Hub A');
    store.roomJoined('#lobby');
    store.setFocusedHub(hubA);
    store.applyStatus('active', hubB, 'Hub B');
    store.setFocusedHub(hubB);

    const state = useRrcSessionStore.getState();
    expect(state.focusedHubHash).toBe(hubB);
    expect(state.sessionsByHub.get(hubA)?.status).toBe('active');
    expect(state.sessionsByHub.get(hubA)?.rooms.has('#lobby')).toBe(true);
    expect(state.sessionsByHub.get(hubB)?.status).toBe('active');
  });

  it('batch-connects auto-join hubs when the sidecar becomes ready', async () => {
    vi.mocked(isReticulumSidecarRunning).mockResolvedValue(true);
    vi.mocked(isReticulumRnsLiveReady).mockResolvedValue(true);
    saveRrcHubAutoJoin([hubA, hubB]);

    render(<RrcPanel isActive />);

    await waitFor(() => {
      expect(window.electronAPI.reticulum.rrc.connect).toHaveBeenCalled();
    });
    const hashes = vi
      .mocked(window.electronAPI.reticulum.rrc.connect)
      .mock.calls.map((c) => (c[0] as { dest_hash: string }).dest_hash)
      .sort();
    expect(hashes).toEqual([hubA, hubB]);
  });

  it('does not auto-connect from panel mount while RNS live is not ready', async () => {
    vi.mocked(isReticulumSidecarRunning).mockResolvedValue(true);
    vi.mocked(isReticulumRnsLiveReady).mockResolvedValue(false);
    saveRrcHubAutoJoin([hubA]);

    render(<RrcPanel isActive />);

    await waitFor(() => {
      expect(isReticulumSidecarRunning).toHaveBeenCalled();
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(window.electronAPI.reticulum.rrc.connect).not.toHaveBeenCalled();
  });

  it('skips auto-join connect for hubs already active', async () => {
    vi.mocked(isReticulumSidecarRunning).mockResolvedValue(true);
    saveRrcHubAutoJoin([hubA]);
    useRrcSessionStore.getState().applyStatus('active', hubA, 'Hub A');

    render(<RrcPanel isActive />);

    await waitFor(() => {
      expect(isReticulumSidecarRunning).toHaveBeenCalled();
    });
    // Give the auto-connect effect a tick; it should no-op because hub A is linked.
    await new Promise((r) => setTimeout(r, 20));
    expect(window.electronAPI.reticulum.rrc.connect).not.toHaveBeenCalled();
  });

  it('Cancel disconnects a connecting hub and sets disconnect intent', async () => {
    vi.mocked(window.electronAPI.reticulum.rrc.disconnect).mockResolvedValue({ ok: true });
    useRrcSessionStore.getState().applyStatus('connecting', hubA, 'Slow Hub');
    useRrcHubStore.setState({
      hubs: new Map([
        [
          hubA,
          {
            destination_hash: hubA,
            display_name: 'Slow Hub',
            source: 'manual',
            recommended: false,
          },
        ],
      ]),
    });
    render(<RrcPanel isActive />);
    screen.getByRole('button', { name: 'Cancel' }).click();
    await waitFor(() => {
      expect(window.electronAPI.reticulum.rrc.disconnect).toHaveBeenCalledWith({
        dest_hash: hubA,
      });
    });
    expect(useRrcSessionStore.getState().sessionsByHub.has(hubA)).toBe(false);
  });

  it('resets disconnect intent when disconnect IPC fails', async () => {
    vi.mocked(window.electronAPI.reticulum.rrc.disconnect).mockResolvedValue({
      ok: false,
    });
    useRrcSessionStore.getState().applyStatus('active', hubA, 'Hub A');
    useRrcHubStore.setState({
      hubs: new Map([
        [
          hubA,
          {
            destination_hash: hubA,
            display_name: 'Hub A',
            source: 'manual',
            recommended: false,
          },
        ],
      ]),
    });
    render(<RrcPanel isActive />);
    screen.getByRole('button', { name: /Disconnect/i }).click();
    await waitFor(() => {
      expect(window.electronAPI.reticulum.rrc.disconnect).toHaveBeenCalled();
    });
    expect(useRrcSessionStore.getState().sessionsByHub.get(hubA)?.disconnectIntent).toBe(false);
    expect(useRrcSessionStore.getState().sessionsByHub.has(hubA)).toBe(true);
    expect(isRrcHubDisconnectSuppressed(hubA)).toBe(false);
  });

  it('shows clear-history confirmation and deletes on confirm', async () => {
    const user = userEvent.setup();
    useRrcSessionStore.getState().applyStatus('active', hubA, 'Hub A');
    useRrcSessionStore.getState().roomJoined('#lobby');
    useRrcSessionStore.getState().setActiveRoom('#lobby');
    useRrcSessionStore.getState().addMessage({
      id: 'm1',
      room: '#lobby',
      kind: 'msg',
      body: 'hello',
      timestamp: Date.now(),
    });
    render(<RrcPanel isActive />);
    const clearBtn = screen.getByRole('button', { name: 'Clear history' });
    expect(clearBtn).toHaveAttribute('title', 'Clear history');
    await user.click(clearBtn);
    expect(screen.getByRole('alertdialog', { name: 'Clear room history' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Delete history' }));
    await waitFor(() => {
      expect(window.electronAPI.db.deleteRrcMessagesByRoom).toHaveBeenCalledWith(hubA, 'lobby');
    });
    expect(useRrcSessionStore.getState().messages.get(`${hubA}::lobby`)).toBeUndefined();
  });

  it('shows SQLite history merged by hydrateRrcRoomMessages after mount', async () => {
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', hubA, 'Hub A');
    store.roomJoined('#lobby');
    store.setActiveRoom('#lobby');
    store.addMessage({
      id: 'live-1',
      room: '#lobby',
      kind: 'msg',
      body: 'live only',
      sender_hash: 'cccccccccccccccccccccccccccccccc',
      timestamp: 200,
    });

    render(
      <>
        <ActiveRoomMessageCountProbe />
        <RrcPanel isActive />
      </>,
    );
    await waitFor(() => {
      expect(screen.getByRole('textbox', { name: /Message or \/command/i })).toBeInTheDocument();
    });
    expect(screen.getByTestId('active-room-message-count')).toHaveTextContent('1');

    vi.mocked(window.electronAPI.db.listRrcMessages).mockResolvedValueOnce([
      {
        message_id: 'hist-1',
        hub_hash: hubA,
        room: 'lobby',
        sender_hash: null,
        nickname: 'alice',
        kind: 'msg',
        body: 'from sqlite',
        timestamp: 100,
      },
    ]);

    await act(async () => {
      await hydrateRrcRoomMessages(hubA, '#lobby', { force: true });
    });

    await waitFor(() => {
      expect(screen.getByTestId('active-room-message-count')).toHaveTextContent('2');
    });
  });

  it('Disconnect with hub auto-join does not reconnect via rrc.connect', async () => {
    vi.mocked(isReticulumSidecarRunning).mockResolvedValue(true);
    saveRrcHubAutoJoin([hubA]);
    useRrcSessionStore.getState().applyStatus('active', hubA, 'Hub A');
    useRrcHubStore.setState({
      hubs: new Map([
        [
          hubA,
          {
            destination_hash: hubA,
            display_name: 'Hub A',
            source: 'manual',
            recommended: false,
          },
        ],
      ]),
    });
    render(<RrcPanel isActive />);
    // Initial mount may attempt batch for other hubs; clear before Disconnect.
    await waitFor(() => {
      expect(isReticulumSidecarRunning).toHaveBeenCalled();
    });
    vi.mocked(window.electronAPI.reticulum.rrc.connect).mockClear();

    screen.getByRole('button', { name: /Disconnect/i }).click();
    await waitFor(() => {
      expect(window.electronAPI.reticulum.rrc.disconnect).toHaveBeenCalledWith({
        dest_hash: hubA,
      });
    });
    expect(useRrcSessionStore.getState().sessionsByHub.has(hubA)).toBe(false);
    expect(isRrcHubDisconnectSuppressed(hubA)).toBe(true);

    await new Promise((r) => setTimeout(r, 50));
    expect(window.electronAPI.reticulum.rrc.connect).not.toHaveBeenCalled();
  });

  it('opens a per-peer DM on /msg and replies with NOTICE to that peer', async () => {
    const user = userEvent.setup();
    const peerHash = 'dddddddddddddddddddddddddddddddd';
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', hubA, 'Hub A');
    store.setCapabilities({ direct_notice: true });
    store.roomJoined('#general', [{ identity_hash: peerHash, nickname: 'Alice' }]);
    store.setActiveRoom('#general');
    vi.mocked(window.electronAPI.reticulum.rrc.send).mockClear();
    vi.mocked(window.electronAPI.reticulum.rrc.send).mockResolvedValue({ ok: true });

    render(<RrcPanel isActive />);

    const composer = screen.getByRole('textbox', { name: /Message or \/command/i });
    await user.clear(composer);
    await user.type(composer, '/msg Alice first whisper');
    await user.click(screen.getByRole('button', { name: 'Send' }));

    await waitFor(() => {
      expect(window.electronAPI.reticulum.rrc.send).toHaveBeenCalledWith({
        hub_dest_hash: hubA,
        body: 'first whisper',
        type: 'notice',
        dst_hash: peerHash,
      });
    });
    expect(useRrcSessionStore.getState().activeRoom).toBe(`@${peerHash}`);
    expect(useRrcSessionStore.getState().rooms.has(`@${peerHash}`)).toBe(true);

    const whisperKey = useRrcSessionStore.getState().roomMessageKey(`@${peerHash}`);
    const outbound = useRrcSessionStore
      .getState()
      .messages.get(whisperKey ?? '')
      ?.find((m) => m.body === 'first whisper');
    expect(outbound).toMatchObject({
      kind: 'msg',
      body: 'first whisper',
      dst_hash: peerHash,
      room: `@${peerHash}`,
    });
    expect(outbound?.body).not.toContain('→');

    // Sidebar + header show peer nick, not the @hash key.
    expect(screen.getByRole('button', { name: 'Open room Alice' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Alice' })).toBeInTheDocument();

    vi.mocked(window.electronAPI.reticulum.rrc.send).mockClear();
    const whisperComposer = screen.getByRole('textbox', { name: /Reply to Alice/i });
    await user.clear(whisperComposer);
    await user.type(whisperComposer, 'second whisper');
    await user.click(screen.getByRole('button', { name: 'Send' }));

    await waitFor(() => {
      expect(window.electronAPI.reticulum.rrc.send).toHaveBeenCalledWith({
        hub_dest_hash: hubA,
        body: 'second whisper',
        type: 'notice',
        dst_hash: peerHash,
      });
    });
  });

  describe('DM wire ids', () => {
    const peerHash = 'dddddddddddddddddddddddddddddddd';

    it('stores an outbound DM line under the id the sidecar sent', async () => {
      const user = userEvent.setup();
      const store = useRrcSessionStore.getState();
      store.applyStatus('active', hubA, 'Hub A');
      store.setCapabilities({ direct_notice: true });
      store.openDm({ identity_hash: peerHash, nickname: 'Alice' }, hubA);
      store.setActiveRoom(`@${peerHash}`);
      vi.mocked(window.electronAPI.reticulum.rrc.send).mockResolvedValue({
        ok: true,
        id: '4444444444444444',
      });

      render(<RrcPanel isActive />);
      const composer = screen.getByRole('textbox', { name: /Reply to Alice/i });
      await user.type(composer, 'hello');
      await user.click(screen.getByRole('button', { name: 'Send' }));

      await waitFor(() => {
        const key = useRrcSessionStore.getState().roomMessageKey(`@${peerHash}`) ?? '';
        expect(useRrcSessionStore.getState().messages.get(key)).toContainEqual(
          expect.objectContaining({ id: '4444444444444444', body: 'hello' }),
        );
      });
    });

    it('stores a /msg line under the id the sidecar sent', async () => {
      const user = userEvent.setup();
      const store = useRrcSessionStore.getState();
      store.applyStatus('active', hubA, 'Hub A');
      store.setCapabilities({ direct_notice: true });
      store.roomJoined('#general', [{ identity_hash: peerHash, nickname: 'Alice' }]);
      store.setActiveRoom('#general');
      vi.mocked(window.electronAPI.reticulum.rrc.send).mockResolvedValue({
        ok: true,
        id: '5555555555555555',
      });

      render(<RrcPanel isActive />);
      const composer = screen.getByRole('textbox', { name: /Message or \/command/i });
      await user.clear(composer);
      await user.type(composer, '/msg Alice hi there');
      await user.click(screen.getByRole('button', { name: 'Send' }));

      await waitFor(() => {
        const key = useRrcSessionStore.getState().roomMessageKey(`@${peerHash}`) ?? '';
        const stored = useRrcSessionStore
          .getState()
          .messages.get(key)
          ?.find((m) => m.id === '5555555555555555');
        expect(stored?.body).toBe('hi there');
      });
    });
  });

  it('clears the room composer after a successful /msg opens the DM', async () => {
    const user = userEvent.setup();
    const peerHash = 'dddddddddddddddddddddddddddddddd';
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', hubA, 'Hub A');
    store.setCapabilities({ direct_notice: true });
    store.roomJoined('#general', []);
    store.setActiveRoom('#general');

    render(<RrcPanel isActive />);

    await user.type(
      screen.getByRole('textbox', { name: /Message or \/command/i }),
      `/msg ${peerHash} hello`,
    );
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => {
      expect(useRrcSessionStore.getState().activeRoom).toBe(`@${peerHash}`);
    });

    await user.click(screen.getByRole('button', { name: 'Open room #general' }));
    expect(screen.getByRole('textbox', { name: /Message or \/command/i })).toHaveValue('');
    expect(loadDraftsInitial('reticulum')[`rrc:${hubA}:#general`]).toBeUndefined();
  });

  it('keeps the /msg text in the room composer when the hub refuses the notice', async () => {
    const user = userEvent.setup();
    const peerHash = 'dddddddddddddddddddddddddddddddd';
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', hubA, 'Hub A');
    store.setCapabilities({ direct_notice: true });
    store.roomJoined('#general', []);
    store.setActiveRoom('#general');
    vi.mocked(window.electronAPI.reticulum.rrc.send).mockResolvedValue({
      ok: false,
      error: 'notice rejected by hub',
    });

    render(<RrcPanel isActive />);

    const composer = screen.getByRole('textbox', { name: /Message or \/command/i });
    await user.type(composer, `/msg ${peerHash} hello`);
    await user.click(screen.getByRole('button', { name: 'Send' }));

    await waitFor(() => {
      expect(window.electronAPI.reticulum.rrc.send).toHaveBeenCalledWith({
        hub_dest_hash: hubA,
        body: 'hello',
        type: 'notice',
        dst_hash: peerHash,
      });
    });
    expect(useRrcSessionStore.getState().activeRoom).toBe('#general');
    expect(useRrcSessionStore.getState().rooms.has(`@${peerHash}`)).toBe(false);
    await waitFor(() => {
      expect(composer).toHaveValue(`/msg ${peerHash} hello`);
    });
    // Shown once, under the composer, not again in the panel banner.
    expect(screen.getByRole('alert')).toHaveTextContent('notice rejected by hub');
    expect(screen.getAllByText('notice rejected by hub')).toHaveLength(1);
  });

  // The RRC read mark is a stamped time, so Catch up "since last read" asks saved history by
  // stamp: a line stamped before the mark stays out even when it was saved here after it.
  it('catches up on saved room history by the stamped read mark', async () => {
    const now = Date.now();
    const mark = now - 60_000;
    savePersistedRrcLastRead({ [rrcReadKey(hubA, '#general')]: mark });
    const saved = [
      { id: 1, at: mark - 10_000, receivedAt: now - 5_000, sender: 'Ann', body: 'Read earlier' },
      { id: 2, at: mark + 10_000, receivedAt: mark + 11_000, sender: 'Ben', body: 'New line' },
    ];
    // Stands in for the main-process query: range and `order` follow the key the request asks for.
    vi.mocked(window.electronAPI.ai.getHistory).mockImplementationOnce((query) => {
      const key = (row: (typeof saved)[number]) => (query.byArrival ? row.receivedAt : row.at);
      return Promise.resolve(
        saved
          .filter((row) => key(row) >= query.sinceMs && key(row) <= query.untilMs)
          .map(({ receivedAt, ...row }) => (query.byArrival ? { ...row, order: receivedAt } : row)),
      );
    });
    vi.mocked(window.electronAPI.ai.summarize).mockClear();
    useAiSummaryStore.getState().setStatus({
      ...(await window.electronAPI.ai.getStatus()),
      enabled: true,
      engine: 'local',
      model: 'test',
      baseUrl: 'http://127.0.0.1:1234',
    });
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', hubA, 'Hub A');
    store.roomJoined('#general', []);
    store.setActiveRoom('#general');
    const user = userEvent.setup();
    const { unmount } = render(<RrcPanel isActive />);
    try {
      await user.click(screen.getByRole('button', { name: 'Catch up' }));
      await waitFor(() => {
        expect(window.electronAPI.ai.summarize).toHaveBeenCalledOnce();
      });
      expect(window.electronAPI.ai.getHistory).toHaveBeenCalledWith(
        expect.objectContaining({ surface: 'rrc', hubHash: hubA, room: '#general', sinceMs: mark }),
      );
      expect(vi.mocked(window.electronAPI.ai.getHistory).mock.calls[0]?.[0].byArrival).toBe(
        undefined,
      );
      const request = vi.mocked(window.electronAPI.ai.summarize).mock.calls[0][0];
      expect(request.messages.map((message) => message.body)).toEqual(['New line']);
    } finally {
      unmount();
      disposeAiSummaries();
      useAiSummaryStore.setState({ status: null, cachedEnabled: false });
      savePersistedRrcLastRead({});
    }
  });

  it('shows why a /msg failed when the user switched rooms while it was sending', async () => {
    const user = userEvent.setup();
    const peerHash = 'dddddddddddddddddddddddddddddddd';
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', hubA, 'Hub A');
    store.setCapabilities({ direct_notice: true });
    store.roomJoined('#general', []);
    store.roomJoined('#lobby', []);
    store.setActiveRoom('#general');
    let finishSend: (res: { ok: boolean; error?: string }) => void = () => {};
    vi.mocked(window.electronAPI.reticulum.rrc.send).mockImplementation(
      () =>
        new Promise((resolve) => {
          finishSend = resolve;
        }),
    );

    render(<RrcPanel isActive />);

    await user.type(
      screen.getByRole('textbox', { name: /Message or \/command/i }),
      `/msg ${peerHash} hello`,
    );
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => {
      expect(window.electronAPI.reticulum.rrc.send).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'notice', dst_hash: peerHash }),
      );
    });

    await user.click(screen.getByRole('button', { name: 'Open room #lobby' }));
    await act(async () => {
      finishSend({ ok: false, error: 'notice rejected by hub' });
      await Promise.resolve();
    });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Open room #general' }));
    expect(screen.getByRole('textbox', { name: /Message or \/command/i })).toHaveValue(
      `/msg ${peerHash} hello`,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('notice rejected by hub');
  });

  it('keeps the /msg text in the room composer when the target cannot be resolved', async () => {
    const user = userEvent.setup();
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', hubA, 'Hub A');
    store.setCapabilities({ direct_notice: true });
    store.roomJoined('#general', []);
    store.setActiveRoom('#general');

    render(<RrcPanel isActive />);

    const composer = screen.getByRole('textbox', { name: /Message or \/command/i });
    await user.type(composer, '/msg Nobody hello');
    await user.click(screen.getByRole('button', { name: 'Send' }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Could not resolve /msg target to a full identity hash.',
      );
    });
    expect(composer).toHaveValue('/msg Nobody hello');
    expect(window.electronAPI.reticulum.rrc.send).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'notice' }),
    );
  });

  it('keeps separate DM tabs when whispering two peers', async () => {
    const user = userEvent.setup();
    const aliceHash = 'dddddddddddddddddddddddddddddddd';
    const bobHash = 'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee';
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', hubA, 'Hub A');
    store.setCapabilities({ direct_notice: true });
    store.roomJoined('#general', [
      { identity_hash: aliceHash, nickname: 'Alice' },
      { identity_hash: bobHash, nickname: 'Bob' },
    ]);
    store.setActiveRoom('#general');
    vi.mocked(window.electronAPI.reticulum.rrc.send).mockResolvedValue({ ok: true });

    render(<RrcPanel isActive />);

    const composer = screen.getByRole('textbox', { name: /Message or \/command/i });
    await user.clear(composer);
    await user.type(composer, '/msg Alice hello Alice');
    await user.click(screen.getByRole('button', { name: 'Send' }));

    await waitFor(() => {
      expect(useRrcSessionStore.getState().activeRoom).toBe(`@${aliceHash}`);
    });

    // Inbound-style open of Bob's DM must not replace Alice's tab.
    useRrcSessionStore.getState().openDm({ identity_hash: bobHash, nickname: 'Bob' }, hubA, {
      focus: false,
    });
    expect(useRrcSessionStore.getState().rooms.has(`@${aliceHash}`)).toBe(true);
    expect(useRrcSessionStore.getState().rooms.has(`@${bobHash}`)).toBe(true);
    expect(useRrcSessionStore.getState().activeRoom).toBe(`@${aliceHash}`);

    vi.mocked(window.electronAPI.reticulum.rrc.send).mockClear();
    const whisperComposer = screen.getByRole('textbox', { name: /Reply to Alice/i });
    await user.clear(whisperComposer);
    await user.type(whisperComposer, 'still Alice');
    await user.click(screen.getByRole('button', { name: 'Send' }));

    await waitFor(() => {
      expect(window.electronAPI.reticulum.rrc.send).toHaveBeenCalledWith({
        hub_dest_hash: hubA,
        body: 'still Alice',
        type: 'notice',
        dst_hash: aliceHash,
      });
    });
  });

  it('leaves a DM locally without hub PART and keeps history', async () => {
    const user = userEvent.setup();
    const peerHash = 'dddddddddddddddddddddddddddddddd';
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', hubA, 'Hub A');
    store.setCapabilities({ direct_notice: true });
    store.roomJoined('#general', [{ identity_hash: peerHash, nickname: 'Alice' }]);
    store.openDm({ identity_hash: peerHash, nickname: 'Alice' }, hubA, { focus: true });
    store.addMessage({
      id: 'keep-me',
      room: `@${peerHash}`,
      kind: 'msg',
      body: 'saved',
      timestamp: 1,
      dst_hash: peerHash,
    });
    vi.mocked(window.electronAPI.reticulum.rrc.part).mockClear();

    render(<RrcPanel isActive />);
    await user.click(screen.getByRole('button', { name: /Leave room/i }));

    await waitFor(() => {
      expect(useRrcSessionStore.getState().rooms.has(`@${peerHash}`)).toBe(false);
    });
    expect(window.electronAPI.reticulum.rrc.part).not.toHaveBeenCalled();
    expect(loadRrcOpenDms(hubA)).toEqual([]);
    const key = useRrcSessionStore.getState().roomMessageKey(`@${peerHash}`, hubA);
    expect(useRrcSessionStore.getState().messages.get(key ?? '')?.[0]?.body).toBe('saved');
  });

  it('restores open DMs from localStorage when the hub becomes active', async () => {
    const peerHash = 'dddddddddddddddddddddddddddddddd';
    upsertRrcOpenDm(hubA, { identity_hash: peerHash, nickname: 'Alice' });
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', hubA, 'Hub A');
    store.setCapabilities({ direct_notice: true });
    store.roomJoined('#general');

    render(<RrcPanel isActive />);

    await waitFor(() => {
      expect(useRrcSessionStore.getState().rooms.has(`@${peerHash}`)).toBe(true);
    });
    expect(screen.getByRole('button', { name: 'Open room Alice' })).toBeInTheDocument();
    // Restore must not steal focus from the active channel.
    expect(useRrcSessionStore.getState().activeRoom).toBe('#general');
  });

  it('does not hub-JOIN an @hash DM room name', async () => {
    const user = userEvent.setup();
    const peerHash = 'dddddddddddddddddddddddddddddddd';
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', hubA, 'Hub A');
    store.setCapabilities({ direct_notice: true });
    store.openDm({ identity_hash: peerHash, nickname: 'Alice' }, hubA, { focus: false });
    store.setActiveRoom('#general');
    vi.mocked(window.electronAPI.reticulum.rrc.join).mockClear();

    render(<RrcPanel isActive />);

    const composer = screen.getByRole('textbox', { name: /Message or \/command/i });
    await user.clear(composer);
    await user.type(composer, `/join @${peerHash}`);
    await user.click(screen.getByRole('button', { name: 'Send' }));

    await waitFor(() => {
      expect(useRrcSessionStore.getState().activeRoom).toBe(`@${peerHash}`);
    });
    expect(window.electronAPI.reticulum.rrc.join).not.toHaveBeenCalled();
  });

  it('does not issue /who for an open DM room', async () => {
    const peerHash = 'dddddddddddddddddddddddddddddddd';
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', hubA, 'Hub A');
    store.setCapabilities({ direct_notice: true });
    store.roomJoined('#general');
    store.openDm({ identity_hash: peerHash, nickname: 'Alice' }, hubA, { focus: true });
    vi.mocked(window.electronAPI.reticulum.rrc.send).mockClear();

    render(<RrcPanel isActive />);

    await waitFor(() => {
      expect(useRrcSessionStore.getState().rooms.has(`@${peerHash}`)).toBe(true);
    });
    // Allow the joined-room /who effect to run.
    await new Promise((r) => setTimeout(r, 30));
    const whoCalls = vi.mocked(window.electronAPI.reticulum.rrc.send).mock.calls.filter((args) => {
      const body = (args[0] as { body?: string } | undefined)?.body;
      return typeof body === 'string' && body.startsWith('/who');
    });
    expect(whoCalls.every((args) => !(args[0] as { room?: string }).room?.startsWith('@'))).toBe(
      true,
    );
    expect(whoCalls.some((args) => (args[0] as { room?: string }).room === `@${peerHash}`)).toBe(
      false,
    );
    expect(whoCalls.some((args) => (args[0] as { body?: string }).body === '/who general')).toBe(
      true,
    );
    expect(
      whoCalls.every((args) => {
        const room = (args[0] as { room?: string }).room;
        return room === 'general' || room === '#general';
      }),
    ).toBe(true);
  });

  it('labels hash-only roster members with nicks seen in the transcript', async () => {
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', hubA, 'Hub A');
    store.roomJoined('general', [
      { identity_hash: 'cccccccccccccccccccccccccccccccc', nickname: null },
    ]);
    store.setActiveRoom('general');
    store.addMessage(
      {
        id: 'm1',
        room: 'general',
        kind: 'msg',
        body: 'hi',
        sender_hash: 'cccccccccccccccccccccccccccccccc',
        nickname: 'Alice',
        timestamp: Date.now(),
      },
      { hubDestHash: hubA },
    );

    render(<RrcPanel isActive />);
    expect(await screen.findByRole('button', { name: /Alice/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /cccccccc/ })).toBeNull();
  });

  it('labels a roster member from a nick learned in another room of the same hub', async () => {
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', hubA, 'Hub A');
    store.roomJoined('lobby');
    store.addMessage(
      {
        id: 'm1',
        room: 'lobby',
        kind: 'msg',
        body: 'hi',
        sender_hash: 'cccccccccccccccccccccccccccccccc',
        nickname: 'Alice',
        timestamp: Date.now(),
      },
      { hubDestHash: hubA },
    );
    store.roomJoined('general', [
      { identity_hash: 'cccccccccccccccccccccccccccccccc', nickname: null },
    ]);
    store.setActiveRoom('general');

    render(<RrcPanel isActive />);
    expect(await screen.findByRole('button', { name: /Alice/ })).toBeInTheDocument();
  });

  it('labels a roster member from the SQLite nick cache with no transcript', async () => {
    vi.mocked(window.electronAPI.db.listRrcNicks).mockResolvedValue([
      { identity_hash: 'cccccccccccccccccccccccccccccccc', nickname: 'Alice', last_seen: 1 },
    ]);
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', hubA, 'Hub A');
    store.roomJoined('general', [
      { identity_hash: 'cccccccccccccccccccccccccccccccc', nickname: null },
    ]);
    store.setActiveRoom('general');

    render(<RrcPanel isActive />);
    expect(await screen.findByRole('button', { name: /Alice/ })).toBeInTheDocument();
  });

  it('notes a dropped hub reply when a forced /who never answers', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const store = useRrcSessionStore.getState();
      store.applyStatus('active', hubA, 'Hub A');
      store.roomJoined('general', [
        { identity_hash: 'cccccccccccccccccccccccccccccccc', nickname: 'Alice' },
      ]);
      store.setActiveRoom('general');

      render(<RrcPanel isActive />);
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      await user.click(screen.getByRole('button', { name: 'Refresh members (/who)' }));
      await waitFor(() => {
        expect(
          whoSendCalls().some((args) => (args[0] as { body?: string }).body === '/who general'),
        ).toBe(true);
      });

      await act(async () => {
        await vi.advanceTimersByTimeAsync(RRC_WHO_REPLY_TIMEOUT_MS + 100);
      });
      await waitFor(() => {
        const messages = selectRrcActiveRoomMessages(useRrcSessionStore.getState());
        expect(messages.some((m) => m.body.startsWith('No member list from the hub'))).toBe(true);
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('notes a dropped auto /who even when join-info seeded self into the roster', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const selfHash = 'dddddddddddddddddddddddddddddddd';
      const store = useRrcSessionStore.getState();
      store.applyStatus('active', hubA, 'Hub A');
      // Mimic join-info seeding self while the hub silently drops the full /who reply.
      store.roomJoined('general', [{ identity_hash: selfHash, nickname: 'Me' }]);
      store.setActiveRoom('general');
      vi.mocked(window.electronAPI.reticulum.rrc.send).mockClear();

      render(<RrcPanel isActive />);
      // Pending is set synchronously before send; assert it in the same waitFor so a
      // follow-up expect cannot race a clear under CI load after the send is visible.
      await waitFor(() => {
        expect(whoSendCalls()).toHaveLength(1);
        expect(useRrcSessionStore.getState().hasWhoReplyPending('general', hubA)).toBe(true);
      });
      expect(useRrcSessionStore.getState().rooms.get('general')?.members?.length).toBeGreaterThan(
        0,
      );

      await act(async () => {
        await vi.advanceTimersByTimeAsync(RRC_WHO_REPLY_TIMEOUT_MS + 100);
      });
      await waitFor(() => {
        const messages = selectRrcActiveRoomMessages(useRrcSessionStore.getState());
        expect(messages.some((m) => m.body.startsWith('No member list from the hub'))).toBe(true);
      });
      expect(useRrcSessionStore.getState().hasWhoReplyPending('general', hubA)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('still records whoReplyMissing for hub A after focusing hub B before timeout', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const store = useRrcSessionStore.getState();
      store.applyStatus('active', hubA, 'Hub A');
      store.roomJoined('general', undefined, hubA);
      store.setFocusedHub(hubA);
      store.setActiveRoom('general', hubA);
      vi.mocked(window.electronAPI.reticulum.rrc.send).mockReset();
      vi.mocked(window.electronAPI.reticulum.rrc.send).mockResolvedValue({ ok: true });

      render(<RrcPanel isActive />);
      // Pending is set synchronously before send; assert it in the same waitFor so a
      // follow-up expect cannot race a clear under CI load after the send is visible.
      await waitFor(() => {
        expect(whoSendCalls()).toHaveLength(1);
        expect(whoSendCalls()[0]?.[0]).toMatchObject({
          hub_dest_hash: hubA,
          body: '/who general',
        });
        expect(useRrcSessionStore.getState().hasWhoReplyPending('general', hubA)).toBe(true);
      });

      // Focus another active hub before the watchdog fires — must not skip hub A.
      act(() => {
        store.applyStatus('active', hubB, 'Hub B');
        store.roomJoined('lobby', undefined, hubB);
        store.setFocusedHub(hubB);
      });
      expect(useRrcSessionStore.getState().hubDestHash).toBe(hubB);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(RRC_WHO_REPLY_TIMEOUT_MS + 100);
      });
      expect(useRrcSessionStore.getState().hasWhoReplyPending('general', hubA)).toBe(false);
      const key = useRrcSessionStore.getState().roomMessageKey('general', hubA);
      const messages = key ? (useRrcSessionStore.getState().messages.get(key) ?? []) : [];
      expect(messages.some((m) => m.body.startsWith('No member list from the hub'))).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not add whoReplyMissing after a parsed empty /who clears pending', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const store = useRrcSessionStore.getState();
      store.applyStatus('active', hubA, 'Hub A');
      store.roomJoined('general');
      store.setActiveRoom('general');
      vi.mocked(window.electronAPI.reticulum.rrc.send).mockClear();

      render(<RrcPanel isActive />);
      // Pending is set synchronously before send; assert it in the same waitFor so a
      // follow-up expect cannot race a clear under CI load after the send is visible.
      await waitFor(() => {
        expect(whoSendCalls()).toHaveLength(1);
        expect(useRrcSessionStore.getState().hasWhoReplyPending('general', hubA)).toBe(true);
      });

      // Hub replied with an empty roster — pending must clear so the watchdog is quiet.
      applyRrcWhoInboundNotice(
        'members in general: (none)',
        useRrcSessionStore.getState().sessionsByHub.get(hubA)?.rooms.keys() ?? [],
        {
          hubDestHash: hubA,
          mergeRoomMembers: (room, members, mode, hubHash) => {
            useRrcSessionStore.getState().mergeRoomMembers(room, members, mode, hubHash);
          },
          consumeWhoTranscriptSlot: (room, hubHash) =>
            useRrcSessionStore.getState().consumeWhoTranscriptSlot(room, hubHash),
          clearWhoReplyPending: (room, hubHash) => {
            useRrcSessionStore.getState().clearWhoReplyPending(room, hubHash);
          },
        },
      );
      expect(useRrcSessionStore.getState().hasWhoReplyPending('general', hubA)).toBe(false);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(RRC_WHO_REPLY_TIMEOUT_MS + 100);
      });
      const messages = selectRrcActiveRoomMessages(useRrcSessionStore.getState());
      expect(messages.some((m) => m.body.startsWith('No member list from the hub'))).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not re-send /who or reconnect when remounting a populated roster', async () => {
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', hubA, 'Hub A');
    store.roomJoined('general', [
      { identity_hash: 'cccccccccccccccccccccccccccccccc', nickname: 'Alice' },
    ]);
    store.setActiveRoom('general');
    vi.mocked(window.electronAPI.reticulum.rrc.send).mockClear();
    vi.mocked(window.electronAPI.reticulum.rrc.connect).mockClear();
    vi.mocked(window.electronAPI.reticulum.rrc.disconnect).mockClear();

    const { unmount } = render(<RrcPanel isActive />);
    await waitFor(() => {
      expect(whoSendCalls()).toHaveLength(1);
    });
    expect(window.electronAPI.reticulum.rrc.connect).not.toHaveBeenCalled();
    expect(window.electronAPI.reticulum.rrc.disconnect).not.toHaveBeenCalled();

    unmount();
    vi.mocked(window.electronAPI.reticulum.rrc.send).mockClear();
    vi.mocked(window.electronAPI.reticulum.rrc.connect).mockClear();
    vi.mocked(window.electronAPI.reticulum.rrc.disconnect).mockClear();

    render(<RrcPanel isActive />);
    await new Promise((r) => setTimeout(r, 40));
    expect(whoSendCalls()).toHaveLength(0);
    expect(window.electronAPI.reticulum.rrc.connect).not.toHaveBeenCalled();
    expect(window.electronAPI.reticulum.rrc.disconnect).not.toHaveBeenCalled();
  });

  it('does not re-send /who when isActive toggles on a still-mounted panel', async () => {
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', hubA, 'Hub A');
    store.roomJoined('general', [
      { identity_hash: 'cccccccccccccccccccccccccccccccc', nickname: 'Alice' },
    ]);
    store.setActiveRoom('general');
    vi.mocked(window.electronAPI.reticulum.rrc.send).mockClear();
    vi.mocked(window.electronAPI.reticulum.rrc.connect).mockClear();
    vi.mocked(window.electronAPI.reticulum.rrc.disconnect).mockClear();

    const { rerender } = render(<RrcPanel isActive={false} />);
    await waitFor(() => {
      expect(whoSendCalls()).toHaveLength(1);
    });
    vi.mocked(window.electronAPI.reticulum.rrc.send).mockClear();
    rerender(<RrcPanel isActive />);
    await new Promise((r) => setTimeout(r, 40));
    expect(whoSendCalls()).toHaveLength(0);
    expect(window.electronAPI.reticulum.rrc.connect).not.toHaveBeenCalled();
    expect(window.electronAPI.reticulum.rrc.disconnect).not.toHaveBeenCalled();
  });

  it('counts selected-room messages as unread while the compact layout shows the room list', () => {
    const original = Object.getOwnPropertyDescriptor(window, 'matchMedia');
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: vi.fn((query: string) => ({
        media: query,
        matches: query === '(max-width: 767px)' || query === '(max-width: 1279px)',
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    });
    try {
      const store = useRrcSessionStore.getState();
      store.applyStatus('active', hubA, 'Hub A');
      store.roomJoined('#lobby');
      store.setActiveRoom('#lobby');
      render(<RrcPanel isActive />);
      // Compact windows open on the room list, so #lobby is selected but not on screen.
      expect(useRrcSessionStore.getState().rrcPanelFocused).toBe(false);
      act(() => {
        store.addMessage(
          {
            id: 'arrived-behind-the-list',
            room: '#lobby',
            kind: 'msg',
            body: 'Arrived while the room list was showing',
            sender_hash: 'dddddddddddddddddddddddddddddddd',
            timestamp: Date.now(),
          },
          { bumpUnread: true },
        );
      });
      expect(useRrcSessionStore.getState().totalUnread()).toBe(1);
    } finally {
      if (original) Object.defineProperty(window, 'matchMedia', original);
      else Reflect.deleteProperty(window, 'matchMedia');
    }
  });

  it('waits for fresh history when reconnecting the same room', async () => {
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', hubA, 'Hub A');
    store.roomJoined('#lobby');
    store.setActiveRoom('#lobby');
    render(<RrcPanel isActive />);
    await waitFor(() => {
      expect(useRrcSessionStore.getState().rrcReadingLatest).toBe(true);
    });
    let release!: () => void;
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.mocked(window.electronAPI.db.listRrcMessages).mockClear();
    vi.mocked(window.electronAPI.db.listRrcMessages).mockImplementationOnce(async () => {
      await wait;
      return [];
    });
    act(() => {
      store.applyStatus('disconnected', hubA);
      store.applyStatus('active', hubA, 'Hub A');
      store.roomJoined('#lobby');
      store.setActiveRoom('#lobby');
    });
    await waitFor(() => {
      expect(window.electronAPI.db.listRrcMessages).toHaveBeenCalledOnce();
    });
    expect(useRrcSessionStore.getState().rrcReadingLatest).toBe(false);
    act(() => {
      store.addMessage(
        {
          id: 'during-reconnect',
          room: '#lobby',
          kind: 'msg',
          body: 'Unread during hydration',
          timestamp: Date.now(),
          sender_hash: 'dd'.repeat(16),
        },
        { bumpUnread: true },
      );
    });
    expect(useRrcSessionStore.getState().unreadByRoom.get('lobby')).toBe(1);
    await act(async () => {
      release();
      await wait;
    });
  });

  it('keeps selected-room messages unread while blurred and clears them on return', async () => {
    const hasFocus = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', hubA, 'Hub A');
    store.roomJoined('#lobby');
    store.setActiveRoom('#lobby');
    render(<RrcPanel isActive />);
    const stream = await screen.findByTestId('rrc-message-stream');
    Object.defineProperty(stream, 'scrollHeight', { value: 400, configurable: true });
    Object.defineProperty(stream, 'clientHeight', { value: 400, configurable: true });
    Object.defineProperty(stream, 'scrollTop', { value: 0, writable: true, configurable: true });

    act(() => {
      hasFocus.mockReturnValue(false);
      window.dispatchEvent(new Event('blur'));
      store.addMessage(
        {
          id: 'blurred-room-message',
          room: '#lobby',
          kind: 'msg',
          body: 'Arrived while working in another app',
          sender_hash: 'dddddddddddddddddddddddddddddddd',
          timestamp: Date.now(),
        },
        { bumpUnread: true },
      );
    });
    expect(useRrcSessionStore.getState().totalUnread()).toBe(1);
    expect(useRrcSessionStore.getState().rrcPanelFocused).toBe(true);

    act(() => {
      hasFocus.mockReturnValue(true);
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() => {
      expect(useRrcSessionStore.getState().totalUnread()).toBe(0);
    });
  });

  it('clears unread when returning to pinned active room after traffic while away', async () => {
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', hubA, 'Hub A');
    store.roomJoined('#lobby');
    store.setActiveRoom('#lobby');
    store.addMessage(
      {
        id: 'seed',
        room: '#lobby',
        kind: 'msg',
        body: 'seed',
        sender_hash: 'cccccccccccccccccccccccccccccccc',
        timestamp: 1,
      },
      { bumpUnread: false },
    );

    const { rerender } = render(<RrcPanel isActive />);
    await waitFor(() => {
      expect(screen.getByTestId('rrc-message-stream')).toBeInTheDocument();
    });

    const stream = screen.getByTestId('rrc-message-stream');
    Object.defineProperty(stream, 'scrollHeight', { value: 400, configurable: true });
    Object.defineProperty(stream, 'clientHeight', { value: 400, configurable: true });
    Object.defineProperty(stream, 'scrollTop', {
      value: 0,
      writable: true,
      configurable: true,
    });

    rerender(<RrcPanel isActive={false} />);

    useRrcSessionStore.getState().setRrcPanelFocused(false);
    useRrcSessionStore.getState().addMessage(
      {
        id: 'away-1',
        room: '#lobby',
        kind: 'msg',
        body: 'while away',
        sender_hash: 'dddddddddddddddddddddddddddddddd',
        timestamp: 2,
      },
      { bumpUnread: true },
    );
    expect(useRrcSessionStore.getState().totalUnread()).toBe(1);

    rerender(<RrcPanel isActive />);

    await waitFor(() => {
      expect(useRrcSessionStore.getState().totalUnread()).toBe(0);
    });
  });

  it('sends one hub-global /who for an empty joined roster', async () => {
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', hubA, 'Hub A');
    store.roomJoined('general');
    store.setActiveRoom('general');
    vi.mocked(window.electronAPI.reticulum.rrc.send).mockClear();

    render(<RrcPanel isActive />);
    await waitFor(() => {
      expect(whoSendCalls()).toHaveLength(1);
    });
    expect(whoSendCalls()[0]?.[0]).toEqual({
      hub_dest_hash: hubA,
      room: 'general',
      body: '/who general',
      type: 'msg',
    });
  });

  it('sends one /who per empty joined room and none after remount', async () => {
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', hubA, 'Hub A');
    store.roomJoined('general');
    store.roomJoined('lobby');
    store.setActiveRoom('general');
    vi.mocked(window.electronAPI.reticulum.rrc.send).mockClear();

    const { unmount } = render(<RrcPanel isActive />);
    await waitFor(() => {
      expect(whoSendCalls()).toHaveLength(2);
    });
    const bodies = whoSendCalls()
      .map((args) => (args[0] as { body: string }).body)
      .sort();
    expect(bodies).toEqual(['/who general', '/who lobby']);

    unmount();
    vi.mocked(window.electronAPI.reticulum.rrc.send).mockClear();
    render(<RrcPanel isActive />);
    await new Promise((r) => setTimeout(r, 40));
    expect(whoSendCalls()).toHaveLength(0);
  });

  it('does not force /who when /join targets an already-joined room', async () => {
    const user = userEvent.setup();
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', hubA, 'Hub A');
    store.roomJoined('general', [
      { identity_hash: 'cccccccccccccccccccccccccccccccc', nickname: 'Alice' },
    ]);
    store.setActiveRoom('[hub]');
    vi.mocked(window.electronAPI.reticulum.rrc.send).mockClear();
    vi.mocked(window.electronAPI.reticulum.rrc.join).mockClear();

    render(<RrcPanel isActive />);
    await waitFor(() => {
      expect(whoSendCalls()).toHaveLength(1);
    });
    vi.mocked(window.electronAPI.reticulum.rrc.send).mockClear();

    const composer = screen.getByRole('textbox', { name: /Message or \/command/i });
    await user.clear(composer);
    await user.type(composer, '/join general');
    await user.click(screen.getByRole('button', { name: 'Send' }));

    await waitFor(() => {
      expect(useRrcSessionStore.getState().activeRoom).toBe('general');
    });
    expect(window.electronAPI.reticulum.rrc.join).not.toHaveBeenCalled();
    expect(whoSendCalls()).toHaveLength(0);
  });

  it('still sends /who from the nicklist refresh button', async () => {
    const user = userEvent.setup();
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', hubA, 'Hub A');
    store.roomJoined('general', [
      { identity_hash: 'cccccccccccccccccccccccccccccccc', nickname: 'Alice' },
    ]);
    store.setActiveRoom('general');
    vi.mocked(window.electronAPI.reticulum.rrc.send).mockClear();

    render(<RrcPanel isActive />);
    await waitFor(() => {
      expect(whoSendCalls()).toHaveLength(1);
    });
    vi.mocked(window.electronAPI.reticulum.rrc.send).mockClear();

    await user.click(screen.getByRole('button', { name: 'Refresh members (/who)' }));
    await waitFor(() => {
      expect(whoSendCalls()).toHaveLength(1);
    });
    expect(whoSendCalls()[0]?.[0]).toEqual({
      hub_dest_hash: hubA,
      room: 'general',
      body: '/who general',
      type: 'msg',
    });
  });

  it('still sends hub /who after /nick', async () => {
    const user = userEvent.setup();
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', hubA, 'Hub A');
    store.roomJoined('general', [
      { identity_hash: 'cccccccccccccccccccccccccccccccc', nickname: 'Alice' },
    ]);
    store.setActiveRoom('general');
    vi.mocked(window.electronAPI.reticulum.rrc.send).mockClear();

    render(<RrcPanel isActive />);
    const composer = screen.getByRole('textbox', { name: /Message or \/command/i });
    await user.clear(composer);
    await user.type(composer, '/nick NewNick');
    await user.click(screen.getByRole('button', { name: 'Send' }));

    await waitFor(() => {
      expect(window.electronAPI.reticulum.rrc.setNickname).toHaveBeenCalled();
    });
    await waitFor(() => {
      expect(
        whoSendCalls().some((args) => (args[0] as { body?: string }).body === '/who general'),
      ).toBe(true);
    });
  });

  it('allows auto /who again after part then rejoin', async () => {
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', hubA, 'Hub A');
    store.roomJoined('general');
    store.setActiveRoom('general');
    vi.mocked(window.electronAPI.reticulum.rrc.send).mockClear();

    render(<RrcPanel isActive />);
    await waitFor(() => {
      expect(whoSendCalls()).toHaveLength(1);
    });

    vi.mocked(window.electronAPI.reticulum.rrc.send).mockClear();
    store.roomParted('general');
    store.roomJoined('general');
    await waitFor(() => {
      expect(whoSendCalls()).toHaveLength(1);
    });
    expect(whoSendCalls()[0]?.[0]).toEqual({
      hub_dest_hash: hubA,
      room: 'general',
      body: '/who general',
      type: 'msg',
    });
  });

  it('does not add whoReplyMissing after part before /who timeout', async () => {
    vi.useFakeTimers();
    try {
      const store = useRrcSessionStore.getState();
      store.applyStatus('active', hubA, 'Hub A');
      store.roomJoined('general');
      store.setActiveRoom('general');
      vi.mocked(window.electronAPI.reticulum.rrc.send).mockClear();

      render(<RrcPanel isActive />);
      await vi.waitFor(() => {
        expect(whoSendCalls()).toHaveLength(1);
      });

      store.roomParted('general');
      await vi.advanceTimersByTimeAsync(12_000);

      const key = store.roomMessageKey('general', hubA);
      const bodies = (store.messages.get(key ?? '') ?? []).map((m) => m.body);
      expect(bodies.some((b) => b.includes('rrc.whoReplyMissing'))).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('retries auto /who after a failed send', async () => {
    vi.mocked(window.electronAPI.reticulum.rrc.send).mockRejectedValueOnce(new Error('offline'));
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', hubA, 'Hub A');
    store.roomJoined('general');
    store.setActiveRoom('general');

    const { unmount } = render(<RrcPanel isActive />);
    await waitFor(() => {
      expect(whoSendCalls()).toHaveLength(1);
    });
    unmount();
    vi.mocked(window.electronAPI.reticulum.rrc.send).mockClear();
    vi.mocked(window.electronAPI.reticulum.rrc.send).mockResolvedValue({ ok: true });
    render(<RrcPanel isActive />);
    await waitFor(() => {
      expect(whoSendCalls()).toHaveLength(1);
    });
  });

  it('retries auto /who after a resolved { ok: false } send', async () => {
    vi.mocked(window.electronAPI.reticulum.rrc.send).mockResolvedValueOnce({
      ok: false,
      error: 'hub down',
    });
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', hubA, 'Hub A');
    store.roomJoined('general');
    store.setActiveRoom('general');

    const { unmount } = render(<RrcPanel isActive />);
    await waitFor(() => {
      expect(whoSendCalls()).toHaveLength(1);
    });
    unmount();
    vi.mocked(window.electronAPI.reticulum.rrc.send).mockClear();
    vi.mocked(window.electronAPI.reticulum.rrc.send).mockResolvedValue({ ok: true });
    render(<RrcPanel isActive />);
    await waitFor(() => {
      expect(whoSendCalls()).toHaveLength(1);
    });
  });

  it('clears a forced /who transcript reservation when the forced send fails', async () => {
    const user = userEvent.setup();
    vi.mocked(window.electronAPI.reticulum.rrc.send).mockResolvedValue({ ok: true });
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', hubA, 'Hub A');
    store.roomJoined('general', [
      { identity_hash: 'cccccccccccccccccccccccccccccccc', nickname: 'Alice' },
    ]);
    store.setActiveRoom('general');

    render(<RrcPanel isActive />);
    await waitFor(() => {
      expect(whoSendCalls()).toHaveLength(1);
    });
    vi.mocked(window.electronAPI.reticulum.rrc.send).mockClear();
    vi.mocked(window.electronAPI.reticulum.rrc.send).mockResolvedValueOnce({
      ok: false,
      error: 'timeout',
    });

    await user.click(screen.getByRole('button', { name: 'Refresh members (/who)' }));
    await waitFor(() => {
      expect(whoSendCalls()).toHaveLength(1);
    });
    const session = useRrcSessionStore.getState().sessionsByHub.get(hubA);
    expect(session?.whoTranscriptForceRooms.has('general')).toBe(false);
  });

  it('reserves /who transcript force for the command target, not always activeRoom', async () => {
    const user = userEvent.setup();
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', hubA, 'Hub A');
    store.roomJoined('general');
    store.roomJoined('lobby');
    store.setActiveRoom('general');
    vi.mocked(window.electronAPI.reticulum.rrc.send).mockClear();
    vi.mocked(window.electronAPI.reticulum.rrc.send).mockResolvedValue({ ok: true });

    render(<RrcPanel isActive />);
    await waitFor(() => {
      expect(whoSendCalls().length).toBeGreaterThan(0);
    });
    vi.mocked(window.electronAPI.reticulum.rrc.send).mockClear();

    const composer = screen.getByRole('textbox', { name: /Message or \/command/i });
    await user.clear(composer);
    await user.type(composer, '/who lobby');
    await user.click(screen.getByRole('button', { name: 'Send' }));

    await waitFor(() => {
      const session = useRrcSessionStore.getState().sessionsByHub.get(hubA);
      expect(session?.whoTranscriptForceRooms.has('lobby')).toBe(true);
    });
    expect(
      useRrcSessionStore.getState().sessionsByHub.get(hubA)?.whoTranscriptForceRooms.has('general'),
    ).toBe(false);
  });

  it('expands IRC-style /op into rrcd room-first body before send', async () => {
    const user = userEvent.setup();
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', hubA, 'Hub A');
    store.roomJoined('general', [
      { identity_hash: 'cccccccccccccccccccccccccccccccc', nickname: 'Alice' },
    ]);
    store.setActiveRoom('general');
    vi.mocked(window.electronAPI.reticulum.rrc.send).mockClear();
    vi.mocked(window.electronAPI.reticulum.rrc.send).mockResolvedValue({ ok: true });

    render(<RrcPanel isActive />);
    await waitFor(() => {
      expect(whoSendCalls().length).toBeGreaterThan(0);
    });
    vi.mocked(window.electronAPI.reticulum.rrc.send).mockClear();

    const composer = screen.getByRole('textbox', { name: /Message or \/command/i });
    await user.clear(composer);
    await user.type(composer, '/op alice');
    await user.click(screen.getByRole('button', { name: 'Send' }));

    await waitFor(() => {
      expect(vi.mocked(window.electronAPI.reticulum.rrc.send)).toHaveBeenCalledWith(
        expect.objectContaining({
          hub_dest_hash: hubA,
          room: 'general',
          body: '/op general alice',
          type: 'msg',
        }),
      );
    });
  });

  it('expands bare /who to include the focused room and sets K_ROOM', async () => {
    const user = userEvent.setup();
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', hubA, 'Hub A');
    store.roomJoined('general', [
      { identity_hash: 'cccccccccccccccccccccccccccccccc', nickname: 'Alice' },
    ]);
    store.setActiveRoom('general');
    vi.mocked(window.electronAPI.reticulum.rrc.send).mockClear();
    vi.mocked(window.electronAPI.reticulum.rrc.send).mockResolvedValue({ ok: true });

    render(<RrcPanel isActive />);
    await waitFor(() => {
      expect(whoSendCalls().length).toBeGreaterThan(0);
    });
    vi.mocked(window.electronAPI.reticulum.rrc.send).mockClear();

    const composer = screen.getByRole('textbox', { name: /Message or \/command/i });
    await user.clear(composer);
    await user.type(composer, '/who');
    await user.click(screen.getByRole('button', { name: 'Send' }));

    await waitFor(() => {
      expect(vi.mocked(window.electronAPI.reticulum.rrc.send)).toHaveBeenCalledWith(
        expect.objectContaining({
          hub_dest_hash: hubA,
          room: 'general',
          body: '/who general',
          type: 'msg',
        }),
      );
    });
  });

  it('sends one /who per hub when switching focus', async () => {
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', hubA, 'Hub A');
    store.roomJoined('general', undefined, hubA);
    store.setFocusedHub(hubA);
    vi.mocked(window.electronAPI.reticulum.rrc.send).mockClear();

    render(<RrcPanel isActive />);
    await waitFor(() => {
      expect(whoSendCalls()).toHaveLength(1);
      expect(whoSendCalls()[0]?.[0]).toMatchObject({
        hub_dest_hash: hubA,
        body: '/who general',
      });
    });

    vi.mocked(window.electronAPI.reticulum.rrc.send).mockClear();
    store.applyStatus('active', hubB, 'Hub B');
    store.roomJoined('lobby', undefined, hubB);
    store.setFocusedHub(hubB);
    await waitFor(() => {
      expect(whoSendCalls()).toHaveLength(1);
      expect(whoSendCalls()[0]?.[0]).toMatchObject({
        hub_dest_hash: hubB,
        body: '/who lobby',
      });
    });

    vi.mocked(window.electronAPI.reticulum.rrc.send).mockClear();
    store.setFocusedHub(hubA);
    await new Promise((r) => setTimeout(r, 40));
    expect(whoSendCalls()).toHaveLength(0);
  });

  it('rejects plain text in [hub] with join-room prompt', async () => {
    const user = userEvent.setup();
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', hubA, 'Hub A');
    store.setCapabilities({ direct_notice: true });
    store.setActiveRoom('[hub]');
    store.setError(null);
    vi.mocked(window.electronAPI.reticulum.rrc.send).mockClear();
    localStorage.clear();

    render(<RrcPanel isActive />);

    const composer = await screen.findByRole('textbox', { name: /Message or \/command/i });
    await user.clear(composer);
    await user.type(composer, 'hello hub{Enter}');

    await waitFor(() => {
      expect(useRrcSessionStore.getState().lastError).toMatch(/join a room/i);
    });
    expect(window.electronAPI.reticulum.rrc.send).not.toHaveBeenCalled();
  });

  it('does not refresh hubs from the sidecar in satellite pop-out mode', async () => {
    vi.mocked(isReticulumSidecarRunning).mockResolvedValue(true);
    vi.mocked(window.electronAPI.reticulum.rrc.listHubs).mockClear();
    const remoteSession = {
      connectHub: vi.fn(),
      disconnectHub: vi.fn(),
      joinRoom: vi.fn(),
      partRoom: vi.fn(),
      selectRoom: vi.fn(),
      refreshHubs: vi.fn(),
      listRooms: vi.fn(),
      requestWho: vi.fn(),
      setNickname: vi.fn(),
    };
    render(<RrcPanel isActive remoteSession={remoteSession} />);
    await waitFor(() => {
      expect(isReticulumSidecarRunning).toHaveBeenCalled();
    });
    expect(window.electronAPI.reticulum.rrc.listHubs).not.toHaveBeenCalled();
  });
});

describe('RrcPanel v6 layout', () => {
  beforeEach(() => {
    localStorage.removeItem('mesh-client:rrcHubListCollapsed');
    localStorage.removeItem('mesh-client:rrc:roomListCollapsed');
    localStorage.removeItem('mesh-client:rrc:nickListCollapsed');
    localStorage.removeItem('mesh-client:rrc:listView');
  });

  it('keeps a saved "both lists collapsed" layout hidden and restores it on demand', async () => {
    const user = userEvent.setup();
    localStorage.setItem('mesh-client:rrcHubListCollapsed', '1');
    localStorage.setItem('mesh-client:rrc:roomListCollapsed', '1');
    render(<RrcPanel isActive />);

    expect(screen.queryByRole('complementary', { name: 'Rooms and hubs' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Show rooms and hubs' }));
    expect(screen.getByRole('complementary', { name: 'Rooms and hubs' })).toBeInTheDocument();
    expect(localStorage.getItem('mesh-client:rrcHubListCollapsed')).toBe('0');
    expect(localStorage.getItem('mesh-client:rrc:roomListCollapsed')).toBe('0');

    await user.click(screen.getByRole('button', { name: 'Hide rooms and hubs' }));
    expect(screen.queryByRole('complementary', { name: 'Rooms and hubs' })).not.toBeInTheDocument();
  });

  it('places the hide-list control next to the list refresh button and docs below the list tabs', () => {
    useRrcSessionStore.getState().clearSession();
    render(<RrcPanel isActive />);
    const hide = screen.getByRole('button', { name: 'Hide rooms and hubs' });
    const refresh = screen.getByRole('button', { name: 'Refresh hubs' });
    expect(refresh.parentElement).toBe(hide.parentElement);
    expect(refresh.nextElementSibling).toBe(hide);
    const docs = screen.getByRole('link', { name: /Docs/i });
    expect(refresh.parentElement?.contains(docs)).toBe(false);
    expect(docs).toBeInTheDocument();
  });

  it('starts the hubs list on the Connected tab', () => {
    useRrcSessionStore.getState().clearSession();
    render(<RrcPanel isActive />);
    expect(screen.getByRole('radio', { name: 'Connected' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
  });

  it('shows unread from other rooms and hubs on the collapsed list toggle', () => {
    useRrcSessionStore.getState().clearSession();
    useRrcSessionStore.setState({ unreadByHub: new Map([[hubB, 2]]) });
    localStorage.setItem('mesh-client:rrcHubListCollapsed', '1');
    localStorage.setItem('mesh-client:rrc:roomListCollapsed', '1');
    try {
      render(<RrcPanel isActive />);
      const toggle = screen.getByRole('button', { name: 'Show rooms and hubs, 2 unread' });
      expect(toggle.parentElement?.querySelector('[data-rrc-list-unread]')).toHaveTextContent('2');
    } finally {
      useRrcSessionStore.setState({ unreadByHub: new Map() });
    }
  });

  it('shows rooms once a hub is connected and toggles the members panel from the header', async () => {
    const user = userEvent.setup();
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', hubA, 'Hub A');
    store.roomJoined('general', [
      { identity_hash: 'cccccccccccccccccccccccccccccccc', nickname: 'Alice' },
    ]);
    store.setActiveRoom('general');
    render(<RrcPanel isActive />);

    expect(screen.getByRole('radio', { name: 'Rooms' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('heading', { name: 'general' })).toBeInTheDocument();
    expect(screen.getByRole('complementary', { name: 'Members' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Hide members' }));
    expect(screen.queryByRole('complementary', { name: 'Members' })).not.toBeInTheDocument();
    expect(localStorage.getItem('mesh-client:rrc:nickListCollapsed')).toBe('1');

    const membersToggle = screen.getByRole('button', { name: 'Members' });
    expect(membersToggle).toHaveAttribute('aria-pressed', 'false');
    await user.click(membersToggle);
    expect(screen.getByRole('complementary', { name: 'Members' })).toBeInTheDocument();
    expect(localStorage.getItem('mesh-client:rrc:nickListCollapsed')).toBe('0');

    await user.click(screen.getByRole('radio', { name: 'Hubs' }));
    expect(localStorage.getItem('mesh-client:rrc:listView')).toBe('hubs');
    expect(screen.getByRole('searchbox', { name: /Search hubs/i })).toBeInTheDocument();
  });
});
