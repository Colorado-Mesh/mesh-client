import { asAppTranslationKey } from '../i18nKeys';
import {
  MESHCORE_REPEATER_PING_SETTLE_SOFT_MS,
  MESHCORE_TRACE_PING_TOTAL_TIMEOUT_MS,
} from '../timeConstants';
import type { Translate } from '../translateTypes';
import type { DiagnosticTextI18n } from '../types';

export const MESHCORE_REPEATER_AUTH_HINT_KEY = 'meshcore.errors.repeaterAuthHint';

export const MESHCORE_ERR_NODE_NOT_FOUND = 'meshcore.errors.nodeNotFound';
export const MESHCORE_ERR_NOT_CONNECTED = 'meshcore.errors.notConnected';
export const MESHCORE_ERR_AUTH_FAILED = 'meshcore.errors.authenticationFailed';
export const MESHCORE_ERR_REQUEST_FAILED = 'meshcore.errors.requestFailed';

export interface MeshcorePrefixedHint {
  type: 'prefixed';
  message: MeshcoreUserMessage;
  hintKey: string;
}

export type MeshcoreUserMessage = string | DiagnosticTextI18n | MeshcorePrefixedHint;

const I18N_JSON_PREFIX = '\x1eMC_I18N:';
const MAX_I18N_NESTING_DEPTH = 4;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPrimitiveParamValue(value: unknown): value is string | number {
  return typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value));
}

function validateDeserializedMeshcoreUserMessage(
  value: unknown,
  depth = 0,
): MeshcoreUserMessage | null {
  if (depth > MAX_I18N_NESTING_DEPTH) return null;
  if (typeof value === 'string') return value;
  if (!isPlainRecord(value)) return null;
  if ('type' in value) {
    if (value.type !== 'prefixed') return null;
    if (typeof value.hintKey !== 'string' || value.hintKey.length === 0) return null;
    const inner = validateDeserializedMeshcoreUserMessage(value.message, depth + 1);
    if (inner === null) return null;
    return {
      type: 'prefixed',
      message: inner,
      hintKey: value.hintKey,
    };
  }
  if (typeof value.key === 'string' && value.key.length > 0) {
    const rawParams = value.params;
    if (rawParams === undefined) {
      return { key: value.key };
    }
    if (!isPlainRecord(rawParams)) return null;
    const safeParams: Record<string, string | number> = {};
    for (const [k, v] of Object.entries(rawParams)) {
      if (!isPrimitiveParamValue(v)) return null;
      safeParams[k] = v;
    }
    return { key: value.key, params: safeParams };
  }
  return null;
}

function isMeshcorePrefixedHint(msg: unknown): msg is MeshcorePrefixedHint {
  return (
    isPlainRecord(msg) &&
    msg.type === 'prefixed' &&
    typeof msg.hintKey === 'string' &&
    'message' in msg
  );
}

export function isDiagnosticTextI18n(msg: unknown): msg is DiagnosticTextI18n {
  return isPlainRecord(msg) && typeof msg.key === 'string' && !('type' in msg);
}

export function isMeshcoreI18nKey(msg: string): boolean {
  return (
    msg.startsWith('meshcore.') ||
    msg.startsWith('connectionPanel.humanize.meshcore.') ||
    msg.startsWith('repeatersPanel.')
  );
}

export function meshcoreUserMessageKey(ref: MeshcoreUserMessage): string | null {
  if (typeof ref === 'string') {
    return isMeshcoreI18nKey(ref) ? ref : null;
  }
  if (isMeshcorePrefixedHint(ref)) {
    return ref.hintKey;
  }
  if (isDiagnosticTextI18n(ref)) {
    return ref.key;
  }
  return null;
}

export function serializeMeshcoreUserMessage(ref: MeshcoreUserMessage): string {
  if (typeof ref === 'string') {
    return ref;
  }
  return I18N_JSON_PREFIX + JSON.stringify(ref);
}

export function deserializeMeshcoreUserMessage(stored: string): MeshcoreUserMessage {
  if (stored.startsWith(I18N_JSON_PREFIX)) {
    try {
      const parsed: unknown = JSON.parse(stored.slice(I18N_JSON_PREFIX.length));
      return validateDeserializedMeshcoreUserMessage(parsed) ?? stored;
    } catch (e: unknown) {
      console.debug('[renderer/lib/meshcore/meshcoreMessageI18n] catch:', e);

      return stored;
    }
  }
  return stored;
}

export function translateMeshcoreUserMessage(
  t: Translate,
  ref: MeshcoreUserMessage | string,
  depth = 0,
): string {
  if (depth > MAX_I18N_NESTING_DEPTH) return '';
  const msg = typeof ref === 'string' ? deserializeMeshcoreUserMessage(ref) : ref;
  if (typeof msg === 'string') {
    if (isMeshcoreI18nKey(msg)) return t(asAppTranslationKey(msg));
    return msg;
  }
  if (isMeshcorePrefixedHint(msg)) {
    const base = translateMeshcoreUserMessage(t, msg.message, depth + 1);
    return t('connectionPanel.humanize.prefixedHint', {
      message: base,
      hint: t(asAppTranslationKey(msg.hintKey)),
    });
  }
  if (isDiagnosticTextI18n(msg)) {
    const rawParams = msg.params;
    const safeParams: Record<string, string | number> = {};
    if (isPlainRecord(rawParams)) {
      for (const [k, v] of Object.entries(rawParams)) {
        if (isPrimitiveParamValue(v)) safeParams[k] = v;
      }
    }
    return t(asAppTranslationKey(msg.key), safeParams);
  }
  return '';
}

function messageTextForAuthCheck(message: MeshcoreUserMessage): string {
  if (typeof message === 'string') return message;
  if (isMeshcorePrefixedHint(message)) {
    return messageTextForAuthCheck(message.message);
  }
  if (isDiagnosticTextI18n(message)) {
    return message.key;
  }
  return '';
}

export function meshcoreAppendRepeaterAuthHint(message: MeshcoreUserMessage): MeshcoreUserMessage {
  if (isMeshcorePrefixedHint(message)) {
    return message;
  }
  const m = typeof message === 'string' ? message.trim() : '';
  const lower = (m || messageTextForAuthCheck(message)).toLowerCase();
  const authish =
    lower.includes('authentication failed') ||
    lower.includes('auth failed') ||
    lower.includes('login failed') ||
    lower.includes('meshcore.errors.authenticationfailed') ||
    (lower.includes('auth') && lower.includes('fail'));
  if (!authish) return message;
  return {
    type: 'prefixed',
    message,
    hintKey: MESHCORE_REPEATER_AUTH_HINT_KEY,
  };
}

export function meshcoreStoredUserMessage(ref: MeshcoreUserMessage): string {
  return serializeMeshcoreUserMessage(meshcoreAppendRepeaterAuthHint(ref));
}

/** Map admin RPC wait errors to the timeout budget shown in UI copy. */
export function meshcoreRepeaterAdminRpcErrorBudgetMs(
  errMsg: string,
  rpcTimeoutMs: number,
): number {
  const lower = errMsg.toLowerCase();
  if (lower.includes('timeout waiting for ping')) {
    return MESHCORE_REPEATER_PING_SETTLE_SOFT_MS;
  }
  if (lower.includes('timeout waiting for trace')) {
    return MESHCORE_TRACE_PING_TOTAL_TIMEOUT_MS;
  }
  return rpcTimeoutMs;
}

export function meshcoreRepeaterAdminErrorMessage(t: Translate, e: unknown): string {
  const raw = e instanceof Error ? e.message : String(e);
  return translateMeshcoreUserMessage(t, raw);
}

export function meshcoreRepeaterRpcErrorMessage(
  errMsg: string,
  timeoutMs: number,
): MeshcoreUserMessage {
  const deserialized = deserializeMeshcoreUserMessage(errMsg);
  if (isDiagnosticTextI18n(deserialized)) {
    return deserialized;
  }
  if (typeof deserialized === 'string' && isMeshcoreI18nKey(deserialized)) {
    return deserialized;
  }
  const lower = errMsg.toLowerCase();
  if (lower.includes('timeout') || lower.includes('timed out')) {
    return {
      key: 'meshcore.errors.requestTimedOutApprox',
      params: { seconds: Math.round(timeoutMs / 1000) },
    };
  }
  if (lower.includes('auth') || lower.includes('login')) {
    return MESHCORE_ERR_AUTH_FAILED;
  }
  return { key: MESHCORE_ERR_REQUEST_FAILED, params: { detail: errMsg } };
}

/** Translate `[Error: <serialized i18n>]` CLI history lines; pass firmware text through. */
export function translateRepeaterCliHistoryText(
  t: Translate,
  type: 'sent' | 'received',
  text: string,
): string {
  if (type !== 'received') return text;
  const match = /^\[Error: (.*)\]$/s.exec(text);
  if (!match) return text;
  return t('repeatersPanel.cliHistoryError', {
    detail: translateMeshcoreUserMessage(t, match[1]),
  });
}
