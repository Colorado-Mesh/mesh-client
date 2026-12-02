// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { clearReticulumHashRegistry } from '@/renderer/lib/reticulum/destHash';
import { resolveReticulumTransferPrefill } from '@/renderer/lib/reticulum/resolveReticulumTransferPrefill';
import { useMessageStore } from '@/renderer/stores/messageStore';
import { useReticulumRemoteAddressStore } from '@/renderer/stores/reticulumRemoteAddressStore';
import {
  resetReticulumTransferIntentForTests,
  useReticulumTransferIntentStore,
} from '@/renderer/stores/reticulumTransferIntentStore';
import { RNCP_RECEIVE_DEST_SHARE_PREFIX } from '@/shared/rncpRequestEnable';

import {
  canOfferReticulumTransfer,
  type ReticulumTransferPeer,
  useReticulumPeerTransferMenu,
} from './ReticulumPeerTransferMenu';

const addToast = vi.fn();
vi.mock('@/renderer/components/Toast', () => ({
  useToast: () => ({ addToast }),
}));

const PEER = 'a'.repeat(32);
const RECEIVE_DEST = 'b'.repeat(32);
const IDENTITY = 'id-rns';

function shareBody(receiveHash: string): string {
  return `my rncp dest\n${receiveHash}\n\n${RNCP_RECEIVE_DEST_SHARE_PREFIX}${receiveHash}`;
}

function MenuHarness({
  peer,
  surface,
  isContact = false,
  isFavorite = false,
}: {
  peer: ReticulumTransferPeer;
  surface: 'peer-list' | 'friends' | 'dm';
  isContact?: boolean;
  isFavorite?: boolean;
}) {
  const { openMenu, menu } = useReticulumPeerTransferMenu();
  const enabled = canOfferReticulumTransfer({ surface, isContact, isFavorite });
  return (
    <div>
      <button
        type="button"
        onClick={(e) => {
          if (enabled) openMenu(e.currentTarget, peer);
        }}
      >
        open
      </button>
      {menu}
    </div>
  );
}

beforeEach(() => {
  addToast.mockReset();
  resetReticulumTransferIntentForTests();
  clearReticulumHashRegistry();
  useReticulumRemoteAddressStore.setState({ addresses: new Map() });
  useMessageStore.setState({ messages: {} });
});

describe('canOfferReticulumTransfer', () => {
  it('allows friends and open DMs, and peer rows only for contacts/favorites', () => {
    expect(canOfferReticulumTransfer({ surface: 'friends' })).toBe(true);
    expect(canOfferReticulumTransfer({ surface: 'dm' })).toBe(true);
    expect(canOfferReticulumTransfer({ surface: 'peer-list', isContact: true })).toBe(true);
    expect(canOfferReticulumTransfer({ surface: 'peer-list', isFavorite: true })).toBe(true);
    expect(canOfferReticulumTransfer({ surface: 'peer-list' })).toBe(false);
  });
});

describe('resolveReticulumTransferPrefill', () => {
  it('prefers the saved rncp address for the peer', () => {
    useReticulumRemoteAddressStore.setState({
      addresses: new Map([
        [
          'row-1',
          {
            id: 'row-1',
            label: 'Alice',
            service: 'rncp',
            destination_hash: RECEIVE_DEST,
            lxmf_peer_hash: PEER,
            created_at: 1,
            updated_at: 1,
          },
        ],
      ]),
    });
    expect(resolveReticulumTransferPrefill(IDENTITY, PEER)).toEqual({
      destinationHash: RECEIVE_DEST,
      source: 'saved',
    });
  });

  it('prefers the saved rncp address over an rnsh row for the same peer', () => {
    useReticulumRemoteAddressStore.setState({
      addresses: new Map([
        [
          'row-rnsh',
          {
            id: 'row-rnsh',
            label: 'Alice shell',
            service: 'rnsh',
            destination_hash: 'c'.repeat(32),
            lxmf_peer_hash: PEER,
            created_at: 2,
            updated_at: 2,
          },
        ],
        [
          'row-rncp',
          {
            id: 'row-rncp',
            label: 'Alice',
            service: 'rncp',
            destination_hash: RECEIVE_DEST,
            lxmf_peer_hash: PEER,
            created_at: 1,
            updated_at: 1,
          },
        ],
      ]),
    });
    expect(resolveReticulumTransferPrefill(IDENTITY, PEER)).toEqual({
      destinationHash: RECEIVE_DEST,
      source: 'saved',
    });
  });

  it('skips a self-referencing rncp row and keeps a later valid one', () => {
    useReticulumRemoteAddressStore.setState({
      addresses: new Map([
        [
          'row-self',
          {
            id: 'row-self',
            label: 'Alice (bad)',
            service: 'rncp',
            destination_hash: PEER,
            lxmf_peer_hash: PEER,
            created_at: 2,
            updated_at: 2,
          },
        ],
        [
          'row-valid',
          {
            id: 'row-valid',
            label: 'Alice',
            service: 'rncp',
            destination_hash: RECEIVE_DEST,
            lxmf_peer_hash: PEER,
            created_at: 1,
            updated_at: 1,
          },
        ],
      ]),
    });
    expect(resolveReticulumTransferPrefill(IDENTITY, PEER)).toEqual({
      destinationHash: RECEIVE_DEST,
      source: 'saved',
    });
  });

  it('falls back to the newest rncp receive-dest share in chat', () => {
    useMessageStore.setState({
      messages: {
        [IDENTITY]: {
          m1: {
            id: 'm1',
            from: 1,
            to: 1,
            payload: shareBody(RECEIVE_DEST),
            channelIndex: -1,
            timestamp: 10,
            reticulumSenderHash: PEER,
            status: 'acked',
          },
        },
      },
    });
    expect(resolveReticulumTransferPrefill(IDENTITY, PEER)).toEqual({
      destinationHash: RECEIVE_DEST,
      source: 'chat',
    });
  });

  it('never pre-fills the peer LXMF hash as an rncp destination', () => {
    expect(resolveReticulumTransferPrefill(IDENTITY, PEER)).toEqual({
      destinationHash: '',
      source: 'none',
    });
  });
});

describe('useReticulumPeerTransferMenu', () => {
  it('publishes a send intent with the resolved destination', async () => {
    const user = userEvent.setup();
    useReticulumRemoteAddressStore.setState({
      addresses: new Map([
        [
          'row-1',
          {
            id: 'row-1',
            label: 'Alice',
            service: 'rncp',
            destination_hash: RECEIVE_DEST,
            lxmf_peer_hash: PEER,
            created_at: 1,
            updated_at: 1,
          },
        ],
      ]),
    });
    render(
      <MenuHarness peer={{ lxmfHash: PEER, label: 'Alice', identityId: IDENTITY }} surface="dm" />,
    );
    await user.click(screen.getByRole('button', { name: 'open' }));
    await user.click(screen.getByRole('menuitem', { name: /send file/i }));
    const request = useReticulumTransferIntentStore.getState().request;
    expect(request).toMatchObject({
      mode: 'send',
      identityId: IDENTITY,
      lxmfPeerHash: PEER,
      destinationHash: RECEIVE_DEST,
      label: 'Alice',
    });
  });

  it('publishes a fetch intent and warns when no destination is known', async () => {
    const user = userEvent.setup();
    render(
      <MenuHarness
        peer={{ lxmfHash: PEER, label: 'Alice', identityId: IDENTITY }}
        surface="friends"
      />,
    );
    await user.click(screen.getByRole('button', { name: 'open' }));
    await user.click(screen.getByRole('menuitem', { name: /receive file/i }));
    expect(useReticulumTransferIntentStore.getState().request).toMatchObject({
      mode: 'fetch',
      destinationHash: '',
    });
    expect(addToast).toHaveBeenCalledTimes(1);
  });
});
