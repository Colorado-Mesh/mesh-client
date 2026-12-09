import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';

import { createDurableRendererSetting } from '@/renderer/lib/durableRendererSetting';
import { reticulumHashToNodeId } from '@/renderer/lib/reticulum/destHash';
import { isMeshProtocol, type MeshProtocol } from '@/shared/meshProtocol';
import { DURABLE_RENDERER_STORAGE_KEYS } from '@/shared/rendererOrigin';

const mecpBlockPersistence = createDurableRendererSetting(
  'mesh-client:mecpBlockedSenders',
  DURABLE_RENDERER_STORAGE_KEYS.mecpBlockedSenders,
  JSON.stringify({ state: { blocked: {} }, version: 1 }),
);

/** One sender whose MECP reports no longer alert, open incidents, or get rebroadcast. */
interface MecpBlockedSender {
  protocol: MeshProtocol;
  /** Same `String(msg.from)` id the incident store keys senders by. */
  senderId: string;
  label: string;
  createdAt: number;
}

/** Oldest entries drop past this so a long spam campaign cannot grow localStorage unbounded. */
export const MAX_MECP_BLOCKED_SENDERS = 500;

export function mecpBlockKey(protocol: MeshProtocol, senderId: string): string {
  return `${protocol}:${senderId}`;
}

/** Drop malformed persisted rows (hand-edited or older shapes) so lookups and the list stay sound. */
function sanitizeBlocked(raw: unknown): Record<string, MecpBlockedSender> {
  if (!raw || typeof raw !== 'object') return {};
  const out: Record<string, MecpBlockedSender> = {};
  for (const value of Object.values(raw as Record<string, unknown>)) {
    if (!value || typeof value !== 'object') continue;
    const e = value as Record<string, unknown>;
    const { protocol, senderId, label, createdAt } = e;
    if (typeof protocol !== 'string' || !isMeshProtocol(protocol)) continue;
    if (typeof senderId !== 'string' || senderId === '') continue;
    out[mecpBlockKey(protocol, senderId)] = {
      protocol,
      senderId,
      label: typeof label === 'string' && label !== '' ? label : senderId,
      createdAt: typeof createdAt === 'number' && Number.isFinite(createdAt) ? createdAt : 0,
    };
  }
  return Object.fromEntries(
    Object.entries(out)
      .sort(([, a], [, b]) => a.createdAt - b.createdAt)
      .slice(-MAX_MECP_BLOCKED_SENDERS),
  );
}

interface MecpBlockState {
  blocked: Record<string, MecpBlockedSender>;
  block: (protocol: MeshProtocol, senderId: string, label?: string) => void;
  unblock: (protocol: MeshProtocol, senderId: string) => void;
}

export const useMecpBlockStore = create<MecpBlockState>()(
  persist(
    (set) => ({
      blocked: {},
      block: (protocol, senderId, label) =>
        set((s) => {
          const key = mecpBlockKey(protocol, senderId);
          if (s.blocked[key]) return s;
          const entry: MecpBlockedSender = {
            protocol,
            senderId,
            label: label?.trim() || senderId,
            createdAt: Date.now(),
          };
          const entries = [...Object.values(s.blocked), entry]
            .sort((a, b) => a.createdAt - b.createdAt)
            .slice(-MAX_MECP_BLOCKED_SENDERS);
          return {
            blocked: Object.fromEntries(
              entries.map((e) => [mecpBlockKey(e.protocol, e.senderId), e]),
            ),
          };
        }),
      unblock: (protocol, senderId) =>
        set((s) => {
          const key = mecpBlockKey(protocol, senderId);
          if (!s.blocked[key]) return s;
          return {
            blocked: Object.fromEntries(Object.entries(s.blocked).filter(([k]) => k !== key)),
          };
        }),
    }),
    {
      name: 'mesh-client:mecpBlockedSenders',
      storage: createJSONStorage(() => mecpBlockPersistence.storage),
      skipHydration: true,
      version: 1,
      partialize: (s) => ({ blocked: s.blocked }),
      merge: (persisted, current) => ({
        ...current,
        blocked: sanitizeBlocked((persisted as { blocked?: unknown } | undefined)?.blocked),
      }),
    },
  ),
);

mecpBlockPersistence.hydrateLocal(() => {
  void useMecpBlockStore.persist.rehydrate();
});

export async function hydrateMecpBlockedSenders(settings: Record<string, string>): Promise<void> {
  await mecpBlockPersistence.hydrate(settings, () => {
    void useMecpBlockStore.persist.rehydrate();
    mecpBlockPersistence.write(
      JSON.stringify({
        state: { blocked: useMecpBlockStore.getState().blocked },
        version: 1,
      }),
    );
  });
}

const RETICULUM_HASH_32_HEX_RE = /^[0-9a-f]{32}$/i;

/**
 * Non-React lookup for the watcher / ChatPanel / RRC / ACK paths.
 * On Reticulum, cross-matches 32-hex RRC/LXMF hashes and their derived uint32 node IDs so
 * blocking a sender on either LXMF or RRC blocks both surfaces symmetrically.
 */
export function isMecpSenderBlocked(
  protocol: MeshProtocol,
  senderId: string,
  altSenderId?: string | null,
): boolean {
  const blocked = useMecpBlockStore.getState().blocked;
  if (Object.hasOwn(blocked, mecpBlockKey(protocol, senderId))) return true;
  if (altSenderId) {
    const trimmedAlt = altSenderId.trim().toLowerCase();
    if (trimmedAlt && Object.hasOwn(blocked, mecpBlockKey(protocol, trimmedAlt))) return true;
  }
  if (protocol !== 'reticulum') return false;
  const normalized = senderId.trim().toLowerCase();
  if (normalized && Object.hasOwn(blocked, mecpBlockKey('reticulum', normalized))) return true;
  if (RETICULUM_HASH_32_HEX_RE.test(normalized)) {
    const derived = String(reticulumHashToNodeId(normalized));
    if (Object.hasOwn(blocked, mecpBlockKey('reticulum', derived))) return true;
  } else if (/^\d+$/.test(normalized)) {
    const numeric = Number(normalized);
    if (Number.isSafeInteger(numeric) && numeric >= 0 && numeric <= 0xffffffff) {
      for (const entry of Object.values(blocked)) {
        if (entry.protocol !== 'reticulum') continue;
        const entryId = entry.senderId.trim().toLowerCase();
        if (RETICULUM_HASH_32_HEX_RE.test(entryId) && reticulumHashToNodeId(entryId) === numeric) {
          return true;
        }
      }
    }
  }
  return false;
}
