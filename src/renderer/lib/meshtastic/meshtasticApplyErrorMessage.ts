import { Mesh } from '@meshtastic/protobufs';

import { sanitizeLogMessage } from '@/main/sanitize-log-message';
import type { Translate } from '@/renderer/lib/translateTypes';

import { errLikeToLogString } from '../errLikeToLogString';
import { asAppTranslationKey } from '../i18nKeys';
import { tryGetMeshtasticSession } from '../sessions/meshtasticSession';
import { peekRecentMeshtasticClientNotification } from './meshtasticClientNotification';
import { isMeshtasticTransportLostError } from './meshtasticTransportLossDetection';

const ROUTING_ERROR_CODE_RE = /"error"\s*:\s*(\d+)/;

export function parseMeshtasticRoutingErrorCode(err: unknown): number | undefined {
  if (typeof err === 'object' && err !== null) {
    const o = err as { error?: number };
    if (typeof o.error === 'number') return o.error;
  }
  if (err instanceof Error) {
    const match = ROUTING_ERROR_CODE_RE.exec(err.message);
    if (match) return Number(match[1]);
  }
  const flat = errLikeToLogString(err);
  const flatMatch = ROUTING_ERROR_CODE_RE.exec(flat);
  if (flatMatch) return Number(flatMatch[1]);
  return undefined;
}

/**
 * True for a send that got no answer because its link closed: the user disconnected, or the radio
 * restarted as it was told to. The connection status shows that, so no error message is due.
 */
export function isMeshtasticSendCutOff(err: unknown): boolean {
  return (
    // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access -- External SDK value is validated by surrounding boundary logic.
    parseMeshtasticRoutingErrorCode(err) === Mesh.Routing_Error.TIMEOUT &&
    tryGetMeshtasticSession()?.hasRadio?.() === false
  );
}

export function meshtasticRoutingErrorName(code: number): string {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access -- External SDK value is validated by surrounding boundary logic.
  const RoutingError = Mesh.Routing_Error as Record<string, number>;
  for (const [name, value] of Object.entries(RoutingError)) {
    if (value === code && !name.includes('UNRECOGNIZED')) return name;
  }
  return `error ${code}`;
}

function modulePanelErrorKeyForRoutingCode(code: number): string | null {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access -- External SDK value is validated by surrounding boundary logic.
  const RoutingError = Mesh.Routing_Error as Record<string, number>;
  switch (code) {
    case RoutingError.BAD_REQUEST:
      return 'modulePanel.errors.badRequest';
    case RoutingError.NOT_AUTHORIZED:
      return 'modulePanel.errors.notAuthorized';
    case RoutingError.TIMEOUT:
    case RoutingError.NO_RESPONSE:
    case RoutingError.MAX_RETRANSMIT:
      return 'modulePanel.errors.timeout';
    case RoutingError.NO_CHANNEL:
      return 'modulePanel.errors.noChannel';
    default:
      return null;
  }
}

function appendClientNotificationDetail(base: string, code: number | undefined): string {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access -- External SDK value is validated by surrounding boundary logic.
  const RoutingError = Mesh.Routing_Error as Record<string, number>;
  const shouldAppend =
    code === RoutingError.BAD_REQUEST || code == null || code === RoutingError.NO_RESPONSE;
  if (!shouldAppend) return base;
  const detail = peekRecentMeshtasticClientNotification();
  if (!detail) return base;
  return `${base} (${sanitizeLogMessage(detail)})`;
}

/** User-facing message for module/radio apply failures (local radio, not remote admin). */
export function formatMeshtasticModuleApplyError(err: unknown, t: Translate): string {
  if (isMeshtasticTransportLostError(err)) {
    return t('modulePanel.errors.transportLost');
  }

  const code = parseMeshtasticRoutingErrorCode(err);
  if (code != null) {
    const key = modulePanelErrorKeyForRoutingCode(code);
    const base = key
      ? t(asAppTranslationKey(key))
      : t('modulePanel.errors.routingError', {
          code,
          name: meshtasticRoutingErrorName(code),
        });
    return appendClientNotificationDetail(base, code);
  }

  if (err instanceof Error && err.message.trim()) {
    return appendClientNotificationDetail(err.message, undefined);
  }

  return appendClientNotificationDetail(t('modulePanel.errors.generic'), undefined);
}
