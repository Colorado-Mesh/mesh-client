import { useTranslation } from 'react-i18next';

import { errLikeToLogString } from '../lib/errLikeToLogString';
import {
  isLoraBlocklistProtocol,
  LORA_BLOCKLIST_SCOPE_ID,
  loraBlockHashesForNode,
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
  /** Long name, so MeshCore channel posts from this name are blocked too (placeholders ignored). */
  longName?: string;
}

/**
 * Block/unblock a LoRa sender from a details surface (node detail, diagnostics row).
 * MeshCore prefers the stable contact pubkey; Meshtastic uses the decimal node id.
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
  const blockHashes = protocol
    ? loraBlockHashesForNode(protocol, nodeId, publicKeyHex, longName)
    : [];
  const isBlocked = useBlockStore((s) =>
    identityId && protocol ? blockHashes.some((hash) => s.isBlocked(hash, protocol)) : false,
  );
  const block = useBlockStore((s) => s.block);
  const unblock = useBlockStore((s) => s.unblock);
  if (!protocol || !identityId || blockHashes.length === 0) return null;
  const actionLabel = isBlocked
    ? t('nodeDetailModal.unblockContact')
    : t('nodeDetailModal.blockContact');
  return (
    <button
      type="button"
      className={`hover:bg-secondary-dark shrink-0 rounded-lg px-2 py-1 text-xs font-medium transition-colors ${
        isBlocked ? 'text-red-400' : 'text-muted hover:text-red-400'
      }`}
      aria-label={`${actionLabel}: ${nodeName}`}
      title={`${actionLabel}: ${nodeName}`}
      onClick={(e) => {
        e.stopPropagation();
        void (async () => {
          try {
            await Promise.all(
              blockHashes.map((hash) =>
                isBlocked ? unblock(protocol, identityId, hash) : block(protocol, identityId, hash),
              ),
            );
          } catch (err) {
            console.debug('[LoraBlockButton] toggle failed ' + errLikeToLogString(err));
            addToast(t('common.error'), 'error');
          }
        })();
      }}
    >
      {actionLabel}
    </button>
  );
}
