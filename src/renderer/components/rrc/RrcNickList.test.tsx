import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

import { hydrateAxeThemeColors } from '@/renderer/lib/a11yTestHelpers';
import { rrcNickColorClass } from '@/renderer/lib/rrcNickColor';
import { useBlockStore } from '@/renderer/stores/blockStore';

import { RrcNickList } from './RrcNickList';

const MEMBERS = [
  { identity_hash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', nickname: 'Alice' },
  { identity_hash: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', nickname: 'Bob' },
];

describe('RrcNickList', () => {
  it('lists members with a count and wires refresh, message and close', async () => {
    const user = userEvent.setup();
    const onRefreshWho = vi.fn();
    const onNickClick = vi.fn();
    const onClose = vi.fn();
    const { container } = render(
      <RrcNickList
        members={MEMBERS}
        busy={false}
        onRefreshWho={onRefreshWho}
        onNickClick={onNickClick}
        onClose={onClose}
      />,
    );

    expect(screen.getByRole('heading', { name: 'Members 2' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Refresh members (/who)' }));
    expect(onRefreshWho).toHaveBeenCalledOnce();
    await user.click(screen.getByRole('button', { name: /Alice/ }));
    expect(onNickClick).toHaveBeenCalledWith(MEMBERS[0]);
    await user.click(screen.getByRole('button', { name: 'Hide members' }));
    expect(onClose).toHaveBeenCalledOnce();

    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('applies the same nick color class as the transcript helper', () => {
    render(
      <RrcNickList
        members={[{ identity_hash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', nickname: 'Zeva' }]}
        busy={false}
        onRefreshWho={vi.fn()}
        onNickClick={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByText('Zeva').className).toContain(rrcNickColorClass('Zeva'));
  });

  describe('block controls', () => {
    const LOCAL = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const BOB = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

    beforeEach(() => {
      useBlockStore.setState({ byProtocol: {} });
      vi.mocked(window.electronAPI.db.blockContact).mockClear();
      vi.mocked(window.electronAPI.db.unblockContact).mockClear();
    });

    afterEach(() => {
      useBlockStore.setState({ byProtocol: {} });
    });

    it('offers Block on other members but not on our own row', () => {
      render(
        <RrcNickList
          members={MEMBERS}
          busy={false}
          onRefreshWho={vi.fn()}
          onNickClick={vi.fn()}
          onClose={vi.fn()}
          localIdentityHash={MEMBERS[0].identity_hash}
          blockIdentityId="rns-1"
        />,
      );
      expect(screen.queryByRole('button', { name: 'Block Alice' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Block Bob' })).toBeInTheDocument();
    });

    it('never offers Block for hashless nick: members', () => {
      render(
        <RrcNickList
          members={[{ identity_hash: 'nick:Zed', nickname: 'Zed' }]}
          busy={false}
          onRefreshWho={vi.fn()}
          onNickClick={vi.fn()}
          onClose={vi.fn()}
          localIdentityHash={LOCAL}
          blockIdentityId="rns-1"
        />,
      );
      expect(screen.getByRole('button', { name: 'Message Zed' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /^Block / })).not.toBeInTheDocument();
    });

    it('has no axe violations with block and unblock controls', async () => {
      useBlockStore.setState({
        byProtocol: {
          reticulum: { identityId: 'rns-1', hashes: new Set([BOB]), entries: [], loaded: true },
        },
      });
      const { container } = render(
        <RrcNickList
          members={[
            ...MEMBERS,
            { identity_hash: 'cccccccccccccccccccccccccccccccc', nickname: 'Cy' },
          ]}
          busy={false}
          onRefreshWho={vi.fn()}
          onNickClick={vi.fn()}
          onClose={vi.fn()}
          localIdentityHash={LOCAL}
          blockIdentityId="rns-1"
        />,
      );
      expect(screen.getByRole('button', { name: 'Unblock Bob' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Block Cy' })).toBeInTheDocument();
      hydrateAxeThemeColors(container);
      expect(await axe(container)).toHaveNoViolations();
    });

    it('hides block controls when no Reticulum identity is active', () => {
      render(
        <RrcNickList
          members={MEMBERS}
          busy={false}
          onRefreshWho={vi.fn()}
          onNickClick={vi.fn()}
          onClose={vi.fn()}
          localIdentityHash={LOCAL}
          blockIdentityId={null}
        />,
      );
      expect(screen.queryByRole('button', { name: /Block / })).not.toBeInTheDocument();
    });

    it('writes the Reticulum bucket when a member is blocked', async () => {
      const user = userEvent.setup();
      render(
        <RrcNickList
          members={MEMBERS}
          busy={false}
          onRefreshWho={vi.fn()}
          onNickClick={vi.fn()}
          onClose={vi.fn()}
          localIdentityHash={LOCAL}
          blockIdentityId="rns-1"
        />,
      );
      await user.click(screen.getByRole('button', { name: 'Block Bob' }));
      await waitFor(() => {
        expect(window.electronAPI.db.blockContact).toHaveBeenCalledWith('reticulum', 'rns-1', BOB);
      });
    });

    it('shows Unblock for a blocked member and clears it on click', async () => {
      const user = userEvent.setup();
      useBlockStore.setState({
        byProtocol: {
          reticulum: {
            identityId: 'rns-1',
            hashes: new Set([BOB]),
            entries: [],
            loaded: true,
          },
        },
      });
      render(
        <RrcNickList
          members={MEMBERS}
          busy={false}
          onRefreshWho={vi.fn()}
          onNickClick={vi.fn()}
          onClose={vi.fn()}
          localIdentityHash={LOCAL}
          blockIdentityId="rns-1"
        />,
      );
      await user.click(screen.getByRole('button', { name: 'Unblock Bob' }));
      await waitFor(() => {
        expect(window.electronAPI.db.unblockContact).toHaveBeenCalledWith(
          'reticulum',
          'rns-1',
          BOB,
        );
      });
    });
  });
});
