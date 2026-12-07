// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

import { hydrateAxeThemeColors } from '@/renderer/lib/a11yTestHelpers';
import { LORA_BLOCKLIST_SCOPE_ID, meshcoreChannelNameBlockKey } from '@/renderer/lib/loraBlocklist';
import { useBlockStore } from '@/renderer/stores/blockStore';
import { REGISTERED_MESH_PROTOCOLS } from '@/shared/meshProtocol';

import { LoraBlockButton } from './LoraBlockButton';
import { ToastProvider } from './Toast';

const PUB_KEY = 'cd'.repeat(32);

function seed(protocol: string, hashes: string[]): void {
  useBlockStore.setState({
    byProtocol: {
      [protocol]: {
        identityId: LORA_BLOCKLIST_SCOPE_ID,
        hashes: new Set(hashes),
        entries: hashes.map((hash) => ({ hash, createdAt: 1 })),
        loaded: true,
      },
    },
  });
}

function aliceKey(): string {
  const key = meshcoreChannelNameBlockKey('Alice');
  if (key == null) throw new Error('expected a name key');
  return key;
}

function renderButton(protocol: (typeof REGISTERED_MESH_PROTOCOLS)[number], longName = 'Alice') {
  return render(
    <ToastProvider>
      <LoraBlockButton
        protocol={protocol}
        nodeId={7}
        nodeName={longName}
        publicKeyHex={PUB_KEY}
        longName={longName}
      />
    </ToastProvider>,
  );
}

describe('LoraBlockButton', () => {
  beforeEach(() => {
    useBlockStore.setState({ byProtocol: {} });
    vi.mocked(window.electronAPI.db.blockContact).mockClear();
    vi.mocked(window.electronAPI.db.unblockContact).mockClear();
  });

  it('blocks a MeshCore node by id and pubkey only, never by display name', async () => {
    const user = userEvent.setup();
    renderButton('meshcore');
    await user.click(screen.getByRole('button', { name: 'Block: Alice' }));
    await waitFor(() => {
      expect(window.electronAPI.db.blockContact).toHaveBeenCalledTimes(2);
    });
    const blocked = vi.mocked(window.electronAPI.db.blockContact).mock.calls.map((c) => c[2]);
    expect(blocked.sort()).toEqual(['7', PUB_KEY].sort());
    expect(useBlockStore.getState().isBlocked(aliceKey(), 'meshcore')).toBe(false);
  });

  it('offers a separate, explicit name filter that blocks only the name key', async () => {
    const user = userEvent.setup();
    renderButton('meshcore');
    const nameButton = screen.getByRole('button', {
      name: 'Block channel posts from anyone named Alice',
    });
    expect(nameButton).toHaveAttribute('title', expect.stringContaining('anyone who uses'));
    await user.click(nameButton);
    await waitFor(() => {
      expect(window.electronAPI.db.blockContact).toHaveBeenCalledTimes(1);
    });
    expect(window.electronAPI.db.blockContact).toHaveBeenCalledWith(
      'meshcore',
      LORA_BLOCKLIST_SCOPE_ID,
      aliceKey(),
    );
    expect(useBlockStore.getState().isBlocked('7', 'meshcore')).toBe(false);
  });

  it('toggles the name filter and the node block independently', async () => {
    const user = userEvent.setup();
    seed('meshcore', ['7', PUB_KEY, aliceKey()]);
    renderButton('meshcore');
    await user.click(
      screen.getByRole('button', {
        name: 'Unblock channel posts from anyone named Alice',
      }),
    );
    await waitFor(() => {
      expect(window.electronAPI.db.unblockContact).toHaveBeenCalledTimes(1);
    });
    expect(useBlockStore.getState().isBlocked('7', 'meshcore')).toBe(true);
    expect(screen.getByRole('button', { name: 'Unblock: Alice' })).toBeInTheDocument();
  });

  it.each(REGISTERED_MESH_PROTOCOLS.filter((p) => p !== 'meshcore'))(
    'offers no name filter for %s',
    (protocol) => {
      renderButton(protocol);
      expect(screen.queryByRole('button', { name: /channel posts from anyone named/ })).toBeNull();
      expect(screen.queryByText('Block this name')).toBeNull();
    },
  );

  it('offers no name filter for a MeshCore node without a real display name', () => {
    renderButton('meshcore', 'Node-7');
    expect(screen.queryByText('Block this name')).toBeNull();
    expect(screen.getByRole('button', { name: 'Block: Node-7' })).toBeInTheDocument();
  });

  it('has no axe violations with both actions', async () => {
    const { container } = renderButton('meshcore');
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
  });
});
