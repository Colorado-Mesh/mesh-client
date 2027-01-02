import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

import { formatIsoDateTime } from '@/shared/formatIsoDate';
import { markDeleteActiveMqttIdentityError } from '@/shared/meshtasticDeleteNodeError';

import { hydrateAxeThemeColors } from '../lib/a11yTestHelpers';
import { mergeAppSettingsPartial } from '../lib/appSettingsStorage';
import { connectionDriver } from '../lib/drivers/ConnectionDriver';
import type { OurPositionReference } from '../lib/locationTrust';
import { LORA_BLOCKLIST_SCOPE_ID } from '../lib/loraBlocklist';
import { setMeshcoreRadioMaxContacts } from '../lib/meshcore/meshcoreContactCapacityPush';
import { setMeshcoreRepeaterCredential } from '../lib/meshcoreRepeaterCredentialStorage';
import { clearAllMeshcoreRepeaterEphemeralPasswords } from '../lib/meshcoreRepeaterSession';
import { pubkeyToNodeId } from '../lib/meshcoreUtils';
import { registerMeshtasticKeyVerificationSender } from '../lib/meshtastic/meshtasticKeyVerification';
import { Z_NESTED_AUTH_OVERLAY, Z_NODE_DETAIL_MODAL } from '../lib/modalZIndex';
import {
  ensureOfflineProtocolIdentities,
  OFFLINE_MESHCORE_IDENTITY_ID,
  OFFLINE_MESHTASTIC_IDENTITY_ID,
} from '../lib/offlineProtocolIdentities';
import { MESHCORE_TRACE_SENT_WAIT_TIMEOUT_MS } from '../lib/timeConstants';
import type { MeshNode } from '../lib/types';
import { useBlockStore } from '../stores/blockStore';
import { setConnection } from '../stores/connectionStore';
import { resetKeyVerificationStore, useKeyVerificationStore } from '../stores/keyVerificationStore';
import { useNodeStore } from '../stores/nodeStore';
import { usePathHistoryStore } from '../stores/pathHistoryStore';
import NodeDetailModal from './NodeDetailModal';

/** Little-endian first word = nodeId; remaining zeros → pubkeyToNodeId === nodeId. */
function meshcoreKeyForNodeId(nodeId: number): Uint8Array {
  const b = new Uint8Array(32);
  b[0] = nodeId & 0xff;
  b[1] = (nodeId >>> 8) & 0xff;
  b[2] = (nodeId >>> 16) & 0xff;
  b[3] = (nodeId >>> 24) & 0xff;
  return b;
}

function meshcoreKeyHexForNodeId(nodeId: number): string {
  return Array.from(meshcoreKeyForNodeId(nodeId), (x) => x.toString(16).padStart(2, '0')).join('');
}

vi.mock('../lib/downloadBlob', () => ({
  downloadBlob: vi.fn(),
}));

vi.mock('@/renderer/lib/writeClipboardText', () => ({
  writeClipboardText: vi.fn().mockResolvedValue(undefined),
}));

const mockNode: MeshNode = {
  node_id: 0xdeadbeef,
  short_name: 'TEST',
  long_name: 'Test Node',
  hw_model: 'TBEAM',
  role: 0,
  last_heard: Date.now() / 1000 - 60,
  hops_away: 2,
  via_mqtt: false,
  snr: 5.5,
  rssi: -90,
  battery: 80,
  voltage: 3.9,
  latitude: 40.0,
  longitude: -105.0,
  altitude: 1600,
  channel_utilization: 5,
  air_util_tx: 2,
  favorited: false,
  heard_via_mqtt: false,
  heard_via_mqtt_only: false,
  source: 'rf',
};

const meshcoreRepeaterNode: MeshNode = {
  ...mockNode,
  node_id: 0xabc123,
  hw_model: 'Repeater',
};

async function seedRepeaterSavedCredential(): Promise<void> {
  await setMeshcoreRepeaterCredential(meshcoreRepeaterNode.node_id, { password: 'test' });
}

function renderMeshcoreModal(
  overrides: Partial<React.ComponentProps<typeof NodeDetailModal>> = {},
) {
  return render(
    <NodeDetailModal
      node={meshcoreRepeaterNode}
      protocol="meshcore"
      onClose={vi.fn()}
      onRequestPosition={vi.fn().mockResolvedValue(undefined)}
      onTraceRoute={vi.fn().mockResolvedValue(undefined)}
      onDeleteNode={vi.fn().mockResolvedValue(undefined)}
      onToggleFavorite={vi.fn()}
      onRequestRepeaterStatus={vi.fn().mockResolvedValue(undefined)}
      onMessageNode={vi.fn()}
      isConnected={true}
      homeNode={null}
      {...overrides}
    />,
  );
}

const mockDiagnostics = vi.hoisted(() => ({
  ourPositionReference: null as OurPositionReference | null,
  foreignLoraDetections: [] as {
    packetClass: string;
    lastSenderId?: number;
    rssi?: number;
    snr?: number;
    proximity: string;
    detectedAt: number;
  }[],
}));

vi.mock('../stores/diagnosticsStore', () => ({
  useDiagnosticsStore: (selector: (s: unknown) => unknown) => {
    const store = {
      ourPositionReference: mockDiagnostics.ourPositionReference,
      diagnosticRows: [],
      packetStats: new Map(),
      packetCache: new Map(),
      hopHistory: new Map(),
      nodeRedundancy: new Map(),
      meshcoreHopHistory: new Map(),
      meshcoreTraceHistory: new Map(),
      mqttIgnoredNodes: new Set<number>(),
      setNodeMqttIgnored: vi.fn(),
      getCuStats24h: () => null,
      getForeignLoraDetectionsList: () => mockDiagnostics.foreignLoraDetections,
      loadMeshcorePathHistory: vi.fn(),
    };
    return selector(store);
  },
}));

describe('NodeDetailModal accessibility', () => {
  it('has no axe violations when open', async () => {
    const { container } = render(
      <NodeDetailModal
        node={mockNode}
        onClose={vi.fn()}
        onRequestPosition={vi.fn().mockResolvedValue(undefined)}
        onTraceRoute={vi.fn().mockResolvedValue(undefined)}
        onDeleteNode={vi.fn().mockResolvedValue(undefined)}
        onToggleFavorite={vi.fn()}
        isConnected={true}
        homeNode={null}
      />,
    );
    hydrateAxeThemeColors(container);
    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });

  it('renders nothing when node is null', () => {
    const { container } = render(
      <NodeDetailModal
        node={null}
        onClose={vi.fn()}
        onRequestPosition={vi.fn().mockResolvedValue(undefined)}
        onTraceRoute={vi.fn().mockResolvedValue(undefined)}
        onDeleteNode={vi.fn().mockResolvedValue(undefined)}
        onToggleFavorite={vi.fn()}
        isConnected={false}
        homeNode={null}
      />,
    );
    expect(container.firstChild).toBeNull();
  });

  it('shows position history summary when points exist for node', () => {
    const now = Date.now();
    const points = new Map<number, { t: number; lat: number; lon: number }[]>([
      [
        mockNode.node_id,
        [
          { t: now - 60 * 60 * 1000, lat: 40.1, lon: -105.1 },
          { t: now, lat: 40.2, lon: -105.2 },
        ],
      ],
    ]);

    render(
      <NodeDetailModal
        node={mockNode}
        onClose={vi.fn()}
        onRequestPosition={vi.fn().mockResolvedValue(undefined)}
        onTraceRoute={vi.fn().mockResolvedValue(undefined)}
        onDeleteNode={vi.fn().mockResolvedValue(undefined)}
        onToggleFavorite={vi.fn()}
        isConnected={true}
        homeNode={null}
        positionHistory={points}
      />,
    );

    expect(screen.getByText('Position History')).toBeInTheDocument();
    expect(screen.getByText('Recorded Points')).toBeInTheDocument();
    expect(screen.getByText('Time Span')).toBeInTheDocument();
    expect(screen.getByText('Most recent: 40.20000, -105.20000')).toBeInTheDocument();
    expect(screen.getAllByText(formatIsoDateTime(now)).length).toBeGreaterThan(0);
    expect(screen.getByText('40.20000, -105.20000')).toBeInTheDocument();
  });

  it('shows empty-state message when node has no recorded history', () => {
    render(
      <NodeDetailModal
        node={mockNode}
        onClose={vi.fn()}
        onRequestPosition={vi.fn().mockResolvedValue(undefined)}
        onTraceRoute={vi.fn().mockResolvedValue(undefined)}
        onDeleteNode={vi.fn().mockResolvedValue(undefined)}
        onToggleFavorite={vi.fn()}
        isConnected={true}
        homeNode={null}
        positionHistory={new Map()}
      />,
    );

    expect(screen.getByText('Position History')).toBeInTheDocument();
    expect(screen.getByText('No position history recorded')).toBeInTheDocument();
  });

  it('caps rendered position rows to newest 100 entries', () => {
    const nodeId = mockNode.node_id;
    const base = Date.now() - 200_000;
    const points = Array.from({ length: 101 }, (_, i) => ({
      t: base + i * 1000,
      lat: 41 + i / 1000,
      lon: -106 - i / 1000,
    }));

    render(
      <NodeDetailModal
        node={mockNode}
        onClose={vi.fn()}
        onRequestPosition={vi.fn().mockResolvedValue(undefined)}
        onTraceRoute={vi.fn().mockResolvedValue(undefined)}
        onDeleteNode={vi.fn().mockResolvedValue(undefined)}
        onToggleFavorite={vi.fn()}
        isConnected={true}
        homeNode={null}
        positionHistory={new Map([[nodeId, points]])}
      />,
    );

    expect(screen.getByText('Showing newest 100 of 101 points')).toBeInTheDocument();
    expect(screen.getAllByText(formatIsoDateTime(base + 100 * 1000)).length).toBeGreaterThan(0);
    expect(screen.queryByText('41.00000, -106.00000')).not.toBeInTheDocument();
  });

  it('shows node online status badge in header', () => {
    render(
      <NodeDetailModal
        node={mockNode}
        onClose={vi.fn()}
        onRequestPosition={vi.fn().mockResolvedValue(undefined)}
        onTraceRoute={vi.fn().mockResolvedValue(undefined)}
        onDeleteNode={vi.fn().mockResolvedValue(undefined)}
        onToggleFavorite={vi.fn()}
        isConnected={true}
        homeNode={null}
      />,
    );

    expect(screen.getByText('Online')).toBeInTheDocument();
  });

  it('shows Show on map next to position when onShowOnMap is provided', async () => {
    const user = userEvent.setup();
    const onShowOnMap = vi.fn();
    render(
      <NodeDetailModal
        node={mockNode}
        onClose={vi.fn()}
        onRequestPosition={vi.fn().mockResolvedValue(undefined)}
        onTraceRoute={vi.fn().mockResolvedValue(undefined)}
        onDeleteNode={vi.fn().mockResolvedValue(undefined)}
        onToggleFavorite={vi.fn()}
        isConnected={true}
        homeNode={null}
        onShowOnMap={onShowOnMap}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Show on map' }));
    expect(onShowOnMap).toHaveBeenCalledWith(mockNode.node_id, 40, -105);
  });
});

function seedMeshcoreContactPubkey(pubKey = meshcoreKeyForNodeId(meshcoreRepeaterNode.node_id)) {
  expect(pubkeyToNodeId(pubKey)).toBe(meshcoreRepeaterNode.node_id);
  useNodeStore.setState({
    nodes: {
      [OFFLINE_MESHCORE_IDENTITY_ID]: {
        [meshcoreRepeaterNode.node_id]: {
          nodeId: meshcoreRepeaterNode.node_id,
          publicKey: pubKey,
        },
      },
    },
  });
}

describe('NodeDetailModal MeshCore actions', () => {
  beforeEach(() => {
    localStorage.clear();
    clearAllMeshcoreRepeaterEphemeralPasswords();
    ensureOfflineProtocolIdentities();
    vi.mocked(window.electronAPI.db.getMeshcoreContactById).mockResolvedValue(null);
    vi.mocked(window.electronAPI.db.getMeshcoreContactCount).mockResolvedValue(1);
    vi.mocked(window.electronAPI.db.getNodeNote).mockResolvedValue(null);
    vi.mocked(window.electronAPI.secureSecrets.set).mockResolvedValue({
      available: true,
      persistent: true,
      verified: true,
    });
    useNodeStore.setState({ nodes: {} });
  });

  it('shows repeater auth overlay above the node modal when Request Status is clicked', async () => {
    const user = userEvent.setup();
    const { container } = renderMeshcoreModal();

    await user.click(screen.getByRole('button', { name: 'Request Status' }));

    expect(screen.getByText('Admin password')).toBeInTheDocument();
    const authOverlay = screen.getByText('Admin password').closest('.fixed');
    expect(authOverlay).toHaveStyle({ zIndex: String(Z_NESTED_AUTH_OVERLAY) });

    const nodeModalOverlay = container.querySelector('.fixed');
    expect(nodeModalOverlay).toHaveStyle({ zIndex: String(Z_NODE_DETAIL_MODAL) });
    expect(Z_NESTED_AUTH_OVERLAY).toBeGreaterThan(Z_NODE_DETAIL_MODAL);
  });

  it('updates the radio capacity badge when the radio contact limit changes while open', async () => {
    vi.mocked(window.electronAPI.db.getMeshcoreContactCount).mockResolvedValue(95);
    act(() => {
      setMeshcoreRadioMaxContacts(100);
    });
    try {
      renderMeshcoreModal();
      expect(await screen.findByText('95/100')).toBeInTheDocument();

      act(() => {
        setMeshcoreRadioMaxContacts(null);
      });
      await waitFor(() => {
        expect(screen.queryByText('95/100')).not.toBeInTheDocument();
      });
      expect(screen.queryByText('95/350')).not.toBeInTheDocument();
    } finally {
      setMeshcoreRadioMaxContacts(null);
    }
  });

  it('disables MeshCore RPC buttons when isConnected is false', () => {
    renderMeshcoreModal({ isConnected: false });

    expect(screen.getByRole('button', { name: 'Request Status' })).toBeDisabled();
  });

  it('renders the full public key with a copy button and copies it on click', async () => {
    const { writeClipboardText } = await import('@/renderer/lib/writeClipboardText');
    const pubkeyHex = meshcoreKeyHexForNodeId(meshcoreRepeaterNode.node_id);
    vi.mocked(window.electronAPI.db.getMeshcoreContactById).mockResolvedValue({
      public_key: pubkeyHex,
      on_radio: 1,
    } as unknown as Awaited<ReturnType<typeof window.electronAPI.db.getMeshcoreContactById>>);
    const user = userEvent.setup();
    const { container } = renderMeshcoreModal();

    const pubkeyEl = await screen.findByText(pubkeyHex);
    expect(pubkeyEl).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Test Node' })).toBeInTheDocument();

    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();

    const copyButton = screen.getByRole('button', { name: 'Copy public key' });
    await user.click(copyButton);
    expect(writeClipboardText).toHaveBeenCalledWith(pubkeyHex);
    expect(await screen.findByText('Public key copied to clipboard.')).toBeInTheDocument();
  });

  it.each(['Chat', 'Sensor'])(
    'shows a DM-capable key badge for a MeshCore %s contact with a public key',
    async (hwModel) => {
      vi.mocked(window.electronAPI.db.getMeshcoreContactById).mockResolvedValue({
        public_key: meshcoreKeyHexForNodeId(meshcoreRepeaterNode.node_id),
        on_radio: 1,
      } as unknown as Awaited<ReturnType<typeof window.electronAPI.db.getMeshcoreContactById>>);
      const { container } = renderMeshcoreModal({
        node: { ...meshcoreRepeaterNode, hw_model: hwModel },
      });

      const badge = await screen.findByTitle('Has public key - can send DMs');
      expect(badge).toHaveTextContent('DM');
      expect(screen.queryByTitle('Has public key (no direct messages)')).not.toBeInTheDocument();
      hydrateAxeThemeColors(container);
      expect(await axe(container)).toHaveNoViolations();
    },
  );

  it.each(['Repeater', 'Room'])(
    'shows a key-only badge (no DM) for a MeshCore %s contact with a public key',
    async (hwModel) => {
      vi.mocked(window.electronAPI.db.getMeshcoreContactById).mockResolvedValue({
        public_key: meshcoreKeyHexForNodeId(meshcoreRepeaterNode.node_id),
        on_radio: 1,
      } as unknown as Awaited<ReturnType<typeof window.electronAPI.db.getMeshcoreContactById>>);
      const { container } = renderMeshcoreModal({
        node: { ...meshcoreRepeaterNode, hw_model: hwModel },
      });

      const badge = await screen.findByTitle('Has public key (no direct messages)');
      expect(badge).toHaveTextContent('Key');
      expect(badge).not.toHaveTextContent('DM');
      expect(screen.queryByTitle('Has public key - can send DMs')).not.toBeInTheDocument();
      hydrateAxeThemeColors(container);
      expect(await axe(container)).toHaveNoViolations();
    },
  );

  it('enables Message when live store has pubkey but DB contact row does not', async () => {
    const chatNode: MeshNode = { ...meshcoreRepeaterNode, hw_model: 'Chat' };
    const pubKey = meshcoreKeyForNodeId(chatNode.node_id);
    useNodeStore.setState({
      nodes: {
        [OFFLINE_MESHCORE_IDENTITY_ID]: {
          [chatNode.node_id]: {
            nodeId: chatNode.node_id,
            publicKey: pubKey,
          },
        },
      },
    });

    renderMeshcoreModal({ node: chatNode });

    expect(await screen.findByRole('button', { name: 'Message' })).not.toBeDisabled();
  });

  it('enables Message when MeshNode has public_key_hex but store/DB do not', async () => {
    const pubkeyHex = meshcoreKeyHexForNodeId(meshcoreRepeaterNode.node_id);
    const chatNode: MeshNode = {
      ...meshcoreRepeaterNode,
      hw_model: 'Chat',
      public_key_hex: pubkeyHex,
    };

    renderMeshcoreModal({ node: chatNode });

    expect(await screen.findByRole('button', { name: 'Message' })).not.toBeDisabled();
  });

  it('keeps Message disabled for synthetic placeholder public_key_hex only', async () => {
    const { meshcoreSyntheticPlaceholderPubKeyHex } = await import('../lib/meshcoreUtils');
    const chatNode: MeshNode = {
      ...meshcoreRepeaterNode,
      hw_model: 'Chat',
      public_key_hex: meshcoreSyntheticPlaceholderPubKeyHex(meshcoreRepeaterNode.node_id),
    };

    renderMeshcoreModal({ node: chatNode });

    expect(await screen.findByRole('button', { name: 'Message' })).toBeDisabled();
  });

  it('shows success status when shareContact resolves true', async () => {
    await seedRepeaterSavedCredential();
    const user = userEvent.setup();
    const onShareContact = vi.fn().mockResolvedValue(true);
    renderMeshcoreModal({ onShareContact });

    await user.click(screen.getByRole('button', { name: 'Share Contact' }));

    expect(onShareContact).toHaveBeenCalledWith(meshcoreRepeaterNode.node_id);
    expect(await screen.findByText('Contact share sent over the radio.')).toBeInTheDocument();
  });

  it('shows failure status when shareContact resolves false', async () => {
    await seedRepeaterSavedCredential();
    const user = userEvent.setup();
    renderMeshcoreModal({ onShareContact: vi.fn().mockResolvedValue(false) });

    await user.click(screen.getByRole('button', { name: 'Share Contact' }));

    expect(await screen.findByText('Share failed')).toBeInTheDocument();
  });

  it('shows no public key message when exportContact returns null', async () => {
    await seedRepeaterSavedCredential();
    const user = userEvent.setup();
    renderMeshcoreModal({ onExportContact: vi.fn().mockResolvedValue(null) });

    await user.click(screen.getByRole('button', { name: 'Export Contact' }));

    expect(await screen.findByText('No public key available')).toBeInTheDocument();
  });

  it('invokes traceRoute handler when Trace Route is clicked', async () => {
    const user = userEvent.setup();
    const onTraceRoute = vi.fn().mockResolvedValue(undefined);
    renderMeshcoreModal({ onTraceRoute });

    await user.click(screen.getByRole('button', { name: 'Trace Route' }));

    expect(onTraceRoute).toHaveBeenCalledWith(meshcoreRepeaterNode.node_id);
  });

  it('handles a rejected traceRoute without an unhandled rejection', async () => {
    const user = userEvent.setup();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const onTraceRoute = vi.fn().mockRejectedValue({ id: 108571944, error: 0 });
    renderMeshcoreModal({ onTraceRoute });

    await user.click(screen.getByRole('button', { name: 'Trace Route' }));

    await waitFor(() => {
      expect(screen.getByText('Trace route timed out')).toBeInTheDocument();
    });
    expect(warnSpy).toHaveBeenCalledWith(
      'mcL1660 [NodeDetailModal] trace route failed {"id":108571944,"error":0}',
    );
    warnSpy.mockRestore();
  });

  it('keeps showing a MeshCore trace as running until it ends', async () => {
    vi.useFakeTimers();
    try {
      let endTrace: (ok: boolean) => void = () => undefined;
      const onTraceRoute = vi.fn(
        () =>
          new Promise<boolean>((resolve) => {
            endTrace = resolve;
          }),
      );
      renderMeshcoreModal({
        onTraceRoute,
        identityId: OFFLINE_MESHCORE_IDENTITY_ID,
        homeNode: { ...mockNode, node_id: 1 },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Link Test' }));
      expect(screen.getByRole('button', { name: 'Start link test' })).toBeEnabled();

      fireEvent.click(screen.getByRole('button', { name: 'Trace Route' }));
      // Three tries whose send the radio never confirms.
      await act(() => vi.advanceTimersByTimeAsync(3 * MESHCORE_TRACE_SENT_WAIT_TIMEOUT_MS));

      expect(screen.queryByText('Trace route timed out')).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Tracing...' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Start link test' })).toBeDisabled();

      await act(async () => {
        endTrace(false);
        await Promise.resolve();
      });
      expect(screen.getByRole('button', { name: 'Trace Route' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Start link test' })).toBeEnabled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('gives up on a Meshtastic trace whose send never returns', async () => {
    vi.useFakeTimers();
    try {
      renderMeshcoreModal({
        protocol: 'meshtastic',
        onTraceRoute: () => new Promise<undefined>(() => undefined),
      });

      fireEvent.click(screen.getByRole('button', { name: 'Trace Route' }));
      await act(() => vi.advanceTimersByTimeAsync(55_000));
      expect(screen.getByRole('button', { name: 'Tracing...' })).toBeInTheDocument();

      await act(() => vi.advanceTimersByTimeAsync(1_000));
      expect(screen.getByRole('button', { name: 'Trace Route' })).toBeInTheDocument();
      expect(screen.getByText('Trace route timed out')).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('hides Message button for MeshCore Repeater nodes', () => {
    seedMeshcoreContactPubkey();
    const onMessageNode = vi.fn();
    renderMeshcoreModal({ onMessageNode });

    expect(screen.queryByRole('button', { name: 'Message' })).not.toBeInTheDocument();
    expect(onMessageNode).not.toHaveBeenCalled();
  });

  it('hides Request Status when the caller omits onRequestRepeaterStatus (capability gate)', () => {
    renderMeshcoreModal({ onRequestRepeaterStatus: undefined });
    expect(screen.queryByRole('button', { name: 'Request Status' })).not.toBeInTheDocument();
  });

  it('invokes requestRepeaterStatus after repeater auth is skipped', async () => {
    const user = userEvent.setup();
    const onRequestRepeaterStatus = vi.fn().mockResolvedValue(undefined);
    renderMeshcoreModal({ onRequestRepeaterStatus });

    await user.click(screen.getByRole('button', { name: 'Request Status' }));
    await user.click(screen.getByRole('button', { name: 'No password' }));

    expect(onRequestRepeaterStatus).toHaveBeenCalledWith(meshcoreRepeaterNode.node_id);
  });

  it('invokes requestRepeaterStatus after repeater auth Continue with password', async () => {
    const user = userEvent.setup();
    const onRequestRepeaterStatus = vi.fn().mockResolvedValue(undefined);
    renderMeshcoreModal({ onRequestRepeaterStatus });

    await user.click(screen.getByRole('button', { name: 'Request Status' }));
    await user.type(screen.getByLabelText('Admin password (optional)'), 'repeater-secret');
    await user.click(screen.getByRole('button', { name: 'Continue' }));

    expect(onRequestRepeaterStatus).toHaveBeenCalledWith(meshcoreRepeaterNode.node_id);
  });

  it('invokes requestRepeaterStatus after repeater auth Continue without remembering', async () => {
    const user = userEvent.setup();
    const onRequestRepeaterStatus = vi.fn().mockResolvedValue(undefined);
    renderMeshcoreModal({ onRequestRepeaterStatus });

    await user.click(screen.getByRole('button', { name: 'Request Status' }));
    await user.click(screen.getByRole('checkbox'));
    await user.type(screen.getByLabelText('Admin password (optional)'), 'session-only');
    await user.click(screen.getByRole('button', { name: 'Continue' }));

    expect(onRequestRepeaterStatus).toHaveBeenCalledWith(meshcoreRepeaterNode.node_id);
  });

  it('invokes requestRepeaterStatus after Continue when Remember persist fails', async () => {
    vi.mocked(window.electronAPI.secureSecrets.set).mockRejectedValueOnce(new Error('ipc down'));
    const user = userEvent.setup();
    const onRequestRepeaterStatus = vi.fn().mockResolvedValue(undefined);
    renderMeshcoreModal({ onRequestRepeaterStatus });

    await user.click(screen.getByRole('button', { name: 'Request Status' }));
    await user.type(screen.getByLabelText('Admin password (optional)'), 'repeater-secret');
    await user.click(screen.getByRole('button', { name: 'Continue' }));

    expect(onRequestRepeaterStatus).toHaveBeenCalledWith(meshcoreRepeaterNode.node_id);
  });

  it('invokes requestTelemetry after repeater auth is skipped', async () => {
    const user = userEvent.setup();
    const onRequestTelemetry = vi.fn().mockResolvedValue(undefined);
    renderMeshcoreModal({ onRequestTelemetry });

    await user.click(screen.getByRole('button', { name: 'Sensor telemetry LPP' }));
    await user.click(screen.getByRole('button', { name: 'No password' }));

    expect(onRequestTelemetry).toHaveBeenCalledWith(meshcoreRepeaterNode.node_id);
  });

  it('invokes requestNeighbors for repeater nodes after auth is skipped', async () => {
    const user = userEvent.setup();
    const onRequestNeighbors = vi.fn().mockResolvedValue(undefined);
    renderMeshcoreModal({ onRequestNeighbors });

    await user.click(screen.getByRole('button', { name: 'Get Neighbors' }));
    await user.click(screen.getByRole('button', { name: 'No password' }));

    expect(onRequestNeighbors).toHaveBeenCalledWith(meshcoreRepeaterNode.node_id);
  });

  it('renders MeshCore status error banner from props', () => {
    renderMeshcoreModal({ meshcoreStatusError: 'Authentication failed' });
    expect(screen.getByText('Authentication failed')).toBeInTheDocument();
  });

  it('renders MeshCore telemetry error banner from props', () => {
    renderMeshcoreModal({ meshcoreTelemetryError: 'Request timed out (~30s)' });
    expect(screen.getByText('Request timed out (~30s)')).toBeInTheDocument();
  });

  it('renders MeshCore trace error banner from props', () => {
    renderMeshcoreModal({ meshcorePingError: 'Node not found (no encryption key)' });
    expect(screen.getByText('Node not found (no encryption key)')).toBeInTheDocument();
  });

  it('calls onToggleFavorite when favorite is clicked', async () => {
    const user = userEvent.setup();
    const onToggleFavorite = vi.fn();
    renderMeshcoreModal({ onToggleFavorite });

    await user.click(screen.getByRole('button', { name: 'Add to favorites' }));

    expect(onToggleFavorite).toHaveBeenCalledWith(meshcoreRepeaterNode.node_id, true);
  });

  it('calls onDeleteNode after delete confirmation', async () => {
    const user = userEvent.setup();
    const onDeleteNode = vi.fn().mockResolvedValue(undefined);
    renderMeshcoreModal({ onDeleteNode });

    await user.click(screen.getByRole('button', { name: 'Delete Node' }));
    await user.click(screen.getByRole('button', { name: 'Confirm Delete' }));

    expect(onDeleteNode).toHaveBeenCalledWith(meshcoreRepeaterNode.node_id);
  });

  it('shows translated MQTT delete failure when active identity is connected', async () => {
    const user = userEvent.setup();
    const onDeleteNode = vi
      .fn()
      .mockRejectedValue(
        markDeleteActiveMqttIdentityError(
          'Cannot delete active MQTT identity while MQTT is connected',
        ),
      );
    render(
      <NodeDetailModal
        node={mockNode}
        protocol="meshtastic"
        onClose={vi.fn()}
        onRequestPosition={vi.fn().mockResolvedValue(undefined)}
        onTraceRoute={vi.fn().mockResolvedValue(undefined)}
        onDeleteNode={onDeleteNode}
        onToggleFavorite={vi.fn()}
        isConnected={true}
        homeNode={null}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Delete Node' }));
    await user.click(screen.getByRole('button', { name: 'Confirm Delete' }));

    const status = screen.getByText('Delete failed. Disconnect MQTT and try again.');
    expect(status).toBeInTheDocument();
    expect(status).toHaveClass('text-red-300');
  });

  it('renders the node status string when one has been heard', () => {
    render(
      <NodeDetailModal
        node={mockNode}
        protocol="meshtastic"
        onClose={vi.fn()}
        onRequestPosition={vi.fn().mockResolvedValue(undefined)}
        onTraceRoute={vi.fn().mockResolvedValue(undefined)}
        onDeleteNode={vi.fn().mockResolvedValue(undefined)}
        onToggleFavorite={vi.fn()}
        isConnected={true}
        homeNode={null}
        nodeStatuses={
          new Map([
            [
              mockNode.node_id,
              { from: mockNode.node_id, status: 'On patrol', timestamp: Date.now() },
            ],
          ])
        }
      />,
    );

    expect(screen.getByText('Status')).toBeInTheDocument();
    expect(screen.getByText('On patrol')).toBeInTheDocument();
  });

  it('omits the node status section without a status', () => {
    render(
      <NodeDetailModal
        node={mockNode}
        protocol="meshtastic"
        onClose={vi.fn()}
        onRequestPosition={vi.fn().mockResolvedValue(undefined)}
        onTraceRoute={vi.fn().mockResolvedValue(undefined)}
        onDeleteNode={vi.fn().mockResolvedValue(undefined)}
        onToggleFavorite={vi.fn()}
        isConnected={true}
        homeNode={null}
        nodeStatuses={new Map()}
      />,
    );

    expect(screen.queryByText(/^Updated /)).toBeNull();
  });

  it('renders Pax Counter section when data is present', () => {
    render(
      <NodeDetailModal
        node={mockNode}
        protocol="meshtastic"
        onClose={vi.fn()}
        onRequestPosition={vi.fn().mockResolvedValue(undefined)}
        onTraceRoute={vi.fn().mockResolvedValue(undefined)}
        onDeleteNode={vi.fn().mockResolvedValue(undefined)}
        onToggleFavorite={vi.fn()}
        isConnected={true}
        homeNode={null}
        paxCounterData={
          new Map([
            [
              mockNode.node_id,
              [
                { from: mockNode.node_id, count: 8, timestamp: Date.now() - 1000 },
                { from: mockNode.node_id, count: 12, timestamp: Date.now() },
              ],
            ],
          ])
        }
      />,
    );

    expect(screen.getByText('Pax Counter')).toBeInTheDocument();
    expect(screen.getByText('Detected Count')).toBeInTheDocument();
    expect(screen.getByText('12')).toBeInTheDocument();
    expect(screen.getByLabelText('Pax counter recent history')).toBeInTheDocument();
  });

  it('renders Detection Sensor event log and Range Test section', () => {
    const now = Date.now();
    const textBytes = new TextEncoder().encode('motion detected');
    const rangeBytes = new TextEncoder().encode('seq=1 snr=5.5 rssi=-80');
    render(
      <NodeDetailModal
        node={mockNode}
        protocol="meshtastic"
        onClose={vi.fn()}
        onRequestPosition={vi.fn().mockResolvedValue(undefined)}
        onTraceRoute={vi.fn().mockResolvedValue(undefined)}
        onDeleteNode={vi.fn().mockResolvedValue(undefined)}
        onToggleFavorite={vi.fn()}
        isConnected={true}
        homeNode={null}
        detectionSensorEvents={
          new Map([
            [
              mockNode.node_id,
              [
                {
                  from: mockNode.node_id,
                  data: textBytes,
                  timestamp: now,
                  text: 'motion detected',
                },
              ],
            ],
          ])
        }
        rangeTestPackets={
          new Map([
            [
              mockNode.node_id,
              [
                {
                  from: mockNode.node_id,
                  data: new TextEncoder().encode('seq=1 snr=5 rssi=-90'),
                  timestamp: now - 2000,
                },
                { from: mockNode.node_id, data: rangeBytes, timestamp: now },
              ],
            ],
          ])
        }
      />,
    );

    expect(screen.getByText(/Detection Sensor/)).toBeInTheDocument();
    expect(screen.getByText('motion detected')).toBeInTheDocument();
    expect(screen.getByText(/Range Test/)).toBeInTheDocument();
    expect(screen.getByLabelText('Range test packet log')).toBeInTheDocument();
  });
});

describe('NodeDetailModal MeshCore contact on the radio', () => {
  const BADGES = ['Synced', 'On Radio', 'Only in DB'];
  const BUTTONS = ['Remove from Radio', 'Add to Radio'];
  /** A radio without contacts. */
  const radio = {
    addOrUpdateContact: vi.fn(),
    removeContact: vi.fn(),
    on: (_event: number, cb: (start: { count: number }) => void) => {
      cb({ count: 0 });
    },
    off: () => {},
    getContacts: () => Promise.resolve([]),
  };
  const key = meshcoreKeyForNodeId(meshcoreRepeaterNode.node_id);
  let row: { public_key: string; on_radio: number | null } | null;
  const { db } = window.electronAPI;

  beforeEach(() => {
    ensureOfflineProtocolIdentities();
    useNodeStore.setState({ nodes: {} });
    vi.mocked(db.getNodeNote).mockResolvedValue(null);
    vi.mocked(db.getMeshcoreContactCount).mockReset().mockResolvedValue(1);
    vi.mocked(db.getMeshcoreContactById).mockImplementation(() => Promise.resolve(row as never));
    vi.mocked(db.saveMeshcoreContact).mockImplementation((saved) => {
      row = { public_key: saved.public_key, on_radio: saved.on_radio ?? row?.on_radio ?? null };
      return Promise.resolve(undefined);
    });
    radio.addOrUpdateContact.mockReset().mockResolvedValue(undefined);
    radio.removeContact.mockReset().mockResolvedValue(undefined);
    vi.spyOn(connectionDriver, 'getHandle').mockReturnValue(radio);
  });

  afterEach(() => {
    vi.mocked(connectionDriver.getHandle).mockRestore();
    vi.mocked(db.saveMeshcoreContact).mockReset().mockResolvedValue(undefined);
  });

  const savedRow = (on_radio: number | null) => ({
    public_key: meshcoreKeyHexForNodeId(meshcoreRepeaterNode.node_id),
    on_radio,
  });
  const shown = (labels: string[]) => labels.filter((label) => screen.queryByText(label));

  it.each([
    { title: 'on the radio', saved: savedRow(1), badge: ['Synced'], button: ['Remove from Radio'] },
    { title: 'off the radio', saved: savedRow(0), badge: ['Only in DB'], button: ['Add to Radio'] },
    { title: 'not known yet', saved: savedRow(null), badge: [], button: [] },
    { title: 'without a saved contact', saved: null, badge: [], button: [] },
  ])('shows the saved state: $title', async ({ saved, badge, button }) => {
    row = saved;
    renderMeshcoreModal();
    await waitFor(() => {
      expect(db.getMeshcoreContactCount).toHaveBeenCalled();
    });
    await act(() => Promise.resolve());

    expect(shown(BADGES)).toEqual(badge);
    expect(shown(BUTTONS)).toEqual(button);
  });

  it('adds the contact to the radio', async () => {
    row = savedRow(0);
    const user = userEvent.setup();
    renderMeshcoreModal();

    await user.click(await screen.findByRole('button', { name: 'Add to Radio' }));

    expect(await screen.findByText('Synced')).toBeInTheDocument();
    expect(radio.addOrUpdateContact.mock.calls[0].slice(0, 2)).toEqual([key, 2]);
  });

  it('removes the contact from the radio', async () => {
    row = savedRow(1);
    const user = userEvent.setup();
    renderMeshcoreModal();

    await user.click(await screen.findByRole('button', { name: 'Remove from Radio' }));

    expect(await screen.findByText('Only in DB')).toBeInTheDocument();
    expect(radio.removeContact).toHaveBeenCalledWith(key);
  });

  it('says so when the connection is gone', async () => {
    row = savedRow(1);
    vi.mocked(connectionDriver.getHandle).mockReturnValue(null);
    const user = userEvent.setup();
    renderMeshcoreModal();

    await user.click(await screen.findByRole('button', { name: 'Remove from Radio' }));

    expect(await screen.findByText(/^Not connected/)).toBeInTheDocument();
    expect(row.on_radio).toBe(1);
  });

  it.each([
    { button: 'Add to Radio', before: 0, message: /contact list is full/i },
    { button: 'Remove from Radio', before: 1, message: 'Remove from radio failed' },
  ])('keeps the state when the radio refuses: $button', async ({ button, before, message }) => {
    row = savedRow(before);
    radio.addOrUpdateContact.mockRejectedValue({ errCode: 3 });
    radio.removeContact.mockRejectedValue({ errCode: 1 });
    const user = userEvent.setup();
    renderMeshcoreModal();

    await user.click(await screen.findByRole('button', { name: button }));

    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: button })).toBeInTheDocument();
    expect(row.on_radio).toBe(before);
  });
});

describe('NodeDetailModal MeshCore owner information', () => {
  beforeEach(() => {
    localStorage.clear();
    clearAllMeshcoreRepeaterEphemeralPasswords();
    ensureOfflineProtocolIdentities();
    vi.mocked(window.electronAPI.db.getMeshcoreContactById).mockResolvedValue(null);
    vi.mocked(window.electronAPI.db.getMeshcoreContactCount).mockResolvedValue(1);
    vi.mocked(window.electronAPI.db.getNodeNote).mockResolvedValue(null);
    useNodeStore.setState({ nodes: {} });
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('renders cached owner info lines and a Refresh control', () => {
    renderMeshcoreModal({
      meshcoreOwnerInfo: {
        status: 'ok',
        text: 'Operator|Grid: 14',
        fetchedAt: 1_700_000_000_000,
      },
      onRequestMeshcoreOwnerInfo: vi.fn().mockResolvedValue(null),
    });
    expect(screen.getByText('Operator')).toBeInTheDocument();
    expect(screen.getByText('Grid: 14')).toBeInTheDocument();
    expect(screen.getByText(/Read at/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Refresh owner information' })).toBeInTheDocument();
  });

  it('requests owner info once on open when nothing is cached', async () => {
    const onRequest = vi.fn().mockResolvedValue({
      status: 'needs-password',
      fetchedAt: Date.now(),
    });
    const { rerender } = renderMeshcoreModal({
      onRequestMeshcoreOwnerInfo: onRequest,
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(800);
    });
    expect(onRequest).toHaveBeenCalledTimes(1);
    expect(onRequest).toHaveBeenCalledWith(meshcoreRepeaterNode.node_id, { force: false });

    rerender(
      <NodeDetailModal
        node={meshcoreRepeaterNode}
        protocol="meshcore"
        onClose={vi.fn()}
        onRequestPosition={vi.fn().mockResolvedValue(undefined)}
        onTraceRoute={vi.fn().mockResolvedValue(undefined)}
        onDeleteNode={vi.fn().mockResolvedValue(undefined)}
        onToggleFavorite={vi.fn()}
        onRequestRepeaterStatus={vi.fn().mockResolvedValue(undefined)}
        onMessageNode={vi.fn()}
        isConnected={true}
        homeNode={null}
        meshcoreOwnerInfo={{ status: 'needs-password', fetchedAt: Date.now() }}
        onRequestMeshcoreOwnerInfo={onRequest}
      />,
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(800);
    });
    expect(onRequest).toHaveBeenCalledTimes(1);
  });

  it('does not request when a non-error entry is already cached', async () => {
    const onRequest = vi.fn().mockResolvedValue(null);
    renderMeshcoreModal({
      meshcoreOwnerInfo: { status: 'ok', text: 'Cached', fetchedAt: Date.now() },
      onRequestMeshcoreOwnerInfo: onRequest,
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(800);
    });
    expect(onRequest).not.toHaveBeenCalled();
  });

  it('hides the section for Chat contacts and our own node', async () => {
    const onRequest = vi.fn().mockResolvedValue(null);
    const { unmount } = renderMeshcoreModal({
      node: { ...meshcoreRepeaterNode, hw_model: 'Chat' },
      onRequestMeshcoreOwnerInfo: onRequest,
    });
    expect(screen.queryByText('Owner information')).not.toBeInTheDocument();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(800);
    });
    expect(onRequest).not.toHaveBeenCalled();
    unmount();

    renderMeshcoreModal({
      homeNode: meshcoreRepeaterNode,
      onRequestMeshcoreOwnerInfo: onRequest,
    });
    expect(screen.queryByText('Owner information')).not.toBeInTheDocument();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(800);
    });
    expect(onRequest).not.toHaveBeenCalled();
  });

  it('shows needs-password and unsupported hints', () => {
    const { unmount } = renderMeshcoreModal({
      meshcoreOwnerInfo: { status: 'needs-password', fetchedAt: Date.now() },
      onRequestMeshcoreOwnerInfo: vi.fn(),
    });
    expect(
      screen.getByText(/Owner information needs an admin password\. Save one below/),
    ).toBeInTheDocument();
    unmount();

    renderMeshcoreModal({
      meshcoreOwnerInfo: { status: 'unsupported', fetchedAt: Date.now() },
      onRequestMeshcoreOwnerInfo: vi.fn(),
    });
    expect(
      screen.getByText('This firmware does not support owner information.'),
    ).toBeInTheDocument();
  });

  it('Refresh forces a re-read', async () => {
    const onRequest = vi.fn().mockResolvedValue({
      status: 'ok',
      text: 'Operator',
      fetchedAt: Date.now(),
    });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderMeshcoreModal({
      meshcoreOwnerInfo: { status: 'ok', text: 'Operator', fetchedAt: Date.now() },
      onRequestMeshcoreOwnerInfo: onRequest,
    });
    await user.click(screen.getByRole('button', { name: 'Refresh owner information' }));
    expect(onRequest).toHaveBeenCalledWith(meshcoreRepeaterNode.node_id, { force: true });
  });

  it('shows a deferred hint (not loading) when the request returns null', async () => {
    const onRequest = vi.fn().mockResolvedValue(null);
    renderMeshcoreModal({
      onRequestMeshcoreOwnerInfo: onRequest,
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(800);
    });
    expect(onRequest).toHaveBeenCalledTimes(1);
    expect(
      screen.getByText(/Owner information is waiting for the radio\. Use Refresh to try again/),
    ).toBeInTheDocument();
    expect(screen.queryByText('Reading owner information…')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Refresh owner information' })).toBeEnabled();
  });

  it('re-reads with force when a password is saved in the modal', async () => {
    vi.mocked(window.electronAPI.secureSecrets.set).mockResolvedValue({
      available: true,
      persistent: true,
      verified: true,
    });
    const onRequest = vi.fn().mockResolvedValue({
      status: 'ok',
      text: 'Operator',
      fetchedAt: Date.now(),
    });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderMeshcoreModal({
      meshcoreOwnerInfo: { status: 'needs-password', fetchedAt: Date.now() },
      onRequestMeshcoreOwnerInfo: onRequest,
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(800);
    });
    onRequest.mockClear();

    await user.click(screen.getByRole('button', { name: 'Save password' }));
    await user.type(screen.getByLabelText('Admin password (optional)'), 'secret');
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(800);
    });
    expect(onRequest).toHaveBeenCalledWith(meshcoreRepeaterNode.node_id, { force: true });
  });
});

describe('NodeDetailModal MeshCore path names', () => {
  beforeEach(() => {
    usePathHistoryStore.setState({ records: new Map(), lruOrder: [] });
  });

  it('shows resolved repeater names in Path Trace rows', () => {
    const relayId = 0xaa;
    const destId = 0xbb;
    const dest: MeshNode = {
      ...meshcoreRepeaterNode,
      node_id: destId,
      long_name: 'Dest Node',
    };
    const relay: MeshNode = {
      ...meshcoreRepeaterNode,
      node_id: relayId,
      long_name: 'Relay Alpha',
    };
    renderMeshcoreModal({
      node: dest,
      nodes: new Map([
        [destId, dest],
        [relayId, relay],
      ]),
      meshcoreTraceResult: {
        pathLen: 2,
        pathHashes: [0xaa, 0xbb],
        hashSizeBytes: 1,
        pathSnrs: [4.5, 3],
        lastSnr: 2.5,
        tag: 1,
      },
    });
    expect(screen.getByText('Path Trace')).toBeInTheDocument();
    expect(screen.getByTitle('AA → Relay Alpha')).toHaveTextContent('Relay Alpha');
    expect(screen.getByTitle('Dest Node')).toHaveTextContent('Dest Node');
  });

  it('copies the Path Trace with hop names, hashes and SNR', async () => {
    const { writeClipboardText } = await import('@/renderer/lib/writeClipboardText');
    const writeText = vi.mocked(writeClipboardText);
    writeText.mockClear();
    const relayId = 0xaa;
    const destId = 0xbb;
    const dest: MeshNode = { ...meshcoreRepeaterNode, node_id: destId, long_name: 'Dest Node' };
    const relay: MeshNode = { ...meshcoreRepeaterNode, node_id: relayId, long_name: 'Relay Alpha' };
    renderMeshcoreModal({
      node: dest,
      nodes: new Map([
        [destId, dest],
        [relayId, relay],
      ]),
      meshcoreTraceResult: {
        pathLen: 2,
        pathHashes: [0xaa, 0xbb],
        hashSizeBytes: 1,
        pathSnrs: [4.5, 3],
        lastSnr: 2.5,
        tag: 1,
      },
    });
    await userEvent.setup().click(screen.getByRole('button', { name: 'Copy route' }));
    const arrow = String.fromCodePoint(0x2192);
    expect(writeText).toHaveBeenCalledExactlyOnceWith(
      `Relay Alpha [AA] +4.50 dB ${arrow} Dest Node +2.50 dB`,
    );
  });

  it('shows no Copy route button before a MeshCore trace has run', () => {
    const dest: MeshNode = { ...meshcoreRepeaterNode, node_id: 0xbb, long_name: 'Dest Node' };
    renderMeshcoreModal({ node: dest, nodes: new Map([[0xbb, dest]]) });
    expect(screen.queryByRole('button', { name: 'Copy route' })).not.toBeInTheDocument();
  });

  it('labels saved path history without claiming it is the current radio route', () => {
    const relayId = 0xee;
    const destId = 0xdd;
    const dest: MeshNode = {
      ...meshcoreRepeaterNode,
      node_id: destId,
      long_name: 'Dest Node',
    };
    const relay: MeshNode = {
      ...meshcoreRepeaterNode,
      node_id: relayId,
      long_name: 'Via Relay',
    };
    usePathHistoryStore.getState().recordPathUpdated(destId, [0xee, 0xdd], 1, false);
    renderMeshcoreModal({
      node: dest,
      nodes: new Map([
        [destId, dest],
        [relayId, relay],
      ]),
    });
    expect(screen.getByText('Saved path')).toBeInTheDocument();
    expect(screen.queryByText('Current route')).not.toBeInTheDocument();
    expect(screen.getByText(/may differ from the radio’s current send path/)).toBeInTheDocument();
    expect(screen.getByTitle('EE → Via Relay')).toHaveTextContent('Via Relay');
    expect(screen.getByText(/▣\s*Dest Node/)).toBeInTheDocument();
  });
});

describe('NodeDetailModal verification badges', () => {
  function renderWith(
    overrides: Partial<MeshNode>,
    protocol: 'meshtastic' | 'meshcore' = 'meshtastic',
  ) {
    return render(
      <NodeDetailModal
        node={{ ...mockNode, ...overrides }}
        protocol={protocol}
        onClose={vi.fn()}
        onRequestPosition={vi.fn().mockResolvedValue(undefined)}
        onTraceRoute={vi.fn().mockResolvedValue(undefined)}
        onDeleteNode={vi.fn().mockResolvedValue(undefined)}
        onToggleFavorite={vi.fn()}
        isConnected={true}
        homeNode={null}
      />,
    );
  }

  it('shows only the XEdDSA badge when just that flag is set', () => {
    renderWith({ has_xeddsa_signed: true });

    expect(screen.getByText('XEdDSA signed')).toBeTruthy();
    expect(screen.queryByText('Key verified')).toBeNull();
  });

  it('shows only the key badge when just that flag is set', () => {
    renderWith({ key_manually_verified: true });

    expect(screen.getByText('Key verified')).toBeTruthy();
    expect(screen.queryByText('XEdDSA signed')).toBeNull();
  });

  it('shows both badges together', () => {
    renderWith({ has_xeddsa_signed: true, key_manually_verified: true });

    expect(screen.getByText('XEdDSA signed')).toBeTruthy();
    expect(screen.getByText('Key verified')).toBeTruthy();
  });

  it('hides both badges when neither flag is set', () => {
    renderWith({});

    expect(screen.queryByText('XEdDSA signed')).toBeNull();
    expect(screen.queryByText('Key verified')).toBeNull();
  });

  it('hides the badges for non-Meshtastic nodes', () => {
    renderWith({ has_xeddsa_signed: true, key_manually_verified: true }, 'meshcore');

    expect(screen.queryByText('XEdDSA signed')).toBeNull();
    expect(screen.queryByText('Key verified')).toBeNull();
  });

  it('has no axe violations with both badges rendered', async () => {
    const { container } = renderWith({ has_xeddsa_signed: true, key_manually_verified: true });
    hydrateAxeThemeColors(container);

    const results = await axe(container);

    expect(results).toHaveNoViolations();
  });
});

describe('NodeDetailModal bearing and range', () => {
  const trusted: OurPositionReference = {
    lat: 39.7,
    lon: -105.0,
    source: 'device',
    trust: 'trusted',
  };

  beforeEach(() => {
    localStorage.clear();
    mockDiagnostics.ourPositionReference = null;
  });

  function renderNode(overrides: Partial<React.ComponentProps<typeof NodeDetailModal>> = {}) {
    return render(
      <NodeDetailModal
        node={mockNode}
        onClose={vi.fn()}
        onToggleFavorite={vi.fn()}
        isConnected={true}
        homeNode={null}
        {...overrides}
      />,
    );
  }

  it('shows bearing and distance in miles from a trusted position', async () => {
    mockDiagnostics.ourPositionReference = trusted;
    const { container } = renderNode();
    expect(screen.getByTestId('node-bearing-range')).toHaveTextContent('000° · 20.7 mi');
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('uses kilometres when the distance unit setting is km', () => {
    mergeAppSettingsPartial({ distanceUnit: 'km' }, 'NodeDetailModal.test');
    mockDiagnostics.ourPositionReference = trusted;
    renderNode();
    expect(screen.getByTestId('node-bearing-range')).toHaveTextContent('000° · 33.4 km');
  });

  it('hides without a position reference', () => {
    renderNode();
    expect(screen.queryByTestId('node-bearing-range')).not.toBeInTheDocument();
  });

  it('hides when our position is not trusted', () => {
    mockDiagnostics.ourPositionReference = { ...trusted, trust: 'approximate' };
    renderNode();
    expect(screen.queryByTestId('node-bearing-range')).not.toBeInTheDocument();
  });

  it('hides for our own node', () => {
    mockDiagnostics.ourPositionReference = trusted;
    renderNode({ homeNode: mockNode });
    expect(screen.queryByTestId('node-bearing-range')).not.toBeInTheDocument();
  });

  it('hides when the node has no position', () => {
    mockDiagnostics.ourPositionReference = trusted;
    renderNode({ node: { ...mockNode, latitude: null, longitude: null } });
    expect(screen.queryByTestId('node-bearing-range')).not.toBeInTheDocument();
  });
});

describe('NodeDetailModal pane variant', () => {
  function renderPane(onClose = vi.fn()) {
    return render(
      <NodeDetailModal
        variant="pane"
        node={mockNode}
        onClose={onClose}
        onRequestPosition={vi.fn().mockResolvedValue(undefined)}
        onTraceRoute={vi.fn().mockResolvedValue(undefined)}
        onDeleteNode={vi.fn().mockResolvedValue(undefined)}
        onToggleFavorite={vi.fn()}
        isConnected={true}
        homeNode={null}
      />,
    );
  }

  it('renders inline as a labelled region, not a modal dialog', async () => {
    const { container } = renderPane();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('complementary', { name: 'TEST' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Close dialog' })).not.toBeInTheDocument();
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('sizes Message like the modal (shared action row)', () => {
    render(
      <NodeDetailModal
        variant="pane"
        node={mockNode}
        onClose={vi.fn()}
        onRequestPosition={vi.fn().mockResolvedValue(undefined)}
        onTraceRoute={vi.fn().mockResolvedValue(undefined)}
        onDeleteNode={vi.fn().mockResolvedValue(undefined)}
        onToggleFavorite={vi.fn()}
        onMessageNode={vi.fn()}
        isConnected={true}
        homeNode={null}
      />,
    );
    expect(screen.getByRole('button', { name: 'Message' }).className).toContain(
      'min-w-[8rem] flex-1',
    );
    expect(screen.getByRole('button', { name: 'Message' }).className).not.toContain(
      'order-first basis-full',
    );
  });

  it('puts Trace Route inside the scroller after body details (modal flow)', () => {
    renderPane();
    const longName = screen.getByText('Long Name');
    const hops = screen.getByText('Hops');
    const trace = screen.getByRole('button', { name: 'Trace Route' });
    const scroll = document.querySelector('.overflow-y-auto');
    expect(scroll).not.toBeNull();
    expect(scroll?.contains(trace)).toBe(true);
    expect(longName.compareDocumentPosition(trace) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(hops.compareDocumentPosition(trace) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('leaves focus and Escape to the list, and closes from its own button', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const before = document.createElement('button');
    document.body.appendChild(before);
    before.focus();
    try {
      renderPane(onClose);
      expect(before).toHaveFocus();
      await user.keyboard('{Escape}');
      expect(onClose).not.toHaveBeenCalled();
      await user.click(screen.getByRole('button', { name: 'Close details' }));
      expect(onClose).toHaveBeenCalledOnce();
    } finally {
      before.remove();
    }
  });

  it('pins close top-right and keeps Watch/Block under identity', async () => {
    ensureOfflineProtocolIdentities();
    useBlockStore.setState({ byProtocol: {} });
    useNodeStore.setState({ nodes: {} });
    const pubkeyHex = meshcoreKeyHexForNodeId(meshcoreRepeaterNode.node_id);
    vi.mocked(window.electronAPI.db.getMeshcoreContactById).mockResolvedValue({
      public_key: pubkeyHex,
      on_radio: 0,
    } as unknown as Awaited<ReturnType<typeof window.electronAPI.db.getMeshcoreContactById>>);

    renderMeshcoreModal({
      variant: 'pane',
      node: {
        ...meshcoreRepeaterNode,
        long_name: 'FNL-LONGM-SIL-RE-A7FA',
        short_name: 'FNL-L',
        hops_away: 1,
      },
    });

    const titleActions = await screen.findByTestId('node-detail-title-actions');
    const identity = screen.getByTestId('node-detail-identity');
    const meta = screen.getByTestId('node-detail-meta');
    const actions = screen.getByTestId('node-detail-header-actions');
    const pubkeyRow = await screen.findByTestId('node-detail-pubkey');
    const close = screen.getByRole('button', { name: 'Close details' });

    expect(titleActions).toContainElement(close);
    expect(actions).not.toContainElement(close);
    expect(close.compareDocumentPosition(identity) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(
      identity.compareDocumentPosition(actions) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(meta.className).toMatch(/\bflex-wrap\b/);
    expect(actions.className).toMatch(/\bw-full\b/);

    const pubkeyEl = screen.getByText(pubkeyHex);
    expect(pubkeyEl).toHaveTextContent(pubkeyHex);
    expect(pubkeyRow).toContainElement(pubkeyEl);
    expect(screen.getByRole('button', { name: 'Watch' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Block:/ })).toBeInTheDocument();
    expect(
      screen.getByRole('button', {
        name: 'Block channel posts from anyone named FNL-LONGM-SIL-RE-A7FA',
      }),
    ).toBeInTheDocument();
  });

  it.each(['modal', 'pane'] as const)('exposes the same body markers for variant=%s', (variant) => {
    render(
      <NodeDetailModal
        variant={variant}
        node={mockNode}
        onClose={vi.fn()}
        onRequestPosition={vi.fn().mockResolvedValue(undefined)}
        onTraceRoute={vi.fn().mockResolvedValue(undefined)}
        onDeleteNode={vi.fn().mockResolvedValue(undefined)}
        onToggleFavorite={vi.fn()}
        onShowOnMap={vi.fn()}
        isConnected={true}
        homeNode={null}
      />,
    );
    expect(screen.getByText('Long Name')).toBeInTheDocument();
    expect(screen.getByText('Hops')).toBeInTheDocument();
    expect(screen.getByText('Position')).toBeInTheDocument();
    expect(screen.getByText('Routing Health')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Trace Route' })).toBeInTheDocument();
  });
});

describe('NodeDetailModal LoRa node block', () => {
  beforeEach(() => {
    useBlockStore.setState({ byProtocol: {} });
    vi.mocked(window.electronAPI.db.blockContact).mockClear();
    vi.mocked(window.electronAPI.db.unblockContact).mockClear();
  });

  it('blocks a Meshtastic node under the stable LoRa scope and then offers Unblock', async () => {
    const user = userEvent.setup();
    render(
      <NodeDetailModal
        node={mockNode}
        protocol="meshtastic"
        onClose={vi.fn()}
        onRequestPosition={vi.fn().mockResolvedValue(undefined)}
        onTraceRoute={vi.fn().mockResolvedValue(undefined)}
        onDeleteNode={vi.fn().mockResolvedValue(undefined)}
        onToggleFavorite={vi.fn()}
        isConnected={true}
        homeNode={null}
      />,
    );

    await user.click(screen.getByRole('button', { name: /^Block:/ }));

    expect(window.electronAPI.db.blockContact).toHaveBeenCalledWith(
      'meshtastic',
      LORA_BLOCKLIST_SCOPE_ID,
      String(mockNode.node_id),
    );
    expect(await screen.findByRole('button', { name: /^Unblock:/ })).toBeInTheDocument();
    expect(useBlockStore.getState().isBlocked(String(mockNode.node_id), 'meshtastic')).toBe(true);
  });
});

describe('NodeDetailModal key verification', () => {
  const peerKey = 'ab'.repeat(32);

  function renderVerify(opts: {
    firmware?: string;
    radioConnected?: boolean;
    node?: Partial<MeshNode>;
    protocol?: 'meshtastic' | 'meshcore';
  }) {
    const identityId = OFFLINE_MESHTASTIC_IDENTITY_ID;
    setConnection(identityId, { firmwareVersion: opts.firmware });
    return render(
      <NodeDetailModal
        node={{ ...mockNode, public_key_hex: peerKey, ...opts.node }}
        protocol={opts.protocol ?? 'meshtastic'}
        onClose={vi.fn()}
        onToggleFavorite={vi.fn()}
        isConnected={true}
        radioConnected={opts.radioConnected ?? true}
        homeNode={null}
      />,
    );
  }

  beforeEach(() => {
    ensureOfflineProtocolIdentities();
    resetKeyVerificationStore();
    useNodeStore.setState({ nodes: {} });
  });

  it('shows an unsupported-firmware notice on firmware older than 2.7', () => {
    renderVerify({ firmware: '2.6.11.abc1234' });
    expect(screen.getByText(/needs Meshtastic firmware 2\.7 or newer/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Verify key…' })).toBeNull();
  });

  it('starts verification on supported firmware', async () => {
    const sender = vi.fn().mockResolvedValue(undefined);
    const unregister = registerMeshtasticKeyVerificationSender(sender);
    const user = userEvent.setup();
    renderVerify({ firmware: '2.7.15.abc1234' });
    await user.click(screen.getByRole('button', { name: 'Verify key…' }));
    expect(sender).toHaveBeenCalledWith({ type: 'initiate', remoteNodeNum: mockNode.node_id });
    expect(useKeyVerificationStore.getState().session).toMatchObject({
      phase: 'initiating',
      remoteNodeNum: mockNode.node_id,
    });
    unregister();
  });

  it('explains the trust model', () => {
    renderVerify({ firmware: '2.7.0' });
    expect(screen.getByText('How key trust works')).toBeInTheDocument();
    expect(screen.getByText(/compared a security number/)).toBeInTheDocument();
    expect(screen.getByText(/checked a signature from this node/)).toBeInTheDocument();
  });

  it('asks for a public key when the node has none', () => {
    renderVerify({ firmware: '2.7.0', node: { public_key_hex: undefined } });
    expect(screen.getByText(/has not shared a public key yet/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Verify key…' })).toBeNull();
  });

  it('disables verification for an already-verified node', () => {
    renderVerify({ firmware: '2.7.0', node: { key_manually_verified: true } });
    expect(screen.getByRole('button', { name: 'Verify key…' })).toBeDisabled();
  });

  it('hides the section for non-Meshtastic protocols', () => {
    renderVerify({ firmware: '2.7.0', protocol: 'meshcore' });
    expect(screen.queryByText('Verify public key')).toBeNull();
  });

  it('has no axe violations', async () => {
    const { container } = renderVerify({ firmware: '2.7.0' });
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe('NodeDetailModal foreign LoRa heading & nested modal Escape', () => {
  afterEach(() => {
    mockDiagnostics.foreignLoraDetections = [];
  });

  it('interpolates foreign LoRa count instead of rendering literal {{count}}', () => {
    mockDiagnostics.foreignLoraDetections = [
      {
        packetClass: 'meshcore',
        lastSenderId: 0x22222222,
        rssi: -70,
        snr: 6,
        proximity: 'nearby',
        detectedAt: Date.now() - 60_000,
      },
      {
        packetClass: 'unknown-lora',
        lastSenderId: 0x33333333,
        rssi: -82,
        snr: 2,
        proximity: 'nearby',
        detectedAt: Date.now() - 30_000,
      },
    ];

    render(
      <NodeDetailModal
        node={mockNode}
        homeNode={mockNode}
        isConnected
        onClose={vi.fn()}
        onToggleFavorite={vi.fn()}
        onMessageNode={vi.fn()}
        onRequestPosition={vi.fn().mockResolvedValue(undefined)}
        onTraceRoute={vi.fn().mockResolvedValue(undefined)}
        onDeleteNode={vi.fn().mockResolvedValue(undefined)}
      />,
    );

    const heading = screen.getByRole('heading', { name: /Other foreign LoRa overheard/i });
    expect(heading.textContent).toContain('(2)');
    expect(heading.textContent).not.toContain('{{count}}');
  });

  it('yields Escape when a nested modal or popup menu is open above NodeDetailModal', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(
      <NodeDetailModal
        node={mockNode}
        homeNode={null}
        isConnected
        onClose={onClose}
        onToggleFavorite={vi.fn()}
        onMessageNode={vi.fn()}
        onRequestPosition={vi.fn().mockResolvedValue(undefined)}
        onTraceRoute={vi.fn().mockResolvedValue(undefined)}
        onDeleteNode={vi.fn().mockResolvedValue(undefined)}
      />,
    );

    const nestedModal = document.createElement('div');
    nestedModal.setAttribute('aria-modal', 'true');
    nestedModal.style.zIndex = '10001';
    document.body.appendChild(nestedModal);
    try {
      await user.keyboard('{Escape}');
      expect(onClose).not.toHaveBeenCalled();
    } finally {
      nestedModal.remove();
    }

    const openMenu = document.createElement('div');
    openMenu.setAttribute('data-popup-menu-open', '');
    openMenu.tabIndex = -1;
    document.body.appendChild(openMenu);
    openMenu.focus();
    try {
      await user.keyboard('{Escape}');
      expect(onClose).not.toHaveBeenCalled();
    } finally {
      openMenu.remove();
    }

    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
