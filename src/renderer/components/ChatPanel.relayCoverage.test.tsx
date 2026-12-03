import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

import { hydrateAxeThemeColors } from '../lib/a11yTestHelpers';
import { activeDmStorageKey, openDmTabsStorageKey } from '../lib/chatPanelProtocolStorage';
import { useReachCheckStore } from '../lib/reachCheck/reachCheckStore';
import { useRelayCoverageStore } from '../lib/relayCoverage/relayCoverageStore';
import { addMessage, renameMessageId, useMessageStore } from '../stores/messageStore';
import ChatPanel from './ChatPanel';
import { GlobalInstantTooltip } from './GlobalInstantTooltip';
import { RelayCoverageLine, relayCoverageMessageKey } from './RelayCoverageLine';
import { ToastProvider } from './Toast';

const IDENTITY = 'relay-cov-test-id';
const MSG = 'msg-coverage-1';

vi.mock('../lib/identityByProtocol', () => ({
  getIdentityIdForProtocol: () => IDENTITY,
}));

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

describe('RelayCoverageLine / ChatPanel.relayCoverage', () => {
  beforeEach(() => {
    useRelayCoverageStore.setState({ coverage: {} });
    useMessageStore.setState({ messages: {} });
    // ChatPanel persists DM tabs/active peer in localStorage; clear so prior DM-only tests
    // (e.g. axe Reticulum) do not leave the wrong conversation selected.
    for (const protocol of ['meshtastic', 'meshcore', 'reticulum'] as const) {
      localStorage.removeItem(openDmTabsStorageKey(protocol));
      localStorage.removeItem(activeDmStorageKey(protocol));
    }
  });

  it('relayCoverageMessageKey prefers storeId then reticulum hash then id then packetId', () => {
    expect(
      relayCoverageMessageKey({
        storeId: 'store-1',
        reticulum_message_hash: 'hash',
        id: 9,
        packetId: 8,
      } as never),
    ).toBe('store-1');
    expect(
      relayCoverageMessageKey({
        reticulum_message_hash: 'hash',
        id: 9,
        packetId: 8,
      } as never),
    ).toBe('hash');
    expect(relayCoverageMessageKey({ id: 9, packetId: 8 } as never)).toBe('9');
    expect(relayCoverageMessageKey({ packetId: 8 } as never)).toBe('8');
    expect(relayCoverageMessageKey({} as never)).toBeUndefined();
  });

  it('ignores coverage when store protocol does not match UI protocol', () => {
    useRelayCoverageStore.getState().set(IDENTITY, MSG, {
      protocol: 'meshcore',
      mode: 'confirmed',
      heardRepeaters: [{ nodeId: 1, name: 'Hilltop' }],
    });
    const { container } = render(
      <RelayCoverageLine protocol="meshtastic" messageId={MSG} isOwn identityId={IDENTITY} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('renders MeshCore singular heard-by with name and SNR in aria', () => {
    useRelayCoverageStore.getState().set(IDENTITY, MSG, {
      protocol: 'meshcore',
      mode: 'confirmed',
      heardRepeaters: [{ nodeId: 1, name: 'Hilltop', snr: 4.5 }],
    });
    render(<RelayCoverageLine protocol="meshcore" messageId={MSG} isOwn identityId={IDENTITY} />);
    expect(screen.getByText('Heard by 1')).toBeInTheDocument();
    expect(screen.getByLabelText(/Hilltop \(4\.5 dB\)/)).toBeInTheDocument();
  });

  it('renders MeshCore plural heard-by with names in aria', () => {
    useRelayCoverageStore.getState().set(IDENTITY, MSG, {
      protocol: 'meshcore',
      mode: 'confirmed',
      heardRepeaters: [
        { nodeId: 1, name: 'Alpha' },
        { nodeId: 2, name: 'Beta' },
      ],
    });
    render(<RelayCoverageLine protocol="meshcore" messageId={MSG} isOwn identityId={IDENTITY} />);
    expect(screen.getByText('Heard by 2')).toBeInTheDocument();
    expect(screen.getByLabelText(/Alpha.*Beta/)).toBeInTheDocument();
  });

  it('renders MeshCore additional unidentified forwarders in tooltip', () => {
    useRelayCoverageStore.getState().set(IDENTITY, MSG, {
      protocol: 'meshcore',
      mode: 'confirmed',
      heardRepeaters: [
        { nodeId: 1, name: 'NamedRep' },
        { nodeId: -1234567890, name: '0647' },
      ],
    });
    render(<RelayCoverageLine protocol="meshcore" messageId={MSG} isOwn identityId={IDENTITY} />);
    expect(screen.getByText('Heard by 2')).toBeInTheDocument();
    expect(screen.getByLabelText(/additional unidentified forwarder.*0647/i)).toBeInTheDocument();
  });

  it('hides MeshCore line when heardRepeaters empty', () => {
    useRelayCoverageStore.getState().set(IDENTITY, MSG, {
      protocol: 'meshcore',
      mode: 'confirmed',
      heardRepeaters: [],
    });
    const { container } = render(
      <RelayCoverageLine protocol="meshcore" messageId={MSG} isOwn identityId={IDENTITY} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('renders Meshtastic heard-by network', () => {
    useRelayCoverageStore.getState().set(IDENTITY, MSG, {
      protocol: 'meshtastic',
      mode: 'binary-heard',
      broadcastHeard: true,
    });
    render(<RelayCoverageLine protocol="meshtastic" messageId={MSG} isOwn identityId={IDENTITY} />);
    expect(screen.getByText('Heard by network')).toHaveClass('text-green-400');
  });

  it('renders Meshtastic not-heard timeout', () => {
    useRelayCoverageStore.getState().set(IDENTITY, MSG, {
      protocol: 'meshtastic',
      mode: 'binary-heard',
      broadcastHeard: false,
    });
    render(<RelayCoverageLine protocol="meshtastic" messageId={MSG} isOwn identityId={IDENTITY} />);
    expect(screen.getByText('Not heard (timeout)')).toHaveClass('text-orange-400');
  });

  it('hides Meshtastic line while pending (null)', () => {
    useRelayCoverageStore.getState().set(IDENTITY, MSG, {
      protocol: 'meshtastic',
      mode: 'binary-heard',
      broadcastHeard: null,
    });
    const { container } = render(
      <RelayCoverageLine protocol="meshtastic" messageId={MSG} isOwn identityId={IDENTITY} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('renders Reticulum predicted route with truncated hop', () => {
    useRelayCoverageStore.getState().set(IDENTITY, MSG, {
      protocol: 'reticulum',
      mode: 'predicted',
      predictedRelayHops: 3,
      predictedFirstHop: 'abcdef0123456789',
    });
    render(<RelayCoverageLine protocol="reticulum" messageId={MSG} isOwn identityId={IDENTITY} />);
    expect(screen.getByText(/Route: ~3 relays via abcdef/)).toBeInTheDocument();
    expect(screen.getByLabelText(/abcdef/)).toBeInTheDocument();
  });

  it('renders Reticulum hops-only route when via is missing', () => {
    useRelayCoverageStore.getState().set(IDENTITY, MSG, {
      protocol: 'reticulum',
      mode: 'predicted',
      predictedRelayHops: 2,
    });
    render(<RelayCoverageLine protocol="reticulum" messageId={MSG} isOwn identityId={IDENTITY} />);
    expect(screen.getByText('Route: ~2 relays')).toBeInTheDocument();
    expect(screen.queryByText(/via$/)).not.toBeInTheDocument();
  });

  it('still shows Reticulum route after pending→hash renameMessageId', () => {
    const pending = 'reticulum-pending-ui';
    const hash = 'ee'.repeat(32);
    addMessage(IDENTITY, {
      id: pending,
      from: 1,
      senderName: 'Me',
      to: 2,
      payload: 'hi',
      channelIndex: 0,
      timestamp: 1,
      status: 'sending',
    });
    useRelayCoverageStore.getState().set(IDENTITY, pending, {
      protocol: 'reticulum',
      mode: 'predicted',
      predictedRelayHops: 2,
      predictedFirstHop: 'abcdef0123456789',
    });
    renameMessageId(IDENTITY, pending, hash);

    render(<RelayCoverageLine protocol="reticulum" messageId={hash} isOwn identityId={IDENTITY} />);
    expect(screen.getByText(/Route: ~2 relays via abcdef/)).toBeInTheDocument();
  });

  it('uses identityId prop when getIdentityIdForProtocol points elsewhere', () => {
    const otherId = 'focused-meshcore-id';
    useRelayCoverageStore.getState().set(otherId, MSG, {
      protocol: 'meshcore',
      mode: 'confirmed',
      heardRepeaters: [{ nodeId: 9, name: 'FocusedRep' }],
    });
    // Mock returns IDENTITY; coverage lives under otherId — prop must win.
    const { rerender } = render(
      <RelayCoverageLine protocol="meshcore" messageId={MSG} isOwn identityId={otherId} />,
    );
    expect(screen.getByText('Heard by 1')).toBeInTheDocument();
    rerender(<RelayCoverageLine protocol="meshcore" messageId={MSG} isOwn />);
    expect(screen.queryByText('Heard by 1')).not.toBeInTheDocument();
  });

  it('hides Reticulum line when hops and via are both missing', () => {
    useRelayCoverageStore.getState().set(IDENTITY, MSG, {
      protocol: 'reticulum',
      mode: 'predicted',
    });
    const { container } = render(
      <RelayCoverageLine protocol="reticulum" messageId={MSG} isOwn identityId={IDENTITY} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('renders Reticulum via-only route when hops are unknown', () => {
    useRelayCoverageStore.getState().set(IDENTITY, MSG, {
      protocol: 'reticulum',
      mode: 'predicted',
      predictedFirstHop: 'abcdef0123456789',
    });
    render(<RelayCoverageLine protocol="reticulum" messageId={MSG} isOwn identityId={IDENTITY} />);
    expect(screen.getByText(/Route: via abcdef/)).toBeInTheDocument();
  });

  it('hides coverage on incoming messages even when seeded', () => {
    useRelayCoverageStore.getState().set(IDENTITY, MSG, {
      protocol: 'meshcore',
      mode: 'confirmed',
      heardRepeaters: [{ nodeId: 1, name: 'X' }],
    });
    const { container } = render(
      <RelayCoverageLine protocol="meshcore" messageId={MSG} isOwn={false} identityId={IDENTITY} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('has no axe violations for MeshCore coverage line', async () => {
    useRelayCoverageStore.getState().set(IDENTITY, MSG, {
      protocol: 'meshcore',
      mode: 'confirmed',
      heardRepeaters: [{ nodeId: 1, name: 'Hilltop', snr: 4.5 }],
    });
    const { container } = render(
      <div className="bg-ink-900 p-2 text-white">
        <RelayCoverageLine protocol="meshcore" messageId={MSG} isOwn identityId={IDENTITY} />
      </div>,
    );
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('has no axe violations for Meshtastic amber timeout in ChatPanel bubble context', async () => {
    const now = Date.now();
    useRelayCoverageStore.getState().set(IDENTITY, '42', {
      protocol: 'meshtastic',
      mode: 'binary-heard',
      broadcastHeard: false,
    });
    const { container } = render(
      <ToastProvider>
        <ChatPanel
          messages={[
            {
              id: 42,
              packetId: 42,
              storeId: '42',
              sender_id: 7,
              sender_name: 'Me',
              payload: 'timeout bubble',
              channel: 0,
              timestamp: now,
              status: 'failed',
            },
          ]}
          channels={[{ index: 0, name: 'General' }]}
          myNodeNum={7}
          onSend={vi.fn()}
          onReact={vi.fn().mockResolvedValue(undefined)}
          onResend={vi.fn()}
          onNodeClick={vi.fn()}
          isConnected
          nodes={new Map()}
          isActive
          protocol="meshtastic"
          identityId={IDENTITY}
        />
      </ToastProvider>,
    );
    expect(screen.getByText('Not heard (timeout)')).toBeInTheDocument();
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('has no axe violations for Reticulum cyan route in ChatPanel bubble context', async () => {
    const storeId = 'reticulum-axe-route';
    const now = Date.now();
    useRelayCoverageStore.getState().set(IDENTITY, storeId, {
      protocol: 'reticulum',
      mode: 'predicted',
      predictedRelayHops: 2,
      predictedFirstHop: 'abcdef0123456789',
    });
    const { container } = render(
      <ToastProvider>
        <ChatPanel
          messages={[
            {
              storeId,
              sender_id: 1,
              sender_name: 'Me',
              payload: 'route bubble',
              channel: -1,
              timestamp: now,
              status: 'sending',
              to: 99,
            },
          ]}
          channels={[]}
          myNodeNum={1}
          onSend={vi.fn()}
          onReact={vi.fn().mockResolvedValue(undefined)}
          onResend={vi.fn()}
          onNodeClick={vi.fn()}
          isConnected
          nodes={new Map()}
          isActive
          protocol="reticulum"
          identityId={IDENTITY}
          dmOnlyChat
        />
      </ToastProvider>,
    );
    expect(screen.getByText(/Route:/i)).toBeInTheDocument();
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('shows coverage inside ChatPanel own-message status row', () => {
    const now = Date.now();
    useRelayCoverageStore.getState().set(IDENTITY, '42', {
      protocol: 'meshtastic',
      mode: 'binary-heard',
      broadcastHeard: true,
    });
    render(
      <ToastProvider>
        <ChatPanel
          messages={[
            {
              id: 42,
              packetId: 42,
              storeId: '42',
              sender_id: 7,
              sender_name: 'Me',
              payload: 'hello channel',
              channel: 0,
              timestamp: now,
              status: 'acked',
            },
          ]}
          channels={[{ index: 0, name: 'General' }]}
          myNodeNum={7}
          onSend={vi.fn()}
          onReact={vi.fn().mockResolvedValue(undefined)}
          onResend={vi.fn()}
          onNodeClick={vi.fn()}
          isConnected
          nodes={new Map()}
          isActive
          protocol="meshtastic"
          identityId={IDENTITY}
        />
      </ToastProvider>,
    );
    expect(screen.getByText('hello channel')).toBeInTheDocument();
    expect(screen.getByText('Heard by network')).toBeInTheDocument();
  });

  it('shows reach check results under the sent code, and not under other messages', () => {
    const now = Date.now();
    useReachCheckStore.setState({ entries: {} });
    useReachCheckStore.getState().start(IDENTITY, 'out:1700000000000:abc', {
      origin: 'https://rangecheck.example.org',
      sessionId: 's1',
      code: 'MHC-1A2B3C',
      session: {
        id: 's1',
        code: 'MHC-1A2B3C',
        status: 'active',
        expiresAt: now + 600_000,
        observedCount: 4,
        expectedCount: 9,
        repeaterCount: 0,
        distanceText: '',
        sharePath: '/share/s1',
      },
      state: 'polling',
      startedAt: now,
    });
    render(
      <ToastProvider>
        <ChatPanel
          messages={[
            {
              storeId: 'out:1700000000000:abc',
              sender_id: 7,
              sender_name: 'Me',
              payload: 'MHC-1A2B3C',
              channel: 0,
              timestamp: now,
              status: 'acked',
            },
            {
              storeId: 'in:1',
              sender_id: 9,
              sender_name: 'Them',
              payload: 'hello',
              channel: 0,
              timestamp: now + 1,
            },
          ]}
          channels={[{ index: 0, name: 'cm-reach' }]}
          myNodeNum={7}
          onSend={vi.fn()}
          onReact={vi.fn().mockResolvedValue(undefined)}
          onResend={vi.fn()}
          onNodeClick={vi.fn()}
          isConnected
          nodes={new Map()}
          isActive
          protocol="meshcore"
          identityId={IDENTITY}
        />
      </ToastProvider>,
    );
    expect(screen.getAllByRole('status', { name: '' }).map((el) => el.textContent)).toContain(
      'Reach check: 4 of 9 observers',
    );
    expect(screen.getAllByText(/Reach check:/)).toHaveLength(1);
    expect(screen.getByRole('link', { name: 'Full results' })).toHaveAttribute(
      'href',
      'https://rangecheck.example.org/share/s1',
    );
  });

  it('shows no reach check line under a failed bubble, and drops its entry', async () => {
    const now = Date.now();
    useReachCheckStore.setState({ entries: {} });
    useReachCheckStore.getState().start(IDENTITY, 'out:1700000000000:abc', {
      origin: 'https://rangecheck.example.org',
      sessionId: 's1',
      code: 'MHC-1A2B3C',
      session: null,
      state: 'polling',
      startedAt: now,
    });
    render(
      <ToastProvider>
        <ChatPanel
          messages={[
            {
              storeId: 'out:1700000000000:abc',
              sender_id: 7,
              sender_name: 'Me',
              payload: 'MHC-1A2B3C',
              channel: 0,
              timestamp: now,
              status: 'failed',
            },
          ]}
          channels={[{ index: 0, name: 'cm-reach' }]}
          myNodeNum={7}
          onSend={vi.fn()}
          onReact={vi.fn().mockResolvedValue(undefined)}
          onResend={vi.fn()}
          onNodeClick={vi.fn()}
          isConnected
          nodes={new Map()}
          isActive
          protocol="meshcore"
          identityId={IDENTITY}
        />
      </ToastProvider>,
    );
    expect(screen.getByText('MHC-1A2B3C')).toBeInTheDocument();
    expect(screen.queryByText(/Reach check:/)).toBeNull();
    await waitFor(() => {
      expect(
        useReachCheckStore.getState().entryFor(IDENTITY, 'out:1700000000000:abc'),
      ).toBeUndefined();
    });
  });

  it('shows Reticulum hops-only coverage inside ChatPanel status row', () => {
    const storeId = 'reticulum-pending-chat';
    const now = Date.now();
    useRelayCoverageStore.getState().set(IDENTITY, storeId, {
      protocol: 'reticulum',
      mode: 'predicted',
      predictedRelayHops: 2,
    });
    render(
      <ToastProvider>
        <ChatPanel
          messages={[
            {
              storeId,
              sender_id: 1,
              sender_name: 'Me',
              payload: 'rns dm',
              channel: -1,
              timestamp: now,
              status: 'sending',
              to: 2,
            },
          ]}
          channels={[]}
          myNodeNum={1}
          onSend={vi.fn()}
          onReact={vi.fn().mockResolvedValue(undefined)}
          onResend={vi.fn()}
          onNodeClick={vi.fn()}
          isConnected
          nodes={new Map()}
          isActive
          protocol="reticulum"
          identityId={IDENTITY}
          dmOnlyChat
          showLxmfDeliveryStatus
        />
      </ToastProvider>,
    );
    expect(screen.getByText('Route: ~2 relays')).toBeInTheDocument();
  });

  it('shows MeshCore heard-by inside ChatPanel status row', () => {
    const storeId = 'ch:0:1700000000';
    const now = Date.now();
    useRelayCoverageStore.getState().set(IDENTITY, storeId, {
      protocol: 'meshcore',
      mode: 'confirmed',
      heardRepeaters: [{ nodeId: 3, name: 'Hilltop', snr: 2 }],
    });
    render(
      <ToastProvider>
        <ChatPanel
          messages={[
            {
              storeId,
              sender_id: 7,
              sender_name: 'Me',
              payload: 'mc channel',
              channel: 0,
              timestamp: now,
              status: 'acked',
            },
          ]}
          channels={[{ index: 0, name: 'Public' }]}
          myNodeNum={7}
          onSend={vi.fn()}
          onReact={vi.fn().mockResolvedValue(undefined)}
          onResend={vi.fn()}
          onNodeClick={vi.fn()}
          isConnected
          nodes={new Map()}
          isActive
          protocol="meshcore"
          identityId={IDENTITY}
        />
      </ToastProvider>,
    );
    expect(screen.getByText('Heard by 1')).toBeInTheDocument();
  });

  it('prefers MeshCore device status badge over MQTT when both are set', () => {
    const now = Date.now();
    render(
      <ToastProvider>
        <ChatPanel
          messages={[
            {
              storeId: 'mc-status-vs-mqtt',
              sender_id: 7,
              sender_name: 'Me',
              payload: 'status check',
              channel: 0,
              timestamp: now,
              status: 'acked',
              mqttStatus: 'acked',
            },
          ]}
          channels={[{ index: 0, name: 'Public' }]}
          myNodeNum={7}
          onSend={vi.fn()}
          onReact={vi.fn().mockResolvedValue(undefined)}
          onResend={vi.fn()}
          onNodeClick={vi.fn()}
          isConnected
          nodes={new Map()}
          isActive
          protocol="meshcore"
          identityId={IDENTITY}
          connectionType="ble"
        />
      </ToastProvider>,
    );
    expect(screen.getByLabelText(/Device:.*delivered/i)).toBeInTheDocument();
    expect(screen.queryByLabelText(/MQTT:/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/^MQTT /)).not.toBeInTheDocument();
  });

  it('updates MeshCore heard-by repeater tooltip live and on re-hover as more repeaters hear a message', async () => {
    const user = userEvent.setup();
    useRelayCoverageStore.getState().set(IDENTITY, MSG, {
      protocol: 'meshcore',
      mode: 'confirmed',
      heardRepeaters: [{ nodeId: 1, name: 'Hilltop', snr: 4.5 }],
    });
    render(
      <>
        <GlobalInstantTooltip />
        <RelayCoverageLine protocol="meshcore" messageId={MSG} isOwn identityId={IDENTITY} />
      </>,
    );

    const pill = screen.getByText('Heard by 1');
    await user.hover(pill);
    expect(screen.getByRole('tooltip')).toHaveTextContent('Heard by 1: Hilltop (4.5 dB)');

    // More repeaters hear the message while the user is inspecting the tooltip.
    await act(async () => {
      useRelayCoverageStore.getState().set(IDENTITY, MSG, {
        protocol: 'meshcore',
        mode: 'confirmed',
        heardRepeaters: [
          { nodeId: 1, name: 'Hilltop', snr: 4.5 },
          { nodeId: 2, name: 'Summit', snr: 7 },
        ],
      });
      await Promise.resolve();
    });

    expect(screen.getByText('Heard by 2')).toBeInTheDocument();
    expect(screen.getByRole('tooltip')).toHaveTextContent(
      'Heard by 2: Hilltop (4.5 dB); Summit (7 dB)',
    );

    // Move away, let a third repeater hear it, and look again.
    await user.unhover(pill);
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();

    act(() => {
      useRelayCoverageStore.getState().set(IDENTITY, MSG, {
        protocol: 'meshcore',
        mode: 'confirmed',
        heardRepeaters: [
          { nodeId: 1, name: 'Hilltop', snr: 4.5 },
          { nodeId: 2, name: 'Summit', snr: 7 },
          { nodeId: 3, name: 'Ridge', snr: 2 },
        ],
      });
    });

    await user.hover(screen.getByText('Heard by 3'));
    expect(screen.getByRole('tooltip')).toHaveTextContent(
      'Heard by 3: Hilltop (4.5 dB); Summit (7 dB); Ridge (2 dB)',
    );
  });

  it('updates Reticulum relay coverage tooltip when store coverage changes while hovered', async () => {
    const user = userEvent.setup();
    useRelayCoverageStore.getState().set(IDENTITY, MSG, {
      protocol: 'reticulum',
      mode: 'predicted',
      predictedRelayHops: 2,
      predictedFirstHop: 'aaaaaa',
    });
    render(
      <>
        <GlobalInstantTooltip />
        <RelayCoverageLine protocol="reticulum" messageId={MSG} isOwn identityId={IDENTITY} />
      </>,
    );

    const pill = screen.getByText('Route: ~2 relays via aaaaaa');
    await user.hover(pill);
    expect(screen.getByRole('tooltip')).toHaveTextContent('Route: ~2 relays via aaaaaa');

    await act(async () => {
      useRelayCoverageStore.getState().set(IDENTITY, MSG, {
        protocol: 'reticulum',
        mode: 'predicted',
        predictedRelayHops: 4,
        predictedFirstHop: 'bbbbbb',
      });
      await Promise.resolve();
    });

    expect(screen.getByRole('tooltip')).toHaveTextContent('Route: ~4 relays via bbbbbb');
    await user.unhover(pill);
    await user.hover(pill);
    expect(screen.getByRole('tooltip')).toHaveTextContent('Route: ~4 relays via bbbbbb');
  });

  it('updates Meshtastic relay coverage tooltip when status transitions while hovered', async () => {
    const user = userEvent.setup();
    useRelayCoverageStore.getState().set(IDENTITY, MSG, {
      protocol: 'meshtastic',
      mode: 'binary-heard',
      broadcastHeard: false,
    });
    render(
      <>
        <GlobalInstantTooltip />
        <RelayCoverageLine protocol="meshtastic" messageId={MSG} isOwn identityId={IDENTITY} />
      </>,
    );

    const pill = screen.getByText('Not heard (timeout)');
    await user.hover(pill);
    expect(screen.getByRole('tooltip')).toHaveTextContent('Not heard (timeout)');

    await act(async () => {
      useRelayCoverageStore.getState().set(IDENTITY, MSG, {
        protocol: 'meshtastic',
        mode: 'binary-heard',
        broadcastHeard: true,
      });
      await Promise.resolve();
    });

    expect(screen.getByRole('tooltip')).toHaveTextContent('Heard by network');
    await user.unhover(pill);
    await user.hover(pill);
    expect(screen.getByRole('tooltip')).toHaveTextContent('Heard by network');
  });
});
