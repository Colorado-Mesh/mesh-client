/**
 * Shared LXST voice terminal feedback (tones + toasts) and IPC error humanization.
 */

import { pushAppToast } from '@/renderer/components/Toast';
import i18n from '@/renderer/lib/i18n';
import { asAppTranslationKey } from '@/renderer/lib/i18nKeys';
import {
  playVoiceBusyTone,
  playVoiceFailTone,
  playVoiceReorderTone,
  stopVoiceCallTones,
} from '@/renderer/lib/reticulumVoiceCallTones';
import {
  classifyVoiceTerminalReason,
  shouldToastVoiceTerminal,
  type VoiceTerminalKind,
  voiceToastKeyForTerminal,
} from '@/renderer/lib/reticulumVoiceOutcome';

/** Map sidecar/IPC English fragments to i18n keys; never toast raw sidecar English. */
export function humanizeVoiceIpcError(raw: string | null | undefined): string {
  const msg = (raw ?? '').trim();
  if (!msg) return i18n.t('reticulumVoice.errors.callFailed');
  const lower = msg.toLowerCase();
  if (lower.includes('voice not available') || lower.includes('not available')) {
    return i18n.t('reticulumVoice.errors.notRunning');
  }
  const kind = classifyVoiceTerminalReason(msg);
  if (kind === 'connectFailed') return i18n.t('reticulumVoice.toast.connectFailed');
  if (kind === 'busy') return i18n.t('reticulumVoice.toast.busy');
  if (kind === 'noAnswer') return i18n.t('reticulumVoice.toast.noAnswer');
  return i18n.t('reticulumVoice.errors.callFailed');
}

/** Shared reorder/busy/fail tones + toast for terminal outcomes (hangup + WS terminate). */
export function applyVoiceTerminalFeedback(
  reason: string | null | undefined,
  opts?: { showToast?: boolean },
): VoiceTerminalKind {
  const kind = classifyVoiceTerminalReason(reason);
  stopVoiceCallTones();
  if (kind === 'connectFailed' || kind === 'failed') playVoiceReorderTone();
  else if (kind === 'busy' || kind === 'noAnswer') playVoiceBusyTone();
  else if (kind === 'rejected') playVoiceFailTone();

  const showToast = opts?.showToast ?? shouldToastVoiceTerminal(kind);
  const toastKey = voiceToastKeyForTerminal(kind);
  if (showToast && toastKey && shouldToastVoiceTerminal(kind)) {
    pushAppToast(i18n.t(asAppTranslationKey(toastKey)), 'error');
  }
  return kind;
}
