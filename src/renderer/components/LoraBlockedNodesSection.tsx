import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';
import {
  decodeMeshcoreChannelNameBlockKey,
  LORA_BLOCKLIST_SCOPE_ID,
  loraBlockHashesForNode,
  type LoraBlocklistProtocol,
} from '@/renderer/lib/loraBlocklist';
import type { MeshNode } from '@/renderer/lib/types';
import {
  type BlockedContactEntry,
  useBlockedEntries,
  useBlockStore,
} from '@/renderer/stores/blockStore';

import { useToast } from './Toast';
import { SettingsCollapsible } from './ui/SettingsSection';

/**
 * One list row: a node (its identity keys), a MeshCore channel-name filter (always its own row,
 * never merged into a node), or an unresolved single key.
 */
export interface BlockedRow {
  key: string;
  /** Node name, decoded filter name (kind `name`), or the raw key. */
  label: string;
  kind: 'node' | 'name' | 'hash';
  hashes: string[];
  createdAt: number;
}

function nodeLabel(node: MeshNode): string {
  return node.long_name || node.short_name || String(node.node_id);
}

function labelForBlockedHash(hash: string, nodes: Map<number, MeshNode> | undefined): string {
  if (!/^\d+$/.test(hash)) return hash;
  const node = nodes?.get(Number(hash));
  return node?.long_name || node?.short_name || hash;
}

/**
 * Group block keys by the node they belong to. Blocking a node writes its node id (and, for
 * MeshCore, its pubkey); one row covers both so a single Unblock clears the node. Name filters
 * are separate rows because a name is not an identity: removing one must not unblock a node, and
 * vice versa. Keys with no node in the current node list stay as their own rows.
 */
export function buildBlockedRows(
  protocol: LoraBlocklistProtocol,
  entries: readonly BlockedContactEntry[],
  nodes: Map<number, MeshNode> | undefined,
): BlockedRow[] {
  const blocked = new Set(entries.map((e) => e.hash));
  const nodeByHash = new Map<string, MeshNode>();
  for (const node of nodes?.values() ?? []) {
    const keys = loraBlockHashesForNode(protocol, node.node_id, node.public_key_hex);
    for (const hash of keys) {
      if (blocked.has(hash) && !nodeByHash.has(hash)) nodeByHash.set(hash, node);
    }
  }
  const rows = new Map<string, BlockedRow>();
  for (const entry of entries) {
    const node = nodeByHash.get(entry.hash);
    const filterName = node ? null : decodeMeshcoreChannelNameBlockKey(entry.hash);
    if (filterName != null) {
      rows.set(`name:${entry.hash}`, {
        key: `name:${entry.hash}`,
        label: filterName,
        kind: 'name',
        hashes: [entry.hash],
        createdAt: entry.createdAt,
      });
      continue;
    }
    const key = node ? `node:${node.node_id}` : `hash:${entry.hash}`;
    const existing = rows.get(key);
    if (existing) {
      existing.hashes.push(entry.hash);
      existing.createdAt = Math.max(existing.createdAt, entry.createdAt);
      continue;
    }
    rows.set(key, {
      key,
      label: node ? nodeLabel(node) : labelForBlockedHash(entry.hash, nodes),
      kind: node ? 'node' : 'hash',
      hashes: [entry.hash],
      createdAt: entry.createdAt,
    });
  }
  return [...rows.values()];
}

/** App tab list of blocked Meshtastic / MeshCore / MeshCom nodes and MeshCore name filters (set from Node Detail). */
export function LoraBlockedNodesSection({
  protocol,
  nodes,
}: {
  protocol: LoraBlocklistProtocol;
  nodes?: Map<number, MeshNode>;
}) {
  const { t } = useTranslation();
  const { addToast } = useToast();
  const entries = useBlockedEntries(protocol);
  const unblock = useBlockStore((s) => s.unblock);
  const rows = useMemo(
    () => buildBlockedRows(protocol, entries, nodes),
    [protocol, entries, nodes],
  );

  return (
    <SettingsCollapsible
      title={t('appPanel.loraBlocklist.title')}
      description={t('appPanel.loraBlocklist.description')}
    >
      {rows.length === 0 ? (
        <p className="text-muted text-xs italic">{t('appPanel.loraBlocklist.empty')}</p>
      ) : (
        <ul className="space-y-1" aria-label={t('appPanel.loraBlocklist.title')}>
          {rows.map((row) => {
            const displayLabel =
              row.kind === 'name'
                ? t('appPanel.loraBlocklist.nameFilterLabel', { name: row.label })
                : row.label;
            return (
              <li
                key={row.key}
                className="border-ink-700/70 bg-ink-900/40 flex items-center justify-between gap-2 rounded border px-2 py-1"
              >
                <span className="text-ink-300 min-w-0 truncate font-mono text-xs">
                  {displayLabel}
                </span>
                <span className="text-muted shrink-0 text-xs">
                  {new Date(row.createdAt).toLocaleDateString()}
                </span>
                <button
                  type="button"
                  aria-label={t('appPanel.loraBlocklist.unblockAria', { node: displayLabel })}
                  onClick={() => {
                    void Promise.all(
                      row.hashes.map((hash) => unblock(protocol, LORA_BLOCKLIST_SCOPE_ID, hash)),
                    ).catch((err: unknown) => {
                      console.warn(
                        'mcL0435 [LoraBlockedNodesSection] unblock failed ' +
                          errLikeToLogString(err),
                      );
                      addToast(t('appPanel.loraBlocklist.unblockFailed'), 'error');
                    });
                  }}
                  className="border-ink-600 text-ink-300 hover:bg-ink-700 shrink-0 rounded border px-2 py-0.5 text-xs"
                >
                  {t('nodeDetailModal.unblockContact')}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </SettingsCollapsible>
  );
}
