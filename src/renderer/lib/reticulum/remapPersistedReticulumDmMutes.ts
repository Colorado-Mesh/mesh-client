/**
 * Fold persisted Reticulum telephony DM mutes onto the canonical LXMF view key
 * without requiring a live ChatPanel remap pass.
 */

import { loadMutedViews } from '@/renderer/lib/chatPanelProtocolStorage';
import {
  canBindConversationMute,
  saveConversationMutes,
} from '@/renderer/lib/conversationMuteStorage';
import { remapDmMutedViews } from '@/renderer/lib/reticulum/remapReticulumChatDmTabs';
import { remapReticulumChatDmTabNodeId } from '@/renderer/lib/reticulum/resolveReticulumChatLxmfDest';
import { useReticulumIdentityStore } from '@/renderer/stores/reticulumIdentityStore';

const DM_VIEW_RE = /^dm:(\d+)$/;

/** Persist telephony → LXMF mute keys when both conversation bindings are ready. */
export function remapPersistedReticulumDmMutes(): boolean {
  if (!useReticulumIdentityStore.getState().identity?.lxmf_hash) return false;
  const muted = loadMutedViews('reticulum');
  const replacements: { from: number; to: number }[] = [];
  for (const view of muted) {
    const match = DM_VIEW_RE.exec(view);
    if (!match) continue;
    const from = Number(match[1]) >>> 0;
    const to = remapReticulumChatDmTabNodeId(from);
    if (to === from) continue;
    if (
      !canBindConversationMute('reticulum', `dm:${String(from)}`) ||
      !canBindConversationMute('reticulum', `dm:${String(to)}`)
    ) {
      continue;
    }
    replacements.push({ from, to });
  }
  const remapped = remapDmMutedViews(muted, replacements);
  if (!remapped.changed) return false;
  return saveConversationMutes('reticulum', muted, remapped.next);
}
