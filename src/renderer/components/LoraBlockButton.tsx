import { useTranslation } from 'react-i18next';

import { errLikeToLogString } from '../lib/errLikeToLogString';
import {
  isLoraBlocklistProtocol,
  LORA_BLOCKLIST_SCOPE_ID,
  loraBlockHashesForNode,
  loraNameBlockHashForNode,
} from '../lib/loraBlocklist';
import type { MeshProtocol } from '../lib/types';
import { useBlockStore } from '../stores/blockStore';
import { useToast } from './Toast';

export interface LoraBlockButtonProps {
  protocol: MeshProtocol | undefined;
  nodeId: number;
  nodeName: string;
  /** MeshCore contact pubkey hex when the caller already has it; registry fallback otherwise. */
  publicKeyHex?: string;
  /**
   * Long name, offered as a separate explicit name filter for MeshCore channel posts (which carry
   * a display name but no sender id). Placeholder names get no filter.
   */
  longName?: string;
}

const BUTTON_BASE_CLASS =
  'hover:bg-secondary-dark shrink-0 rounded-lg px-2 py-1 text-xs font-medium transition-colors';

/**
 * Block/unblock a LoRa sender from a details surface (node detail, diagnostics row).
 * The node block is identity-bound: the decimal node id plus (MeshCore) the contact pubkey. A
 * MeshCore node with a real display name also gets a separate "Block name" action, because the
 * name is unauthenticated and filtering it hides every sender who uses it, not just this node.
 */
export function LoraBlockButton({
  protocol,
  nodeId,
  nodeName,
  publicKeyHex,
  longName,
}: LoraBlockButtonProps) {
  const { t } = useTranslation();
  const { addToast } = useToast();
  const identityId = protocol && isLoraBlocklistProtocol(protocol) ? LORA_BLOCKLIST_SCOPE_ID : null;
  const blockHashes = protocol ? loraBlockHashesForNode(protocol, nodeId, publicKeyHex) : [];
  const nameKey = protocol ? loraNameBlockHashForNode(protocol, nodeId, longName) : null;
  const isBlocked = useBlockStore((s) =>
    identityId && protocol ? blockHashes.some((hash) => s.isBlocked(hash, protocol)) : false,
  );
  const isNameBlocked = useBlockStore((s) =>
    identityId && protocol && nameKey ? s.isBlocked(nameKey, protocol) : false,
  );
  const block = useBlockStore((s) => s.block);
  const unblock = useBlockStore((s) => s.unblock);
  if (!protocol || !identityId || blockHashes.length === 0) return null;

  const toggle = (hashes: string[], currentlyBlocked: boolean) => {
    void (async () => {
      try {
        await Promise.all(
          hashes.map((hash) =>
            currentlyBlocked
              ? unblock(protocol, identityId, hash)
              : block(protocol, identityId, hash),
          ),
        );
      } catch (err) {
        console.debug('[LoraBlockButton] toggle failed ' + errLikeToLogString(err));
        addToast(t('common.error'), 'error');
      }
    })();
  };

  const actionLabel = isBlocked
    ? t('nodeDetailModal.unblockContact')
    : t('nodeDetailModal.blockContact');
  const trimmedName = longName?.trim() ?? '';
  const nameActionLabel = isNameBlocked
    ? t('nodeDetailModal.unblockSenderName')
    : t('nodeDetailModal.blockSenderName');
  const nameHint = t('nodeDetailModal.blockSenderNameHint', { name: trimmedName });
  return (
    <>
      <button
        type="button"
        className={`${BUTTON_BASE_CLASS} ${
          isBlocked ? 'text-red-400' : 'text-muted hover:text-red-400'
        }`}
        aria-label={`${actionLabel}: ${nodeName}`}
        title={`${actionLabel}: ${nodeName}`}
        onClick={(e) => {
          e.stopPropagation();
          toggle(blockHashes, isBlocked);
        }}
      >
        {actionLabel}
      </button>
      {nameKey ? (
        <button
          type="button"
          className={`${BUTTON_BASE_CLASS} ${
            isNameBlocked ? 'text-red-400' : 'text-muted hover:text-red-400'
          }`}
          aria-label={t(
            isNameBlocked
              ? 'nodeDetailModal.unblockSenderNameAria'
              : 'nodeDetailModal.blockSenderNameAria',
            { name: trimmedName },
          )}
          title={nameHint}
          onClick={(e) => {
            e.stopPropagation();
            toggle([nameKey], isNameBlocked);
          }}
        >
          {nameActionLabel}
        </button>
      ) : null}
    </>
  );
}
