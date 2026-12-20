/** Map sidecar/hub RRC errors to i18n keys when we recognize them. */

import {
  formatReticulumProxyErrorMessage,
  reticulumProxyErrorToI18nKey,
} from '@/renderer/lib/reticulum/reticulumProxyErrorHumanize';
import type { Translate } from '@/renderer/lib/translateTypes';

import { asAppTranslationKey } from './i18nKeys';

export function rrcErrorToI18nKey(message: string): string | null {
  const lower = message.toLowerCase();
  if (lower.includes('link proof') || lower.includes('timed out waiting for link')) {
    return 'rrc.errors.linkProofTimeout';
  }
  if (lower.includes('path lookup') || lower.includes('path/announce')) {
    return 'rrc.errors.pathTimeout';
  }
  if (lower.includes('timed out waiting for welcome')) {
    return 'rrc.errors.welcomeTimeout';
  }
  const proxyKey = reticulumProxyErrorToI18nKey(message);
  if (proxyKey) return proxyKey;
  return null;
}

export function formatRrcErrorMessage(message: string, t: Translate): string {
  const key = rrcErrorToI18nKey(message);
  if (key) return t(asAppTranslationKey(key));
  return formatReticulumProxyErrorMessage(message, t);
}

/**
 * True when a send/nick IPC error means the hub Link is already gone (sidecar
 * rejected the call) while the UI may still show Connected.
 */
export function isRrcDeadSessionSendError(message: string): boolean {
  const lower = message.toLowerCase();
  return lower.includes('not connected to an rrc hub') || lower.includes('rrc session not active');
}
