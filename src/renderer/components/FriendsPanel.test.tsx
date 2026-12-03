import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

import { hydrateAxeThemeColors } from '@/renderer/lib/a11yTestHelpers';
import type { ChatMessage, MeshNode } from '@/renderer/lib/types';
import { resetFriendsStoreForTests, useFriendsStore } from '@/renderer/stores/friendsStore';
import { resetReticulumTransferIntentForTests } from '@/renderer/stores/reticulumTransferIntentStore';
import { useWordFilterStore } from '@/renderer/stores/wordFilterStore';

import FriendsPanel from './FriendsPanel';
import { ToastProvider } from './Toast';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts ? `${key}:${JSON.stringify(opts)}` : key,
  }),
  // i18n.ts calls `i18next.use(initReactI18next).init(...)` on import.
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

function msg(overrides: Partial<ChatMessage> = {}): ChatMessage {
  return {
    sender_id: 10,
    sender_name: 'Friend',
    payload: 'hello spam',
    channel: -1,
    timestamp: Date.now(),
    to: 1,
    ...overrides,
  };
}

describe('FriendsPanel unread word filter', () => {
  beforeEach(() => {
    resetFriendsStoreForTests();
    useWordFilterStore.setState({
      enabled: false,
      words: [],
      disabledConversations: new Set(),
    });
    useFriendsStore.getState().addFriend('id-mt', 10);
  });

  it('updates unread when the word filter changes without new messages', () => {
    const nodes = new Map<number, MeshNode>([
      [
        10,
        {
          node_id: 10,
          long_name: 'Friend',
          short_name: 'Fr',
          hw_model: 'TBeam',
          snr: 0,
          battery: 0,
          last_heard: Date.now(),
          latitude: null,
          longitude: null,
        },
      ],
    ]);
    const messages = [msg()];
    const { rerender } = render(
      <FriendsPanel
        protocol="meshtastic"
        identityId="id-mt"
        nodes={nodes}
        messages={messages}
        ownNodeIds={new Set([1])}
        persistedLastRead={{}}
        onOpenDm={() => {}}
      />,
    );
    expect(screen.getByText('1')).toBeInTheDocument();

    act(() => {
      useWordFilterStore.getState().setEnabled(true);
      useWordFilterStore.getState().setWordsText('spam');
    });
    rerender(
      <FriendsPanel
        protocol="meshtastic"
        identityId="id-mt"
        nodes={nodes}
        messages={messages}
        ownNodeIds={new Set([1])}
        persistedLastRead={{}}
        onOpenDm={() => {}}
      />,
    );
    expect(screen.queryByText('1')).not.toBeInTheDocument();
  });

  it('opens the rncp transfer menu on a Reticulum friend name right-click', () => {
    resetReticulumTransferIntentForTests();
    useFriendsStore.getState().addFriend('id-rns', 10);
    const hash = 'a'.repeat(32);
    const nodes = new Map<number, MeshNode>([
      [
        10,
        {
          node_id: 10,
          long_name: 'Rns Friend',
          short_name: 'RF',
          hw_model: 'RNode',
          snr: 0,
          battery: 0,
          last_heard: Date.now(),
          latitude: null,
          longitude: null,
          reticulum_destination_hash: hash,
        },
      ],
    ]);
    render(
      <FriendsPanel
        protocol="reticulum"
        identityId="id-rns"
        nodes={nodes}
        messages={[]}
        ownNodeIds={new Set([1])}
        persistedLastRead={{}}
        onOpenDm={() => {}}
      />,
    );
    fireEvent.contextMenu(screen.getByRole('button', { name: /friends\.openDm/ }));
    expect(screen.getByRole('menu')).toBeInTheDocument();
    expect(
      screen.getByRole('menuitem', { name: 'reticulumTransferMenu.send' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('menuitem', { name: 'reticulumTransferMenu.receive' }),
    ).toBeInTheDocument();
  });

  it('does not open the transfer menu for non-Reticulum friends', () => {
    const nodes = new Map<number, MeshNode>([
      [
        10,
        {
          node_id: 10,
          long_name: 'Friend',
          short_name: 'Fr',
          hw_model: 'TBeam',
          snr: 0,
          battery: 0,
          last_heard: Date.now(),
          latitude: null,
          longitude: null,
        },
      ],
    ]);
    render(
      <FriendsPanel
        protocol="meshtastic"
        identityId="id-mt"
        nodes={nodes}
        messages={[]}
        ownNodeIds={new Set([1])}
        persistedLastRead={{}}
        onOpenDm={() => {}}
      />,
    );
    fireEvent.contextMenu(screen.getByRole('button', { name: /friends\.openDm/ }));
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('confirms before clearing a friend DM thread and keeps the friend in the list', async () => {
    const user = userEvent.setup();
    const onClearDmMessages = vi.fn().mockResolvedValue(undefined);
    const nodes = new Map<number, MeshNode>([
      [
        10,
        {
          node_id: 10,
          long_name: 'Friend',
          short_name: 'Fr',
          hw_model: 'TBeam',
          snr: 0,
          battery: 0,
          last_heard: Date.now(),
          latitude: null,
          longitude: null,
        },
      ],
    ]);
    const { container } = render(
      <FriendsPanel
        protocol="meshtastic"
        identityId="id-mt"
        nodes={nodes}
        messages={[msg()]}
        ownNodeIds={new Set([1])}
        persistedLastRead={{}}
        onOpenDm={() => {}}
        onClearDmMessages={onClearDmMessages}
      />,
    );

    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();

    const clearBtn = screen.getByRole('button', { name: /friends\.clearMessagesAria/ });
    await user.click(clearBtn);
    const dialog = screen.getByRole('alertdialog');
    expect(onClearDmMessages).not.toHaveBeenCalled();

    // Cancel closes the modal without clearing.
    await user.click(within(dialog).getByRole('button', { name: 'common.cancel' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(onClearDmMessages).not.toHaveBeenCalled();

    // Confirm clears messages while leaving the friend in the list.
    await user.click(clearBtn);
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', {
        name: 'chatPanel.clearDmMessages',
      }),
    );
    await waitFor(() => {
      expect(onClearDmMessages).toHaveBeenCalledWith(10);
    });
    expect(useFriendsStore.getState().byIdentity['id-mt']).toEqual([10]);
  });

  it('shows an error toast when clearing a friend DM thread fails', async () => {
    const user = userEvent.setup();
    const onClearDmMessages = vi.fn().mockRejectedValue(new Error('db busy'));
    const nodes = new Map<number, MeshNode>([
      [
        10,
        {
          node_id: 10,
          long_name: 'Friend',
          short_name: 'Fr',
          hw_model: 'TBeam',
          snr: 0,
          battery: 0,
          last_heard: Date.now(),
          latitude: null,
          longitude: null,
        },
      ],
    ]);
    render(
      <ToastProvider>
        <FriendsPanel
          protocol="reticulum"
          identityId="id-mt"
          nodes={nodes}
          messages={[]}
          ownNodeIds={new Set([1])}
          persistedLastRead={{}}
          onOpenDm={() => {}}
          onClearDmMessages={onClearDmMessages}
        />
      </ToastProvider>,
    );

    await user.click(screen.getByRole('button', { name: /friends\.clearMessagesAria/ }));
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', {
        name: 'chatPanel.clearDmMessages',
      }),
    );
    await waitFor(() => {
      expect(screen.getByText(/chatPanel\.clearDmMessagesFailed/)).toBeInTheDocument();
    });
  });
});
