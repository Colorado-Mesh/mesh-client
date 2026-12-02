import { useCallback, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { resolveReticulumTransferPrefill } from '@/renderer/lib/reticulum/resolveReticulumTransferPrefill';
import {
  type ReticulumTransferMode,
  useReticulumTransferIntentStore,
} from '@/renderer/stores/reticulumTransferIntentStore';

import { useToast } from '../Toast';
import { Menu } from '../ui/Menu';

/** Peer identity a transfer context menu acts on. */
export interface ReticulumTransferPeer {
  /** LXMF delivery hash (32 hex chars). */
  lxmfHash: string;
  label: string;
  /** Identity whose address book / chat history resolves the rncp destination. */
  identityId: string | null;
}

export type ReticulumTransferSurface = 'peer-list' | 'friends' | 'dm';

/**
 * "Xfer should be for friends and DM": contacts/favorites rows, Friends rows and an open DM.
 * Cold peers on the discovery tab do not offer it.
 */
export function canOfferReticulumTransfer(opts: {
  surface: ReticulumTransferSurface;
  isContact?: boolean;
  isFavorite?: boolean;
}): boolean {
  if (opts.surface === 'friends' || opts.surface === 'dm') return true;
  return Boolean(opts.isContact || opts.isFavorite);
}

/**
 * Right-click (or Shift+F10 / ContextMenu key) menu for a Reticulum peer name: Send file /
 * Receive file. Selecting an entry publishes a transfer intent that App turns into
 * Remote → Transfer with the rncp destination prefilled.
 */
export function useReticulumPeerTransferMenu() {
  const { t } = useTranslation();
  const { addToast } = useToast();
  const anchorRef = useRef<HTMLElement | null>(null);
  const [peer, setPeer] = useState<ReticulumTransferPeer | null>(null);

  const close = useCallback(() => {
    setPeer(null);
  }, []);

  const openMenu = useCallback((anchor: HTMLElement, next: ReticulumTransferPeer) => {
    const hash = next.lxmfHash.trim().toLowerCase();
    if (!hash) return;
    anchorRef.current = anchor;
    setPeer({ ...next, lxmfHash: hash });
  }, []);

  const choose = useCallback(
    (mode: ReticulumTransferMode) => {
      const current = peer;
      setPeer(null);
      if (!current) return;
      const prefill = resolveReticulumTransferPrefill(current.identityId, current.lxmfHash);
      if (!prefill.destinationHash) {
        addToast(t('reticulumTransferMenu.noDestination', { name: current.label }), 'info');
      }
      useReticulumTransferIntentStore.getState().requestTransfer({
        mode,
        identityId: current.identityId,
        lxmfPeerHash: current.lxmfHash,
        destinationHash: prefill.destinationHash,
        label: current.label,
      });
    },
    [addToast, peer, t],
  );

  const menu = (
    <Menu
      open={peer != null}
      onClose={close}
      anchorRef={anchorRef}
      aria-label={t('reticulumTransferMenu.menuAria', { name: peer?.label ?? '' })}
      align="start"
      entries={[
        {
          id: 'send-file',
          label: t('reticulumTransferMenu.send'),
          description: t('reticulumTransferMenu.sendHint'),
          onSelect: () => {
            choose('send');
          },
        },
        {
          id: 'receive-file',
          label: t('reticulumTransferMenu.receive'),
          description: t('reticulumTransferMenu.receiveHint'),
          onSelect: () => {
            choose('fetch');
          },
        },
      ]}
    />
  );

  return { openMenu, close, menu, isOpen: peer != null };
}
