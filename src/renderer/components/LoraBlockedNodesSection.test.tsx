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

describe('buildBlockedRows', () => {
  it('groups a MeshCore node id, pubkey and name key into one row', () => {
    const nameKey = meshcoreChannelNameBlockKey('Alice');
    if (nameKey == null) throw new Error('expected a name key');
    const entries = [
      { hash: '7', createdAt: 3 },
      { hash: PUB_KEY, createdAt: 2 },
      { hash: nameKey, createdAt: 1 },
    ];
    const nodes = new Map<number, MeshNode>([
      [
        7,
        {
          node_id: 7,
          long_name: 'Alice',
          short_name: 'AL',
          public_key_hex: PUB_KEY,
        } as MeshNode,
      ],
    ]);
    const rows = buildBlockedRows('meshcore', entries, nodes);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ label: 'Alice', hashes: ['7', PUB_KEY, nameKey] });
  });

  it('keeps unresolved keys as their own rows with the raw key as label', () => {
    const rows = buildBlockedRows(
      'meshtastic',
      [{ hash: '99', createdAt: 1 }],
      new Map<number, MeshNode>(),
    );
    expect(rows).toEqual([expect.objectContaining({ label: '99', hashes: ['99'] })]);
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

  it('shows one row per MeshCore node and one Unblock clears all of its keys', async () => {
    const user = userEvent.setup();
    const nameKey = meshcoreChannelNameBlockKey('Alice');
    if (nameKey == null) throw new Error('expected a name key');
    seed(['7', PUB_KEY, nameKey], 'meshcore');
    const nodes = new Map<number, MeshNode>([
      [
        7,
        {
          node_id: 7,
          long_name: 'Alice',
          short_name: 'AL',
          public_key_hex: PUB_KEY,
        } as MeshNode,
      ],
    ]);
    render(<LoraBlockedNodesSection protocol="meshcore" nodes={nodes} />);
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: 'Unblock Alice' }));
    await waitFor(() => {
      expect(window.electronAPI.db.unblockContact).toHaveBeenCalledTimes(3);
    });
    expect(useBlockStore.getState().isBlocked(PUB_KEY, 'meshcore')).toBe(false);
  });

  it('has no axe violations with entries', async () => {
    seed(['77', 'ab'.repeat(32)]);
    const { container } = render(<LoraBlockedNodesSection protocol="meshtastic" />);
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
  });
});
