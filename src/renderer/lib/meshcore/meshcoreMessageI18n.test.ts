import { describe, expect, it } from 'vitest';

import type { Translate } from '../translateTypes';
import {
  deserializeMeshcoreUserMessage,
  isDiagnosticTextI18n,
  MESHCORE_ERR_AUTH_FAILED,
  MESHCORE_REPEATER_AUTH_HINT_KEY,
  meshcoreAppendRepeaterAuthHint,
  meshcoreRepeaterAdminErrorMessage,
  meshcoreRepeaterAdminRpcErrorBudgetMs,
  meshcoreRepeaterRpcErrorMessage,
  meshcoreStoredUserMessage,
  meshcoreUserMessageKey,
  translateMeshcoreUserMessage,
  translateRepeaterCliHistoryText,
} from './meshcoreMessageI18n';

describe('meshcoreMessageI18n', () => {
  it('meshcoreUserMessageKey returns key for string refs', () => {
    expect(meshcoreUserMessageKey('meshcore.errors.notConnected')).toBe(
      'meshcore.errors.notConnected',
    );
    expect(meshcoreUserMessageKey('plain error')).toBeNull();
  });

  it('meshcoreAppendRepeaterAuthHint returns prefixed ref for auth failures', () => {
    const out = meshcoreAppendRepeaterAuthHint(MESHCORE_ERR_AUTH_FAILED);
    expect(out).toEqual({
      type: 'prefixed',
      message: MESHCORE_ERR_AUTH_FAILED,
      hintKey: MESHCORE_REPEATER_AUTH_HINT_KEY,
    });
  });

  it('meshcoreAppendRepeaterAuthHint leaves unrelated errors unchanged', () => {
    expect(meshcoreAppendRepeaterAuthHint('Request timed out (~10s)')).toBe(
      'Request timed out (~10s)',
    );
  });

  it('meshcoreRepeaterRpcErrorMessage maps timeout to timedOutApprox key', () => {
    const ref = meshcoreRepeaterRpcErrorMessage('login timeout', 10_000);
    expect(isDiagnosticTextI18n(ref) && ref.key).toBe('meshcore.errors.requestTimedOutApprox');
  });

  it('meshcoreRepeaterRpcErrorMessage maps trace-idle timeout to timedOutApprox key', () => {
    const ref = meshcoreRepeaterRpcErrorMessage('timeout waiting for trace', 120_000);
    expect(isDiagnosticTextI18n(ref) && ref.key).toBe('meshcore.errors.requestTimedOutApprox');
    if (isDiagnosticTextI18n(ref)) {
      expect(ref.params?.seconds).toBe(120);
    }
  });

  it('meshcoreRepeaterAdminRpcErrorBudgetMs uses soft ping-settle budget for ping wait errors', () => {
    expect(meshcoreRepeaterAdminRpcErrorBudgetMs('timeout waiting for ping', 60_000)).toBe(10_000);
  });

  it('meshcoreRepeaterAdminErrorMessage translates i18n keys', () => {
    const t = ((key: string) =>
      key === 'meshcore.errors.notConnected' ? 'Not connected' : key) as unknown as Translate;
    expect(meshcoreRepeaterAdminErrorMessage(t, new Error('meshcore.errors.notConnected'))).toBe(
      'Not connected',
    );
    expect(meshcoreRepeaterAdminErrorMessage(t, 'plain failure')).toBe('plain failure');
  });

  it('meshcoreStoredUserMessage round-trips prefixed refs', () => {
    const stored = meshcoreStoredUserMessage(MESHCORE_ERR_AUTH_FAILED);
    expect(stored.startsWith('\x1eMC_I18N:')).toBe(true);
    const parsed = deserializeMeshcoreUserMessage(stored);
    expect(parsed).toEqual({
      type: 'prefixed',
      message: MESHCORE_ERR_AUTH_FAILED,
      hintKey: MESHCORE_REPEATER_AUTH_HINT_KEY,
    });
  });

  it('translateRepeaterCliHistoryText translates serialized error lines', () => {
    const t = ((key: string, params?: { seconds?: number; detail?: string }) => {
      if (key === 'meshcore.errors.requestTimedOutApprox') {
        return `Request timed out (~${params?.seconds ?? '?'}s)`;
      }
      if (key === 'repeatersPanel.cliHistoryError') {
        return `[Error: ${params?.detail ?? ''}]`;
      }
      return key;
    }) as unknown as Translate;
    const stored = meshcoreStoredUserMessage(
      meshcoreRepeaterRpcErrorMessage('CLI command timed out after 30000ms', 30_000),
    );
    expect(translateRepeaterCliHistoryText(t, 'received', `[Error: ${stored}]`)).toBe(
      '[Error: Request timed out (~30s)]',
    );
    expect(translateRepeaterCliHistoryText(t, 'sent', 'clock')).toBe('clock');
    expect(translateRepeaterCliHistoryText(t, 'received', '01:46 - 17/8/2026 UTC')).toBe(
      '01:46 - 17/8/2026 UTC',
    );
  });

  it('LORA-68: malformed MC_I18N payloads (null, {}, [], primitives, nested params, deep nesting) never crash or return objects', () => {
    const t = ((key: string, params?: Record<string, unknown>) =>
      typeof params?.detail === 'string' || typeof params?.detail === 'number'
        ? `[Error: ${params.detail}]`
        : key) as unknown as Translate;

    const hostilePayloads = [
      '\x1eMC_I18N:null',
      '\x1eMC_I18N:{}',
      '\x1eMC_I18N:[]',
      '\x1eMC_I18N:123',
      '\x1eMC_I18N:true',
      '\x1eMC_I18N:{"type":"prefixed","hintKey":42,"message":"x"}',
      '\x1eMC_I18N:{"type":"prefixed","hintKey":"meshcore.a","message":null}',
      '\x1eMC_I18N:{"key":"meshcore.a","params":{"bad":{"nested":1}}}',
      '\x1eMC_I18N:{"key":""}',
      '\x1eMC_I18N:{"type":"prefixed","hintKey":"meshcore.a","message":{"type":"prefixed","hintKey":"meshcore.b","message":{"type":"prefixed","hintKey":"meshcore.c","message":{"type":"prefixed","hintKey":"meshcore.d","message":{"type":"prefixed","hintKey":"meshcore.e","message":{"type":"prefixed","hintKey":"meshcore.f","message":"deep"}}}}}}',
    ];

    for (const raw of hostilePayloads) {
      const deserialized = deserializeMeshcoreUserMessage(raw);
      expect(typeof deserialized).toBe('string');
      const translated = translateMeshcoreUserMessage(t, raw);
      expect(typeof translated).toBe('string');
      const cliTranslated = translateRepeaterCliHistoryText(t, 'received', `[Error: ${raw}]`);
      expect(typeof cliTranslated).toBe('string');
    }

    // Even direct non-string malformed runtime objects must safely yield a string.
    expect(translateMeshcoreUserMessage(t, null as unknown as string)).toBe('');
    expect(translateMeshcoreUserMessage(t, {} as unknown as string)).toBe('');
    expect(isDiagnosticTextI18n(null)).toBe(false);
    expect(isDiagnosticTextI18n({})).toBe(false);
  });
});
