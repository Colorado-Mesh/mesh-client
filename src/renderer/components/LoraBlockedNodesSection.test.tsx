// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

import { hydrateAxeThemeColors } from '@/renderer/lib/a11yTestHelpers';
import { LORA_BLOCKLIST_SCOPE_ID, meshcoreChannelNameBlockKey } from '@/renderer/lib/loraBlocklist';
import type { MeshNode } from '@/renderer/lib/types';
import { useBlockStore } from '@/renderer/stores/blockStore';

import { buildBlockedRows, LoraBlockedNodesSection } from './LoraBlockedNodesSection';

function seed(hashes: string[], protocol: 'meshtastic' | 'meshcore' = 'meshtastic'): void {
  useBlockStore.setState({
    byProtocol: {
      [protocol]: {
        identityId: LORA_BLOCKLIST_SCOPE_ID,
        hashes: new Set(hashes),
        entries: hashes.map((hash) => ({ hash, createdAt: Date.UTC(2026, 0, 15) })),
        loaded: true,
      },
    },
  });
}

const PUB_KEY = 'cd'.repeat(32);

const ALICE_NODE = {
  node_id: 7,
  long_name: 'Alice',
  short_name: 'AL',
  public_key_hex: PUB_KEY,
} as MeshNode;

function aliceNameKey(): string {
  const key = meshcoreChannelNameBlockKey('Alice');
  if (key == null) throw new Error('expected a name key');
  return key;
}

describe('buildBlockedRows', () => {
  it('groups a MeshCore node id and pubkey into one row', () => {
    const entries = [
      { hash: '7', createdAt: 3 },
      { hash: PUB_KEY, createdAt: 2 },
    ];
    const rows = buildBlockedRows('meshcore', entries, new Map([[7, ALICE_NODE]]));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ label: 'Alice', kind: 'node', hashes: ['7', PUB_KEY] });
  });

  it('shows a name filter as its own row with the decoded name, never merged into the node', () => {
    const nameKey = aliceNameKey();
    const entries = [
      { hash: '7', createdAt: 3 },
      { hash: PUB_KEY, createdAt: 2 },
      { hash: nameKey, createdAt: 1 },
    ];
    const rows = buildBlockedRows('meshcore', entries, new Map([[7, ALICE_NODE]]));
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.kind === 'node')?.hashes).toEqual(['7', PUB_KEY]);
    expect(rows.find((r) => r.kind === 'name')).toMatchObject({
      label: 'Alice',
      hashes: [nameKey],
    });
  });

  it('keeps a name filter when no node is known and does not invent a node row', () => {
    const rows = buildBlockedRows(
      'meshcore',
      [{ hash: aliceNameKey(), createdAt: 1 }],
      new Map<number, MeshNode>(),
    );
    expect(rows).toEqual([expect.objectContaining({ kind: 'name', label: 'Alice' })]);
  });

  it('keeps unresolved keys as their own rows with the raw key as label', () => {
    const rows = buildBlockedRows(
      'meshtastic',
      [{ hash: '99', createdAt: 1 }],
      new Map<number, MeshNode>(),
    );
    expect(rows).toEqual([expect.objectContaining({ kind: 'hash', label: '99', hashes: ['99'] })]);
  });
});

describe('LoraBlockedNodesSection', () => {
  beforeEach(() => {
    useBlockStore.setState({ byProtocol: {} });
    vi.mocked(window.electronAPI.db.unblockContact).mockClear();
  });

  it('shows the empty state', () => {
    render(<LoraBlockedNodesSection protocol="meshtastic" />);
    expect(screen.getByText('No blocked nodes.')).toBeInTheDocument();
  });

  it('labels known nodes by name and unblocks under the LoRa scope', async () => {
    const user = userEvent.setup();
    seed(['77']);
    const nodes = new Map<number, MeshNode>([
      [77, { node_id: 77, long_name: 'Noisy Node', short_name: 'NOIS' } as MeshNode],
    ]);
    render(<LoraBlockedNodesSection protocol="meshtastic" nodes={nodes} />);
    await user.click(screen.getByRole('button', { name: 'Unblock Noisy Node' }));
    await waitFor(() => {
      expect(window.electronAPI.db.unblockContact).toHaveBeenCalledWith(
        'meshtastic',
        LORA_BLOCKLIST_SCOPE_ID,
        '77',
      );
    });
    expect(useBlockStore.getState().isBlocked('77', 'meshtastic')).toBe(false);
  });

  it('shows one row per MeshCore node and one Unblock clears its id and pubkey only', async () => {
    const user = userEvent.setup();
    seed(['7', PUB_KEY, aliceNameKey()], 'meshcore');
    render(<LoraBlockedNodesSection protocol="meshcore" nodes={new Map([[7, ALICE_NODE]])} />);
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    await user.click(screen.getByRole('button', { name: 'Unblock Alice' }));
    await waitFor(() => {
      expect(window.electronAPI.db.unblockContact).toHaveBeenCalledTimes(2);
    });
    expect(useBlockStore.getState().isBlocked(PUB_KEY, 'meshcore')).toBe(false);
    // The name filter is an independent decision and survives the node unblock.
    expect(useBlockStore.getState().isBlocked(aliceNameKey(), 'meshcore')).toBe(true);
  });

  it('removes a name filter on its own row without unblocking the node', async () => {
    const user = userEvent.setup();
    seed(['7', PUB_KEY, aliceNameKey()], 'meshcore');
    render(<LoraBlockedNodesSection protocol="meshcore" nodes={new Map([[7, ALICE_NODE]])} />);
    expect(screen.getByText('Name filter: Alice')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Unblock Name filter: Alice' }));
    await waitFor(() => {
      expect(window.electronAPI.db.unblockContact).toHaveBeenCalledWith(
        'meshcore',
        LORA_BLOCKLIST_SCOPE_ID,
        aliceNameKey(),
      );
    });
    expect(window.electronAPI.db.unblockContact).toHaveBeenCalledTimes(1);
    expect(useBlockStore.getState().isBlocked('7', 'meshcore')).toBe(true);
    expect(useBlockStore.getState().isBlocked(aliceNameKey(), 'meshcore')).toBe(false);
  });

  it('has no axe violations with node and name-filter entries', async () => {
    seed(['7', PUB_KEY, aliceNameKey()], 'meshcore');
    const { container } = render(
      <LoraBlockedNodesSection protocol="meshcore" nodes={new Map([[7, ALICE_NODE]])} />,
    );
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
  });
});
