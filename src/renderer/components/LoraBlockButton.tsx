import { useTranslation } from 'react-i18next';

import {
  isLoraBlocklistProtocol,
  LORA_BLOCKLIST_SCOPE_ID,
  loraBlockedContactHash,
} from '../lib/loraBlocklist';
import type { MeshProtocol } from '../lib/types';
import { useBlockStore } from '../stores/blockStore';

export interface LoraBlockButtonProps {
  protocol: MeshProtocol | undefined;
  nodeId: number;
  nodeName: string;
  /** MeshCore contact pubkey hex when the caller already has it; registry fallback otherwise. */
  publicKeyHex?: string;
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
}: LoraBlockButtonProps) {
  const { t } = useTranslation();
  const identityId = protocol && isLoraBlocklistProtocol(protocol) ? LORA_BLOCKLIST_SCOPE_ID : null;
  const blockedHash = protocol ? loraBlockedContactHash(protocol, nodeId, publicKeyHex) : '';
  const isBlocked = useBlockStore((s) =>
    identityId && blockedHash && protocol ? s.isBlocked(blockedHash, protocol) : false,
  );
  const block = useBlockStore((s) => s.block);
  const unblock = useBlockStore((s) => s.unblock);
  if (!protocol || !identityId || !blockedHash) return null;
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
        void (isBlocked
          ? unblock(protocol, identityId, blockedHash)
          : block(protocol, identityId, blockedHash));
      }}
    >
      {actionLabel}
    </button>
  );
}
